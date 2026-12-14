// @provenance new

/**
 * Locations used by the tests. Mutant copies are written under the sample's git-ignored build/ folder, never in the
 * tracked tree and never in the user's temporary folder. Nothing is removed by the tests: deleting build/ reclaims it.
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SAMPLE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const SRC_ROOT = join(SAMPLE_ROOT, 'src');
export const CYPHER_ROOT = join(SAMPLE_ROOT, 'cypher');
export const BUILD_ROOT = join(SAMPLE_ROOT, 'build');

/** A new, empty directory under build/<area>/. */
export function buildDir(area: string, label: string): string {
  const parent = join(BUILD_ROOT, area);
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, `${label}-`));
}
