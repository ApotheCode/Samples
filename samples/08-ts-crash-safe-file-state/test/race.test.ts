// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-08-16, M-08-17, M-08-18, M-08-19, M-08-20, M-08-31, M-08-35

/**
 * LOCK RACES WITH REAL PROCESSES: the file mutex under contention from other OS processes (test/workers/race-worker.ts).
 *
 * Behaviours under test:
 * - Taking over a lock left by a dead process must not be "read it, decide the holder is gone, delete the path":
 *   that deletes whatever is at the path by then, and two processes reclaiming the same dead lock could both hold it.
 * - On Windows a lock file being deleted is briefly "delete pending"; creating or reading it then fails with EPERM.
 *   That is contention, never a reason to throw or to treat a live lock as unreadable.
 *
 * Gates are outcomes (no overlap, no throw, every section completed), checked with an exclusive occupancy marker that
 * needs no shared clock. How often a dead lock was reclaimed and how many transient errors occurred are printed as
 * information only: they depend on timing.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fsErrorCode, nodeFs, sleepSync, withFileMutex } from '../src/index.ts';
import { hookLockFs } from './helpers/faults.ts';
import { withNaiveMutex } from './helpers/naive-mutex.ts';
import { enterSection, leaveSection, newStats } from './helpers/occupancy.ts';
import { doneCount, finish, killAll, startWorker, waitUntil, waitUntilSync, type Worker } from './helpers/process-tree.ts';
import { guardFiles, scratchDir } from './helpers/scratch.ts';
import { DEAD_PID } from './scenarios.ts';

after(() => killAll());

const deadRecord = (tag: string): string => `${DEAD_PID} 2000-01-01T00:00:00.000Z ${tag}\n`;

interface SectionReport {
  entered: number;
  overlaps: string[];
  throws?: string[];
  occupancyTransient: number;
  counts: Record<string, number>;
}
const readReport = (path: string): SectionReport => JSON.parse(readFileSync(path, 'utf8')) as SectionReport;

async function finishedWith(w: Worker, mode: string, id: string, count: number, timeoutMs = 90_000): Promise<void> {
  const r = await finish(w, timeoutMs);
  assert.equal(r.code, 0, `worker ${w.label} exited ${r.code}; stderr: ${r.stderr.slice(-1500)}`);
  assert.equal(doneCount(r.stdout, mode, id), count, `worker ${w.label} completion marker (stdout: ${r.stdout.slice(-500)})`);
}

/**
 * The forced interleaving: this process has inspected the dead lock and is about to remove it; at that instant a real
 * second process inspects the same dead lock. Returns the overlaps seen by both sides.
 */
async function forcedReclaimRace(variant: 'guarded' | 'naive'): Promise<{ mine: string[]; theirs: SectionReport; dir: string; lockPath: string }> {
  const dir = scratchDir(`forced-${variant}`);
  const target = join(dir, 'ledger.json');
  const lockPath = `${target}.lock`;
  writeFileSync(lockPath, deadRecord('crashed holder'));
  const occ = newStats();
  let child: Worker | null = null;
  const startChildAndWait = (): void => {
    child = startWorker('race', ['hold', target, dir, variant], `hold ${variant}`);
    // guarded: proceed once the child has inspected the same dead lock and been turned away by this process's guard.
    // naive: proceed once the child has broken the dead lock itself and is inside its section.
    waitUntilSync(() => existsSync(join(dir, variant === 'guarded' ? 'child-turned-away' : 'child-inside')), `the second process (${variant})`);
  };
  const section = (): void => {
    const owned = enterSection(dir, 'parent', occ);
    sleepSync(20);
    leaveSection(dir, 'parent', owned, occ);
  };
  if (variant === 'guarded') {
    let fired = false;
    const fs = hookLockFs(nodeFs, (op, arg, call) => {
      if (!fired && op === 'unlink' && arg === lockPath) { // the guarded removal of the inspected dead instance
        fired = true;
        startChildAndWait();
      }
      return call();
    });
    withFileMutex(target, section, { timeoutMs: 30_000, env: { fs } });
    assert.ok(fired, 'precondition: the takeover removal was reached');
  } else {
    let fired = false;
    withNaiveMutex(target, section, { beforeBreak: () => { if (!fired) { fired = true; startChildAndWait(); } } });
    assert.ok(fired, 'precondition: the takeover removal was reached');
  }
  writeFileSync(join(dir, 'parent-done'), '1');
  assert.ok(child, 'precondition: the second process started');
  await finishedWith(child, 'hold', 'child', 1);
  return { mine: occ.overlaps, theirs: readReport(join(dir, 'child-report.json')), dir, lockPath };
}

test('RECLAIM RACE (forced): two processes break the same dead lock at once; the library lets exactly one in at a time', async () => {
  const { mine, theirs, dir, lockPath } = await forcedReclaimRace('guarded');
  assert.deepEqual([...mine, ...theirs.overlaps], [], 'the two critical sections never overlapped');
  assert.equal(theirs.entered, 1, 'the second process completed its section after this one');
  assert.ok(!existsSync(lockPath), 'and the lock is released');
  assert.deepEqual(guardFiles(dir), [], 'no reclaim guard is left behind');
});

test('RECLAIM RACE (forced) NEGATIVE CONTROL: the naive "delete the path" breaker lets both processes in, and the detector sees it', async () => {
  const { mine, theirs } = await forcedReclaimRace('naive');
  const overlaps = [...mine, ...theirs.overlaps];
  assert.ok(overlaps.length > 0, 'the overlap detector must catch the naive breaker; otherwise the guarded test above proves nothing');
  console.log(`# naive breaker: ${overlaps.join('; ')}`);
});

test('RECLAIM RACE (unforced): six processes race for a freshly planted dead lock, round after round; never two holders, never a throw', async () => {
  const dir = scratchDir('rounds');
  const target = join(dir, 'ledger.json');
  const lockPath = `${target}.lock`;
  const N = 6;
  const ROUNDS = 25;
  const workers = Array.from({ length: N }, (_, i) => startWorker('race', ['rounds', target, dir, String(i), String(ROUNDS)], `rounds ${i}`));
  await waitUntil(() => workers.every((_, i) => existsSync(join(dir, `ready-${i}`))), 'all workers ready', 60_000);
  let planted = 0;
  for (let r = 0; r < ROUNDS; r++) {
    // The planter: leave a lock behind as a crashed holder would. Every worker finished round r-1, so the path is free;
    // a delete-pending name is retried within a bounded budget.
    const end = Date.now() + 5000;
    for (;;) {
      try {
        const fd = openSync(lockPath, 'wx');
        try { writeSync(fd, deadRecord(`planted-${r}`)); } finally { closeSync(fd); }
        planted++;
        break;
      } catch (e) {
        if (fsErrorCode(e) === 'EEXIST') assert.fail(`round ${r}: a lock was left behind after every worker released (${readFileSync(lockPath, 'utf8')})`);
        if (Date.now() > end) throw e;
        await new Promise((res) => setTimeout(res, 2));
      }
    }
    writeFileSync(join(dir, `go-${r}`), '1');
    await waitUntil(() => workers.every((_, i) => existsSync(join(dir, `done-${r}-${i}`))), `round ${r} complete`, 60_000);
  }
  for (const [i, w] of workers.entries()) await finishedWith(w, 'rounds', String(i), ROUNDS);
  const reports = workers.map((_, i) => readReport(join(dir, `rounds-${i}.json`)));
  assert.equal(planted, ROUNDS, 'a dead lock was planted before every round');
  assert.deepEqual(reports.flatMap((x) => x.throws ?? []), [], 'no acquisition or release threw');
  assert.deepEqual(reports.flatMap((x) => x.overlaps), [], 'no two holds overlapped');
  assert.equal(reports.reduce((n, x) => n + x.entered, 0), N * ROUNDS, 'every worker entered once per round');
  assert.ok(!existsSync(lockPath));
  assert.deepEqual(guardFiles(dir), [], 'no instance guard is left behind');
  const guardsTaken = reports.reduce((n, x) => n + (x.counts.guards_taken ?? 0), 0);
  const transient = reports.reduce((n, x) => n + Object.entries(x.counts).filter(([k]) => k.startsWith('E')).reduce((m, [, v]) => m + v, 0), 0);
  // Releases take an instance guard too, so the count is about one per section plus the guards taken to break the planted locks.
  console.log(`# info: ${guardsTaken} instance guards taken (breaks and releases) over ${ROUNDS} planted dead locks and ${N * ROUNDS} sections; ${transient} transient fs errors retried`);
});

test('CONTENTION (Windows delete-pending): two processes take and release the lock in a tight loop; no throw, no overlap', async () => {
  const dir = scratchDir('contend');
  const target = join(dir, 'ledger.json');
  const ITER = 400;
  const workers = [0, 1].map((i) => startWorker('race', ['contend', target, dir, String(i), String(ITER)], `contend ${i}`));
  await waitUntil(() => [0, 1].every((i) => existsSync(join(dir, `ready-${i}`))), 'both contenders ready', 60_000);
  writeFileSync(join(dir, 'go'), '1');
  for (const [i, w] of workers.entries()) await finishedWith(w, 'contend', String(i), ITER);
  const stats = [0, 1].map((i) => readReport(join(dir, `contend-${i}.json`)));
  assert.deepEqual(stats.flatMap((s) => s.throws ?? []), [], 'acquire/release never throws under contention');
  assert.deepEqual(stats.flatMap((s) => s.overlaps), [], 'no hold overlapped another');
  assert.deepEqual(stats.map((s) => s.entered), [ITER, ITER], 'each process completed every section');
  assert.ok(!existsSync(`${target}.lock`), 'the lock is released');
  assert.deepEqual(guardFiles(dir), [], 'no instance guard is left behind');
  console.log(`# info: transient fs errors retried per process: ${JSON.stringify(stats.map((s) => s.counts))}; occupancy-marker retries ${stats.map((s) => s.occupancyTransient).join(', ')}`);
});
