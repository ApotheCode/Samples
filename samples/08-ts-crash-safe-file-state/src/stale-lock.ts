// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-08-01, M-08-02, M-08-03

/**
 * BREAKING A DEAD LOCK FILE WITHOUT A RACE. Used by the file mutex (file-mutex.ts).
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
 * While a dead instance is on disk nobody else can replace it (`wx` fails and its holder cannot release), so the check
 * and the removal under the guard see the same file. A removed instance never comes back, so a later breaker of the
 * same instance finds a different file (or none) and removes nothing.
 *
 * GUARDS LEFT BY A CRASH. A process killed inside step 2 leaves guard `.n` behind. Two rules apply to it:
 * - While the instance it guards is still on disk, nobody deletes it. The next breaker steps over it to guard `.n+1`,
 *   and only when guard `.n`'s owner is provably gone (same host, and its pid is not running or the host has rebooted
 *   since) or `.n` is unreadable and has not changed for GUARD_WRITE_GRACE_MS. A guard whose owner may be alive means
 *   another process is breaking the lock right now: `busy`, and the caller retries. After MAX_GUARDS dead guards the
 *   break is refused (`stuck`) and an operator removes the files by hand.
 * - Once the instance is gone for good (this breaker removed it, or found it removed or replaced), the dead guards this
 *   breaker stepped over guard nothing any more, and it removes them. Recovery never depends on deleting a guard that
 *   might still be in use.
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
 *  someone else). busy: another process is creating, deleting or breaking it right now; retry. stuck: MAX_GUARDS dead
 *  guards; refuse and let an operator remove the files. */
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

function unlinkIfContent(path: string, expected: string, env: LockEnv): void {
  try { if (env.fs.readText(path) === expected) env.fs.unlink(path); } catch { /* already gone, or being deleted */ }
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
  for (let n = 1; n <= MAX_GUARDS; n++) {
    const guard = reclaimGuardPath(lockPath, inspected, n);
    const record = `${JSON.stringify({ guard_id: env.randomId(), breaking: 'a lock whose holder is gone', owner: currentOwner(env), taken_at: new Date(env.now()).toISOString() })}\n`;
    let fd: number;
    try {
      fd = env.fs.createExclusive(guard);
    } catch (e) {
      if (isTransientFsError(e)) return 'busy';
      if (fsErrorCode(e) !== 'EEXIST') throw e;
      if (guardIsDead(guard, env) === true) continue; // left by a process killed while breaking this instance: step over it, never delete it
      return 'busy'; // another process is breaking this instance now (or just finished): the caller re-reads and retries
    }
    let result: RemoveDeadLockResult = 'busy';
    try {
      try { env.fs.writeAll(fd, record); } finally { env.fs.close(fd); }
      result = removeUnderGuard(lockPath, inspected, env);
      return result;
    } finally {
      unlinkIfContent(guard, record, env);
      if (result !== 'busy') {
        // The instance is gone for good, so the guards stepped over for it guard nothing: removing them changes nothing.
        for (let k = 1; k < n; k++) { try { env.fs.unlink(reclaimGuardPath(lockPath, inspected, k)); } catch { /* gone */ } }
      }
    }
  }
  return 'stuck';
}
