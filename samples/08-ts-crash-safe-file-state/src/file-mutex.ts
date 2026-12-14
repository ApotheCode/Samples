// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-08-04, M-08-05, M-08-06, M-08-07, M-08-08, M-08-25, M-08-28, M-08-29, M-08-33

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
 * microseconds to milliseconds, so either condition normally means the holder is gone. If the lock still cannot be
 * taken within `timeoutMs` the call THROWS: the caller fails closed rather than proceeding unserialised.
 *
 * MUTUAL EXCLUSION IS CONDITIONAL. Two sections never overlap as long as no LIVE holder loses its lock. A live holder
 * loses it (another process breaks it and enters while the first section is still running) when:
 * - its section outlasts `staleMs`, measured by the breaker's clock from the lock file's modification time (the record
 *   write). THE CONTRACT IS THEREFORE SHORT SECTIONS;
 * - it is paused between creating the lock and writing its record for more than HOLDER_WRITE_GRACE_MS: an empty or
 *   unparseable record that old is treated as abandoned;
 * - the breaker's wall clock jumps forward, or runs ahead of the clock that stamped the file's modification time, far
 *   enough to make the lock look older than `staleMs`;
 * - its pid looks gone to the breaker: a holder on another host or in another pid namespace (out of scope, see SCOPE);
 *   or, in theory, a record read while it was being written, whose partial pid names a process that is gone;
 * - it nests a call on the same target through a second copy of this module, or through another name for the same
 *   file, which the re-entrancy check below does not recognise, and that call waits past `staleMs` and breaks it;
 * - something else deletes the lock file, for example an operator acting on the 'stuck' message while a holder runs.
 * The two sections then overlap, and nothing here detects it.
 *
 * BREAKING AND RELEASING ARE INSTANCE-SCOPED. "The holder is gone, unlink the path" would delete whatever was at the
 * path by then: two processes breaking the same dead lock could both enter, the second having deleted the first's live
 * lock. "The record is mine, unlink the path" has the same flaw: a holder whose lock was broken as stale between its
 * ownership read and its unlink would delete its successor's lock, and a third process could then enter beside the
 * successor. So a dead lock is removed through stale-lock.ts, under a guard scoped to that lock instance and only while
 * it is still that instance; each lock record carries a random token; and a release goes through the same guarded
 * protocol: it removes the lock only while it is still the instance carrying this holder's record, and never while
 * another process holds that instance's guard. A release therefore never removes another holder's lock file, apart
 * from two theoretical cases: the paused-guard window described in stale-lock.ts, and a holder whose record write
 * failed (its section never runs), which can recognise its lock only as an empty file and so could remove a
 * successor's lock that is still empty. It does not undo an overlap that has already happened: if this holder's lock
 * was broken, its successor's section may have run beside this one. On Windows a lock being deleted answers EPERM /
 * EACCES / EBUSY; that is contention and is retried.
 *
 * A RELEASE THAT CANNOT FINISH within its bounded retries leaves the lock behind. What happens next depends on why:
 * - another process held the instance's guard throughout: that process is breaking the lock and normally removes it;
 * - transient errors on the lock throughout, or an unexpected file-system error: the stale rules apply, and another
 *   process breaks the lock once this process has exited or the lock is older than `staleMs`;
 * - a guard of this process's own that could not be removed (stale-lock.ts, GUARDS THIS PROCESS COULD NOT REMOVE):
 *   other processes cannot break the lock while this process runs, and time out. This process's own next call on the
 *   target removes its guards and the lock once the lock is older than `staleMs`. After this process exits, fewer than
 *   MAX_GUARDS such guards are stepped over and the lock is broken; MAX_GUARDS of them end as in the next case;
 * - MAX_GUARDS dead guards for the instance (`stuck`): every later taker walks the same guards and is refused with
 *   the operator message as well, until an operator removes the lock and its guard files.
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
import { fsErrorCode, inspectLockFile, isTransientFsError, removeDeadLock, removeLockInstance, type LockSnapshot, type RemoveDeadLockResult } from './stale-lock.ts';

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

/** Attempts a release makes before it leaves its lock to the stale rules (about 0.8 s of pauses in all). */
const RELEASE_TRIES = 50;

/**
 * Remove this holder's lock: only while the lock at the path is still the instance that carries this holder's record,
 * and only under that instance's guard (stale-lock.ts), the guard a process breaking the instance takes as well. The
 * lock may have been broken as stale and re-taken at any point, including between the read below and the removal.
 * Best effort: it never throws, because it runs in a finally block.
 */
function releaseOwn(lockPath: string, record: string, env: LockEnv): void {
  for (let tries = 0; tries < RELEASE_TRIES; tries++) {
    if (tries > 0) env.sleepSync(Math.min(20, tries));
    const got = inspectLockFile(lockPath, env);
    if (got.kind === 'transient') continue;
    if (got.kind !== 'present') return; // already gone, or unreadable: left to the stale rules
    if (got.snap.raw !== record) return; // broken and re-taken: not this holder's lock any more
    let removed: RemoveDeadLockResult;
    try {
      removed = removeLockInstance(lockPath, got.snap, env, 'release');
    } catch {
      return; // an unexpected file-system error: left to the stale rules
    }
    if (removed === 'removed' || removed === 'stuck') return;
    // changed: removed or replaced meanwhile, so read it again; busy: a breaker holds this instance's guard, so wait
  }
}
