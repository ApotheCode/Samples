// @provenance new

/**
 * BOUNDED STRESS, GATED ON OUTCOME: N worker processes each append M records to one JSON ledger by read-modify-write,
 * serialised by withFileMutex and published with atomicWriteJson. The final ledger must hold exactly N x M unique
 * records (0 lost) and no two sections may overlap.
 *
 * The run is bounded twice: a wall-clock deadline for the whole test, and a stall rule based on PROGRESS (the sum of
 * the workers' completed-iteration counters, each a file the worker overwrites after every iteration), not on output.
 * Either one kills every worker's process tree and fails the test with the partial counts.
 *
 * The same run without the mutex is a timing-dependent illustration of why the mutex exists. It runs only when
 * RUN_UNSERIALISED_CONTROL=1 is set, and only reports how many records were lost; it never gates.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonFile } from '../src/index.ts';
import { doneCount, killAll, startWorker, waitUntil, type Worker } from './helpers/process-tree.ts';
import { scratchDir } from './helpers/scratch.ts';

after(() => killAll());

const DEADLINE_MS = 180_000;
const STALL_MS = 20_000;

interface LedgerRun {
  ledger: { w: string; seq: number }[];
  reports: { appended: number; overlaps: string[]; errors: string[] }[];
  outputs: { code: number; stdout: string }[];
}

async function runLedger(variant: 'serialised' | 'unserialised', N: number, M: number): Promise<LedgerRun> {
  const dir = scratchDir(`ledger-${variant}`);
  const target = join(dir, 'ledger.json');
  const workers: Worker[] = Array.from({ length: N }, (_, i) => startWorker('file', ['ledger', target, dir, String(i), String(M), variant], `ledger ${variant} ${i}`));
  await waitUntil(() => workers.every((_, i) => existsSync(join(dir, `ready-ledger-${i}`))), 'all ledger workers ready', 60_000);
  const codes: (number | null)[] = workers.map(() => null);
  workers.forEach((w, i) => { void w.exited.then((c) => { codes[i] = c; }); });
  writeFileSync(join(dir, 'go'), '1');

  const lastSeen = workers.map(() => 0);
  const start = Date.now();
  let best = 0;
  let bestAt = Date.now();
  while (codes.some((c) => c === null)) {
    await new Promise((r) => setTimeout(r, 250));
    workers.forEach((_, i) => {
      try {
        const n = Number(readFileSync(join(dir, `progress-${i}`), 'utf8'));
        if (Number.isFinite(n) && n > (lastSeen[i] ?? 0)) lastSeen[i] = n;
      } catch { /* not written yet, or caught mid-write: keep the last good value */ }
    });
    const now = lastSeen.reduce((a, b) => a + b, 0);
    if (now > best) { best = now; bestAt = Date.now(); }
    if (Date.now() - bestAt > STALL_MS) { killAll(); assert.fail(`stalled: no progress for ${STALL_MS} ms at ${best}/${N * M} iterations (trees killed)`); }
    if (Date.now() - start > DEADLINE_MS) { killAll(); assert.fail(`deadline of ${DEADLINE_MS} ms passed at ${best}/${N * M} iterations (trees killed)`); }
  }
  return {
    ledger: readJsonFile<{ w: string; seq: number }[]>(target),
    reports: workers.map((_, i) => JSON.parse(readFileSync(join(dir, `ledger-${i}.json`), 'utf8')) as LedgerRun['reports'][number]),
    outputs: workers.map((w, i) => ({ code: codes[i] ?? -1, stdout: w.stdout() })),
  };
}

test('STRESS: 4 processes x 100 read-modify-write appends under the mutex lose 0 records and never overlap', async () => {
  const N = 4;
  const M = 100;
  const run = await runLedger('serialised', N, M);
  run.outputs.forEach((o, i) => {
    assert.equal(o.code, 0, `ledger worker ${i} exit code`);
    assert.equal(doneCount(o.stdout, 'ledger', String(i)), M, `ledger worker ${i} completion marker`);
  });
  assert.deepEqual(run.reports.flatMap((r) => r.errors), [], 'no append failed');
  assert.deepEqual(run.reports.flatMap((r) => r.overlaps), [], 'no two sections overlapped');
  const keys = new Set(run.ledger.map((x) => `${x.w}:${x.seq}`));
  assert.equal(run.ledger.length, N * M, 'exactly N x M records');
  assert.equal(keys.size, N * M, 'all unique: 0 lost, 0 duplicated');
});

if (process.env.RUN_UNSERIALISED_CONTROL === '1') {
  test('INFORMATIONAL: the same appends without the mutex (timing-dependent; never gates)', async () => {
    const run = await runLedger('unserialised', 4, 100);
    const lost = 400 - new Set(run.ledger.map((x) => `${x.w}:${x.seq}`)).size;
    console.log(`# info: without the mutex ${lost} of 400 records were lost; append errors ${run.reports.reduce((n, r) => n + r.errors.length, 0)}`);
  });
}
