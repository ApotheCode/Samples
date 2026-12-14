// @provenance new

/** The library is dependency-free: src/ imports only Node built-ins (`node:*`) and its own sibling modules. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SAMPLE_ROOT } from './helpers/scratch.ts';

/** Module specifiers of every import / export-from / dynamic import in `text` that are neither `node:` nor `./`. */
export function foreignImports(text: string): string[] {
  const specs = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
  return specs.filter((s) => !s.startsWith('node:') && !/^\.\/[\w-]+\.ts$/.test(s));
}

test('standalone: src/ imports only node: built-ins and its own modules, and the sample declares no npm dependencies', () => {
  const src = join(SAMPLE_ROOT, 'src');
  const files = readdirSync(src).filter((n) => n.endsWith('.ts'));
  assert.ok(files.length >= 5, 'precondition: the sources were found');
  for (const name of files) assert.deepEqual(foreignImports(readFileSync(join(src, name), 'utf8')), [], `${name} imports only node: built-ins and siblings`);
  assert.ok(!existsSync(join(SAMPLE_ROOT, 'package.json')), 'no package.json: nothing to install');
});

test('standalone NEGATIVE CONTROL: the import scan flags a package import, a parent-relative import and a dynamic import', () => {
  const text = "import x from 'left-pad';\nexport { y } from '../outside.ts';\nconst z = await import(\"some-pkg\");\nimport { ok } from './fine.ts';\nimport { fs } from 'node:fs';";
  assert.deepEqual(foreignImports(text), ['left-pad', '../outside.ts', 'some-pkg']);
});
