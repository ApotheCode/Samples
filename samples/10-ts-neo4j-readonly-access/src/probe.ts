// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-10-18, M-10-19, M-10-20, M-10-30

/**
 * Read-only probe of every configured profile: server reachability, which databases are online, and (with `deep`)
 * schema metadata. Every driver interaction goes through the adapter (executeRead only); every error is reduced to a
 * redacted GraphDiagnostic at this boundary, so no raw Error object or driver payload survives past this file.
 */
import type { Neo4jReadAdapter } from './adapter.ts';
import { sanitizeUriForReport, toDiagnostic, type GraphConfig, type GraphDiagnostic } from './config.ts';

export type ConnectionStatus = 'ok' | 'unconfigured' | 'unreachable' | 'auth_failed' | 'db_not_found' | 'error';

export interface ProfileProbe {
  profile_id: string;
  configured: boolean;
  /** Sanitised (<scheme>://<host>:<port>), never the raw value. */
  uri: string;
  database: string | null;
  connection: ConnectionStatus;
  server_agent: string | null;
  node_count: number | null;
  rel_count: number | null;
  did_you_mean: string | null;
  labels: string[];
  relationship_types: string[];
  label_counts: { label: string; node_count: number }[];
  indexes: Record<string, unknown>[];
  constraints: Record<string, unknown>[];
  diagnostics: GraphDiagnostic[];
}

export interface ServerProbe {
  /** Sanitised. */
  uri: string;
  reachable: boolean;
  /**
   * Databases with at least one row whose currentStatus is 'online' (never fabricated). In a cluster SHOW DATABASES
   * returns one row per hosting server, so names are merged: one online member is enough to serve reads.
   */
  databases_online: string[];
  /** Databases that exist on the server but have no row whose currentStatus is 'online'. */
  databases_offline: string[];
  diagnostics: GraphDiagnostic[];
}

export interface GraphProbeResult {
  servers: ServerProbe[];
  profiles: ProfileProbe[];
}

/** Maps a driver or socket error code to a connection status. Unknown codes are 'error', never 'ok'. */
export function classifyConnectionError(err: unknown): ConnectionStatus {
  let code = '';
  try {
    code = String((err as { code?: unknown } | null)?.code ?? '');
  } catch {
    return 'error';
  }
  if (code === 'ServiceUnavailable' || code === 'SessionExpired' || code.startsWith('ECONN') || code === 'ENOTFOUND') {
    return 'unreachable';
  }
  if (code === 'Neo.ClientError.Security.Unauthorized' || code === 'Neo.ClientError.Security.AuthenticationRateLimit') {
    return 'auth_failed';
  }
  if (code === 'Neo.ClientError.Database.DatabaseNotFound') return 'db_not_found';
  return 'error';
}

/** Normalises database names so a configured `sales_eu` matches a live `sales-eu` for the did-you-mean hint. */
function normalizeDbName(name: string): string {
  return name.toLowerCase().replace(/[-_]+/g, '-');
}

function suggestDbName(wanted: string, online: readonly string[]): string | null {
  const target = normalizeDbName(wanted);
  const hit = online.find((o) => normalizeDbName(o) === target);
  return hit && hit !== wanted ? hit : null;
}

/**
 * Probe every configured profile (read-only). `deep` adds relationship types, label counts, indexes and constraints.
 * Server-scope discovery (SHOW DATABASES against `system`) runs once per URI; a profile whose database is offline or
 * absent is short-circuited instead of spending the transaction retry window on a query that cannot succeed.
 */
export async function probeGraph(adapter: Neo4jReadAdapter, config: GraphConfig, opts: { deep: boolean }): Promise<GraphProbeResult> {
  const servers = new Map<string, ServerProbe>();
  const serverFailures = new Map<string, ConnectionStatus>();
  const profiles: ProfileProbe[] = [];

  for (const profile of config.profiles) {
    const uri = sanitizeUriForReport(profile.uri);
    const probe: ProfileProbe = {
      profile_id: profile.profile_id,
      configured: adapter.available(profile),
      uri,
      database: profile.database,
      connection: 'unconfigured',
      server_agent: null,
      node_count: null,
      rel_count: null,
      did_you_mean: null,
      labels: [],
      relationship_types: [],
      label_counts: [],
      indexes: [],
      constraints: [],
      diagnostics: [],
    };
    profiles.push(probe);
    if (!probe.configured) {
      probe.diagnostics.push({ code: 'UNCONFIGURED', message: adapter.health(profile).reason });
      continue;
    }
    const database = profile.database ?? '';

    let server = servers.get(uri);
    let serverFailure = serverFailures.get(uri) ?? null;
    if (!server) {
      server = { uri, reachable: false, databases_online: [], databases_offline: [], diagnostics: [] };
      servers.set(uri, server);
      try {
        const shown = await adapter.runNamed(profile, 'showDatabases');
        server.reachable = true;
        const named = shown.rows
          .map((r) => ({ name: String(r['name'] ?? ''), status: String(r['currentStatus'] ?? '').toLowerCase() }))
          .filter((r) => r.name.length > 0);
        // One row per database per hosting server: merge by name, so a database with an online member is online even
        // while another member is still starting, and no name can appear in both lists.
        const online = new Set(named.filter((r) => r.status === 'online').map((r) => r.name));
        const offline = new Set(named.filter((r) => !online.has(r.name)).map((r) => r.name));
        server.databases_online = [...online].sort();
        server.databases_offline = [...offline].sort();
      } catch (err) {
        serverFailure = classifyConnectionError(err);
        serverFailures.set(uri, serverFailure);
        server.diagnostics.push(toDiagnostic(err, config));
      }
    }

    if (!server.reachable) {
      // Preserve the real failure class: a reachable server with bad credentials is auth_failed, not 'unreachable'.
      probe.connection = serverFailure === 'auth_failed' ? 'auth_failed' : serverFailure === 'error' ? 'error' : 'unreachable';
      probe.diagnostics.push(...server.diagnostics);
      continue;
    }
    if (server.databases_offline.includes(database)) {
      probe.connection = 'error';
      probe.diagnostics.push({
        code: 'DATABASE_OFFLINE',
        message: `database '${database}' exists on ${uri} but is not online; no query was attempted`,
      });
      continue;
    }
    if (!server.databases_online.includes(database)) {
      probe.connection = 'db_not_found';
      probe.did_you_mean = suggestDbName(database, server.databases_online);
      probe.diagnostics.push({
        code: 'DB_NOT_FOUND',
        message: `database '${database}' is not online on ${uri}` + (probe.did_you_mean ? `; did you mean '${probe.did_you_mean}'?` : ''),
      });
      continue;
    }

    try {
      const ping = await adapter.runNamed(profile, 'ping');
      probe.server_agent = ping.server_agent;
      const nodes = await adapter.runNamed(profile, 'nodeCount');
      const rels = await adapter.runNamed(profile, 'relCount');
      const nodeCount = nodes.rows[0]?.['node_count'];
      const relCount = rels.rows[0]?.['rel_count'];
      probe.node_count = typeof nodeCount === 'number' ? nodeCount : null;
      probe.rel_count = typeof relCount === 'number' ? relCount : null;
      const labels = await adapter.runNamed(profile, 'labels');
      probe.labels = labels.rows.map((r) => String(r['label'] ?? '')).filter(Boolean).sort();
      if (opts.deep) {
        const rt = await adapter.runNamed(profile, 'relationshipTypes');
        probe.relationship_types = rt.rows.map((r) => String(r['relationshipType'] ?? '')).filter(Boolean).sort();
        const lc = await adapter.runNamed(profile, 'labelCounts');
        probe.label_counts = lc.rows
          .filter((r) => typeof r['label'] === 'string' && typeof r['node_count'] === 'number')
          .map((r) => ({ label: r['label'] as string, node_count: r['node_count'] as number }));
        // Index and constraint listings may need privileges a reader lacks: a failure is recorded, not fatal.
        const idx = await adapter.runNamed(profile, 'showIndexes').catch((err: unknown) => {
          probe.diagnostics.push(toDiagnostic(err, config));
          return null;
        });
        if (idx) probe.indexes = idx.rows;
        const cons = await adapter.runNamed(profile, 'showConstraints').catch((err: unknown) => {
          probe.diagnostics.push(toDiagnostic(err, config));
          return null;
        });
        if (cons) probe.constraints = cons.rows;
      }
      probe.connection = 'ok';
    } catch (err) {
      probe.connection = classifyConnectionError(err);
      probe.diagnostics.push(toDiagnostic(err, config));
    }
  }

  return {
    servers: [...servers.values()].sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0)),
    profiles,
  };
}
