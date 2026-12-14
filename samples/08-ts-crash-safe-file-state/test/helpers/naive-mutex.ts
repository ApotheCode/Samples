// @provenance new

/**
 * NEGATIVE CONTROL ONLY. The obvious lock-breaking scheme that stale-lock.ts replaces: "read the lock, decide the
 * holder is gone, delete the path, retry", with an unconditional delete on release. The race tests run it under the
 * same forced interleaving as the library to show that their overlap detector does catch two holders.
 */
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { nodeLockEnv, sleepSync } from '../../src/index.ts';

const code = (e: unknown): string => String((e as NodeJS.ErrnoException | null)?.code ?? '');

export function withNaiveMutex<T>(target: string, fn: () => T, hooks: { beforeBreak?: () => void } = {}, timeoutMs = 30_000): T {
  const lockPath = `${target}.lock`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx');
      try { writeSync(fd, `${process.pid}\n`); } finally { closeSync(fd); }
      break;
    } catch (e) {
      if (code(e) === 'EEXIST') {
        let raw = '';
        try { raw = readFileSync(lockPath, 'utf8'); } catch { /* vanished */ }
        const pid = Number.parseInt(raw, 10);
        if (pid > 0 && pid !== process.pid && nodeLockEnv.probePid(pid) === 'gone') {
          hooks.beforeBreak?.();
          try { unlinkSync(lockPath); } catch { /* someone else removed it */ }
          continue;
        }
      } else if (!['EPERM', 'EACCES', 'EBUSY'].includes(code(e))) {
        throw e;
      }
      if (Date.now() > deadline) throw new Error(`naive mutex: could not acquire ${lockPath}`);
      sleepSync(2);
    }
  }
  try {
    return fn();
  } finally {
    try { unlinkSync(lockPath); } catch { /* already gone */ }
  }
}
