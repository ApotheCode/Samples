// @provenance new

/**
 * A clock-free overlap detector for critical sections run by several processes.
 *
 * On entry a section creates `<dir>/occupied` exclusively (`wx`) and writes its id; before leaving it checks that the
 * marker still holds its id and removes it. EEXIST on entry means another section is inside: an OVERLAP. A marker that
 * holds someone else's id at exit is also an overlap. The file system orders the exclusive creates, so no clock is
 * compared across processes (high-resolution timers of different processes share no origin).
 *
 * A marker in the middle of being deleted answers EPERM / EACCES / EBUSY on Windows; that is retried within a bounded
 * budget and counted. Exhausting the budget throws: the run is INCONCLUSIVE, never a pass.
 */
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { sleepSync } from '../../src/index.ts';

export interface OccupancyStats {
  overlaps: string[];
  transient: number;
}

const TRANSIENT = new Set(['EPERM', 'EACCES', 'EBUSY']);
const BUDGET_MS = 5000;
const code = (e: unknown): string => String((e as NodeJS.ErrnoException | null)?.code ?? '');

export const newStats = (): OccupancyStats => ({ overlaps: [], transient: 0 });

/** Enter: returns true when this section owns the marker, false when it found another section inside (recorded). */
export function enterSection(dir: string, id: string, stats: OccupancyStats): boolean {
  const marker = join(dir, 'occupied');
  const deadline = Date.now() + BUDGET_MS;
  for (;;) {
    try {
      const fd = openSync(marker, 'wx');
      try { writeSync(fd, id); } finally { closeSync(fd); }
      return true;
    } catch (e) {
      if (code(e) === 'EEXIST') {
        let other = '?';
        try { other = readFileSync(marker, 'utf8'); } catch { /* being removed */ }
        stats.overlaps.push(`${id} entered while ${other || '(marker being written)'} was inside`);
        return false;
      }
      if (!TRANSIENT.has(code(e))) throw e;
      stats.transient++;
      if (Date.now() > deadline) throw new Error(`INCONCLUSIVE: occupancy marker stayed busy for ${BUDGET_MS} ms (${code(e)})`);
      sleepSync(1);
    }
  }
}

/** Leave: verifies and removes the marker if this section owns it. */
export function leaveSection(dir: string, id: string, owned: boolean, stats: OccupancyStats): void {
  if (!owned) return;
  const marker = join(dir, 'occupied');
  const deadline = Date.now() + BUDGET_MS;
  for (;;) {
    try {
      const now = readFileSync(marker, 'utf8');
      if (now !== id) {
        stats.overlaps.push(`${id} found the marker replaced by ${now}`);
        return;
      }
      unlinkSync(marker);
      return;
    } catch (e) {
      if (code(e) === 'ENOENT') {
        stats.overlaps.push(`${id} found its marker removed by another section`);
        return;
      }
      if (!TRANSIENT.has(code(e))) throw e;
      stats.transient++;
      if (Date.now() > deadline) throw new Error(`INCONCLUSIVE: occupancy marker could not be removed for ${BUDGET_MS} ms (${code(e)})`);
      sleepSync(1);
    }
  }
}
