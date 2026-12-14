// @provenance new

/**
 * Test scratch directories. Every test works in its own fresh directory under the sample's git-ignored build/ folder,
 * never in the user's temporary folder and never in the tracked tree. Nothing is removed by the tests: a run leaves
 * its small directories in build/test-scratch for inspection, and deleting build/ reclaims them.
 */
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SAMPLE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const BUILD_ROOT = join(SAMPLE_ROOT, 'build');
export const SCRATCH_ROOT = join(BUILD_ROOT, 'test-scratch');

/** A new, empty directory for one test. */
export function scratchDir(label: string): string {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  return mkdtempSync(join(SCRATCH_ROOT, `${label}-`));
}

/** Names in `dir` that look like temp files of the atomic writer (`<name>.<pid>.<id>.tmp`). */
export function tempFiles(dir: string): string[] {
  return readdirSync(dir).filter((n) => n.endsWith('.tmp'));
}

/** Names in `dir` that are reclaim guards of the dead-lock breaker. */
export function guardFiles(dir: string): string[] {
  return readdirSync(dir).filter((n) => n.includes('.reclaim-'));
}
