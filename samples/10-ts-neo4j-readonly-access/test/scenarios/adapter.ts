// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-10-26, M-10-27, M-10-28, M-10-31

/**
 * Read-only adapter: transaction-safety proofs on a fully fake driver module (no database, no network).
 *  1. every read runs through session.executeRead (a managed READ transaction) with the bounded timeout;
 *  2. mutation and unknown queries are rejected BEFORE any driver, session or transaction exists;
 *  3. auto-commit session.run, write transactions and connection-level calls are NEVER used;
 *  4. rows are bounded by clamped LIMIT params and client truncation; the driver carries connection and retry bounds;
 *  5. a driver-managed retry cannot duplicate rows, and concurrent reads share no mutable state.
 */
import assert from 'node:assert/strict';
import { cfgOf, fakeModule, loaderFor, newLog, PRIMARY, READ_MODE, FAKE_AGENT, type CallLog, type FakeOpts } from '../helpers/fake-driver.ts';
import { assertGuardRejectsAsync, type Lib, type Scenario } from './lib.ts';
import type { GraphConfig } from '../../src/index.ts';

function adapterWith(lib: Lib, log: CallLog, opts: FakeOpts = {}, cfg: GraphConfig = cfgOf()) {
  return lib.createNeo4jReadAdapter({ config: cfg, moduleLoader: loaderFor(log, opts) });
}

export const adapterScenarios = {
  adapterReadsUseExecuteReadWithReadModeAndTimeout: (async (lib) => {
    const log = newLog();
    const adapter = adapterWith(lib, log);
    await adapter.runNamed(PRIMARY, 'ping');
    await adapter.runNamed(PRIMARY, 'labels');
    await adapter.close();
    assert.equal(log.executeReadConfigs.length, 2, 'both queries used executeRead');
    for (const c of log.executeReadConfigs) assert.equal(c?.timeout, 15000, 'transaction config carries queryTimeoutMs');
    for (const s of log.sessions) assert.equal(s.defaultAccessMode, READ_MODE, 'session opened with READ access mode');
    assert.deepEqual(log.forbiddenCalls, [], 'no session.run, write transaction or connection-level call');
    assert.equal(log.txRuns.length, 2, 'each query ran inside its transaction');
    assert.equal(log.closedSessions, 2, 'sessions closed');
    assert.equal(log.closedDrivers, 1, 'driver closed');
  }) as Scenario,

  adapterServerScopeRunsAgainstSystemDatabase: (async (lib) => {
    const log = newLog();
    const adapter = adapterWith(lib, log);
    await adapter.runNamed(PRIMARY, 'showDatabases');
    await adapter.runNamed(PRIMARY, 'nodeCount');
    await adapter.close();
    assert.equal(log.sessions[0]?.database, 'system', 'showDatabases -> system');
    assert.equal(log.sessions[1]?.database, 'inventory', 'nodeCount -> profile database');
  }) as Scenario,

  adapterRejectsPoisonedRegistryBeforeAnyDriver: (async (lib) => {
    const log = newLog();
    const adapter = lib.createNeo4jReadAdapter({
      config: cfgOf(),
      moduleLoader: loaderFor(log),
      registry: { poisoned: { cypher: 'MERGE (n:Probe) RETURN n', scope: 'database', params: {} } },
    });
    await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, 'poisoned'), "keyword 'MERGE'", 'poisoned entry');
    assert.equal(log.moduleLoads, 0, 'the driver module was never loaded');
    assert.equal(log.driverConfigs.length, 0, 'no driver was ever created');
    assert.equal(log.sessions.length, 0, 'no session was ever created');
    assert.equal(log.txRuns.length, 0, 'no transaction ran');
    await adapter.close();
  }) as Scenario,

  adapterRejectsUnknownAndInheritedQueryNames: (async (lib) => {
    const log = newLog();
    const adapter = adapterWith(lib, log);
    // Regression for P10-D03: names inherited from Object.prototype are unknown queries, not registry entries.
    for (const name of ['DROP EVERYTHING', 'toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, name), 'not in the read-only registry', name);
    }
    assert.equal(log.moduleLoads, 0, 'no driver module');
    assert.equal(log.sessions.length, 0, 'no session');
    await adapter.close();
  }) as Scenario,

  adapterClampsAndMarshalsIntParams: (async (lib) => {
    const log = newLog();
    const adapter = adapterWith(lib, log);
    await adapter.runNamed(PRIMARY, 'topLabels', { limit: 999999 });
    await adapter.runNamed(PRIMARY, 'topLabels', { limit: -5 });
    await adapter.runNamed(PRIMARY, 'topLabels', { limit: 7.9 });
    await adapter.runNamed(PRIMARY, 'topLabels', {});
    await adapter.close();
    const sent = log.txRuns.map((r) => r.params['limit'] as { fakeDriverInteger?: boolean; value?: number });
    for (const s of sent) assert.equal(s.fakeDriverInteger, true, 'limit marshalled through the driver int()');
    assert.deepEqual(sent.map((s) => s.value), [200, 1, 7, 200], 'clamped to [1, maxRows], truncated, defaulted to maxRows');
  }) as Scenario,

  adapterCapsArraysAndRejectsMalformedOrUnknownParams: (async (lib) => {
    const log = newLog();
    const adapter = adapterWith(lib, log, {}, cfgOf({ maxRows: 3 }));
    await adapter.runNamed(PRIMARY, 'nodesByElementIds', { ids: ['a', 'b', 'c', 'd', 'e'], limit: 3 });
    assert.deepEqual(log.txRuns[0]?.params['ids'], ['a', 'b', 'c'], 'array capped at maxRows');
    await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, 'labelNodeCount', { label: '' }), "param 'label' must be a non-empty string", 'empty string');
    await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, 'labelNodeCount', { label: 7 }), "param 'label' must be a non-empty string", 'number for string');
    await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, 'nodesByElementIds', { ids: ['a', 1], limit: 3 }), "param 'ids' must be a string array", 'mixed array');
    await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, 'ping', { extra: 1 }), 'unknown param(s): extra', 'unknown param');
    // Regression for P10-D03: an inherited name is not a declared parameter.
    await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, 'ping', { constructor: 1 }), 'unknown param(s): constructor', 'inherited name');
    await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, 'labelNodeCount', { label: 'Item', toString: 'x' }), 'unknown param(s): toString', 'inherited name');
    assert.equal(log.sessions.length, 1, 'rejected calls created no sessions');
    await adapter.close();
  }) as Scenario,

  adapterRejectsMalformedParamsBeforeTheModuleLoads: (async (lib) => {
    // Parameter validation is a gate like the others: on a fresh adapter, a refused call loads nothing.
    const refused = [
      ['labelNodeCount', { label: '' }, "param 'label' must be a non-empty string"],
      ['nodesByElementIds', { ids: 'a', limit: 3 }, "param 'ids' must be a string array"],
      ['ping', { extra: 1 }, 'unknown param(s): extra'],
    ] as const;
    for (const [name, params, reason] of refused) {
      const log = newLog();
      const adapter = adapterWith(lib, log);
      await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, name, params), reason, name);
      assert.equal(log.moduleLoads, 0, `${name}: the driver module was never loaded`);
      assert.equal(log.driverConfigs.length, 0, `${name}: no driver was created`);
      assert.equal(log.sessions.length, 0, `${name}: no session was created`);
      await adapter.close();
    }
    // Positive control: the same call with a valid parameter does load the module.
    const log = newLog();
    const adapter = adapterWith(lib, log);
    await adapter.runNamed(PRIMARY, 'labelNodeCount', { label: 'Item' });
    assert.equal(log.moduleLoads, 1, 'precondition: a valid call loads the module');
    await adapter.close();
  }) as Scenario,

  adapterTruncatesClientSideAtMaxRows: (async (lib) => {
    const log = newLog();
    const rows = Array.from({ length: 10 }, (_, i) => ({ label: `L${String(i).padStart(2, '0')}` }));
    const adapter = adapterWith(lib, log, { rowsFor: () => rows }, cfgOf({ maxRows: 4 }));
    const res = await adapter.runNamed(PRIMARY, 'labels');
    assert.deepEqual(res.rows.map((r) => r['label']), ['L00', 'L01', 'L02', 'L03'], 'first maxRows rows, in order');
    assert.equal(res.truncated, true, 'truncation flagged');
    const exact = adapterWith(lib, newLog(), { rowsFor: () => rows.slice(0, 4) }, cfgOf({ maxRows: 4 }));
    assert.equal((await exact.runNamed(PRIMARY, 'labels')).truncated, false, 'exactly maxRows rows is not truncation');
    await adapter.close();
    await exact.close();
  }) as Scenario,

  adapterDriverCarriesConnectionAndRetryBounds: (async (lib) => {
    const log = newLog();
    const adapter = adapterWith(lib, log, {}, cfgOf({ connectTimeoutMs: 5000, maxRetryTimeMs: 9000 }));
    await adapter.runNamed(PRIMARY, 'ping');
    await adapter.runNamed(PRIMARY, 'ping');
    await adapter.close();
    assert.equal(log.driverConfigs.length, 1, 'one driver per URI');
    const dc = log.driverConfigs[0] ?? {};
    assert.equal(dc['connectionTimeout'], 5000, 'connectionTimeout bounded');
    assert.equal(dc['connectionAcquisitionTimeout'], 5000, 'acquisition bounded');
    assert.equal(dc['maxTransactionRetryTime'], 9000, 'retry window bounded');
  }) as Scenario,

  adapterRetryDoesNotDuplicateRows: (async (lib) => {
    const log = newLog();
    const rows = [{ label: 'A' }, { label: 'B' }];
    const adapter = adapterWith(lib, log, { rowsFor: () => rows, failFirstCommit: true });
    const res = await adapter.runNamed(PRIMARY, 'labels');
    assert.equal(log.workInvocations, 2, 'precondition: the work callback really was re-invoked');
    assert.deepEqual(res.rows.map((r) => r['label']), ['A', 'B'], 'the retried attempt returned exactly one copy of the rows');
    await adapter.close();
  }) as Scenario,

  adapterClosesSessionWhenTheQueryFails: (async (lib) => {
    const log = newLog();
    const boom = new Error('syntax error') as Error & { code: string };
    boom.code = 'Neo.ClientError.Statement.SyntaxError';
    const adapter = adapterWith(lib, log, { throwOn: () => boom });
    await assert.rejects(adapter.runNamed(PRIMARY, 'ping'), (e) => e === boom, 'the driver error propagates unchanged');
    assert.equal(log.closedSessions, 1, 'session closed on the error path');
    await adapter.close();
  }) as Scenario,

  adapterConcurrentReadsAreIsolatedAndRepeatable: (async (lib) => {
    const log = newLog();
    const adapter = adapterWith(lib, log, { rowsFor: (_c, params) => [{ echo: String(params['label'] ?? 'none') }] });
    const labels = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8'];
    const results = await Promise.all(labels.map((t) => adapter.runNamed(PRIMARY, 'labelNodeCount', { label: `Label_${t}` })));
    results.forEach((r, i) => assert.equal(r.rows[0]?.['echo'], `Label_${labels[i]}`, `call ${i} got its own rows`));
    assert.equal(log.closedSessions, 8, 'every concurrent session closed');
    assert.equal(log.moduleLoads, 1, 'the driver module was loaded once');
    assert.equal(log.driverConfigs.length, 1, 'one shared driver');
    const again = await adapter.runNamed(PRIMARY, 'labelNodeCount', { label: 'Label_a1' });
    assert.equal(JSON.stringify(again.rows), JSON.stringify(results[0]?.rows), 'repeat call byte-identical');
    await adapter.close();
  }) as Scenario,

  adapterUnconfiguredProfileFailsClosed: (async (lib) => {
    const config = lib.loadGraphConfig({}, [{ id: 'primary' }]);
    const profile = config.profiles[0];
    assert.ok(profile, 'precondition: profile built');
    const log = newLog();
    const adapter = lib.createNeo4jReadAdapter({ config, moduleLoader: loaderFor(log) });
    assert.equal(adapter.available(profile), false, 'unavailable without settings');
    const h = adapter.health(profile);
    assert.equal(h.available, false);
    assert.ok(h.reason.includes('GRAPH_URI'), 'reason names the missing key');
    await assertGuardRejectsAsync(lib, adapter.runNamed(profile, 'ping'), "profile 'primary' is not configured", 'runNamed refuses');
    const noDb = { ...PRIMARY, database: null };
    assert.ok(adapter.health(noDb).reason.includes("no database configured for profile 'primary'"));
    const noCreds = { ...PRIMARY, credentials_present: false };
    assert.ok(adapter.health(noCreds).reason.includes('missing credentials'));
    assert.equal(adapter.health(PRIMARY).available, true);
    assert.equal(log.moduleLoads, 0, 'no driver module without configuration');
    await adapter.close();
  }) as Scenario,

  adapterServerAgentComesFromTheResultSummary: (async (lib) => {
    const log = newLog();
    const adapter = adapterWith(lib, log);
    const res = await adapter.runNamed(PRIMARY, 'ping');
    assert.equal(res.server_agent, FAKE_AGENT, 'agent from the executeRead summary');
    assert.deepEqual(log.forbiddenCalls, [], 'getServerInfo / verifyConnectivity never used');
    await adapter.close();
  }) as Scenario,

  adapterNormalisesDriverValues: ((lib) => {
    const int = (n: number, safe = true) => ({ toNumber: () => n, inSafeRange: () => safe, toString: () => `int:${n}` });
    assert.equal(lib.normalizeGraphValue(int(42)), 42, 'driver Integer in the safe range -> number');
    assert.equal(lib.normalizeGraphValue(int(1, false)), 'int:1', 'driver Integer out of the safe range -> string');
    assert.equal(lib.normalizeGraphValue(2n ** 60n), (2n ** 60n).toString(), 'large bigint -> string');
    assert.equal(lib.normalizeGraphValue(5n), 5, 'small bigint -> number');
    assert.equal(lib.normalizeGraphValue(undefined), null);
    assert.equal(JSON.stringify(lib.normalizeGraphValue({ b: [int(1), { d: 1, c: 2 }], a: null })), '{"a":null,"b":[1,{"c":2,"d":1}]}', 'nested, keys sorted');
  }) as Scenario,

  adapterModuleLoaderIsCalledLazilyAndOnce: (async (lib) => {
    const log = newLog();
    let loads = 0;
    const adapter = lib.createNeo4jReadAdapter({
      config: cfgOf(),
      moduleLoader: async () => {
        loads += 1;
        return fakeModule(log);
      },
    });
    assert.equal(loads, 0, 'creating the adapter loads nothing');
    await assertGuardRejectsAsync(lib, adapter.runNamed(PRIMARY, 'nope'), 'unknown query', 'unknown');
    assert.equal(loads, 0, 'a rejected query loads nothing');
    await Promise.all([adapter.runNamed(PRIMARY, 'ping'), adapter.runNamed(PRIMARY, 'labels')]);
    assert.equal(loads, 1, 'loaded once for concurrent first queries');
    await adapter.close();
  }) as Scenario,
};
