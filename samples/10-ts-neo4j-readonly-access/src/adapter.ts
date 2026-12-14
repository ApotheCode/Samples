// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-10-13, M-10-14, M-10-15, M-10-16, M-10-17, M-10-29, M-10-32, M-10-33, M-10-34, M-10-37

/**
 * Read-only graph adapter: every graph read goes through here.
 *
 * Transaction-safety contract (enforced and tested):
 *  - every query runs inside a driver-MANAGED READ transaction:
 *    `session({ database, defaultAccessMode: READ }).executeRead(work, { timeout })`;
 *  - the work callback is self-contained and re-entrant (`tx => tx.run(cypher, params)`, no state outside the
 *    callback), so the driver's transparent retry (executeRead re-invokes the callback on transient failures) can never
 *    duplicate or leak partial rows;
 *  - NO `session.run` (auto-commit), NO `executeWrite` / `writeTransaction`, NO `driver.getServerInfo` /
 *    `verifyConnectivity` / `executeQuery`: the server agent string comes from the executeRead result summary instead;
 *  - bounded: a per-attempt transaction timeout (queryTimeoutMs); driver-level connectionTimeout and
 *    connectionAcquisitionTimeout (connectTimeoutMs) and maxTransactionRetryTime (maxRetryTimeMs); rows bounded by the
 *    mandatory LIMITs in the registry Cypher and by client-side truncation at maxRows;
 *  - fail-closed: unknown query names, mutation text, unconfigured profiles and malformed or unknown parameters are
 *    rejected BEFORE any driver module loads or any session exists;
 *  - deterministic: multi-row registry queries carry ORDER BY; integer params are clamped and marshalled through the
 *    driver's int(), because a plain JavaScript number is sent as a float and the server rejects `LIMIT $x`;
 *  - secrets: this module never logs. It throws raw driver errors upward only to callers that own the redaction
 *    choke-point (toDiagnostic in config.ts), as probe.ts does.
 *
 * Authorisation boundary: the privileges the server grants the database user the application connects as. Only a
 * user whose roles carry read privileges alone makes writes impossible; the deployer configures that user, and this
 * adapter neither creates nor checks it. The READ access mode, the registry and the
 * guard are defence in depth: they route reads and catch this adapter's own mistakes (the registry and guard before any
 * I/O, the access mode at the server), but the access mode is declared by the client, and none of them binds other
 * code that holds the same credentials.
 *
 * The driver module is injected (`moduleLoader`) and loaded lazily, on the first query that passes every gate
 * (name, guard, profile and parameter validation). A rejected load or driver creation is not cached; the next call
 * retries it. Tests run entirely on fakes; an application passes a loader that imports the official driver package
 * (see README).
 */
import { assertReadOnlyCypher, GraphGuardError } from './guard.ts';
import { READ_QUERY_REGISTRY, type RegistryEntry } from './registry.ts';
import type { GraphConfig, GraphProfileConfig } from './config.ts';

/** Minimal structural view of the driver surface the adapter uses. */
export interface GraphSessionLike {
  executeRead<T>(work: (tx: GraphTxLike) => Promise<T> | T, config?: { timeout?: unknown }): Promise<T>;
  close(): Promise<void>;
}
export interface GraphTxLike {
  run(cypher: string, params?: Record<string, unknown>): Promise<GraphResultLike>;
}
export interface GraphResultLike {
  records: Array<{ keys: readonly (string | number | symbol)[]; get(key: string): unknown }>;
  summary?: { server?: { agent?: string | null } };
}
export interface GraphDriverLike {
  session(config: { database?: string; defaultAccessMode?: unknown }): GraphSessionLike;
  close(): Promise<void>;
}
export interface GraphModuleLike {
  driver(uri: string, auth: unknown, config?: Record<string, unknown>): GraphDriverLike;
  auth: { basic(user: string, pass: string): unknown };
  int(value: number): unknown;
  session: { READ: unknown };
}

export interface RunNamedResult {
  rows: Record<string, unknown>[];
  truncated: boolean;
  server_agent: string | null;
}

export interface Neo4jReadAdapterOptions {
  config: GraphConfig;
  /**
   * Loads the driver module. Called only after a query has passed every gate (known name, guard, configured profile
   * and parameter validation), once per adapter while loads succeed: a successful load is reused, and concurrent
   * callers share a pending one. After a load rejects, the next query that passes the gates calls it again.
   */
  moduleLoader: () => Promise<GraphModuleLike>;
  /** Test-only registry override (used to prove guard-before-session). */
  registry?: Readonly<Record<string, RegistryEntry>>;
}

export interface Neo4jReadAdapter {
  available(profile: GraphProfileConfig): boolean;
  /** Presence-only reason: never contains a secret or a raw URI. */
  health(profile: GraphProfileConfig): { available: boolean; reason: string };
  runNamed(profile: GraphProfileConfig, queryName: string, params?: Record<string, unknown>): Promise<RunNamedResult>;
  close(): Promise<void>;
}

/**
 * Stores `value` under `key` as an own, enumerable, writable data property of `target`.
 *
 * Keys here are database-derived (property keys, map keys, column aliases) and any string is legal, including
 * `__proto__`. Plain assignment `target['__proto__'] = value` on an ordinary object calls the inherited `__proto__`
 * setter instead: an object or null value replaces the target's prototype and any other primitive is ignored, so
 * the key is lost from Object.keys and JSON.stringify. defineProperty creates the property for every name alike. The
 * targets stay ordinary objects (prototype Object.prototype), not null-prototype objects, so the public types,
 * deep-equality checks and JSON serialisation behave as for any plain object; an own key such as `toString` then
 * shadows the inherited method, so results are to be read as data (Object.keys, Object.hasOwn, JSON), not through
 * inherited methods.
 */
function setOwnData(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * Convert driver values (driver Integers, bigints, nested arrays and objects) to plain JSON with sorted keys. Every own
 * enumerable string key is kept as an own data property, whatever its name (see setOwnData).
 */
export function normalizeGraphValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  const anyVal = value as { toNumber?: () => number; inSafeRange?: () => boolean; toString: () => string };
  if (typeof anyVal.toNumber === 'function' && typeof anyVal.inSafeRange === 'function') {
    return anyVal.inSafeRange() ? anyVal.toNumber() : anyVal.toString();
  }
  if (Array.isArray(value)) return value.map(normalizeGraphValue);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      setOwnData(out, k, normalizeGraphValue((value as Record<string, unknown>)[k]));
    }
    return out;
  }
  return String(value);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

export function createNeo4jReadAdapter(options: Neo4jReadAdapterOptions): Neo4jReadAdapter {
  const cfg = options.config;
  const registry = options.registry ?? READ_QUERY_REGISTRY;
  const loadModule = options.moduleLoader;
  // Driver cache: one driver per URI (profiles share servers). Per-call state lives entirely in local variables.
  // Both caches hold promises, so callers that arrive while a load or a creation is pending share it. A promise that
  // rejects is dropped from its cache (if it is still the cached one), so a later call retries instead of receiving the
  // same failure on every later call; callers already waiting on it see that failure. The loader's result is
  // wrapped in Promise.resolve, so a loader that returns any thenable (not only a native Promise) is adopted as await
  // would adopt it; the loader is still called synchronously, so concurrent first callers still share one load.
  // A successful module load is kept for the life of the adapter (close() does not reset it); drivers are kept until
  // close().
  const drivers = new Map<string, Promise<GraphDriverLike>>();
  let modulePromise: Promise<GraphModuleLike> | null = null;

  const getModule = (): Promise<GraphModuleLike> => {
    if (modulePromise === null) {
      const pending = Promise.resolve(loadModule());
      modulePromise = pending;
      pending.catch(() => {
        if (modulePromise === pending) modulePromise = null;
      });
    }
    return modulePromise;
  };

  const getDriver = async (uri: string): Promise<GraphDriverLike> => {
    let entry = drivers.get(uri);
    if (!entry) {
      const pending = getModule().then((m) =>
        m.driver(uri, m.auth.basic(cfg.username ?? '', cfg.password ?? ''), {
          connectionTimeout: cfg.connectTimeoutMs,
          connectionAcquisitionTimeout: cfg.connectTimeoutMs,
          maxTransactionRetryTime: cfg.maxRetryTimeMs,
        }),
      );
      drivers.set(uri, pending);
      pending.catch(() => {
        if (drivers.get(uri) === pending) drivers.delete(uri);
      });
      entry = pending;
    }
    return entry;
  };

  const available = (profile: GraphProfileConfig): boolean =>
    !!profile.uri && !!profile.database && profile.credentials_present;

  const health = (profile: GraphProfileConfig): { available: boolean; reason: string } => {
    if (!profile.uri) return { available: false, reason: 'GRAPH_URI not configured' };
    if (!profile.database) {
      return { available: false, reason: `no database configured for profile '${profile.profile_id}'` };
    }
    if (!profile.credentials_present) {
      return { available: false, reason: 'missing credentials: GRAPH_USERNAME and GRAPH_PASSWORD' };
    }
    return { available: true, reason: 'configured (connectivity not yet probed)' };
  };

  /**
   * Pure parameter validation, run BEFORE the driver module loads: types, unknown names, array caps and clamped
   * integers. Integers are returned as plain numbers here and marshalled through the driver's int() afterwards.
   */
  const validateParams = (entry: RegistryEntry, params: Record<string, unknown>): Record<string, string | number | string[]> => {
    const out: Record<string, string | number | string[]> = {};
    for (const [name, type] of Object.entries(entry.params)) {
      const raw = params[name];
      if (type === 'string') {
        if (typeof raw !== 'string' || raw.length === 0) {
          throw new GraphGuardError(`param '${name}' must be a non-empty string`);
        }
        out[name] = raw;
      } else if (type === 'int') {
        // The adapter (not the caller) owns the bound.
        out[name] = clampInt(raw, 1, cfg.maxRows, cfg.maxRows);
      } else {
        if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) {
          throw new GraphGuardError(`param '${name}' must be a string array`);
        }
        out[name] = (raw as string[]).slice(0, cfg.maxRows);
      }
    }
    // Own properties only: an inherited name such as 'constructor' or 'toString' is not a declared parameter.
    const unknown = Object.keys(params).filter((k) => !Object.hasOwn(entry.params, k));
    if (unknown.length > 0) throw new GraphGuardError(`unknown param(s): ${unknown.sort().join(', ')}`);
    return out;
  };

  /** Marshals validated parameters for the driver: a plain JavaScript number is sent as a float, and the server
   * rejects a float in `LIMIT $x`, so declared integers go through the driver's int(). */
  const marshalParams = (
    entry: RegistryEntry,
    valid: Record<string, string | number | string[]>,
    mod: GraphModuleLike,
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(valid)) {
      out[name] = entry.params[name] === 'int' ? mod.int(value as number) : value;
    }
    return out;
  };

  const runNamed = async (
    profile: GraphProfileConfig,
    queryName: string,
    params: Record<string, unknown> = {},
  ): Promise<RunNamedResult> => {
    // ---- fail-closed gates, all BEFORE any driver, session or transaction exists ----
    // Own properties only: 'toString' or '__proto__' must not resolve to something inherited from Object.prototype.
    const entry = Object.hasOwn(registry, queryName) ? registry[queryName] : undefined;
    if (!entry) throw new GraphGuardError(`unknown query '${queryName}' (not in the read-only registry)`);
    assertReadOnlyCypher(entry.cypher);
    if (!available(profile)) throw new GraphGuardError(`profile '${profile.profile_id}' is not configured: ${health(profile).reason}`);
    const valid = validateParams(entry, params);

    const mod = await getModule();
    const marshalled = marshalParams(entry, valid, mod);
    const driver = await getDriver(profile.uri ?? '');
    const database = entry.scope === 'server' ? 'system' : (profile.database ?? '');
    const session = driver.session({ database, defaultAccessMode: mod.session.READ });
    try {
      // Self-contained, re-entrant work callback: a retried attempt re-runs tx.run and returns a fresh result, and
      // nothing accumulates outside it.
      const result = await session.executeRead((tx) => tx.run(entry.cypher, marshalled), { timeout: cfg.queryTimeoutMs });
      const records = result.records ?? [];
      const truncated = records.length > cfg.maxRows;
      const rows = records.slice(0, cfg.maxRows).map((rec) => {
        const row: Record<string, unknown> = {};
        for (const key of rec.keys) {
          if (typeof key === 'string') setOwnData(row, key, normalizeGraphValue(rec.get(key)));
        }
        return row;
      });
      return {
        rows,
        truncated,
        server_agent: typeof result.summary?.server?.agent === 'string' ? result.summary.server.agent : null,
      };
    } finally {
      await session.close();
    }
  };

  const close = async (): Promise<void> => {
    const open = [...drivers.values()];
    drivers.clear();
    await Promise.all(open.map((p) => p.then((d) => d.close()).catch(() => undefined)));
  };

  return { available, health, runNamed, close };
}
