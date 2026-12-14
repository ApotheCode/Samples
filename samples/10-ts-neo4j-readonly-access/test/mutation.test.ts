// @provenance new

/**
 * MUTATION CONTROLS: each test copies src/ into build/mutants/<id>-<random>/, applies ONE deliberate defect there (a
 * defect fix reverted, or a design decision removed), imports the mutated copy and runs the scenarios that guard that
 * decision. The real modules pass every scenario (scenarios.test.ts); each mutant must fail at least one of its
 * scenarios. Every edit must match exactly once, so a mutation can never silently become a no-op, and an unmodified
 * copy must pass every scenario, so the copying itself cannot cause a failure. The tracked sources are only read.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildDir, SRC_ROOT } from './helpers/paths.ts';
import { scenarios, type ScenarioName } from './scenarios/index.ts';
import type { Lib } from './scenarios/lib.ts';

interface Mutation {
  id: string;
  what: string;
  file: string;
  edits: [find: string, replace: string][];
  scenarios: ScenarioName[];
}

const EXECUTE_READ =
  'const result = await session.executeRead((tx) => tx.run(entry.cypher, marshalled), { timeout: cfg.queryTimeoutMs });';

export const MUTATIONS: Mutation[] = [
  {
    id: 'keywords-not-added',
    what: 'INSERT, RENAME, ENABLE, DEALLOCATE and REALLOCATE are not blocked (P10-D01 reverted)',
    file: 'guard.ts',
    edits: [["  'INSERT', 'RENAME', 'ENABLE', 'DEALLOCATE', 'REALLOCATE',\n", '']],
    scenarios: ['guardRejectsAddedKeywords', 'corpusRefusedQueriesAreRejectedForTheStatedReason'],
  },
  {
    id: 'functions-unchecked',
    what: 'namespaced function calls are not checked against the allowlist (P10-D02 reverted)',
    file: 'guard.ts',
    edits: [['    if (!ALLOWED_FUNCTIONS.has(name) && !ALLOWED_PROCEDURES.has(name)) {', '    if (false) {']],
    scenarios: ['guardNamespacedFunctionsAreAllowlistOnly', 'corpusRefusedQueriesAreRejectedForTheStatedReason'],
  },
  {
    id: 'call-count-unchecked',
    what: 'a CALL that names no procedure (a subquery) is not refused',
    file: 'guard.ts',
    edits: [['    if (procs.length !== callCount) {', '    if (false) {']],
    scenarios: ['guardCallIsAllowlistOnly', 'corpusRefusedQueriesAreRejectedForTheStatedReason'],
  },
  {
    id: 'keywords-case-sensitive',
    what: 'keywords match only in upper case',
    file: 'guard.ts',
    edits: [["${kw}(?![${IDENT_CHAR}])`, 'i')", "${kw}(?![${IDENT_CHAR}])`, '')"]],
    scenarios: ['guardRejectsMutationKeywords', 'guardEveryBlockedKeywordIsWholeWordAndCaseInsensitive'],
  },
  {
    id: 'keywords-substring',
    what: 'keywords match inside longer identifiers (no word boundaries)',
    file: 'guard.ts',
    edits: [["new RegExp(`(?<![${IDENT_CHAR}])${kw}(?![${IDENT_CHAR}])`, 'i')", "new RegExp(kw, 'i')"]],
    scenarios: ['guardEveryBlockedKeywordIsWholeWordAndCaseInsensitive', 'corpusAcceptedQueriesPass'],
  },
  {
    id: 'adapter-skips-guard',
    what: 'runNamed does not run the guard over the registry text',
    file: 'adapter.ts',
    edits: [['    assertReadOnlyCypher(entry.cypher);\n', '']],
    scenarios: ['adapterRejectsPoisonedRegistryBeforeAnyDriver'],
  },
  {
    id: 'adapter-auto-commit',
    what: 'the query runs as an auto-commit session.run instead of inside executeRead',
    file: 'adapter.ts',
    edits: [[EXECUTE_READ, 'const result = await (session as unknown as GraphTxLike).run(entry.cypher, marshalled);']],
    scenarios: ['adapterReadsUseExecuteReadWithReadModeAndTimeout'],
  },
  {
    id: 'adapter-no-read-mode',
    what: 'the session is opened without READ access mode',
    file: 'adapter.ts',
    edits: [['defaultAccessMode: mod.session.READ', 'defaultAccessMode: undefined']],
    scenarios: ['adapterReadsUseExecuteReadWithReadModeAndTimeout'],
  },
  {
    id: 'adapter-int-as-float',
    what: 'integer params are sent as plain JavaScript numbers',
    file: 'adapter.ts',
    edits: [["entry.params[name] === 'int' ? mod.int(value as number) : value", 'value']],
    scenarios: ['adapterClampsAndMarshalsIntParams'],
  },
  {
    id: 'adapter-unclamped',
    what: 'the caller controls the LIMIT value',
    file: 'adapter.ts',
    edits: [['clampInt(raw, 1, cfg.maxRows, cfg.maxRows)', 'clampInt(raw, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, cfg.maxRows)']],
    scenarios: ['adapterClampsAndMarshalsIntParams'],
  },
  {
    id: 'adapter-session-leak',
    what: 'the session is not closed',
    file: 'adapter.ts',
    edits: [['      await session.close();\n', '']],
    scenarios: ['adapterClosesSessionWhenTheQueryFails'],
  },
  {
    id: 'adapter-retry-accumulates',
    what: 'the work callback keeps rows outside itself, so a driver retry duplicates them',
    file: 'adapter.ts',
    edits: [[
      EXECUTE_READ,
      "const acc: GraphResultLike['records'] = [];\n      const result = await session.executeRead(async (tx) => { const r = await tx.run(entry.cypher, marshalled); acc.push(...r.records); return { ...r, records: acc }; }, { timeout: cfg.queryTimeoutMs });",
    ]],
    scenarios: ['adapterRetryDoesNotDuplicateRows'],
  },
  {
    id: 'adapter-inherited-names',
    what: 'registry and parameter lookups follow the prototype chain (P10-D03 reverted)',
    file: 'adapter.ts',
    edits: [
      ['Object.hasOwn(registry, queryName) ? registry[queryName] : undefined', 'registry[queryName]'],
      ['!Object.hasOwn(entry.params, k)', '!(k in entry.params)'],
    ],
    scenarios: ['adapterRejectsUnknownAndInheritedQueryNames', 'adapterCapsArraysAndRejectsMalformedOrUnknownParams'],
  },
  {
    id: 'adapter-params-after-load',
    what: 'parameters are validated only after the driver module has loaded',
    file: 'adapter.ts',
    edits: [['    const valid = validateParams(entry, params);\n\n    const mod = await getModule();\n', '    const mod = await getModule();\n    const valid = validateParams(entry, params);\n']],
    scenarios: ['adapterRejectsMalformedParamsBeforeTheModuleLoads'],
  },
  {
    id: 'adapter-no-truncation',
    what: 'rows beyond maxRows are returned',
    file: 'adapter.ts',
    edits: [['records.slice(0, cfg.maxRows).map(', 'records.map(']],
    scenarios: ['adapterTruncatesClientSideAtMaxRows'],
  },
  {
    id: 'normalise-plain-assignment',
    what: "map keys are copied by plain assignment, so a key named '__proto__' replaces the prototype and is lost (P10-D06 reverted)",
    file: 'adapter.ts',
    edits: [['setOwnData(out, k, normalizeGraphValue((value as Record<string, unknown>)[k]));', 'out[k] = normalizeGraphValue((value as Record<string, unknown>)[k]);']],
    scenarios: ['adapterNormalisationKeepsSpecialPropertyNamesAsOwnData'],
  },
  {
    id: 'row-plain-assignment',
    what: "row columns are copied by plain assignment, so a column named '__proto__' is lost (P10-D06 reverted)",
    file: 'adapter.ts',
    edits: [['setOwnData(row, key, normalizeGraphValue(rec.get(key)));', 'row[key] = normalizeGraphValue(rec.get(key));']],
    scenarios: ['adapterNormalisationKeepsSpecialPropertyNamesAsOwnData'],
  },
  {
    id: 'module-failure-cached',
    what: 'a rejected module load stays cached, so every later call fails without loading again (P10-D07 reverted)',
    file: 'adapter.ts',
    edits: [['        if (modulePromise === pending) modulePromise = null;\n', '']],
    scenarios: ['adapterRetriesTheModuleLoadAfterAFailure'],
  },
  {
    id: 'loader-result-not-wrapped',
    what: "the loader's result is used as a native Promise, so a loader that returns another thenable fails with a TypeError (P10-D08 restored: M-10-37 reverted)",
    file: 'adapter.ts',
    edits: [['      const pending = Promise.resolve(loadModule());\n', '      const pending = loadModule();\n']],
    scenarios: ['adapterAcceptsALoaderThatReturnsAThenable'],
  },
  {
    id: 'driver-failure-cached',
    what: 'a rejected driver creation stays cached for its URI, so every later call fails without creating it again (P10-D07 reverted)',
    file: 'adapter.ts',
    edits: [['        if (drivers.get(uri) === pending) drivers.delete(uri);\n', '']],
    scenarios: ['adapterRetriesDriverCreationAfterAFailure'],
  },
  {
    id: 'redact-uris-first',
    what: 'URIs are rewritten before secret values are scrubbed',
    file: 'config.ts',
    edits: [
      ['    out = out.replace(URI_SHAPED, (m) => sanitizeUriForReport(m));\n', ''],
      ['    for (const secret of secrets) {', '    out = out.replace(URI_SHAPED, (m) => sanitizeUriForReport(m));\n    for (const secret of secrets) {'],
    ],
    scenarios: ['configRedactionScrubsSecretsBeforeSplittingUris'],
  },
  {
    id: 'diagnostic-may-throw',
    what: 'toDiagnostic lets an unreadable thrown value escape (P10-D04 reverted)',
    file: 'config.ts',
    edits: [[
      "  } catch {\n    return { code: 'ERROR', message: '<diagnostic suppressed: unreadable error value>' };\n  }",
      '  } finally {\n    // catch-all removed\n  }',
    ]],
    scenarios: ['configToDiagnosticNeverThrows'],
  },
  {
    id: 'numbers-unvalidated',
    what: 'numeric settings are not validated before conversion',
    file: 'config.ts',
    edits: [['  if (!/^\\d{1,9}$/.test(raw)) {', '  if (false) {']],
    scenarios: ['configValidatesNumericSettingsAndWarnsByKeyOnly'],
  },
  {
    id: 'probe-offline-not-detected',
    what: 'a database that exists but is offline is reported as missing',
    file: 'probe.ts',
    edits: [['    if (server.databases_offline.includes(database)) {', '    if (false) {']],
    scenarios: ['probeShortCircuitsOfflineAndMissingDatabases'],
  },
  {
    id: 'probe-cluster-rows-not-merged',
    what: 'SHOW DATABASES rows are classified one by one, so a clustered database with one member still starting is reported offline (P10-D05 reverted)',
    file: 'probe.ts',
    edits: [['named.filter((r) => !online.has(r.name))', "named.filter((r) => r.status !== 'online')"]],
    scenarios: ['probeMergesClusterRowsByDatabaseName'],
  },
];

/** Copies src/ into a fresh directory, applies the edits (each must match exactly once) and imports the copy. */
async function loadVariant(label: string, file?: string, edits: [string, string][] = []): Promise<Lib> {
  const dir = buildDir('mutants', label);
  const src = join(dir, 'src');
  mkdirSync(src);
  for (const name of readdirSync(SRC_ROOT).filter((n) => n.endsWith('.ts'))) {
    let text = readFileSync(join(SRC_ROOT, name), 'utf8');
    if (name === file) {
      for (const [find, replace] of edits) {
        const count = text.split(find).length - 1;
        assert.equal(count, 1, `${label}: the edit must match exactly once in ${name}, matched ${count}: ${JSON.stringify(find)}`);
        text = text.replace(find, () => replace);
      }
    }
    writeFileSync(join(src, name), text);
  }
  return (await import(pathToFileURL(join(src, 'index.ts')).href)) as Lib;
}

/** The scenarios that fail against `lib`, each with the first line of its failure message. */
async function failingScenarios(lib: Lib, names: readonly ScenarioName[]): Promise<[ScenarioName, string][]> {
  const failed: [ScenarioName, string][] = [];
  for (const name of names) {
    try {
      await scenarios[name](lib);
    } catch (e) {
      failed.push([name, String(e instanceof Error ? e.message : e).split('\n')[0] ?? '']);
    }
  }
  return failed;
}

test('mutation CONTROL: an unmodified copy of src/ passes every scenario', async () => {
  const copy = await loadVariant('unmodified');
  assert.deepEqual(await failingScenarios(copy, Object.keys(scenarios) as ScenarioName[]), []);
});

test('mutation list: ids are unique and every guarded scenario exists', () => {
  assert.equal(new Set(MUTATIONS.map((m) => m.id)).size, MUTATIONS.length);
  for (const m of MUTATIONS) for (const s of m.scenarios) assert.ok(s in scenarios, `${m.id}: scenario ${s}`);
});

for (const m of MUTATIONS) {
  test(`mutant ${m.id} is killed: ${m.what}`, async (t) => {
    const mutant = await loadVariant(m.id, m.file, m.edits);
    const failed = await failingScenarios(mutant, m.scenarios);
    assert.ok(failed.length > 0, `mutant ${m.id} survived scenarios ${m.scenarios.join(', ')}`);
    // The killing assertion, so a reviewer can see that the mutant failed for the intended reason.
    for (const [name, message] of failed) t.diagnostic(`killed by ${name}: ${message}`);
  });
}
