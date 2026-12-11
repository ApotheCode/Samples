// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-03-01, M-03-02, M-03-04, M-03-05

/**
 * Deterministic LLM error reporting. Business logic should branch on `kind`,
 * never on Anthropic SDK error shapes — that keeps calling code decoupled from any
 * one provider's error taxonomy.
 */
export type LlmErrorKind =
  | 'no_api_key'
  | 'rate_limit'
  | 'server_error'
  | 'timeout'
  | 'cancelled'
  | 'bad_request'
  | 'network'
  | 'unknown';

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status: number | null;
  readonly retriable: boolean;
  constructor(kind: LlmErrorKind, message: string, opts: { status?: number | null; retriable?: boolean } = {}) {
    super(message);
    this.name = 'LlmError';
    this.kind = kind;
    this.status = opts.status ?? null;
    this.retriable = opts.retriable ?? false;
  }
}

const NETWORK_MESSAGE = /fetch failed|ENOTFOUND|ECONNREFUSED|network/i;

/**
 * A connection-level timeout reported without an HTTP status. With its own retries
 * disabled, the SDK turns a connect timeout or its own request timeout into a
 * connection-timeout error ("Request timed out.") that has no `cause`; this is the
 * same text test the SDK applies when it decides an error was a timeout.
 */
const TIMEOUT_MESSAGE = /timed? ?out|ETIMEDOUT/i;

/** How many `cause` links are followed when matching an underlying failure. */
const MAX_CAUSE_DEPTH = 3;

/**
 * True when an error in the `cause` chain of `e` carries a message matching
 * `pattern`. HTTP client libraries commonly wrap the platform's fetch error in
 * their own connection error, whose top-level message ("Connection error.")
 * does not name the underlying failure; the cause does.
 */
function hasCauseMatching(e: unknown, pattern: RegExp): boolean {
  let current: unknown = e;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    if (typeof current !== 'object' || current === null || !('cause' in current)) return false;
    current = current.cause;
    if (current instanceof Error && pattern.test(current.message)) return true;
  }
  return false;
}

/** Map an arbitrary thrown value (SDK error, AbortError, etc.) to a deterministic LlmError. */
export function classifyError(e: unknown, opts: { timedOut?: boolean; cancelled?: boolean } = {}): LlmError {
  if (e instanceof LlmError) return e;
  if (opts.cancelled) return new LlmError('cancelled', 'request cancelled by caller', { retriable: false });
  if (opts.timedOut) return new LlmError('timeout', 'request timed out', { retriable: true });

  const anyE = e as { name?: string; status?: number; message?: string } | null | undefined;
  const name = anyE?.name ?? '';
  const status = typeof anyE?.status === 'number' ? anyE.status : null;
  const message = anyE?.message ?? String(e);

  if (name === 'AbortError') return new LlmError('timeout', 'request aborted', { retriable: true });
  if (status === 429) return new LlmError('rate_limit', `rate limited: ${message}`, { status, retriable: true });
  if (status !== null && status >= 500) return new LlmError('server_error', `server error ${status}: ${message}`, { status, retriable: true });
  if (status !== null && status >= 400) return new LlmError('bad_request', `bad request ${status}: ${message}`, { status, retriable: false });
  if (TIMEOUT_MESSAGE.test(message) || hasCauseMatching(e, TIMEOUT_MESSAGE)) {
    return new LlmError('timeout', `timed out: ${message}`, { retriable: true });
  }
  if (NETWORK_MESSAGE.test(message) || hasCauseMatching(e, NETWORK_MESSAGE)) return new LlmError('network', `network error: ${message}`, { retriable: true });
  return new LlmError('unknown', message, { retriable: false });
}
