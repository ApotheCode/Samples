// @provenance new

/**
 * The read-only probe over a scripted fake driver: per-server discovery, offline and missing databases, failure
 * classification, partial degradation of the deep probe, and redaction at the reporting boundary.
 */
import assert from 'node:assert/strict';
import { cfgOf, loaderFor, newLog, type CallLog, type FakeOpts } from '../helpers/fake-driver.ts';
import type { Lib, Scenario } from './lib.ts';
import type { GraphConfig, GraphProfileConfig } from '../../src/index.ts';

const profile = (id: string, database: string | null, uri: string | null = 'bolt://localhost:7687'): GraphProfileConfig => ({
  profile_id: id,
  uri,
  database,
  credentials_present: true,
});

const DATABASES = [
  { name: 'inventory', currentStatus: 'online', default: true },
  { name: 'sales-eu', currentStatus: 'online', default: false },
  { name: 'history', currentStatus: 'offline', default: false },
  { name: 'system', currentStatus: 'online', default: false },
];

/** Canned rows per registry query, recognised by distinctive text in its Cypher. */
type RowsFor = (cypher: string, params: Record<string, unknown>) => Record<string, unknown>[];

function scripted(over: Partial<Record<string, () => Record<string, unknown>[]>> = {}): RowsFor {
  const table: Record<string, () => Record<string, unknown>[]> = {
    'SHOW DATABASES': () => DATABASES,
    'RETURN 1 AS ok': () => [{ ok: 1 }],
    'count(n) AS node_count': () => [{ node_count: 12 }],
    'count(r) AS rel_count': () => [{ rel_count: 30 }],
    'db.labels()': () => [{ label: 'Item' }, { label: 'Bin' }],
    'db.relationshipTypes()': () => [{ relationshipType: 'STORED_IN' }],
    'count(*) AS node_count ORDER BY label': () => [{ label: 'Bin', node_count: 2 }, { label: 'Item', node_count: 10 }, { label: 7, node_count: 'x' }],
    'SHOW INDEXES': () => [{ name: 'item_id' }],
    'SHOW CONSTRAINTS': () => [{ name: 'item_unique' }],
    ...over,
  };
  return (cypher) => {
    for (const [needle, rows] of Object.entries(table)) if (cypher.includes(needle) && rows) return rows();
    throw new Error(`unscripted query: ${cypher}`);
  };
}

function codedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

async function probeWith(lib: Lib, log: CallLog, profiles: GraphProfileConfig[], opts: FakeOpts, deep: boolean, cfg: GraphConfig = cfgOf()) {
  const config = { ...cfg, profiles };
  const adapter = lib.createNeo4jReadAdapter({ config, moduleLoader: loaderFor(log, opts) });
  try {
    return await lib.probeGraph(adapter, config, { deep });
  } finally {
    await adapter.close();
  }
}

export const probeScenarios = {
  probeReportsAHealthyProfile: (async (lib) => {
    const log = newLog();
    const res = await probeWith(lib, log, [profile('primary', 'inventory')], { rowsFor: scripted() }, true);
    const p = res.profiles[0];
    assert.ok(p);
    assert.equal(p.connection, 'ok');
    assert.equal(p.uri, 'bolt://localhost:7687');
    assert.deepEqual([p.node_count, p.rel_count], [12, 30]);
    assert.deepEqual(p.labels, ['Bin', 'Item'], 'labels sorted');
    assert.deepEqual(p.relationship_types, ['STORED_IN']);
    assert.deepEqual(p.label_counts, [{ label: 'Bin', node_count: 2 }, { label: 'Item', node_count: 10 }], 'malformed rows dropped');
    assert.deepEqual([p.indexes.length, p.constraints.length], [1, 1]);
    assert.deepEqual(p.diagnostics, []);
    assert.deepEqual(res.servers[0]?.databases_online, ['inventory', 'sales-eu', 'system']);
    assert.deepEqual(res.servers[0]?.databases_offline, ['history']);
    assert.deepEqual(log.forbiddenCalls, []);
    const shallow = await probeWith(lib, newLog(), [profile('primary', 'inventory')], { rowsFor: scripted() }, false);
    assert.deepEqual(shallow.profiles[0]?.relationship_types, [], 'the shallow probe skips the deep queries');
  }) as Scenario,

  probeShortCircuitsOfflineAndMissingDatabases: (async (lib) => {
    const log = newLog();
    const res = await probeWith(
      lib,
      log,
      [profile('archive', 'history'), profile('regional', 'sales_eu'), profile('other', 'nothing_like_it')],
      { rowsFor: scripted() },
      false,
    );
    const [archive, regional, other] = res.profiles;
    assert.equal(archive?.connection, 'error');
    assert.equal(archive?.diagnostics[0]?.code, 'DATABASE_OFFLINE');
    assert.equal(regional?.connection, 'db_not_found');
    assert.equal(regional?.did_you_mean, 'sales-eu', 'separator-insensitive suggestion');
    assert.equal(other?.did_you_mean, null);
    assert.equal(log.txRuns.length, 1, 'only SHOW DATABASES ran: no query against an offline or missing database');
    assert.equal(res.servers.length, 1, 'server discovery once per URI');
  }) as Scenario,

  probeMergesClusterRowsByDatabaseName: (async (lib) => {
    // A cluster returns one SHOW DATABASES row per hosting server; one online member is enough to serve reads.
    const clustered = [
      { name: 'history', currentStatus: 'offline', default: false },
      { name: 'history', currentStatus: 'starting', default: false },
      { name: 'inventory', currentStatus: 'starting', default: true },
      { name: 'inventory', currentStatus: 'online', default: true },
      { name: 'system', currentStatus: 'online', default: false },
    ];
    const log = newLog();
    const res = await probeWith(
      lib,
      log,
      [profile('primary', 'inventory'), profile('archive', 'history')],
      { rowsFor: scripted({ 'SHOW DATABASES': () => clustered }) },
      false,
    );
    const [primary, archive] = res.profiles;
    assert.equal(primary?.connection, 'ok', 'a database with one online member and one starting member is online');
    assert.deepEqual(primary?.diagnostics, []);
    assert.equal(archive?.connection, 'error', 'a database with no online member is offline');
    assert.equal(archive?.diagnostics[0]?.code, 'DATABASE_OFFLINE');
    assert.deepEqual(res.servers[0]?.databases_online, ['inventory', 'system'], 'each name listed once');
    assert.deepEqual(res.servers[0]?.databases_offline, ['history'], 'no name in both lists');
  }) as Scenario,

  probeClassifiesFailuresAndRedactsDiagnostics: (async (lib) => {
    const cfg = cfgOf({ username: 'svc-reader', password: 'test-password' });
    const unauthorized = codedError('Neo.ClientError.Security.Unauthorized', 'The client is unauthorized: svc-reader / test-password');
    const res = await probeWith(
      lib,
      newLog(),
      [profile('primary', 'inventory'), profile('second', 'inventory'), profile('down', 'inventory', 'bolt://db.example.com:7999')],
      { rowsFor: scripted(), throwOn: (c) => (c.startsWith('SHOW DATABASES') ? unauthorized : null) },
      false,
      cfg,
    );
    for (const p of res.profiles) {
      assert.equal(p.connection, 'auth_failed', `${p.profile_id}: auth failure is not reported as unreachable`);
      assert.ok(!JSON.stringify(p).includes('test-password') && !JSON.stringify(p).includes('svc-reader'), 'diagnostics redacted');
    }
    assert.equal(res.servers.length, 2, 'one entry per distinct server');
    const down = await probeWith(lib, newLog(), [profile('primary', 'inventory')], {
      rowsFor: scripted(),
      throwOn: (c) => (c.startsWith('SHOW DATABASES') ? codedError('ServiceUnavailable', 'connection refused') : null),
    }, false);
    assert.equal(down.profiles[0]?.connection, 'unreachable');
    assert.equal(lib.classifyConnectionError(codedError('ECONNREFUSED', '')), 'unreachable');
    assert.equal(lib.classifyConnectionError(codedError('Neo.ClientError.Database.DatabaseNotFound', '')), 'db_not_found');
    assert.equal(lib.classifyConnectionError(codedError('Something.Else', '')), 'error');
    assert.equal(lib.classifyConnectionError(Object.defineProperty({}, 'code', { get: () => { throw new Error('x'); } })), 'error');
  }) as Scenario,

  probeDegradesPartiallyWhenSchemaListingsFail: (async (lib) => {
    const denied = codedError('Neo.ClientError.Security.Forbidden', 'listing indexes requires a privilege');
    const res = await probeWith(lib, newLog(), [profile('primary', 'inventory')], {
      rowsFor: scripted(),
      throwOn: (c) => (c.startsWith('SHOW INDEXES') ? denied : null),
    }, true);
    const p = res.profiles[0];
    assert.equal(p?.connection, 'ok', 'a failed index listing is recorded, not fatal');
    assert.deepEqual(p?.indexes, []);
    assert.equal(p?.constraints.length, 1, 'the constraint listing still ran');
    assert.deepEqual(p?.diagnostics.map((d) => d.code), ['Neo.ClientError.Security.Forbidden']);
  }) as Scenario,

  probeReportsUnconfiguredProfilesWithoutQuerying: (async (lib) => {
    const log = newLog();
    const res = await probeWith(lib, log, [profile('nowhere', 'inventory', null)], { rowsFor: scripted() }, true);
    assert.equal(res.profiles[0]?.connection, 'unconfigured');
    assert.equal(res.profiles[0]?.uri, '<unconfigured>');
    assert.equal(res.profiles[0]?.diagnostics[0]?.code, 'UNCONFIGURED');
    assert.equal(log.moduleLoads, 0, 'nothing was loaded or queried');
  }) as Scenario,
};
