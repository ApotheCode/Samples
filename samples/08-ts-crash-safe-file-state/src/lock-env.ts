// @provenance new

/**
 * The operating-system seam of the lock modules.
 *
 * Everything the file mutex and the dead-lock breaker ask of the platform goes through one `LockEnv`: the handful of
 * file operations they use, the wall clock, a blocking sleep, this process's pid, the host name and uptime, a liveness
 * probe for another pid, and a random id. Production code uses `nodeLockEnv`. Tests replace individual members to
 * reproduce an exact interleaving (run another process's step between two of ours), inject errno failures, or drive a
 * virtual clock so that timeouts and grace periods are exact and instant. Nothing here patches `node:fs` globally.
 */
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { hostname, uptime } from 'node:os';
import { randomUUID } from 'node:crypto';

/** The identity of one file instance: file id, size and modification time in nanoseconds. */
export interface LockFileStat {
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
}

export interface LockFs {
  /** Create `path` exclusively (Node flag `wx`, O_CREAT | O_EXCL). Throws EEXIST when the path exists. */
  createExclusive(path: string): number;
  /** Write all of `text` to `fd` (short writes are continued). */
  writeAll(fd: number, text: string): void;
  close(fd: number): void;
  readText(path: string): string;
  stat(path: string): LockFileStat;
  unlink(path: string): void;
  mkdirp(dir: string): void;
}

/** `alive`: the pid is running. `gone`: provably not running (ESRCH). `unknown`: cannot tell (treated as alive). */
export type PidState = 'alive' | 'gone' | 'unknown';

export interface LockEnv {
  readonly fs: LockFs;
  /** Wall-clock milliseconds; the same clock that stamps file modification times. */
  now(): number;
  /** Block the thread (lock retries are synchronous). */
  sleepSync(ms: number): void;
  readonly pid: number;
  hostname(): string;
  uptimeSeconds(): number;
  probePid(pid: number): PidState;
  randomId(): string;
}

const sleepCell = new Int32Array(new SharedArrayBuffer(4));
/** Block the thread for `ms` milliseconds without spinning. */
export function sleepSync(ms: number): void {
  Atomics.wait(sleepCell, 0, 0, Math.max(0, ms));
}

/** A pid that can name another process: a positive safe integer. Anything else is never probed. */
export function isValidPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0;
}

function probePid(pid: number): PidState {
  if (!isValidPid(pid)) return 'unknown';
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    return code === 'ESRCH' ? 'gone' : 'unknown'; // EPERM: it exists but belongs to someone else
  }
}

export const nodeFs: LockFs = {
  createExclusive: (path) => openSync(path, 'wx'),
  writeAll: (fd, text) => {
    const bytes = Buffer.from(text, 'utf8');
    let off = 0;
    while (off < bytes.length) off += writeSync(fd, bytes, off, bytes.length - off);
  },
  close: (fd) => closeSync(fd),
  readText: (path) => readFileSync(path, 'utf8'),
  stat: (path) => {
    const s = statSync(path, { bigint: true });
    return { ino: s.ino, size: s.size, mtimeNs: s.mtimeNs };
  },
  unlink: (path) => unlinkSync(path),
  mkdirp: (dir) => {
    mkdirSync(dir, { recursive: true });
  },
};

export const nodeLockEnv: LockEnv = {
  fs: nodeFs,
  now: () => Date.now(),
  sleepSync,
  pid: process.pid,
  hostname: () => hostname(),
  uptimeSeconds: () => uptime(),
  probePid,
  randomId: () => randomUUID(),
};

/** The production environment with the given members replaced. */
export function resolveLockEnv(overrides: Partial<LockEnv> = {}): LockEnv {
  return { ...nodeLockEnv, ...overrides };
}
