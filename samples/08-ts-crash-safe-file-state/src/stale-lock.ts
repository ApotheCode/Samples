// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-08-01, M-08-02, M-08-03, M-08-27, M-08-32

/**
 * BREAKING A DEAD LOCK FILE WITHOUT A RACE. Used by the file mutex (file-mutex.ts), both to break a lock whose holder
 * is gone and to release a holder's own lock.
 *
 * A lock file created with an exclusive create (`wx`) is safe to TAKE. Breaking one whose holder died is not, done the
 * obvious way: "read it, decide the holder is gone, delete the path" deletes whatever is at the path by the time of the
 * delete. Two processes that inspected the same dead lock could both delete-and-create (the second deleting the
 * first's new, live lock) and both then held it. That race was measured with real processes; test/race.test.ts
 * reproduces it deterministically with a naive breaker as its negative control.
 *
 * `removeDeadLock(lockPath, snapshot)` removes the lock only while it is still the exact instance that was inspected:
 * 1. a guard file SCOPED TO THAT INSTANCE, `<lock>.reclaim-<hash of its bytes and file identity>.<n>`, is created
 *    with `wx`, so at most one live process breaks a given dead instance at a time;
 * 2. holding the guard, the lock is inspected again and removed only if it is still that instance: the same bytes and
 *    the same file identity (file id, modification time, size);
 * 3. the guard is removed (only if it is still this process's guard).
 * While the instance is on disk nobody else can replace it: `wx` fails, and a holder that is still alive (one whose
 * section outlasted `staleMs`) releases its lock only through this same protocol, `removeLockInstance(..., 'release')`,
 * under the same instance-scoped guard. So the check and the removal under the guard see the same file, and a release
 * and a break of one instance never run at the same time, except in the paused-guard window described under LIMIT. A
 * removed instance never comes back, so a later breaker or releaser of the same instance finds a different file (or
 * none) and removes nothing.
 *
 * GUARDS LEFT BY A CRASH. A process killed inside step 2 leaves guard `.n` behind. Two rules apply to it:
 * - While the instance it guards is still on disk, nobody deletes it. The next breaker steps over it to guard `.n+1`,
 *   and only when guard `.n`'s owner is provably gone (same host, and its pid is not running or the host has rebooted
 *   since) or `.n` is unreadable and has not changed for GUARD_WRITE_GRACE_MS. A guard whose owner may be alive means
 *   another process is breaking (or, as its holder, releasing) the lock right now: `busy`, and the caller retries.
 *   After MAX_GUARDS dead guards the break is refused (`stuck`), and every later breaker of that instance walks the
 *   same guards and is refused too, until an operator removes the files by hand.
 * - Once the instance is gone for good (this breaker removed it, or found it removed or replaced), the dead guards this
 *   breaker stepped over guard nothing any more, and it removes them. Recovery never depends on deleting a guard that
 *   might still be in use.
 * A process killed after removing the instance but before removing its own guard leaves that guard behind for good:
 * no later instance has the same name, so it blocks nothing, and nothing removes it.
 *
 * GUARDS THIS PROCESS COULD NOT REMOVE. Removing a guard is retried on EPERM / EACCES / EBUSY (GUARD_UNLINK_TRIES).
 * A guard that still cannot be removed (an antivirus scanner or indexer holding it) stays on disk, owned by this live
 * process. Its owner is alive, so to every other process it looks like a break in progress (`busy`). If the instance
 * it guards is still on disk (a transient error on the lock made the removal `busy`, then another on the guard), other
 * processes cannot remove that instance while this process runs; every release takes a guard, so any release can meet
 * this. This copy of the module therefore remembers the guards it created and could not remove. When it meets one
 * again it removes it (nobody is using it: this code is synchronous and the call that took it has returned), or steps
 * over it if it still cannot. Once the instance is gone it removes them, as it does the guards it stepped over.
 * What remains: if the caller gives up with such a guard beside the instance, other processes cannot remove that
 * instance until this process calls again on the same target once the lock is older than the stale limit (it then
 * removes its own guards), or exits. After the exit the guards count as dead: fewer than MAX_GUARDS are stepped over,
 * MAX_GUARDS end in `stuck`. A guard left beside an instance that is already gone blocks nothing, but stays on disk if
 * it still cannot be removed.
 *
 * LIMIT. Stepping over an unreadable guard after GUARD_WRITE_GRACE_MS assumes its owner was killed. If the owner was
 * only paused that long between creating the guard and writing it, two removers of one instance can be inside at
 * once; if one of them then also pauses between its re-check and its unlink while the other removes the instance and
 * a new lock is created, the late unlink deletes that new lock. This needs two long pauses at two exact points and has
 * not been observed; it is documented, not prevented.
 *
 * On Windows a file being deleted is briefly "delete pending": creating, reading or deleting it fails with EPERM (or
 * EACCES / EBUSY). That is contention, never an error: `busy` / `transient`, and the caller retries.
 */
import { createHash } from 'node:crypto';
import { isValidPid, nodeLockEnv, type LockEnv } from './lock-env.ts';

/** Error codes Windows returns for a file that is being deleted (or is briefly held by another handle). */
const TRANSIENT_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

export function fsErrorCode(e: unknown): string {
  return String((e as NodeJS.ErrnoException | null)?.code ?? '');
}

export function isTransientFsError(e: unknown): boolean {
  return TRANSIENT_FS_CODES.has(fsErrorCode(e));
}

/** How many dead guards for one lock instance are stepped over before the break is refused. */
export const MAX_GUARDS = 4;
/** An unreadable guard older than this was left by a process killed between its create and its write. */
export const GUARD_WRITE_GRACE_MS = 10_000;

export interface HostOwner {
  hostname: string;
  pid: number;
  uptime_s: number;
}

export function currentOwner(env: LockEnv = nodeLockEnv): HostOwner {
  return { hostname: env.hostname(), pid: env.pid, uptime_s: env.uptimeSeconds() };
}

/** true = provably not running (same host, and the pid is gone or the host has rebooted since); false = may be running. */
export function hostOwnerGone(owner: Partial<HostOwner> | null | undefined, env: LockEnv = nodeLockEnv): boolean {
  if (!owner || !isValidPid(owner.pid) || owner.hostname !== env.hostname()) return false;
  if (typeof owner.uptime_s === 'number' && env.uptimeSeconds() < owner.uptime_s) return true;
  if (owner.pid === env.pid) return false;
  return env.probePid(owner.pid) === 'gone';
}

/** One observed instance of a lock file. */
export interface LockSnapshot {
  raw: string;
  /** Milliseconds since the instance was last written. */
  ageMs: number;
  /** File id, modification time and size: distinguishes two instances with the same bytes (e.g. both empty). */
  identity: string;
}

export type LockInspection =
  | { kind: 'absent' }
  | { kind: 'transient'; code: string }
  | { kind: 'error'; code: string }
  | { kind: 'present'; snap: LockSnapshot };

/** Read a lock file as one consistent instance (stat, read, stat: a file that changed while it was read is `transient`). */
export function inspectLockFile(path: string, env: LockEnv = nodeLockEnv): LockInspection {
  try {
    const before = env.fs.stat(path);
    const raw = env.fs.readText(path);
    const after = env.fs.stat(path);
    if (before.ino !== after.ino || before.mtimeNs !== after.mtimeNs || before.size !== after.size) return { kind: 'transient', code: 'changed while read' };
    const ageMs = env.now() - Number(after.mtimeNs / 1_000_000n);
    return { kind: 'present', snap: { raw, ageMs, identity: `${after.ino}:${after.mtimeNs}:${after.size}` } };
  } catch (e) {
    if (fsErrorCode(e) === 'ENOENT') return { kind: 'absent' };
    if (isTransientFsError(e)) return { kind: 'transient', code: fsErrorCode(e) };
    return { kind: 'error', code: fsErrorCode(e) || String(e) };
  }
}

/** The guard file serialising the break of one lock instance. */
export function reclaimGuardPath(lockPath: string, snap: Pick<LockSnapshot, 'raw' | 'identity'>, n: number): string {
  return `${lockPath}.reclaim-${createHash('sha256').update(`${snap.identity}\n${snap.raw}`).digest('hex').slice(0, 16)}.${n}`;
}

/** removed: this process removed the inspected instance. changed: it is no longer on disk (removed or replaced by
 *  someone else). busy: another process is creating, deleting or breaking it right now, or this process has just
 *  removed a guard of its own that it left behind earlier; retry. stuck: MAX_GUARDS dead guards; refuse and let an
 *  operator remove the files. */
export type RemoveDeadLockResult = 'removed' | 'changed' | 'busy' | 'stuck';

function guardIsDead(guard: string, env: LockEnv): boolean | 'absent' {
  const g = inspectLockFile(guard, env);
  if (g.kind === 'absent') return 'absent';
  if (g.kind !== 'present') return false;
  let owner: Partial<HostOwner> | null = null;
  try { owner = (JSON.parse(g.snap.raw) as { owner?: Partial<HostOwner> }).owner ?? null; } catch { owner = null; }
  if (!owner || !isValidPid(owner.pid)) return g.snap.ageMs > GUARD_WRITE_GRACE_MS;
  return hostOwnerGone(owner, env);
}

/** Attempts to remove this process's own guard before it is recorded as left behind (about 10 ms of pauses). */
const GUARD_UNLINK_TRIES = 5;

/**
 * Guards this copy of the module created, wrote and then could not remove (a transient error outlasted the retries),
 * by pid and path, with their exact content. Nobody uses them: this code is synchronous, and the call that took each
 * one has returned. Another process cannot know that (their owner is alive), so they are recognised here only. (The
 * pid is part of the key only so that tests can simulate several processes in one; in production it is constant.)
 */
const leftByThisProcess = new Map<string, string>();
const leftKey = (env: LockEnv, guard: string): string => `${env.pid}:${guard}`;

/** Remove `path` if it still holds `expected`, retrying transient errors. false: it may still be on disk. */
function removeOwnGuard(path: string, expected: string, env: LockEnv): boolean {
  for (let t = 0; t < GUARD_UNLINK_TRIES; t++) {
    if (t > 0) env.sleepSync(t);
    try {
      if (env.fs.readText(path) !== expected) return true; // not this guard any more
      env.fs.unlink(path);
      return true;
    } catch (e) {
      if (fsErrorCode(e) === 'ENOENT') return true;
      if (!isTransientFsError(e)) return false;
    }
  }
  return false;
}

function removeUnderGuard(lockPath: string, inspected: LockSnapshot, env: LockEnv): RemoveDeadLockResult {
  const now = inspectLockFile(lockPath, env);
  if (now.kind === 'absent') return 'changed';
  if (now.kind === 'transient') return 'busy';
  if (now.kind === 'error') throw new Error(`[lock] cannot read ${lockPath} (${now.code})`);
  if (now.snap.raw !== inspected.raw || now.snap.identity !== inspected.identity) return 'changed';
  try {
    env.fs.unlink(lockPath);
  } catch (e) {
    if (fsErrorCode(e) === 'ENOENT') return 'changed';
    if (isTransientFsError(e)) return 'busy';
    throw e;
  }
  return 'removed';
}

/**
 * Remove the lock at `lockPath` only if it is still the instance `inspected` (the one the caller judged dead),
 * serialised by an instance-scoped guard. Never removes a lock another process created in the meantime.
 */
export function removeDeadLock(lockPath: string, inspected: LockSnapshot, env: LockEnv = nodeLockEnv): RemoveDeadLockResult {
  return removeLockInstance(lockPath, inspected, env, 'break');
}

/** Why an instance guard is taken: to break a lock whose holder is gone, or to release this process's own lock. */
export type LockRemovalPurpose = 'break' | 'release';

/**
 * The protocol behind removeDeadLock, shared with the file mutex's release: remove the lock at `lockPath` only while
 * it is still the instance `inspected`, holding that instance's guard. `purpose` is recorded in the guard file only.
 */
export function removeLockInstance(lockPath: string, inspected: LockSnapshot, env: LockEnv = nodeLockEnv, purpose: LockRemovalPurpose = 'break'): RemoveDeadLockResult {
  const doing = purpose === 'break' ? { breaking: 'a lock whose holder is gone' } : { releasing: 'the lock this process holds' };
  for (let n = 1; n <= MAX_GUARDS; n++) {
    const guard = reclaimGuardPath(lockPath, inspected, n);
    const record = `${JSON.stringify({ guard_id: env.randomId(), ...doing, owner: currentOwner(env), taken_at: new Date(env.now()).toISOString() })}\n`;
    let fd: number;
    try {
      fd = env.fs.createExclusive(guard);
    } catch (e) {
      if (isTransientFsError(e)) return 'busy';
      if (fsErrorCode(e) !== 'EEXIST') throw e;
      const mine = leftByThisProcess.get(leftKey(env, guard));
      if (mine !== undefined) {
        // This process's own guard, left by an earlier call whose removal failed: not in use. Remove it and retry;
        // if it still cannot be removed, step over it.
        if (!removeOwnGuard(guard, mine, env)) continue;
        leftByThisProcess.delete(leftKey(env, guard));
        return 'busy';
      }
      if (guardIsDead(guard, env) === true) continue; // left by a process killed while breaking this instance: step over it, never delete it
      return 'busy'; // another process is breaking this instance now (or just finished): the caller re-reads and retries
    }
    let result: RemoveDeadLockResult = 'busy';
    try {
      try { env.fs.writeAll(fd, record); } finally { env.fs.close(fd); }
      result = removeUnderGuard(lockPath, inspected, env);
      return result;
    } finally {
      if (!removeOwnGuard(guard, record, env)) leftByThisProcess.set(leftKey(env, guard), record);
      if (result !== 'busy') {
        // The instance is gone for good, so the guards stepped over for it guard nothing: removing them changes nothing.
        for (let k = 1; k < n; k++) { try { env.fs.unlink(reclaimGuardPath(lockPath, inspected, k)); } catch { /* gone */ } }
        // Nor do the guards of this instance that this process left behind. Their names never recur (no later instance
        // has the same hash), so they are forgotten even if one still cannot be removed: it then blocks nothing.
        for (let k = 1; k <= MAX_GUARDS; k++) {
          const left = reclaimGuardPath(lockPath, inspected, k);
          const content = leftByThisProcess.get(leftKey(env, left));
          if (content === undefined) continue;
          removeOwnGuard(left, content, env);
          leftByThisProcess.delete(leftKey(env, left));
        }
      }
    }
  }
  return 'stuck';
}
