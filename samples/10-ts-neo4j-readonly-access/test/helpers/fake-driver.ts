// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-10-21, M-10-22

/**
 * A fully fake driver module: no database, no network. It records every call the adapter makes, simulates the
 * driver-managed retry loop of executeRead, and turns every forbidden entry point (auto-commit `session.run`, write
 * transactions, explicit transactions, connection-level calls) into a recorded failure.
 */
import type { GraphConfig, GraphModuleLike, GraphProfileConfig, GraphResultLike } from '../../src/index.ts';

export interface CallLog {
  driverConfigs: Record<string, unknown>[];
  sessions: { database?: string; defaultAccessMode?: unknown }[];
  executeReadConfigs: ({ timeout?: unknown } | undefined)[];
  txRuns: { cypher: string; params: Record<string, unknown> }[];
  workInvocations: number;
  closedSessions: number;
  closedDrivers: number;
  moduleLoads: number;
  forbiddenCalls: string[];
}

export function newLog(): CallLog {
  return {
    driverConfigs: [], sessions: [], executeReadConfigs: [], txRuns: [], workInvocations: 0,
    closedSessions: 0, closedDrivers: 0, moduleLoads: 0, forbiddenCalls: [],
  };
}

export const FAKE_AGENT = 'Neo4j/5.0.0-fake';
export const READ_MODE = 'READ_MODE';

export function resultOf(rows: Record<string, unknown>[], agent: string = FAKE_AGENT): GraphResultLike {
  return {
    records: rows.map((row) => ({ keys: Object.keys(row), get: (k: string) => row[k] })),
    summary: { server: { agent } },
  };
}

export interface FakeOpts {
  rowsFor?: (cypher: string, params: Record<string, unknown>) => Record<string, unknown>[];
  /**
   * Simulates a transient failure AFTER the first attempt's work callback has run to completion (a commit that fails
   * with a retryable error): the driver then invokes the callback again. A callback that keeps state outside itself
   * would see the first attempt's rows twice.
   */
  failFirstCommit?: boolean;
  throwOn?: (cypher: string) => Error | null;
}

function forbidden(log: CallLog, name: string): () => never {
  return () => {
    log.forbiddenCalls.push(name);
    throw new Error(`${name} must never be called by the read adapter`);
  };
}

export function fakeModule(log: CallLog, opts: FakeOpts = {}): GraphModuleLike {
  return {
    auth: { basic: (_u: string, _p: string) => ({ scheme: 'basic' }) },
    int: (value: number) => ({ fakeDriverInteger: true, value }),
    session: { READ: READ_MODE },
    driver: (_uri, _auth, config) => {
      log.driverConfigs.push(config ?? {});
      const driver = {
        session: (cfg: { database?: string; defaultAccessMode?: unknown }) => {
          log.sessions.push(cfg);
          let attempts = 0;
          return {
            executeRead: async <T>(work: (tx: { run: (c: string, p?: Record<string, unknown>) => Promise<GraphResultLike> }) => Promise<T> | T, config?: { timeout?: unknown }): Promise<T> => {
              log.executeReadConfigs.push(config);
              // Driver-managed retry loop: re-invokes the work callback on a retryable error, at most three attempts.
              for (;;) {
                attempts += 1;
                log.workInvocations += 1;
                try {
                  const value = await work({
                    run: async (cypher, params = {}) => {
                      const custom = opts.throwOn?.(cypher);
                      if (custom) throw custom;
                      log.txRuns.push({ cypher, params });
                      return resultOf(opts.rowsFor?.(cypher, params) ?? [{ ok: 1 }]);
                    },
                  });
                  if (opts.failFirstCommit && attempts === 1) {
                    const e = new Error('transient commit failure') as Error & { code: string };
                    e.code = 'SessionExpired';
                    throw e;
                  }
                  return value;
                } catch (e) {
                  if ((e as { code?: string }).code === 'SessionExpired' && attempts < 3) continue;
                  throw e;
                }
              }
            },
            run: forbidden(log, 'session.run'),
            executeWrite: forbidden(log, 'session.executeWrite'),
            writeTransaction: forbidden(log, 'session.writeTransaction'),
            readTransaction: forbidden(log, 'session.readTransaction'),
            beginTransaction: forbidden(log, 'session.beginTransaction'),
            close: async () => {
              log.closedSessions += 1;
            },
          };
        },
        close: async () => {
          log.closedDrivers += 1;
        },
        executeQuery: forbidden(log, 'driver.executeQuery'),
        getServerInfo: forbidden(log, 'driver.getServerInfo'),
        verifyConnectivity: forbidden(log, 'driver.verifyConnectivity'),
      };
      return driver as unknown as ReturnType<GraphModuleLike['driver']>;
    },
  };
}

/** A loader that counts how often the adapter loads the driver module. */
export function loaderFor(log: CallLog, opts: FakeOpts = {}): () => Promise<GraphModuleLike> {
  return async () => {
    log.moduleLoads += 1;
    return fakeModule(log, opts);
  };
}

/** A complete configuration with neutral values; the password is a placeholder that is never sent anywhere. */
export function cfgOf(over: Partial<GraphConfig> = {}): GraphConfig {
  return {
    profiles: [],
    queryTimeoutMs: 15000,
    connectTimeoutMs: 8000,
    maxRetryTimeMs: 15000,
    maxRows: 200,
    username: 'neo4j',
    password: 'fake-password',
    warnings: [],
    ...over,
  };
}

export const PRIMARY: GraphProfileConfig = {
  profile_id: 'primary',
  uri: 'bolt://localhost:7687',
  database: 'inventory',
  credentials_present: true,
};
