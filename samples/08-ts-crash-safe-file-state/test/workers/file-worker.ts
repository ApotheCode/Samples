// @provenance new

/**
 * Child-process worker for the atomic-file tests (test/concurrent-readers.test.ts, test/stress.test.ts).
 *
 *   writer       <target> <dir> <me> <count>                 publish <count> self-checking JSON documents
 *   reader       <target> <dir> <me> <gapUs>                 read and check the target until `writers-done` appears
 *   pause-writer <target> <dir> <atomic|in-place>            write one document and pause half-way (handshake)
 *   ledger       <target> <dir> <me> <records> <serialised|unserialised>
 *                                                            append records by read-modify-write
 *
 * Waits are bounded and poll file markers. Each worker prints `WORKER-DONE <mode> <id> <count>` on stdout last.
 */
import { closeSync, existsSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, createAtomicFile, readJsonFileIfExists, sleepSync, withFileMutex } from '../../src/index.ts';
import { enterSection, leaveSection, newStats } from '../helpers/occupancy.ts';

const DEADLINE_MS = 90_000;
const [mode, ...args] = process.argv.slice(2);
const code = (e: unknown): string => String((e as NodeJS.ErrnoException | null)?.code ?? '');
const TRANSIENT = new Set(['EPERM', 'EACCES', 'EBUSY']);
const done = (id: string, count: number): void => { console.log(`WORKER-DONE ${mode} ${id} ${count}`); };

function waitForFile(path: string, label: string): void {
  const end = Date.now() + DEADLINE_MS;
  while (!existsSync(path)) {
    if (Date.now() > end) throw new Error(`worker ${process.pid}: timed out waiting for ${label}`);
    sleepSync(2);
  }
}

/** A self-checking document: `len` says how long `payload` must be, so a torn or spliced read is detectable. */
export interface Doc {
  writer: string;
  seq: number;
  len: number;
  payload: string;
}
const makeDoc = (writer: string, seq: number): Doc => {
  const len = 16 + ((seq * 7919 + writer.length * 104729) % 100_000);
  return { writer, seq, len, payload: String.fromCharCode(97 + (seq % 26)).repeat(len) };
};

if (mode === 'writer') {
  const [target, dir, me, count] = args as [string, string, string, string];
  const counts = { renameRetries: 0, maxRetriesOneWrite: 0, maxMsOneWrite: 0, failures: [] as string[] };
  let retriesThisWrite = 0;
  const file = createAtomicFile({
    rename: (from, to) => {
      try { renameSync(from, to); } catch (e) { if (TRANSIENT.has(code(e))) { counts.renameRetries++; retriesThisWrite++; } throw e; }
    },
  });
  writeFileSync(join(dir, `ready-writer-${me}`), String(process.pid));
  waitForFile(join(dir, 'go'), 'the start barrier');
  let published = 0;
  for (let seq = 0; seq < Number(count); seq++) {
    retriesThisWrite = 0;
    const t0 = Date.now();
    try {
      file.atomicWriteJson(target, makeDoc(`w${me}`, seq));
      published++;
    } catch (e) {
      counts.failures.push(`seq ${seq}: ${code(e) || String(e)}`);
    }
    counts.maxRetriesOneWrite = Math.max(counts.maxRetriesOneWrite, retriesThisWrite);
    counts.maxMsOneWrite = Math.max(counts.maxMsOneWrite, Date.now() - t0);
  }
  writeFileSync(join(dir, `writer-${me}.json`), JSON.stringify({ published, ...counts }));
  done(me, published);
} else if (mode === 'reader') {
  const [target, dir, me, gap] = args as [string, string, string, string];
  const gapNs = BigInt(Math.round(Number(gap) * 1000)); // a short busy gap between reads, in microseconds
  const stats = { ok: 0, torn: 0, enoent: 0, transient: 0, samples: [] as string[] };
  writeFileSync(join(dir, `ready-reader-${me}`), String(process.pid));
  waitForFile(join(dir, 'go'), 'the start barrier');
  const end = Date.now() + DEADLINE_MS;
  const stop = join(dir, 'writers-done');
  for (let i = 0; ; i++) {
    if ((i & 15) === 0 && existsSync(stop)) break;
    if (Date.now() > end) throw new Error('reader deadline');
    if (i > 0) { const t = process.hrtime.bigint() + gapNs; while (process.hrtime.bigint() < t) { /* gap */ } }
    let text: string;
    try {
      text = readFileSync(target, 'utf8');
    } catch (e) {
      if (code(e) === 'ENOENT') stats.enoent++;
      else if (TRANSIENT.has(code(e))) stats.transient++;
      else throw e;
      continue;
    }
    try {
      const d = JSON.parse(text) as Doc;
      if (typeof d.payload === 'string' && d.payload.length === d.len) stats.ok++;
      else { stats.torn++; if (stats.samples.length < 3) stats.samples.push(`length ${d.payload?.length} != ${d.len}`); }
    } catch {
      stats.torn++;
      if (stats.samples.length < 3) stats.samples.push(`unparseable, ${text.length} chars: ${JSON.stringify(text.slice(-40))}`);
    }
  }
  writeFileSync(join(dir, `reader-${me}.json`), JSON.stringify(stats));
  done(me, stats.ok);
} else if (mode === 'pause-writer') {
  const [target, dir, variant] = args as [string, string, string];
  const next = makeDoc('next', 1);
  const text = `${JSON.stringify(next, null, 2)}\n`;
  const paused = join(dir, 'paused');
  const go = join(dir, 'go');
  if (variant === 'in-place') {
    // NEGATIVE CONTROL: truncate the target and write it in place, pausing half-way.
    const fd = openSync(target, 'w');
    writeSync(fd, text.slice(0, text.length >> 1));
    writeFileSync(paused, target);
    waitForFile(go, 'go');
    writeSync(fd, text.slice(text.length >> 1));
    closeSync(fd);
  } else {
    // The atomic writer, paused between the staged write and the rename.
    const file = createAtomicFile({
      rename: (from, to) => {
        writeFileSync(paused, from);
        waitForFile(go, 'go');
        renameSync(from, to);
      },
    });
    file.atomicWriteJson(target, next);
  }
  done(variant, 1);
} else if (mode === 'ledger') {
  const [target, dir, me, records, variant] = args as [string, string, string, string, string];
  const occ = newStats();
  const errors: string[] = [];
  const progress = join(dir, `progress-${me}`);
  let appended = 0;
  writeFileSync(join(dir, `ready-ledger-${me}`), String(process.pid));
  waitForFile(join(dir, 'go'), 'the start barrier');
  const append = (seq: number): void => {
    const ledger = readJsonFileIfExists<{ w: string; seq: number }[]>(target) ?? [];
    ledger.push({ w: me, seq });
    atomicWriteJson(target, ledger);
  };
  for (let seq = 0; seq < Number(records); seq++) {
    try {
      if (variant === 'serialised') {
        withFileMutex(target, () => {
          const owned = enterSection(dir, `ledger ${me} #${seq}`, occ);
          append(seq);
          leaveSection(dir, `ledger ${me} #${seq}`, owned, occ);
        });
      } else {
        append(seq);
      }
      appended++;
    } catch (e) {
      errors.push(`#${seq}: ${code(e) || String(e)}`);
    }
    writeFileSync(progress, String(seq + 1)); // a monotonically increasing count of completed iterations
  }
  writeFileSync(join(dir, `ledger-${me}.json`), JSON.stringify({ appended, overlaps: occ.overlaps, errors }));
  done(me, appended);
} else {
  throw new Error(`unknown mode ${mode}`);
}
