// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-08-21, M-08-22, M-08-26

/**
 * Deterministic in-process scenarios. Each takes the library as a parameter so that the same scenario runs against the
 * real modules (the unit tests) and against mutated copies of them (test/mutation.test.ts), where it must fail.
 *
 * Interleavings are reproduced exactly: another process's step is run inside a hook at the precise point between two
 * of the library's own file operations, pid liveness comes from a table, and time from a virtual clock. Fixture records
 * use a pid that cannot be running (DEAD_PID) or this test's parent process (alive for the whole run).
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname, uptime } from 'node:os';
import { join } from 'node:path';
import type * as LibModule from '../src/index.ts';
import { clockMembers, errnoError, hookAtomicOps, hookLockFs, pidTable, virtualClock } from './helpers/faults.ts';
import { guardFiles, tempFiles } from './helpers/scratch.ts';

export type Lib = typeof LibModule;
export type Scenario = (lib: Lib, dir: string) => void;

export const DEAD_PID = 2147483646;
const FIXTURE_TIME = '2000-01-01T00:00:00.000Z';

function snapshot(lib: Lib, path: string): LibModule.LockSnapshot {
  const got = lib.inspectLockFile(path);
  if (got.kind !== 'present') throw new Error(`no lock at ${path}: ${got.kind}`);
  return got.snap;
}

const guardRecord = (owner: object, id: string): string => JSON.stringify({ guard_id: id, owner, taken_at: FIXTURE_TIME });

export const scenarios = {
  /** Release removes the lock only while it still carries this holder's record. */
  releaseKeepsSuccessorLock(lib, dir) {
    const target = join(dir, 'ledger.json');
    const lockPath = `${target}.lock`;
    lib.withFileMutex(target, () => {
      // Broken as stale while this section ran long, and taken by another process.
      writeFileSync(lockPath, `${process.ppid} ${FIXTURE_TIME} other-holder\n`);
    });
    assert.ok(existsSync(lockPath), "another holder's lock survives this holder's release");
    assert.match(readFileSync(lockPath, 'utf8'), /other-holder/);
  },

  /** A dead lock is removed only while it is still the inspected instance: other bytes, or the same bytes in a new file, survive. */
  deadLockRemovalIsInstanceScoped(lib, dir) {
    const lockA = join(dir, 'a.json.lock');
    writeFileSync(lockA, `${DEAD_PID} ${FIXTURE_TIME} dead\n`);
    const inspected = snapshot(lib, lockA);
    // Between this process's inspection and its guarded re-check, another process broke the lock and took it.
    unlinkSync(lockA);
    writeFileSync(lockA, `${process.ppid} ${FIXTURE_TIME} live\n`);
    assert.equal(lib.removeDeadLock(lockA, inspected), 'changed');
    assert.equal(readFileSync(lockA, 'utf8'), `${process.ppid} ${FIXTURE_TIME} live\n`, 'the new holder keeps its lock');

    const lockB = join(dir, 'b.json.lock');
    writeFileSync(lockB, 'same bytes\n');
    const first = snapshot(lib, lockB);
    unlinkSync(lockB);
    writeFileSync(lockB, 'same bytes\n');
    const second = snapshot(lib, lockB);
    assert.notEqual(second.identity, first.identity, 'precondition: a re-created file is a new instance');
    assert.equal(lib.removeDeadLock(lockB, first), 'changed', 'identity matters, not only content');
    assert.ok(existsSync(lockB));

    assert.equal(lib.removeDeadLock(lockB, second), 'removed', 'the inspected instance itself is removed');
    assert.ok(!existsSync(lockB));
    assert.deepEqual(guardFiles(dir), [], 'no guard is left behind');
  },

  /** EPERM / EACCES / EBUSY on the lock create (Windows delete-pending) is contention: retried, then the lock is taken. */
  transientErrorsRetried(lib, dir) {
    const target = join(dir, 'ledger.json');
    const lockPath = `${target}.lock`;
    const codes = ['EPERM', 'EACCES', 'EBUSY'];
    let creates = 0;
    const fs = hookLockFs(lib.nodeFs, (op, arg, call) => {
      if (op === 'createExclusive' && arg === lockPath) {
        const c = codes[creates++];
        if (c) throw errnoError(c, 'open');
      }
      return call();
    });
    let ran = false;
    lib.withFileMutex(target, () => { ran = true; }, { env: { fs, ...clockMembers(virtualClock()) } });
    assert.ok(ran, 'the section ran');
    assert.equal(creates, 4, 'three transient failures, then the create succeeded');
    assert.ok(!existsSync(lockPath), 'and the lock was released');
  },

  /** Transient failures beyond the budget end in a timeout that names the lock, and the section never runs. */
  transientBeyondBudgetTimesOut(lib, dir) {
    const target = join(dir, 'ledger.json');
    const lockPath = `${target}.lock`;
    const fs = hookLockFs(lib.nodeFs, (op, arg, call) => {
      if (op === 'createExclusive' && arg === lockPath) throw errnoError('EPERM', 'open');
      return call();
    });
    let ran = false;
    assert.throws(
      () => lib.withFileMutex(target, () => { ran = true; }, { timeoutMs: 500, env: { fs, ...clockMembers(virtualClock()) } }),
      (e: Error) => e.message.includes(lockPath) && /within 500 ms/.test(e.message),
    );
    assert.ok(!ran, 'fails closed: the section never ran');
    assert.ok(!existsSync(lockPath));
    assert.deepEqual(guardFiles(dir), []);
  },

  /** A lock held by a live process times out; nothing of the holder's is touched and nothing of this call remains. */
  liveHolderTimesOutClosed(lib, dir) {
    const target = join(dir, 'ledger.json');
    const lockPath = `${target}.lock`;
    const record = `4242 ${FIXTURE_TIME} live-holder\n`;
    writeFileSync(lockPath, record);
    let ran = false;
    assert.throws(
      () => lib.withFileMutex(target, () => { ran = true; }, { timeoutMs: 300, env: { probePid: pidTable({ 4242: 'alive' }), ...clockMembers(virtualClock()) } }),
      /could not acquire/,
    );
    assert.ok(!ran);
    assert.equal(readFileSync(lockPath, 'utf8'), record, "the holder's lock is untouched");
    assert.deepEqual(guardFiles(dir), [], 'no guard of this call remains');
  },

  /**
   * A reclaim interrupted by a crash: a guard left by a dead process is stepped over and, once the dead lock is gone,
   * removed; a guard held by a live process makes the reclaim wait and then fail closed, leaving lock and guard alone.
   */
  interruptedReclaim(lib, dir) {
    const target = join(dir, 'ledger.json');
    const lockPath = `${target}.lock`;
    writeFileSync(lockPath, `${DEAD_PID} ${FIXTURE_TIME} dead-x\n`);
    const deadX = snapshot(lib, lockPath);
    const crashed = lib.reclaimGuardPath(lockPath, deadX, 1);
    writeFileSync(crashed, guardRecord({ hostname: hostname(), pid: DEAD_PID, uptime_s: uptime() }, 'crashed-breaker'));
    let ran = false;
    lib.withFileMutex(target, () => { ran = true; });
    assert.ok(ran, 'a dead lock whose earlier reclaim was interrupted is still reclaimed');
    assert.ok(!existsSync(lockPath), 'released');
    assert.deepEqual(guardFiles(dir), [], 'the stepped-over guard is removed once the dead lock is gone');

    writeFileSync(lockPath, `${DEAD_PID} ${FIXTURE_TIME} dead-y\n`);
    const deadY = snapshot(lib, lockPath);
    const liveGuard = lib.reclaimGuardPath(lockPath, deadY, 1);
    writeFileSync(liveGuard, guardRecord({ hostname: hostname(), pid: process.ppid, uptime_s: uptime() }, 'live-breaker'));
    ran = false;
    assert.throws(() => lib.withFileMutex(target, () => { ran = true; }, { timeoutMs: 300, env: clockMembers(virtualClock()) }), /could not acquire/);
    assert.ok(!ran);
    assert.equal(snapshot(lib, lockPath).identity, deadY.identity, 'the dead lock is left to the process reclaiming it');
    assert.ok(existsSync(liveGuard), "and that process's guard is never removed");
  },

  /** After MAX_GUARDS dead guards the break is refused with an operator instruction; nothing is removed. */
  stuckAfterMaxGuards(lib, dir) {
    const target = join(dir, 'ledger.json');
    const lockPath = `${target}.lock`;
    writeFileSync(lockPath, `${DEAD_PID} ${FIXTURE_TIME} dead-z\n`);
    const deadZ = snapshot(lib, lockPath);
    for (let n = 1; n <= lib.MAX_GUARDS; n++) {
      writeFileSync(lib.reclaimGuardPath(lockPath, deadZ, n), guardRecord({ hostname: hostname(), pid: DEAD_PID, uptime_s: uptime() }, `crashed-${n}`));
    }
    assert.throws(() => lib.withFileMutex(target, () => 0), (e: Error) => /repeated attempts to break it were interrupted/.test(e.message) && e.message.includes('.reclaim-'));
    assert.ok(existsSync(lockPath));
    assert.equal(guardFiles(dir).length, lib.MAX_GUARDS);
  },

  /**
   * Unreadable holder records: one just created (being written) is not broken; one older than the write grace is.
   * A record of a LIVE holder older than staleMs is broken too: that is the documented short-section contract.
   */
  unreadableLockGrace(lib, dir) {
    const target = join(dir, 'ledger.json');
    const lockPath = `${target}.lock`;
    writeFileSync(lockPath, '');
    let ran = false;
    assert.throws(() => lib.withFileMutex(target, () => { ran = true; }, { timeoutMs: 200, env: clockMembers(virtualClock()) }), /could not acquire/);
    assert.ok(!ran && existsSync(lockPath), 'a lock being written is not taken over');

    writeFileSync(lockPath, '{ torn');
    lib.withFileMutex(target, () => { ran = true; }, { env: clockMembers(virtualClock(Date.now() + lib.HOLDER_WRITE_GRACE_MS + 500)) });
    assert.ok(ran, 'an unreadable record older than the write grace is broken');

    writeFileSync(lockPath, `4242 ${FIXTURE_TIME} live-but-stale\n`);
    ran = false;
    lib.withFileMutex(target, () => { ran = true; }, { staleMs: 10_000, env: { probePid: pidTable({ 4242: 'alive' }), ...clockMembers(virtualClock(Date.now() + 11_000)) } });
    assert.ok(ran, 'a live holder that outlasted staleMs is broken (short sections are the contract)');
    assert.ok(!existsSync(lockPath));
  },

  /** Guard-owner liveness: same host and pid gone, or a reboot since, is gone; a foreign host or an unknown pid never is. */
  ownerLiveness(lib) {
    const env = lib.resolveLockEnv({ hostname: () => 'host-a', uptimeSeconds: () => 100, pid: 1, probePid: pidTable({ 4242: 'alive', 4343: 'gone', 4444: 'unknown' }) });
    const gone = (o: Partial<LibModule.HostOwner> | null): boolean => lib.hostOwnerGone(o, env);
    assert.equal(gone({ hostname: 'host-a', pid: 4343, uptime_s: 50 }), true, 'same host, pid gone');
    assert.equal(gone({ hostname: 'host-a', pid: 4242, uptime_s: 50 }), false, 'same host, pid alive');
    assert.equal(gone({ hostname: 'host-a', pid: 4242, uptime_s: 500 }), true, 'host rebooted since the record was written');
    assert.equal(gone({ hostname: 'host-b', pid: 4343, uptime_s: 50 }), false, 'a foreign host is never judged');
    assert.equal(gone({ hostname: 'host-a', pid: 4444, uptime_s: 50 }), false, 'cannot tell (EPERM): may be alive');
    assert.equal(gone({ hostname: 'host-a', pid: 1, uptime_s: 50 }), false, 'this process');
    assert.equal(gone({ hostname: 'host-a', pid: 1.5, uptime_s: 50 }), false, 'not a pid');
    assert.equal(gone({ hostname: 'host-a', pid: -1, uptime_s: 50 }), false, 'not a pid');
    assert.equal(gone(null), false);
  },

  /** A section that returns a promise is refused at run time (and by the type of fn), after the lock is released. */
  thenableRejected(lib, dir) {
    const target = join(dir, 'ledger.json');
    const asyncSection = (() => Promise.resolve(7)) as unknown as () => number;
    assert.throws(() => lib.withFileMutex(target, asyncSection), (e: Error) => e instanceof TypeError && /returned a promise/.test(e.message));
    assert.ok(!existsSync(`${target}.lock`), 'the lock was released');
  },

  /** A relative target would lock a different file per working directory: refused before anything is created. */
  relativeTargetRejected(lib, dir) {
    let ran = false;
    assert.throws(() => lib.withFileMutex('relative/ledger.json', () => { ran = true; }), TypeError);
    assert.ok(!ran);
    assert.deepEqual(guardFiles(dir), []);
  },

  /**
   * NOT RE-ENTRANT: a nested call on a target this process already holds is refused at once. Without the refusal it
   * would see its own pid on a lock older than staleMs (the virtual clock below), break that lock, run, and on release
   * delete it while the outer section was still running.
   */
  reentrantCallRefused(lib, dir) {
    const target = join(dir, 'ledger.json');
    const lockPath = `${target}.lock`;
    let innerRan = false;
    lib.withFileMutex(target, () => {
      const outerRecord = readFileSync(lockPath, 'utf8');
      const later = clockMembers(virtualClock(Date.now() + 11_000));
      const nested = (t: string) => () => lib.withFileMutex(t, () => { innerRan = true; }, { staleMs: 10_000, env: later });
      const refused = (e: Error) => e instanceof TypeError && /not re-entrant/.test(e.message);
      assert.throws(nested(target), refused);
      if (process.platform === 'win32') assert.throws(nested(target.toUpperCase()), refused, 'Windows names are case-insensitive');
      assert.equal(readFileSync(lockPath, 'utf8'), outerRecord, 'the outer lock is still in place, unchanged');
    });
    assert.ok(!innerRan, 'the nested section never ran');
    assert.ok(!existsSync(lockPath), 'the outer release removed its own lock');
    assert.equal(lib.withFileMutex(target, () => 'free again', { timeoutMs: 1000 }), 'free again', 'the held mark is cleared on release');
  },

  /** FAULT BETWEEN WRITE AND RENAME: the write fails, the old file is byte-identical, and no temp file remains. */
  faultBetweenWriteAndRename(lib, dir) {
    const target = join(dir, 'state.json');
    const old = `${JSON.stringify({ v: 'old' }, null, 2)}\n`;
    writeFileSync(target, old);
    let staged = false;
    const file = lib.createAtomicFile(hookAtomicOps(lib.nodeAtomicFsOps, (op, _arg, call) => {
      if (op === 'writeFile') staged = true;
      if (op === 'rename') throw errnoError('EIO', 'rename');
      return call();
    }));
    assert.throws(() => file.atomicWriteJson(target, { v: 'new' }), { code: 'EIO' });
    assert.ok(staged, 'precondition: the new content was written before the fault');
    assert.equal(readFileSync(target, 'utf8'), old, 'the previous file is intact');
    assert.deepEqual(tempFiles(dir), [], 'no temp file remains');
  },

  /** A failure while staging (disk full half-way) leaves the old file intact and removes the partial temp file. */
  faultDuringTempWrite(lib, dir) {
    const target = join(dir, 'state.json');
    writeFileSync(target, 'old\n');
    const file = lib.createAtomicFile({
      writeFile: (path, data) => {
        const s = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
        writeFileSync(path, s.slice(0, Math.floor(s.length / 2)));
        throw errnoError('ENOSPC', 'write');
      },
    });
    assert.throws(() => file.atomicWriteText(target, 'new content that does not fit\n'), { code: 'ENOSPC' });
    assert.equal(readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(tempFiles(dir), [], 'the partial temp file was removed');
  },

  /** A rename blocked by another handle is retried with a pause between attempts, then succeeds. */
  transientRenameRetriedWithBackoff(lib, dir) {
    const target = join(dir, 'state.json');
    const clock = virtualClock();
    let attempts = 0;
    const file = lib.createAtomicFile({
      ...clockMembers(clock),
      rename: (from, to) => {
        attempts++;
        if (attempts <= 5) throw errnoError('EPERM', 'rename');
        renameSync(from, to);
      },
    });
    file.atomicWriteJson(target, { v: 1 });
    assert.equal(attempts, 6);
    assert.equal(clock.sleeps.length, 5, 'one pause between consecutive attempts (no busy spin)');
    assert.ok(clock.sleeps.every((ms) => ms > 0));
    assert.deepEqual(file.readJsonFile(target), { v: 1 });
    assert.deepEqual(tempFiles(dir), []);
  },

  /** A rename that stays blocked fails after the retry budget; the old file is intact and the temp file removed. */
  retryBudgetExhausted(lib, dir) {
    const target = join(dir, 'state.json');
    writeFileSync(target, 'old\n');
    const clock = virtualClock();
    let attempts = 0;
    const file = lib.createAtomicFile({ ...clockMembers(clock), rename: () => { attempts++; throw errnoError('EBUSY', 'rename'); } });
    assert.throws(() => file.atomicWriteText(target, 'new\n'), { code: 'EBUSY' });
    assert.ok(attempts > 1 && attempts < 200, `bounded attempts (${attempts})`);
    assert.ok(clock.sleeps.reduce((a, b) => a + b, 0) >= lib.PUBLISH_RETRY_BUDGET_MS, 'the whole budget was spent waiting, not spinning');
    assert.equal(readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(tempFiles(dir), []);
  },

  /** readJsonFileIfExists: a file that vanishes before the read is "absent", not an error; other errors propagate. */
  readIfExistsRace(lib, dir) {
    const target = join(dir, 'state.json');
    writeFileSync(target, '{"v":1}\n');
    const vanishing = lib.createAtomicFile({ readText: () => { throw errnoError('ENOENT', 'open'); } });
    assert.equal(vanishing.readJsonFileIfExists(target), null);
    assert.equal(lib.readJsonFileIfExists(join(dir, 'missing.json')), null);
    assert.deepEqual(lib.readJsonFileIfExists(target), { v: 1 });
    const denied = lib.createAtomicFile({ readText: () => { throw errnoError('EACCES', 'open'); } });
    assert.throws(() => denied.readJsonFileIfExists(target), { code: 'EACCES' });
  },

  /** A value with no JSON representation is refused before anything touches the disk. */
  nonJsonValueRefused(lib, dir) {
    const target = join(dir, 'state.json');
    writeFileSync(target, 'old\n');
    assert.throws(() => lib.atomicWriteJson(target, undefined), TypeError);
    assert.throws(() => lib.atomicWriteJson(target, () => 1), TypeError);
    assert.equal(readFileSync(target, 'utf8'), 'old\n');
    assert.deepEqual(tempFiles(dir), []);
  },

  /** Two writers of one target interleaved between stage and rename: each uses its own temp file, both publish. */
  interleavedWritersUseDistinctTemps(lib, dir) {
    const target = join(dir, 'state.json');
    let interleaved = false;
    const clock = virtualClock();
    const file: LibModule.AtomicFile = lib.createAtomicFile({
      ...clockMembers(clock),
      rename: (from, to) => {
        if (!interleaved) {
          interleaved = true;
          file.atomicWriteJson(target, { writer: 'B' }); // writer B runs to completion between A's stage and A's rename
        }
        renameSync(from, to);
      },
    });
    file.atomicWriteJson(target, { writer: 'A' });
    assert.ok(interleaved);
    assert.deepEqual(file.readJsonFile(target), { writer: 'A' }, 'the last rename wins with a complete document');
    assert.deepEqual(tempFiles(dir), []);
  },
} satisfies Record<string, Scenario>;

export type ScenarioName = keyof typeof scenarios;
