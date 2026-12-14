// @provenance new

/**
 * Fault injection and interleaving control for in-process tests. A hook sees every file-system call the library
 * makes through its seam, and can fail it with an errno-coded error, run another actor's step before it, or count it.
 * A virtual clock makes retry budgets, grace periods and timeouts exact and instant.
 */
import type { AtomicFsOps, LockEnv, LockFs, PidState } from '../../src/index.ts';

/** An Error carrying an errno code, as node:fs throws them. */
export function errnoError(code: string, syscall = 'injected'): NodeJS.ErrnoException {
  const e = new Error(`${code}: injected fault (${syscall})`) as NodeJS.ErrnoException;
  e.code = code;
  e.syscall = syscall;
  return e;
}

export interface VirtualClock {
  now(): number;
  sleepSync(ms: number): void;
  advance(ms: number): void;
  /** Every sleep requested, in order. */
  readonly sleeps: number[];
}

/** A clock that starts at `start` (real wall-clock milliseconds by default) and moves only when slept or advanced. */
export function virtualClock(start = Date.now()): VirtualClock {
  let t = start;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleepSync: (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    advance: (ms) => {
      t += ms;
    },
    sleeps,
  };
}

/** The clock members of a LockEnv / AtomicFsOps. */
export function clockMembers(clock: VirtualClock): Pick<LockEnv, 'now' | 'sleepSync'> {
  return { now: () => clock.now(), sleepSync: (ms) => clock.sleepSync(ms) };
}

/** A pid liveness table; pids not listed get `fallback`. */
export function pidTable(states: Record<number, PidState>, fallback: PidState = 'gone'): (pid: number) => PidState {
  return (pid) => states[pid] ?? fallback;
}

type AnyFn = (...args: never[]) => unknown;
/** Receives the operation name, its first argument, and `call`, which performs the real operation. */
export type Hook = (op: string, arg: unknown, call: () => unknown) => unknown;

function wrap<T extends object>(base: T, hook: Hook): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) {
    if (typeof value !== 'function') {
      out[key] = value;
      continue;
    }
    const fn = value as AnyFn;
    out[key] = (...args: never[]) => hook(key, args[0], () => fn(...args));
  }
  return out as T;
}

/** A LockFs whose every call passes through `hook`. */
export function hookLockFs(base: LockFs, hook: Hook): LockFs {
  return wrap(base, hook);
}

/** AtomicFsOps whose every call passes through `hook` (pid stays a value). */
export function hookAtomicOps(base: AtomicFsOps, hook: Hook): AtomicFsOps {
  return wrap(base, hook);
}
