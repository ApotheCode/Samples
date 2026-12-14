// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-08-04, M-08-05, M-08-06, M-08-07, M-08-08, M-08-25

/**
 * A cross-process mutex for SHORT read-modify-write critical sections on one file (an append-only ledger or log).
 *
 * WHY. Atomic replace (temp -> rename, atomic-file.ts) guarantees a reader never sees a half-written file; it does
 * nothing about two WRITERS. Two processes that both read a ledger, add a record and write it back publish two complete
 * files, and the second silently erases the first one's record. test/stress.test.ts gates on zero lost records with
 * this mutex. The section is serialised with an exclusive lock file created with `wx` (O_EXCL; never a rename, which
 * overwrites on Windows).
 *
 * A holder that died inside the section (a kill between create and unlink) cannot block everyone forever: a lock whose
 * recorded pid is no longer running, or that is older than `staleMs`, is broken. The sections this guards take
 * microseconds to milliseconds, so either condition means the holder is gone. THE CONTRACT IS THEREFORE SHORT
 * SECTIONS: a live holder whose section outlasts `staleMs` can have its lock broken. If the lock still cannot be taken
 * within `timeoutMs` the call THROWS: the caller fails closed rather than proceeding unserialised.
 *
 * BREAKING IS ATOMIC, AND A RELEASE REMOVES ONLY ITS OWN LOCK. "The holder is gone, unlink the path" would delete
 * whatever was at the path by then: two processes breaking the same dead lock could both enter, the second having
 * deleted the first's live lock; and a holder whose lock had been broken as stale would delete its successor's lock on
 * release. A dead lock is removed through stale-lock.ts (under a guard scoped to that lock instance, only while it is
 * still that instance), each lock carries a random token, and a release removes the lock only while it still holds
 * this holder's record. On Windows a lock being deleted answers EPERM / EACCES / EBUSY; that is contention and is
 * retried.
 *
 * SYNCHRONOUS ONLY. The section runs to completion before the lock is released. A section that returns a promise
 * would be released before the promise settles, so it is rejected by the type of `fn` and, at run time, with a
 * TypeError after the lock has been released.
 *
 * NOT RE-ENTRANT. A holder cannot recognise its own lock from the file alone: a nested call on the same target from
 * the same process would see its own pid, wait until the lock was older than `staleMs`, break it, run, and on release
 * delete the lock while the outer section was still running unprotected. This process therefore remembers the lock
 * paths it holds, and a nested call on a held target throws a TypeError at once, before touching the lock file.
 * Nested calls on different targets are fine (take them in a consistent order across processes to avoid deadlock).
 *
 * SCOPE. Liveness is judged from the local pid and the lock's age; the holder record carries no host name. A lock on a
 * volume shared by several hosts is out of scope.
 */
import { dirname, isAbsolute, resolve } from 'node:path';
import { resolveLockEnv, type LockEnv } from './lock-env.ts';
import { fsErrorCode, inspectLockFile, isTransientFsError, removeDeadLock, type LockSnapshot } from './stale-lock.ts';

export interface FileMutexOptions {
  /** Give up (throw) after this long. Default 15 s. */
  timeoutMs?: number;
  /** A lock older than this is abandoned and broken. Default 10 s. */
  staleMs?: number;
  /** Replace members of the operating-system seam (tests). */
  env?: Partial<LockEnv>;
}

/** A holder record that cannot be parsed yet is given this long to be written before it is treated as abandoned. */
export const HOLDER_WRITE_GRACE_MS = 1000;

/**
 * The lock paths this process holds right now, normalised (resolved, and case-folded on Windows, whose file names are
 * case-insensitive), so that a nested call on a held target is refused instead of breaking this process's own lock.
 */
const heldInThisProcess = new Set<string>();
const heldKey = (lockPath: string): string => (process.platform === 'win32' ? resolve(lockPath).toLowerCase() : resolve(lockPath));

/** The result type of a synchronous section: a promise-like result is a compile-time error. */
export type SyncResult<T> = T extends PromiseLike<unknown> ? never : T;

function isThenable(value: unknown): boolean {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && typeof (value as { then?: unknown }).then === 'function';
}

/** The inspected lock instance when its holder is gone; null when it may be held, has vanished or is unreadable right now. */
function goneHolder(lockPath: string, staleMs: number, env: LockEnv): LockSnapshot | null {
  const got = inspectLockFile(lockPath, env);
  if (got.kind !== 'present') return null;
  const { snap } = got;
  if (snap.ageMs > staleMs) return snap;
  const pid = Number.parseInt(snap.raw.split(/\s/)[0] ?? '', 10);
  if (!Number.isSafeInteger(pid) || pid <= 0) return snap.ageMs > HOLDER_WRITE_GRACE_MS ? snap : null; // unreadable/half-written holder record: wait a moment first
  if (pid === env.pid) return null;
  return env.probePid(pid) === 'gone' ? snap : null;
}

/** Run `fn` while holding an exclusive lock on `target` (a sibling `<target>.lock` file). `target` must be absolute. */
export function withFileMutex<T>(target: string, fn: () => SyncResult<T>, opts: FileMutexOptions = {}): SyncResult<T> {
  if (!isAbsolute(target)) throw new TypeError(`[lock] target must be an absolute path (a relative one depends on the working directory): ${target}`);
  const env = resolveLockEnv(opts.env);
  const lockPath = `${target}.lock`;
  const key = heldKey(lockPath);
  if (heldInThisProcess.has(key)) throw new TypeError(`[lock] withFileMutex is not re-entrant: this process already holds ${lockPath}; a nested call on the same target would break its own lock`);
  const timeoutMs = opts.timeoutMs ?? 15000;
  const staleMs = opts.staleMs ?? 10000;
  const deadline = env.now() + timeoutMs;
  env.fs.mkdirp(dirname(lockPath));
  const record = `${env.pid} ${new Date(env.now()).toISOString()} ${env.randomId()}\n`;
  let fd: number | null = null;
  for (let attempt = 0; ; attempt++) {
    try {
      fd = env.fs.createExclusive(lockPath);
      break;
    } catch (e) {
      const code = fsErrorCode(e);
      if (code !== 'EEXIST' && !isTransientFsError(e)) throw e;
      if (code === 'EEXIST') {
        const dead = goneHolder(lockPath, staleMs, env);
        if (dead) {
          const removed = removeDeadLock(lockPath, dead, env);
          if (removed === 'removed') continue;
          if (removed === 'stuck') throw new Error(`[lock] ${lockPath} was left by a holder that is gone, but repeated attempts to break it were interrupted; refusing to update ${target} unserialised. Remove ${lockPath} and the ${lockPath}.reclaim-* files beside it after checking that no process is using it.`);
        }
      }
      if (env.now() >= deadline) throw new Error(`[lock] could not acquire ${lockPath} within ${timeoutMs} ms; refusing to update ${target} unserialised`);
      env.sleepSync(Math.min(50, 2 + attempt));
    }
  }
  let written = ''; // what this holder's lock file contains: empty until the record is written
  let result: SyncResult<T>;
  heldInThisProcess.add(key);
  try {
    try { env.fs.writeAll(fd, record); written = record; } finally { env.fs.close(fd); }
    result = fn();
  } finally {
    try { releaseOwn(lockPath, written, env); } finally { heldInThisProcess.delete(key); }
  }
  if (isThenable(result)) {
    throw new TypeError(`[lock] the critical section for ${target} returned a promise; withFileMutex is synchronous, so the lock was released before the promise settled`);
  }
  return result;
}

/** Remove the lock only while it still carries this holder's record (it may have been broken as stale and re-taken). */
function releaseOwn(lockPath: string, record: string, env: LockEnv): void {
  for (let tries = 0; tries < 50; tries++) {
    if (tries > 0) env.sleepSync(Math.min(20, tries));
    let raw: string;
    try {
      raw = env.fs.readText(lockPath);
    } catch (e) {
      if (isTransientFsError(e)) continue;
      return; // already gone
    }
    if (raw !== record) return;
    try { env.fs.unlink(lockPath); return; } catch (e) { if (!isTransientFsError(e)) return; }
  }
}
