// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-10-08, M-10-09, M-10-10, M-10-11, M-10-12

/**
 * Read-only graph access: profile configuration, validation and secret hygiene.
 *
 * Profiles map named graph corpora to (uri, database) pairs read from an environment map. Fail-open on boot,
 * fail-closed on action: nothing here throws when settings are absent or invalid; the adapter refuses to act instead.
 * Invalid numeric settings fall back to their defaults and are reported by KEY NAME in `warnings`, never by value,
 * because a mis-pasted secret would otherwise surface in the warning.
 *
 * SECRETS ARE NEVER SERIALISED. The password lives only inside GraphConfig (never on a report object); URIs are
 * reduced to <scheme>://<host>:<port> before they may appear anywhere; and every error message destined for a report or a
 * CLI passes the redaction choke-point (`toDiagnostic`).
 */

/** One named graph corpus (a database on some server). */
export interface GraphProfileConfig {
  profile_id: string;
  /** Raw bolt/neo4j URI (may contain userinfo): NEVER serialise; sanitise first. */
  uri: string | null;
  database: string | null;
  credentials_present: boolean;
}

export interface GraphConfig {
  profiles: GraphProfileConfig[];
  /** Per-transaction-attempt server-side timeout (ms). */
  queryTimeoutMs: number;
  /** Driver connection and pool-acquisition timeout (ms). */
  connectTimeoutMs: number;
  /** Managed-transaction retry window (ms): bounds the total retries of executeRead. */
  maxRetryTimeMs: number;
  /** Client-side row truncation cap (server-side LIMITs are the first bound). */
  maxRows: number;
  /** NEVER serialised. */
  username: string | null;
  /** NEVER serialised. */
  password: string | null;
  /** Settings that were present but invalid or out of range, by key name only. */
  warnings: string[];
}

/** A profile the application knows about. Its environment keys are derived from `id`. */
export interface GraphProfileSpec {
  id: string;
  /** Database used when GRAPH_DATABASE_<ID> is absent; null means "unconfigured until set". */
  defaultDatabase?: string | null;
}

export type EnvMap = Readonly<Record<string, string | undefined>>;

const PROFILE_ID = /^[a-z][a-z0-9_]{0,39}$/;

/** Non-empty trimmed value, or null. */
function envOrNull(env: EnvMap, key: string): string | null {
  const v = env[key];
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

/**
 * A bounded integer setting. Absent or blank: the default, silently. A decimal integer outside [min, max]: clamped,
 * with a warning. Anything else (signs, decimals, exponents, hex, trailing text): the default, with a warning.
 */
export function readBoundedInt(env: EnvMap, key: string, fallback: number, min: number, max: number, warnings: string[]): number {
  const raw = envOrNull(env, key);
  if (raw === null) return fallback;
  if (!/^\d{1,9}$/.test(raw)) {
    warnings.push(`${key}: not a decimal integer; using the default ${fallback}`);
    return fallback;
  }
  const n = Number(raw);
  if (n < min || n > max) {
    const clamped = Math.min(max, Math.max(min, n));
    warnings.push(`${key}: outside ${min}..${max}; using ${clamped}`);
    return clamped;
  }
  return n;
}

/**
 * Builds the configuration from an environment map (pass `process.env` in an application, a literal map in tests).
 * Keys: GRAPH_URI (shared), GRAPH_URI_<ID> (per profile), GRAPH_DATABASE_<ID>, GRAPH_USERNAME, GRAPH_PASSWORD and the
 * numeric limits below. Throws only for an invalid profile list, which is a programming error, not configuration.
 */
export function loadGraphConfig(env: EnvMap, specs: readonly GraphProfileSpec[]): GraphConfig {
  const seen = new Set<string>();
  for (const s of specs) {
    if (!PROFILE_ID.test(s.id)) throw new TypeError(`invalid profile id '${s.id}': lower-case letters, digits and _ only`);
    if (seen.has(s.id)) throw new TypeError(`duplicate profile id '${s.id}'`);
    seen.add(s.id);
  }
  const warnings: string[] = [];
  const username = envOrNull(env, 'GRAPH_USERNAME');
  const password = envOrNull(env, 'GRAPH_PASSWORD');
  const baseUri = envOrNull(env, 'GRAPH_URI');
  const profiles: GraphProfileConfig[] = specs.map((s) => {
    const suffix = s.id.toUpperCase();
    const uri = envOrNull(env, `GRAPH_URI_${suffix}`) ?? baseUri;
    const database = envOrNull(env, `GRAPH_DATABASE_${suffix}`) ?? s.defaultDatabase ?? null;
    return { profile_id: s.id, uri, database, credentials_present: !!(username && password) };
  });
  return {
    profiles,
    queryTimeoutMs: readBoundedInt(env, 'GRAPH_QUERY_TIMEOUT_MS', 15000, 1000, 120000, warnings),
    connectTimeoutMs: readBoundedInt(env, 'GRAPH_CONNECT_TIMEOUT_MS', 8000, 1000, 60000, warnings),
    maxRetryTimeMs: readBoundedInt(env, 'GRAPH_MAX_RETRY_TIME_MS', 15000, 0, 60000, warnings),
    maxRows: readBoundedInt(env, 'GRAPH_MAX_ROWS', 200, 1, 2000, warnings),
    username,
    password,
    warnings,
  };
}

/**
 * Reduce a URI to `<scheme>://<host>:<port>` for reports and diagnostics. Drops userinfo, path and query. Fail-closed:
 * anything unparseable becomes a fixed placeholder, and the raw string is never echoed.
 */
export function sanitizeUriForReport(uri: string | null): string {
  if (!uri) return '<unconfigured>';
  try {
    const u = new URL(uri);
    const port = u.port !== '' ? u.port : '7687';
    if (!u.hostname) return '<unparseable-uri>';
    return `${u.protocol}//${u.hostname}:${port}`;
  } catch {
    return '<unparseable-uri>';
  }
}

const URI_SHAPED = /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s'"`)\]]+/g;
export const MAX_DIAGNOSTIC_CHARS = 300;

/**
 * Redaction choke-point for ANY text that may reach a report, markdown, health reason or CLI output:
 * (1) every configured secret value is replaced, (2) every URI-shaped substring is re-sanitised (this covers driver
 * errors that echo the full connection URI, including forms that carry a user name and password before the host), (3) output is truncated.
 * Fail-closed: if redaction itself throws, the text is dropped entirely.
 */
export function redactText(text: string, config: GraphConfig): string {
  try {
    // Scrub secret VALUES first, while they are still contiguous: a password containing a URI-terminator character
    // (space, quote, ')' or ']') would otherwise be bisected by the URI regex, and its tail would survive the scrub.
    // The placeholder is alphanumeric so a secret inside URI userinfo still parses as a URL and is then dropped by the
    // URI rewrite. The stock username 'neo4j' is NOT scrubbed: it is the server's universal default, and scrubbing it
    // would mangle legitimate mentions of the 'neo4j' database or 'Neo4j/x.y' agent strings.
    const PLACEHOLDER = 'X9REDACTEDSECRETX9';
    let out = text;
    const secrets = [config.password];
    if (config.username && config.username.toLowerCase() !== 'neo4j') secrets.push(config.username);
    for (const secret of secrets) {
      if (secret && secret.length > 0) out = out.split(secret).join(PLACEHOLDER);
    }
    out = out.replace(URI_SHAPED, (m) => sanitizeUriForReport(m));
    out = out.split(PLACEHOLDER).join('[redacted]');
    if (out.length > MAX_DIAGNOSTIC_CHARS) out = `${out.slice(0, MAX_DIAGNOSTIC_CHARS)}…`;
    return out;
  } catch {
    return '<diagnostic suppressed: redaction failed>';
  }
}

export interface GraphDiagnostic {
  code: string;
  message: string;
}

/** Error and driver codes are identifier-shaped (Neo.ClientError.…, ECONNREFUSED). */
const SAFE_CODE = /^[A-Za-z0-9._-]{1,120}$/;

/**
 * The ONLY way an Error may enter a report: code plus redacted message. Stack, cause and any nested driver payloads
 * are dropped, never serialised. The code is accepted only when identifier-shaped; anything else (which could smuggle
 * a raw URI or free text) collapses to 'ERROR'. It never throws: it is called inside catch blocks, and a thrown value
 * whose properties or string conversion throw (a null-prototype object, a hostile getter) becomes a fixed diagnostic.
 */
export function toDiagnostic(err: unknown, config: GraphConfig): GraphDiagnostic {
  try {
    const anyErr = err as { code?: unknown; message?: unknown } | null;
    const code = typeof anyErr?.code === 'string' && SAFE_CODE.test(anyErr.code) ? anyErr.code : 'ERROR';
    const raw = typeof anyErr?.message === 'string' ? anyErr.message : String(err);
    return { code, message: redactText(raw, config) };
  } catch {
    return { code: 'ERROR', message: '<diagnostic suppressed: unreadable error value>' };
  }
}
