// @provenance new

/**
 * The library is dependency-free: src/ imports only its own sibling modules (not even node: built-ins, because the
 * environment and the driver are both injected), and the sample declares no npm package.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SAMPLE_ROOT, SRC_ROOT } from './helpers/paths.ts';

/** Module specifiers of every import / export-from / dynamic import in `text` that are not `./<name>.ts`. */
export function foreignImports(text: string): string[] {
  const specs = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
  return specs.filter((s) => !/^\.\/[\w-]+\.ts$/.test(s));
}

test('standalone: src/ imports only its own modules, and the sample declares no npm dependencies', () => {
  const files = readdirSync(SRC_ROOT).filter((n) => n.endsWith('.ts'));
  assert.ok(files.length >= 6, 'precondition: the sources were found');
  for (const name of files) assert.deepEqual(foreignImports(readFileSync(join(SRC_ROOT, name), 'utf8')), [], `${name} imports only siblings`);
  assert.ok(!existsSync(join(SAMPLE_ROOT, 'package.json')), 'no package.json: nothing to install');
});

test('standalone NEGATIVE CONTROL: the import scan flags a package, a built-in, a parent-relative and a dynamic import', () => {
  const text = "import x from 'neo4j-driver';\nimport { readFileSync } from 'node:fs';\nexport { y } from '../outside.ts';\nconst z = await import(\"some-pkg\");\nimport { ok } from './fine.ts';";
  assert.deepEqual(foreignImports(text), ['neo4j-driver', 'node:fs', '../outside.ts', 'some-pkg']);
});
