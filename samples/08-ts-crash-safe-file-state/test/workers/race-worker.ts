// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-08-23, M-08-24

/**
 * Child-process worker for test/race.test.ts: a REAL second (third, sixth) process running the unmodified file mutex
 * against a scratch directory.
 *
 *   hold    <target> <dir> <guarded|naive>     the second process of the forced reclaim race
 *   rounds  <target> <dir> <me> <rounds>       per round: wait for the planter's go file, take the mutex once
 *   contend <target> <dir> <me> <iterations>   after a shared start barrier, take / hold / release in a loop
 *
 * Every wait is bounded (DEADLINE_MS) and polls a file marker written by the other side; nothing waits for a fixed
 * time to "probably" have passed. Each section is checked with the exclusive occupancy marker. The worker writes its
 * report as JSON and prints `WORKER-DONE <mode> <id> <count>` on stdout as its last act.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fsErrorCode, isTransientFsError, nodeFs, sleepSync, withFileMutex, type LockFs } from '../../src/index.ts';
import { hookLockFs } from '../helpers/faults.ts';
import { withNaiveMutex } from '../helpers/naive-mutex.ts';
import { enterSection, leaveSection, newStats } from '../helpers/occupancy.ts';

const DEADLINE_MS = 60_000;
const [mode, ...args] = process.argv.slice(2);

function waitForFile(path: string, label: string): void {
  const end = Date.now() + DEADLINE_MS;
  while (!existsSync(path)) {
    if (Date.now() > end) throw new Error(`worker ${process.pid}: timed out waiting for ${label}`);
    sleepSync(2);
  }
}

/** Busy for `ms` inside a section, to widen the window in which an overlap would be visible. */
function hold(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) { /* the operation */ }
}

/** A LockFs that counts transient error codes and successful guard creations (diagnostics only). */
function countingFs(counts: Record<string, number>, onGuardBusy?: () => void): LockFs {
  return hookLockFs(nodeFs, (op, arg, call) => {
    try {
      const r = call();
      if (op === 'createExclusive' && String(arg).includes('.reclaim-')) counts.guards_taken = (counts.guards_taken ?? 0) + 1;
      return r;
    } catch (e) {
      if (isTransientFsError(e)) counts[fsErrorCode(e)] = (counts[fsErrorCode(e)] ?? 0) + 1;
      if (op === 'createExclusive' && String(arg).includes('.reclaim-') && fsErrorCode(e) === 'EEXIST') onGuardBusy?.();
      throw e;
    }
  });
}

const done = (id: string, count: number): void => { console.log(`WORKER-DONE ${mode} ${id} ${count}`); };

if (mode === 'hold') {
  const [target, dir, variant] = args as [string, string, string];
  const occ = newStats();
  const counts: Record<string, number> = {};
  const turnedAway = join(dir, 'child-turned-away');
  writeFileSync(join(dir, 'child-started'), String(process.pid));
  let entered = 0;
  if (variant === 'guarded') {
    // Reports, once, that this process inspected the same dead lock and was turned away by the other breaker's guard.
    const fs = countingFs(counts, () => { if (!existsSync(turnedAway)) writeFileSync(turnedAway, String(process.pid)); });
    withFileMutex(target, () => {
      const owned = enterSection(dir, 'child', occ);
      entered++;
      hold(20);
      leaveSection(dir, 'child', owned, occ);
    }, { timeoutMs: 30_000, env: { fs } });
  } else {
    withNaiveMutex(target, () => {
      const owned = enterSection(dir, 'child', occ);
      entered++;
      writeFileSync(join(dir, 'child-inside'), String(process.pid));
      waitForFile(join(dir, 'parent-done'), 'the parent to finish its section'); // hold the section open across the parent's
      leaveSection(dir, 'child', owned, occ);
    });
  }
  writeFileSync(join(dir, 'child-report.json'), JSON.stringify({ entered, overlaps: occ.overlaps, occupancyTransient: occ.transient, counts }));
  done('child', entered);
} else if (mode === 'rounds') {
  const [target, dir, me, rounds] = args as [string, string, string, string];
  const occ = newStats();
  const counts: Record<string, number> = {};
  const fs = countingFs(counts);
  const throws: string[] = [];
  let entered = 0;
  writeFileSync(join(dir, `ready-${me}`), String(process.pid));
  for (let r = 0; r < Number(rounds); r++) {
    waitForFile(join(dir, `go-${r}`), `go-${r}`);
    try {
      withFileMutex(target, () => {
        const owned = enterSection(dir, `worker ${me} round ${r}`, occ);
        entered++;
        hold(2);
        leaveSection(dir, `worker ${me} round ${r}`, owned, occ);
      }, { timeoutMs: 30_000, env: { fs } });
    } catch (e) {
      throws.push(`round ${r}: ${String(e)}`);
    }
    writeFileSync(join(dir, `done-${r}-${me}`), '1');
  }
  writeFileSync(join(dir, `rounds-${me}.json`), JSON.stringify({ entered, overlaps: occ.overlaps, throws, occupancyTransient: occ.transient, counts }));
  done(me, entered);
} else if (mode === 'contend') {
  const [target, dir, me, iterations] = args as [string, string, string, string];
  const occ = newStats();
  const counts: Record<string, number> = {};
  const fs = countingFs(counts);
  const throws: string[] = [];
  let entered = 0;
  writeFileSync(join(dir, `ready-${me}`), String(process.pid));
  waitForFile(join(dir, 'go'), 'the start barrier');
  for (let i = 0; i < Number(iterations); i++) {
    try {
      withFileMutex(target, () => {
        const owned = enterSection(dir, `contender ${me} #${i}`, occ);
        entered++;
        hold(1);
        leaveSection(dir, `contender ${me} #${i}`, owned, occ);
      }, { timeoutMs: 30_000, env: { fs } });
    } catch (e) {
      throws.push(`#${i}: ${String(e)}`);
    }
  }
  writeFileSync(join(dir, `contend-${me}.json`), JSON.stringify({ entered, overlaps: occ.overlaps, throws, occupancyTransient: occ.transient, counts }));
  done(me, entered);
} else {
  throw new Error(`unknown mode ${mode}`);
}
