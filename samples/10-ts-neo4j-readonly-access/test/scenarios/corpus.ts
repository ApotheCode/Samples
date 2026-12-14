// @provenance new

/**
 * The .cypher corpus drives the guard: the reviewed copies of the registry queries, read queries that must pass
 * (including documented limits of a lexical guard), mutations and bypass attempts that must be refused with a given
 * reason, and harmless queries refused by design (the false-positive cost of a raw-text scan).
 */
import assert from 'node:assert/strict';
import { loadCorpus, tokens } from '../helpers/corpus.ts';
import { assertGuardRejects, type Scenario } from './lib.ts';

export const corpusScenarios = {
  corpusRegistryMatchesAllowedFiles: ((lib) => {
    const files = loadCorpus('allowed');
    const names = Object.keys(lib.READ_QUERY_REGISTRY).sort();
    assert.deepEqual(files.map((f) => f.name).sort(), names, 'one cypher/allowed file per registry entry, and no other');
    for (const f of files) {
      const entry = lib.READ_QUERY_REGISTRY[f.name];
      assert.ok(entry, `registry entry for ${f.file}`);
      assert.equal(f.expect.kind, 'none', `${f.file}: allowed files carry no expect line (the registry is the expectation)`);
      assert.equal(tokens(f.body), tokens(entry.cypher), `${f.file} equals the registry text token for token`);
      assert.doesNotThrow(() => lib.assertReadOnlyCypher(f.body), `${f.file} passes the guard as written`);
    }
  }) as Scenario,

  corpusAcceptedQueriesPass: ((lib) => {
    const files = loadCorpus('accepted');
    assert.ok(files.length >= 7, 'precondition: the accepted corpus was found');
    for (const f of files) {
      assert.equal(f.expect.kind, 'accept', `${f.file}: expect line`);
      assert.doesNotThrow(() => lib.assertReadOnlyCypher(f.body), `${f.file} must pass`);
    }
  }) as Scenario,

  corpusRefusedQueriesAreRejectedForTheStatedReason: ((lib) => {
    const files = loadCorpus('refused');
    assert.ok(files.length >= 26, 'precondition: the refused corpus was found');
    for (const f of files) {
      assert.equal(f.expect.kind, 'reject', `${f.file}: expect line`);
      if (f.expect.kind === 'reject') assertGuardRejects(lib, () => lib.assertReadOnlyCypher(f.body), f.expect.fragment, f.file);
    }
  }) as Scenario,

  corpusFalsePositivesAreRefusedByDesign: ((lib) => {
    const files = loadCorpus('false-positive');
    assert.ok(files.length >= 8, 'precondition: the false-positive corpus was found');
    for (const f of files) {
      assert.equal(f.expect.kind, 'reject', `${f.file}: expect line`);
      if (f.expect.kind === 'reject') assertGuardRejects(lib, () => lib.assertReadOnlyCypher(f.body), f.expect.fragment, f.file);
    }
  }) as Scenario,
};
