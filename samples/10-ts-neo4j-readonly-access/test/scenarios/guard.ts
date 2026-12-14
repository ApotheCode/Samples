// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-10-23, M-10-24, M-10-25

/**
 * Read-only Cypher guard and query-registry invariants. The guard is pure and synchronous: rejection happens before
 * any driver module loads (the adapter-level proof is in adapter.ts).
 */
import assert from 'node:assert/strict';
import { assertGuardRejects, type Scenario } from './lib.ts';

const MUTATIONS: [string, string, string][] = [
  ['CREATE', 'CREATE (n:Probe) RETURN n', 'CREATE'],
  ['MERGE', 'MERGE (n:Probe {id: 1}) RETURN n', 'MERGE'],
  ['SET', 'MATCH (n) SET n.x = 1 RETURN n', 'SET'],
  ['DELETE', 'MATCH (n) DELETE n', 'DELETE'],
  ['DETACH', 'MATCH (n) DETACH DELETE n', 'DELETE'],
  ['REMOVE', 'MATCH (n) REMOVE n.x RETURN n', 'REMOVE'],
  ['DROP', 'DROP INDEX probe_index', 'DROP'],
  ['FOREACH', 'MATCH (n) FOREACH (x IN [1] | SET n.x = x)', 'SET'],
  ['LOAD CSV', "LOAD CSV FROM 'file:///x.csv' AS row RETURN row", 'LOAD'],
  ['CREATE INDEX', 'CREATE INDEX FOR (n:Probe) ON (n.id)', 'CREATE'],
  ['CREATE CONSTRAINT', 'CREATE CONSTRAINT FOR (n:Probe) REQUIRE n.id IS UNIQUE', 'CREATE'],
  ['DROP CONSTRAINT', 'DROP CONSTRAINT probe_constraint', 'DROP'],
  ['lower-case merge', 'merge (n:Probe) return n', 'MERGE'],
  ['mixed case', 'MaTcH (n) dEtAcH dElEtE n', 'DELETE'],
];

export const guardScenarios = {
  guardRejectsMutationKeywords: ((lib) => {
    for (const [label, cypher, kw] of MUTATIONS) {
      assertGuardRejects(lib, () => lib.assertReadOnlyCypher(cypher), `keyword '${kw}'`, label);
    }
  }) as Scenario,

  guardEveryBlockedKeywordIsWholeWordAndCaseInsensitive: ((lib) => {
    assert.ok(lib.BLOCKED_KEYWORDS.length >= 25, 'precondition: the keyword list was found');
    for (const kw of lib.BLOCKED_KEYWORDS) {
      const lower = kw.toLowerCase();
      const mixed = [...kw].map((c, i) => (i % 2 ? c.toLowerCase() : c)).join('');
      for (const form of [kw, lower, mixed]) {
        assertGuardRejects(lib, () => lib.assertReadOnlyCypher(`MATCH (n) ${form} n`), `keyword '${kw}'`, `bare ${form}`);
      }
      // Inside a longer identifier the keyword is not a keyword: before, after and around an identifier character.
      for (const ident of [`${lower}_at`, `pre${lower}`, `x${lower}1`]) {
        lib.assertReadOnlyCypher(`MATCH (n) RETURN n.${ident} AS v`);
      }
    }
  }) as Scenario,

  guardRejectsAddedKeywords: ((lib) => {
    // Regression for P10-D01: each of these passed the original keyword list.
    const cases: [string, string][] = [
      ['INSERT (n:Probe {id: 1})', 'INSERT'],
      ['RENAME ROLE reader TO writer', 'RENAME'],
      ['RENAME USER alice TO bob', 'RENAME'],
      ["ENABLE SERVER 'server-1'", 'ENABLE'],
      ["DEALLOCATE DATABASES FROM SERVER 'server-1'", 'DEALLOCATE'],
      ['REALLOCATE DATABASES', 'REALLOCATE'],
    ];
    for (const [cypher, kw] of cases) assertGuardRejects(lib, () => lib.assertReadOnlyCypher(cypher), `keyword '${kw}'`, cypher);
  }) as Scenario,

  guardRejectsCommentAndLiteralSmuggling: ((lib) => {
    // The guard deliberately scans RAW text: a keyword inside a comment or string literal is rejected too (fail-closed;
    // registry authors keep these words out of comments and literals).
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher('/*x*/CREATE (n) RETURN n'), 'CREATE', 'comment-adjacent CREATE');
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher('MATCH (n) /* CREATE */ RETURN n'), 'CREATE', 'CREATE inside a comment');
    assertGuardRejects(
      lib,
      () => lib.assertReadOnlyCypher("MATCH (n) WHERE n.x = '/*' CREATE (m) RETURN '*/'"),
      'CREATE',
      'string-literal comment-inversion attack',
    );
  }) as Scenario,

  guardCallIsAllowlistOnly: ((lib) => {
    const cases: [string, string][] = [
      ["CALL apoc.periodic.iterate('MATCH (n) RETURN n', 'RETURN 1', {})", "keyword 'PERIODIC'"],
      ["CALL apoc.cypher.doIt('RETURN 1', {})", "procedure 'apoc.cypher.doit'"],
      ["CALL db.createLabel('X')", "procedure 'db.createlabel'"],
      ['CALL { MATCH (n) RETURN n } RETURN 1', 'CALL without an allowlisted procedure'],
      ['CALL dbms.components() YIELD name RETURN name', "procedure 'dbms.components'"],
    ];
    for (const [cypher, fragment] of cases) assertGuardRejects(lib, () => lib.assertReadOnlyCypher(cypher), fragment, cypher);
    // A decoy CALL inside a string cannot pay for a real subquery: every CALL word is counted.
    assertGuardRejects(
      lib,
      () => lib.assertReadOnlyCypher("RETURN 'CALL db.labels' AS s UNION CALL { MATCH (n) RETURN n AS s } RETURN s"),
      'CALL without an allowlisted procedure',
      'decoy CALL in a string',
    );
    lib.assertReadOnlyCypher('CALL db.labels() YIELD label RETURN label');
    lib.assertReadOnlyCypher('call DB.RELATIONSHIPTYPES() YIELD relationshipType RETURN relationshipType');
  }) as Scenario,

  guardNamespacedFunctionsAreAllowlistOnly: ((lib) => {
    // Regression for P10-D02: a plugin function runs a Cypher string assembled by concatenation, which contains no
    // blocked keyword as a whole word.
    const name = "namespaced function 'apoc.cypher.runfirstcolumnsingle'";
    const cases = [
      "RETURN apoc.cypher.runFirstColumnSingle('CRE' + 'ATE (n) RETURN n', {}) AS x",
      "RETURN `apoc`.`cypher`.runFirstColumnSingle('RETURN 1', {}) AS x",
      "RETURN apoc /* gap */ . cypher\n. runFirstColumnSingle ('RETURN 1', {}) AS x",
      "RETURN apoc.cypher.runFirstColumnSingle // gap\n('RETURN 1', {}) AS x",
    ];
    for (const cypher of cases) assertGuardRejects(lib, () => lib.assertReadOnlyCypher(cypher), name, cypher);
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher('RETURN date.truncate(\'day\', date()) AS d'), "namespaced function 'date.truncate'", 'built-in namespaced function');
    // Property access, plain functions and allowlisted CALL targets are not namespaced invocations.
    lib.assertReadOnlyCypher('MATCH (n) WHERE n.name IN $names RETURN toLower(n.name) AS name, size(labels(n)) AS k');
    lib.assertReadOnlyCypher('MATCH (n) RETURN n.a.b AS nested, count(n.c) AS c');
  }) as Scenario,

  guardRejectsMultiStatementEmptyAndAdministration: ((lib) => {
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher('RETURN 1; RETURN 2'), 'semicolon', 'semicolon');
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher('   '), 'empty query', 'blank');
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher(undefined as unknown as string), 'empty query', 'not a string');
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher('STOP DATABASE archive'), 'STOP', 'STOP DATABASE');
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher('START DATABASE archive'), 'START', 'START DATABASE');
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher('GRANT ACCESS ON DATABASE archive TO reader'), 'GRANT', 'GRANT');
  }) as Scenario,

  guardBoundsInputLengthAndScanCost: ((lib) => {
    const max = lib.MAX_QUERY_CHARS;
    assertGuardRejects(lib, () => lib.assertReadOnlyCypher(`RETURN '${'a'.repeat(max)}'`), 'longer than', 'over-long text');
    // Adversarial inputs at the length limit for the namespaced-call pattern: unclosed comments, long dotted chains,
    // long whitespace runs. Each must be decided quickly (the bound is generous; typical runs take a few ms).
    const adversarial = [
      'a/*'.repeat(Math.floor((max - 10) / 3)),
      `RETURN ${'a.'.repeat(Math.floor((max - 10) / 2))}`,
      `RETURN a${' '.repeat(max - 20)}.b`,
      `RETURN a.${'/* */'.repeat(Math.floor((max - 20) / 5))}`,
      `RETURN a.${'// x\n'.repeat(Math.floor((max - 20) / 5))}`,
      `RETURN a${' /* */ .b'.repeat(Math.floor((max - 20) / 9))}`,
    ];
    for (const text of adversarial) {
      assert.ok(text.length <= max, 'precondition: within the length limit');
      const t0 = performance.now();
      try {
        lib.assertReadOnlyCypher(text);
      } catch (e) {
        assert.ok(e instanceof lib.GraphGuardError, 'only guard errors');
      }
      const ms = performance.now() - t0;
      assert.ok(ms < 2000, `scan took ${ms.toFixed(0)} ms for an adversarial ${text.length}-character input`);
    }
  }) as Scenario,

  guardRejectionsAreTypedWithAReason: ((lib) => {
    try {
      lib.assertReadOnlyCypher('MERGE (n) RETURN n');
      assert.fail('should have thrown');
    } catch (e) {
      assert.ok(e instanceof lib.GraphGuardError, 'typed error');
      assert.equal(e.name, 'GraphGuardError');
      assert.ok(e.reason.includes('MERGE'), 'reason names the keyword');
      assert.ok(e.message.startsWith('read-only guard rejected query: '), 'message carries the reason');
    }
  }) as Scenario,

  guardEveryRegistryEntryPasses: ((lib) => {
    const names = Object.keys(lib.READ_QUERY_REGISTRY);
    assert.ok(names.length >= 12, 'precondition: the registry was found');
    for (const [name, entry] of Object.entries(lib.READ_QUERY_REGISTRY)) {
      assert.doesNotThrow(() => lib.assertReadOnlyCypher(entry.cypher), `registry '${name}' passes the guard`);
    }
  }) as Scenario,

  guardRegistryMultiRowEntriesHaveLimitAndOrder: ((lib) => {
    const singleRow = new Set(['ping', 'nodeCount', 'relCount', 'labelNodeCount']);
    for (const [name, entry] of Object.entries(lib.READ_QUERY_REGISTRY)) {
      if (singleRow.has(name)) {
        assert.match(entry.cypher, /\b(count\(|RETURN 1 AS ok$)/, `registry '${name}' is single-row by construction`);
        continue;
      }
      assert.match(entry.cypher, /\bLIMIT\s+(\d+|\$limit)\s*$/, `registry '${name}' ends with a server-side LIMIT`);
      assert.match(entry.cypher, /\bORDER BY\b/i, `registry '${name}' has a deterministic ORDER BY`);
    }
  }) as Scenario,

  guardRegistryIsFixedTextWithDeclaredParams: ((lib) => {
    for (const [name, entry] of Object.entries(lib.READ_QUERY_REGISTRY)) {
      assert.ok(!entry.cypher.includes('${'), `registry '${name}' is a fixed string`);
      assert.ok(!entry.cypher.includes(';'), `registry '${name}' is single-statement`);
      assert.ok(entry.scope === 'server' || entry.scope === 'database', `registry '${name}' has a scope`);
      const used = new Set([...entry.cypher.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]));
      assert.deepEqual([...used].sort(), Object.keys(entry.params).sort(), `registry '${name}' declares exactly the params it uses`);
      for (const [p, type] of Object.entries(entry.params)) {
        if (entry.cypher.includes(`LIMIT $${p}`)) assert.equal(type, 'int', `${name}.${p} in LIMIT is an int`);
      }
    }
  }) as Scenario,
};
