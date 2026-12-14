// @provenance sanitised-adaptation
// @origin research-ingestion
// @changes M-03-20, M-03-21, M-03-22, M-03-23, M-03-24, M-03-25, M-03-26, M-03-57, M-03-65

// Bounded retry with exponential backoff and full jitter, and the classification
// of which failures are transient.
//
// DESIGN NOTES
//   - Retry covers only transient conditions: HTTP 408, 429 and 5xx, and
//     network-layer errors. 408 (Request Timeout) is included because the server
//     gave up waiting for this request, so a fresh attempt can succeed. Any other
//     4xx is a policy answer, not a hiccup, and is never retried.
//   - An error named AbortError is a caller's decision to stop and is never retried.
//     Nor is any other error whose message merely says "aborted" (such as the
//     rejection of ./async delay() when its signal fires): a bare "aborted" does not
//     say who aborted. A connection the peer reset is recognised by its error code.
//   - Backoff uses full jitter so concurrent workers do not retry in lock-step.
//   - A server-supplied Retry-After is used only when the caller passes the
//     `retryAfterMs` hook (for example one built on parseRetryAfterMs in
//     ./rateLimiter). The hook's value is clamped to [0, policy.maxDelayMs], so a
//     server that asks for a longer wait than the policy ceiling is retried sooner
//     than it asked. A NaN from the hook counts as "no value" and the backoff applies.
//   - The policy's delays must be integers in [0, MAX_DELAY_MS], the largest delay a
//     Node.js timer honours; a longer timer would fire after 1 ms.
//   - withRetry re-runs `fn` and knows nothing about what it does. A failure such as a
//     timeout, a reset connection or a 5xx can arrive after the server has acted on the
//     request, so wrapping a non-idempotent operation (a POST that creates or charges
//     for something) can run it more than once. Wrap only operations that are safe to
//     repeat, or make them safe, for example with an idempotency key the server honours.
//   - There is no overall deadline. With a random source that returns values in
//     [0, 1), as Math.random does, the total wait is at most (maxAttempts - 1) *
//     maxDelayMs, plus the time the attempts themselves take. backoffDelayMs does
//     not clamp the jittered value, so an injected random of 1 or more can exceed
//     maxDelayMs on a wait.
//   - Per-host request spacing is a separate concern, handled by ./rateLimiter.

export type Sleeper = (ms: number) => Promise<void>;

export const realSleep: Sleeper = (ms) => new Promise(res => setTimeout(res, ms));

/**
 * A failed HTTP exchange, with the status carried as a typed field.
 *
 * Transient-status classification reads `status` directly rather than parsing it
 * back out of the message text.
 */
export class HttpStatusError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
  }
}

export type RetryPolicy = {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
};

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 15_000 };

/** Largest delay a Node.js timer honours (2^31-1 ms). A longer one fires after 1 ms. */
export const MAX_DELAY_MS = 2_147_483_647;

/** Throws a RangeError unless the policy's delays are integers in [0, MAX_DELAY_MS]. */
function assertValidDelays(policy: RetryPolicy, caller: string): void {
  for (const name of ["baseDelayMs", "maxDelayMs"] as const) {
    const v = policy[name];
    if (!Number.isInteger(v) || v < 0 || v > MAX_DELAY_MS) {
      throw new RangeError(`${caller}: ${name} must be an integer in [0, ${String(MAX_DELAY_MS)}] (got ${String(v)})`);
    }
  }
}

/** Error codes of network-layer failures that a fresh attempt can recover from. */
const NETWORK_ERROR_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED",
]);

/**
 * Which failures are worth another attempt.
 *
 * Deliberately narrow: an HTTP status outside 408/429/5xx is a decision, and
 * retrying it would be both pointless and rude.
 */
export function isTransient(err: unknown): boolean {
  if (err instanceof HttpStatusError) {
    const status = err.status;
    if (!Number.isInteger(status)) return false;
    return status === 408 || status === 429 || (status >= 500 && status <= 599);
  }
  if (err instanceof Error) {
    // A caller-initiated abort (AbortController.abort()) is not a hiccup.
    if (err.name === "AbortError") return false;
    // Node.js reports a peer that reset the connection mid-response as
    // Error("aborted") with code ECONNRESET, so the code is checked as well as the text.
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) return true;
    // Network-layer failures: DNS, reset, socket timeouts.
    return /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket hang up|network|fetch failed/i
      .test(err.message);
  }
  return false;
}

/**
 * Exponential backoff with full jitter, clamped to the policy ceiling.
 * Throws a RangeError for a policy whose delays are not integers in [0, MAX_DELAY_MS].
 */
export function backoffDelayMs(
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY,
  random: () => number = Math.random,
): number {
  assertValidDelays(policy, "backoffDelayMs");
  // A zero base stays zero: 0 * 2^n is NaN once 2^n overflows to Infinity.
  const exp = policy.baseDelayMs === 0
    ? 0
    : Math.min(policy.baseDelayMs * Math.pow(2, attempt - 1), policy.maxDelayMs);
  // Full jitter: spreads retries so concurrent workers do not resynchronise.
  return Math.floor(random() * exp);
}

export type RetryOutcome<T> = {
  value: T;
  attempts: number;
  waitedMs: number;
};

/**
 * Run `fn` with bounded retry. Non-transient errors propagate immediately —
 * fail fast on decisions, be patient only with hiccups.
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: {
    policy?: RetryPolicy;
    sleep?: Sleeper;
    random?: () => number;
    /** Optional hook so callers can surface a Retry-After from the failure. */
    retryAfterMs?: (err: unknown) => number | null;
    onRetry?: (attempt: number, delayMs: number, err: unknown) => void;
  } = {},
): Promise<RetryOutcome<T>> {
  const policy = opts.policy ?? DEFAULT_RETRY;
  // Without this check a non-positive attempt budget would skip the loop entirely
  // and then rethrow an uninitialised `lastErr`, rejecting with literal `undefined`
  // and no Error, message or stack to diagnose. Fail loudly instead.
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
    throw new Error(`withRetry: maxAttempts must be a positive integer (got ${policy.maxAttempts})`);
  }
  assertValidDelays(policy, "withRetry");
  const sleep = opts.sleep ?? realSleep;
  let waitedMs = 0;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    try {
      const value = await fn(attempt);
      return { value, attempts: attempt, waitedMs };
    } catch (err) {
      lastErr = err;
      if (!isTransient(err) || attempt === policy.maxAttempts) throw err;
      const hookMs = opts.retryAfterMs?.(err) ?? null;
      // NaN is "no value", not a delay: Math.min and Math.max pass NaN through, so it
      // would otherwise mean an immediate retry and a NaN waitedMs.
      const explicit = hookMs === null || Number.isNaN(hookMs) ? null : hookMs;
      // Clamp an explicit Retry-After to the policy ceiling. A hook returning a
      // raw header value would otherwise bypass maxDelayMs entirely and could
      // stall a run for a minute against a 15s policy.
      const delay = explicit !== null
        ? Math.min(Math.max(explicit, 0), policy.maxDelayMs)
        : backoffDelayMs(attempt, policy, opts.random);
      opts.onRetry?.(attempt, delay, err);
      if (delay > 0) await sleep(delay);
      waitedMs += delay;
    }
  }
  throw lastErr;
}
