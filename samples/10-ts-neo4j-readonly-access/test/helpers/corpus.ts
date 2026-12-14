// @provenance new

/**
 * Loader for the .cypher corpus under cypher/. Each file starts with a comment block (the provenance header, an
 * optional `// expect: accept` or `// expect: reject <reason fragment>` line, and an explanation), then ONE blank line,
 * then the query body. Only the body is ever passed to the guard: the comment block is metadata, and the guard
 * would otherwise (correctly) refuse a blocked keyword quoted in an explanation.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CYPHER_ROOT } from './paths.ts';

export type Expectation = { kind: 'accept' } | { kind: 'reject'; fragment: string } | { kind: 'none' };

export interface CorpusQuery {
  /** File name without the .cypher extension. */
  name: string;
  /** Path relative to cypher/, with forward slashes. */
  file: string;
  expect: Expectation;
  body: string;
}

const EXPECT_LINE = /^\/\/ expect: (?:(accept)|reject (.+))$/;

/** Parses one corpus file. Throws on a malformed file, so a broken corpus can never pass vacuously. */
export function parseCorpusFile(text: string, file: string): Omit<CorpusQuery, 'name'> {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blank = lines.indexOf('');
  if (blank < 1) throw new Error(`${file}: no comment block followed by a blank line`);
  const meta = lines.slice(0, blank);
  if (!meta.every((l) => l.startsWith('//'))) throw new Error(`${file}: the block before the first blank line must be comments only`);
  const expects = meta.map((l) => EXPECT_LINE.exec(l)).filter((m) => m !== null);
  if (expects.length > 1) throw new Error(`${file}: more than one expect line`);
  const m = expects[0];
  const expect: Expectation = !m ? { kind: 'none' } : m[1] ? { kind: 'accept' } : { kind: 'reject', fragment: m[2] ?? '' };
  const body = lines.slice(blank + 1).join('\n').replace(/\s+$/, '');
  if (body.trim().length === 0) throw new Error(`${file}: empty query body`);
  return { file, expect, body };
}

/** Every .cypher file of one corpus directory, sorted by name. */
export function loadCorpus(dir: 'allowed' | 'accepted' | 'refused' | 'false-positive'): CorpusQuery[] {
  return readdirSync(join(CYPHER_ROOT, dir))
    .filter((n) => n.endsWith('.cypher'))
    .sort()
    .map((n) => ({ name: n.slice(0, -'.cypher'.length), ...parseCorpusFile(readFileSync(join(CYPHER_ROOT, dir, n), 'utf8'), `${dir}/${n}`) }));
}

/** Whitespace-insensitive token form: runs of whitespace become one space. */
export const tokens = (cypher: string): string => cypher.trim().replace(/\s+/g, ' ');
