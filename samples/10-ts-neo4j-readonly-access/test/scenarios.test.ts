// @provenance new

/** Runs every scenario against the real modules in src/, one node:test test per scenario. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as lib from '../src/index.ts';
import { groups, scenarios } from './scenarios/index.ts';

test('scenario names are unique across groups', () => {
  const all = Object.values(groups).flatMap((g) => Object.keys(g));
  assert.equal(new Set(all).size, all.length);
  assert.equal(Object.keys(scenarios).length, all.length);
});

for (const [group, members] of Object.entries(groups)) {
  for (const [name, run] of Object.entries(members)) {
    test(`${group}: ${name}`, async () => {
      await run(lib);
    });
  }
}
