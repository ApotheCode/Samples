# Reliable API integration

Retry, backoff, timeouts, cancellation, error classification and per-host rate limiting for calls to a third-party API. The main example wraps the Anthropic TypeScript SDK (`@anthropic-ai/sdk` 0.106.0).

## Engineering problem

A server-side feature that calls an LLM API, such as one behind a web application, has to cope with rate limits (429), overload (529), other 5xx responses, dropped connections, slow responses and users who cancel. Retrying blindly turns one refusal into several and can get a client's address blocked. Not retrying makes every brief upstream fault visible to users. The client must:

- tell transient failures from final answers;
- wait between attempts, and respect the server's `Retry-After`;
- bound each attempt with a timeout;
- stop immediately when the caller cancels;
- pace requests per host, including when calls run concurrently;
- do all of this in a way that tests can check without real waiting or network access.

## Implementation approach

| Module | Responsibility |
| --- | --- |
| `src/claudeProvider.ts` | `ClaudeTextProvider.generate()`: a Messages API call with a per-attempt timeout (`AbortSignal.timeout`) merged with the caller's signal (`AbortSignal.any`), and classified retry with exponential backoff. A `Retry-After` header can lengthen the backoff (capped at 60 s). SDK-internal retries are turned off (`maxRetries: 0`), so the provider owns the retry policy and logs every attempt. The SDK is loaded lazily. |
| `src/errors.ts` | `LlmError` with a `kind` (`rate_limit`, `server_error`, `timeout`, `cancelled`, `bad_request`, `network`, `no_api_key`, `unknown`) and a `retriable` flag. `classifyError()` maps SDK errors, abort errors, connection timeouts and network failures to these kinds, including failures wrapped in an error `cause`. |
| `src/async.ts` | `delay(ms, signal)`: an abortable sleep that clears both its timer and its listener. |
| `src/rateLimiter.ts` | `makeHostRateLimiter()`: per-host spacing with slot reservation, so concurrent callers queue rather than burst, including during and after a 429 cooldown. Also contains `parseRetryAfterMs()` (delta-seconds or an exact RFC 9110 HTTP-date, clamped, and `null` distinct from `0`) and `shouldRetry(status)`. |
| `src/retry.ts` | `withRetry()`: a generic bounded retry with full-jitter backoff (`backoffDelayMs`), an optional Retry-After hook, validated policy values, and `isTransient()`, which classifies a typed `HttpStatusError` and network errors (by message or error code). |
| `src/index.ts` | Public exports. |

Configuration is injected through the constructor:

```ts
const provider = new ClaudeTextProvider({
  apiKey: key,             // the caller reads its own secret store; the provider reads no environment variables
  model: 'example-model',  // placeholder: choose your model
  timeoutMs: 30_000,
  maxRetries: 3,
});
const { text } = await provider.generate({ prompt, signal: request.signal });
```

## Design decisions and trade-offs

- **The provider owns retries, not the SDK.** Retrying in one place gives a single logged and testable policy. The cost is that SDK features tied to its own retry loop are not used.
- **Backoff in the provider is deterministic** (`baseDelayMs * 2^(attempt-1)`, capped at the Node.js timer limit of 2^31-1 ms, and raised to `Retry-After` when that is longer). This makes the durations exact in tests, but concurrent clients can retry in lock-step. `retry.ts` shows the full-jitter alternative.
- **There are two retry classifications.** `shouldRetry` (429 and 5xx) decides when the limiter adds a host-wide cooldown. `isTransient` (408, 429, 5xx and network errors) decides per-request retry in `withRetry`. `classifyError` treats 408 as non-retriable. All three behaviours are documented and pinned by tests.
- **Retry-After is clamped.** `parseRetryAfterMs` caps it at 60 s, and `withRetry` caps a hook's value at `policy.maxDelayMs`. A hostile or mistaken header therefore cannot stall a run, at the cost of sometimes retrying earlier than the server asked.
- **Retry-After parsing is strict.** Only an all-digit delta-seconds value or an exact HTTP-date (IMF-fixdate, or the obsolete RFC 850 and asctime forms) is accepted. Anything else, including a valid date with extra text, is `null` ("nothing usable"), never `0` ("go now"). A 429 with an unusable header gets the 5 s fail-closed cooldown.
- **Pacing can only get stricter.** The effective delay is the maximum of a hard floor, the configured floor and any `Crawl-delay`. A later, shorter cooldown never shortens one that is already in force.
- **There is no environment fallback for the API key.** An absent or empty key makes the provider unavailable (fail closed). Tests do not depend on `process.env` or on test order.
- **The SDK client's credentials, host and log level are pinned.** The provider builds the SDK client with the injected key, the injected base URL (or `https://api.anthropic.com`), no bearer token and the `warn` log level, so `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_LOG` have no effect. (At the `debug` level the SDK prints every request body, prompts included.) The SDK still adds the headers named in `ANTHROPIC_CUSTOM_HEADERS`, but the `x-api-key` and `Authorization` headers are set explicitly, so that variable cannot replace the key or add a bearer token.
- **Configuration errors fail fast.** The constructor throws `TypeError` for an empty model and `RangeError` for a non-integer value or one outside its range: `timeoutMs` 1 to 2^31-1, `baseDelayMs` 0 to 2^31-1, `maxRetries` 0 to 100, and `maxTokens` at least 1.

## Retry-After and retry safety

`ClaudeTextProvider.generate()` follows this policy. The tests in `test/claudeProvider.test.ts` ("Retry-After policy" and "retry safety") pin it.

| Failure | Retried? | Wait before the next attempt |
| --- | --- | --- |
| 429 (`rate_limit`) | yes | `max(exponential, Retry-After)` |
| 500 and above, including 529 (`server_error`; there is no upper bound at 599) | yes | `max(exponential, Retry-After)` |
| Per-attempt timeout, the SDK's connection-timeout error, an `AbortError` that neither signal caused, or a status-less error whose message (or a `cause` up to three levels down) matches the timeout pattern (`timeout`) | yes | exponential |
| Network failure matched by message or `cause` (`fetch failed`, `ENOTFOUND`, `ECONNREFUSED`, `network`), which is how the SDK reports a dropped connection (`network`) | yes | exponential |
| Caller abort, before or during an attempt or during a backoff (`cancelled`) | no | none |
| Any other 4xx, including 408 and 409 (`bad_request`) | no, except one resend without `temperature` after a 400 that rejects it, which does not use the retry budget | none |
| Anything else (`unknown`), for example an empty text response, or an error that only carries the code `ECONNRESET` and a message such as `socket hang up` | no | none |

- *Exponential* is `baseDelayMs * 2^(attempt-1)`, capped at 2^31-1 ms, with no jitter.
- *Retry-After* is read from the error's headers and parsed by `parseRetryAfterMs` at the injected clock. Delta-seconds (all digits, surrounding whitespace allowed) and an exact HTTP-date (IMF-fixdate, RFC 850 or asctime) are accepted, and the result is capped at 60 s. A missing header, `0`, a negative, fractional, signed or exponent value, a list such as `5, 10`, text, a date with extra text, an impossible date and a date in the past all leave the exponential backoff in force. A header can therefore lengthen the wait but never shorten it, and it is never honoured beyond 60 s. The `retry-after-ms` header is not read.
- There is no overall deadline. With `maxRetries: n`, a call makes at most `n + 1` attempts (`n + 2` when the resend without `temperature` happens), each bounded by `timeoutMs`, and waits at most `n` times, each at most `max(exponential, 60 s)`. With the defaults (3 retries, 1 s base, 180 s timeout) and no temperature resend, that is at most 4 attempts of 180 s and 3 waits of 60 s, 15 minutes in all. Pass `signal: AbortSignal.timeout(ms)` for an overall bound.

**Retry safety.** A Messages API call is a POST that is not idempotent, and the provider sends no idempotency key. A timeout, a dropped connection or a 5xx can occur after the API has accepted and processed the request. The retry then sends the identical request body again, so the same generation can run, and be billed, more than once, and any result of the earlier attempt is lost. A 429 or 529 says the request was refused rather than processed, so retrying it is not expected to duplicate work, but the provider does not rely on that distinction. `healthCheck()` goes through the same path. Callers that cannot accept a duplicate should set `maxRetries: 0` and handle failures themselves. `withRetry` in `src/retry.ts` re-runs whatever function it is given, so the same caution applies to any non-idempotent operation wrapped in it; with a random source that returns values in [0, 1), as `Math.random` does, its total wait is at most `(maxAttempts - 1) * maxDelayMs` (the jittered delay is not clamped, so an injected `random` of 1 or more can exceed it).

## Correctness and reliability mechanisms

- Cancellation is checked before any retry, and the backoff sleep is itself abortable. A caller abort during a backoff ends with `kind: 'cancelled'` and no further request.
- A timeout is classified as `timeout` (retriable) and a caller abort as `cancelled` (not retriable), using the state of the signals rather than the error text.
- The response text is the concatenation of all `text` blocks. A response with no text is an error.
- The limiter reserves a slot for each caller before it awaits, and re-checks for a cooldown that arrives while it sleeps (with a bounded number of passes). A caller whose slot falls inside such a cooldown reserves a new slot behind the cooldown and behind every slot already taken, so callers stay at least the delay apart.
- `withRetry` and `backoffDelayMs` reject a policy whose `baseDelayMs` or `maxDelayMs` is not an integer from 0 to 2^31-1 ms (`RangeError`). A `NaN` from the Retry-After hook counts as no value, so the backoff applies.
- Defects fixed in this copy. Each has a test that fails against the code before the fix (details in `provenance.json`, ids `P03-Dnn`):
  - an overflowing `Retry-After` digit string read as "absent" (P03-D07);
  - a `Retry-After` of junk text, or a date followed by other text, read as "go now" (P03-D20);
  - concurrent limiter callers fired together when a 429 cooldown ended (P03-D17);
  - only `content[0]` was read (P03-D06);
  - a caller abort was retried as a network error: an `AbortError` (P03-D03), or a plain error whose message only says "aborted" (P03-D12);
  - the provider depended on the environment (P03-D04, P03-D05), and the SDK client it built still took its host and a bearer token from `ANTHROPIC_*` variables (P03-D10), let `ANTHROPIC_CUSTOM_HEADERS` replace the key or add a bearer token (P03-D18), and let `ANTHROPIC_LOG=debug` print prompts (P03-D19);
  - the SDK's `APIConnectionError` (with a network cause) and its connection-timeout error were classified as non-retriable (P03-D08, P03-D09);
  - a provider timeout or backoff above the timer limit fired after 1 ms (P03-D11);
  - `withRetry` accepted a `NaN` hook value and unvalidated policy delays, giving immediate retries or `NaN` waits (P03-D21);
  - a mixed-case `Retry-After` key in a plain header record was ignored (P03-D22). This one was introduced in this copy, not in the source; the real SDK passes a case-insensitive `Headers` object.
- Documentation corrections with no behaviour change (P03-D01, P03-D02): comments that disagreed with the code about 408 and about how `Retry-After` is used in `withRetry`. The tests for those behaviours pin unchanged behaviour and also pass against the source code, so they are not regression tests.
- Tests are hermetic. The SDK client is faked, and clocks and sleepers are injected or fake. The integration test runs the real SDK against `http.createServer` on 127.0.0.1 with an ephemeral port. The server returns 429 with `Retry-After`, then 529, then a valid Messages response, and also drops a connection. The test checks the request count, the headers and the recorded backoff durations. Other cases set `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_CUSTOM_HEADERS` and `ANTHROPIC_LOG=debug`, and check the key, the absence of an `Authorization` header and that no prompt is printed. A further test replaces the SDK's default export with a recording subclass, builds a provider with no injected base URL while `ANTHROPIC_BASE_URL` points at a loopback server, and checks that the loopback server receives nothing and that the provider passed the pinned options. The concurrency tests drive 24 `acquire()` calls through a fake clock whose sleeps overlap, and assert the minimum gap between issue times around a 429 cooldown.

Known limitations:

- The timeout applies to each attempt; there is no overall deadline (P03-D15). Pass `signal: AbortSignal.timeout(ms)` to bound the whole call; a deadline set this way surfaces as kind `cancelled`, because any abort of the caller's signal is treated as cancellation.
- The provider's backoff has no jitter (P03-D14), so concurrent clients can retry in lock-step. `backoffDelayMs` in `retry.ts` shows full jitter.
- `classifyError` treats 408 and 409 as non-retriable `bad_request`, while `isTransient` treats 408 as transient (P03-D13). A test pins this.
- `healthCheck()` makes a real, billable request (`maxTokens: 1`) through `generate()`, so it uses the normal retry policy: it can send up to `maxRetries + 1` requests, takes no signal, and is bounded only by the per-attempt timeout and the backoff.
- Requests are not streamed, and the SDK's own timeout is left at its default. If that timeout fires before `timeoutMs`, the SDK's connection-timeout error is classified as a retriable `timeout`. Very large `maxTokens` values can be rejected by the SDK's non-streaming guard.
- `ANTHROPIC_CUSTOM_HEADERS` can still add or change request headers other than `x-api-key` and `Authorization`, for example `anthropic-version`.
- The limiter's `acquire()` cannot be cancelled, and its per-host map is never evicted (P03-D16). This suits batch jobs but not an unbounded set of hosts in a long-lived server.
- A limiter caller displaced by a cooldown re-joins the back of the queue, so it can be served after callers that arrived later.
- `classifyError` recognises network failures and timeouts by message pattern (on the error and up to three `cause` levels), so its matching is broad. A status-less error whose message says "timed out" is retried.
- The temperature fallback detects the rejection from the error text.

## Provenance

Origins: `ai-content-engine` and `research-ingestion` (see `docs/PROVENANCE_CONVENTIONS.md`). `provenance.json` records each file's classification and origin, each modification (`M-03-xx`), the defects (`P03-Dnn`) and the exclusions; the exact source references are retained privately by the owner.

| File | Classification | Origin |
| --- | --- | --- |
| `src/async.ts` | extracted-verbatim | `ai-content-engine` (async utilities) |
| `src/errors.ts` | sanitised-adaptation | `ai-content-engine` (LLM error classification) |
| `src/types.ts` | sanitised-adaptation | `ai-content-engine` (provider types and logger interface) |
| `src/claudeProvider.ts` | sanitised-adaptation | `ai-content-engine` (text provider) |
| `src/rateLimiter.ts` | sanitised-adaptation | `ai-content-engine` (per-host rate limiter) |
| `src/retry.ts` | sanitised-adaptation | `research-ingestion` (retry half of a request-pacing module) |
| `src/index.ts` | new | |
| `test/claudeProvider.test.ts` | sanitised-adaptation | `ai-content-engine` (transport tests and one no-key test), plus new tests |
| `test/errors.test.ts` | sanitised-adaptation | `ai-content-engine` (one classification test), plus new tests |
| `test/rateLimiter.test.ts` | sanitised-adaptation | `ai-content-engine` (fake clock and rate-limiter tests), plus new tests |
| `test/retry.test.ts` | sanitised-adaptation | `research-ingestion` (generic retry tests), plus new tests |
| `test/async.test.ts` | new | |
| `test/integration.sdk.test.ts` | new | |
| `test/sdkClientWiring.test.ts` | new | |
| `package.json`, `tsconfig.json`, `vitest.config.ts`, `eslint.config.mjs` | new | |

Excluded: the rest of the source modules around these files, and the parts of the source test suites that test excluded code. `provenance.json` counts the excluded source files by origin and reason; the file-level register is retained privately by the owner.

## Build and test

From this directory (dependencies are installed at the workspace root):

```sh
npx tsc --noEmit -p tsconfig.json
npx eslint .
npx vitest run
```

No test needs network access beyond the 127.0.0.1 loopback server, and no test needs an API key. `vitest.config.ts` sets `NO_PROXY` for loopback, so a proxy configured in the environment cannot intercept those requests.
