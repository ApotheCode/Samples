// @provenance sanitised-adaptation
// @origin research-ingestion
// @changes M-03-54, M-03-63

// Bounded retry with backoff: transient classification, jittered backoff and the
// retry loop. Fully deterministic: every sleeper and random source is injected, so
// no real time passes and no network is touched.

import { describe, expect, it } from 'vitest';
import { delay } from '../src/async';
import {
  DEFAULT_RETRY,
  HttpStatusError,
  MAX_DELAY_MS,
  backoffDelayMs,
  isTransient,
  withRetry,
  type RetryPolicy,
  type Sleeper,
} from '../src/retry';

/** Sleeper that only records — elapsed time is irrelevant to these tests. */
function makeRecordingSleeper(): { sleep: Sleeper; calls: number[] } {
  const calls: number[] = [];
  return { sleep: (ms) => { calls.push(ms); return Promise.resolve(); }, calls };
}

function httpError(status: number, url = 'https://example.org/page'): HttpStatusError {
  return new HttpStatusError(status, `${url} returned HTTP ${status}`);
}

async function captureRejection(fn: () => Promise<unknown>): Promise<{ threw: boolean; err: unknown }> {
  try {
    await fn();
    return { threw: false, err: undefined };
  } catch (err) {
    return { threw: true, err };
  }
}

const full = (): number => 1;
const zero = (): number => 0;

describe('isTransient: HTTP statuses', () => {
  it('treats 408, 429 and 5xx as transient', () => {
    for (const status of [408, 429, 500, 502, 503, 504, 529, 599]) {
      expect(isTransient(httpError(status)), `HTTP ${status}`).toBe(true);
    }
  });

  it('treats other 4xx as decisions, never retried', () => {
    for (const status of [400, 401, 403, 404, 410, 418, 451]) {
      expect(isTransient(httpError(status)), `HTTP ${status}`).toBe(false);
    }
  });

  it('reads the typed status, not the message text', () => {
    // The message mentions 503, but the status is 404: the status decides.
    expect(isTransient(new HttpStatusError(404, 'upstream said 503'))).toBe(false);
    // A four-digit or fractional status is not a valid HTTP status.
    expect(isTransient(new HttpStatusError(5030, 'x'))).toBe(false);
    expect(isTransient(new HttpStatusError(503.5, 'x'))).toBe(false);
    expect(isTransient(new HttpStatusError(Number.NaN, 'x'))).toBe(false);
  });
});

describe('isTransient: network-layer errors', () => {
  it('treats network failures as transient', () => {
    for (const msg of [
      'read ECONNRESET',
      'connect ETIMEDOUT 192.0.2.1:443',
      'getaddrinfo ENOTFOUND example.org',
      'getaddrinfo EAI_AGAIN example.org',
      'connect ECONNREFUSED 127.0.0.1:443',
      'socket hang up',
      'fetch failed',
      'network error while reading body',
    ]) {
      expect(isTransient(new Error(msg)), msg).toBe(true);
    }
    expect(isTransient(new Error('Fetch Failed'))).toBe(true); // case-insensitive
    expect(isTransient(new TypeError('fetch failed'))).toBe(true); // Error subclasses match
  });

  it('does not retry a caller abort (regression: P03-D03)', () => {
    // The source matched "aborted" in the message regardless of who aborted, so a
    // deliberate AbortController.abort() was retried as if it were a network hiccup.
    const ctrl = new AbortController();
    ctrl.abort();
    expect(ctrl.signal.reason).toBeInstanceOf(Error);
    expect(isTransient(ctrl.signal.reason)).toBe(false);
    expect(isTransient(new DOMException('This operation was aborted', 'AbortError'))).toBe(false);
  });

  it('does not retry an AbortError whose message would otherwise read as a network failure (regression: P03-D03)', () => {
    // The message matches the network pattern and does not contain "aborted", so only
    // the AbortError name check keeps this caller abort from being retried.
    expect(isTransient(new DOMException('network request cancelled by the caller', 'AbortError'))).toBe(false);
    const named = Object.assign(new Error('fetch failed: cancelled by the caller'), { name: 'AbortError' });
    expect(isTransient(named)).toBe(false);
  });

  it('does not retry an error that only says "aborted" (regression: P03-D12)', () => {
    // The package's own delay() rejects with Error("aborted") when its signal fires.
    // The bare word "aborted" in the message regex made that caller abort transient.
    expect(isTransient(new Error('aborted'))).toBe(false);
    expect(isTransient(new Error('The operation was aborted'))).toBe(false);
  });

  it('recognises a network failure by its error code', () => {
    // Node.js reports a peer reset during a response body as Error("aborted") with
    // code ECONNRESET: the code, not the text, says it was the network.
    const reset = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
    expect(isTransient(reset)).toBe(true);
    for (const code of ['ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']) {
      expect(isTransient(Object.assign(new Error('x'), { code })), code).toBe(true);
    }
    expect(isTransient(Object.assign(new Error('x'), { code: 'EACCES' }))).toBe(false);
  });

  it('treats unrelated errors and non-Error values as non-transient', () => {
    expect(isTransient(new Error('boom'))).toBe(false);
    expect(isTransient(new Error(''))).toBe(false);
    expect(isTransient('ECONNRESET')).toBe(false);
    expect(isTransient(null)).toBe(false);
    expect(isTransient(undefined)).toBe(false);
    expect(isTransient({ code: 'ECONNRESET' })).toBe(false);
    expect(isTransient(503)).toBe(false);
  });
});

describe('backoffDelayMs', () => {
  it('is 0 at the full-jitter floor', () => {
    for (const attempt of [1, 2, 3, 8]) expect(backoffDelayMs(attempt, DEFAULT_RETRY, zero)).toBe(0);
  });

  it('doubles per attempt up to the policy ceiling', () => {
    expect([1, 2, 3, 4, 5, 9].map((a) => backoffDelayMs(a, DEFAULT_RETRY, full))).toEqual([1000, 2000, 4000, 8000, 15_000, 15_000]);
  });

  it('scales and floors the ceiling by the jitter value', () => {
    expect(backoffDelayMs(3, DEFAULT_RETRY, () => 0.5)).toBe(2000);
    expect(backoffDelayMs(1, DEFAULT_RETRY, () => 0.9)).toBe(900);
  });

  it('uses DEFAULT_RETRY when no policy is given', () => {
    expect(backoffDelayMs(1, undefined, full)).toBe(DEFAULT_RETRY.baseDelayMs);
  });

  it('stays within [0, policy.maxDelayMs] for every attempt and jitter value', () => {
    for (let a = 1; a <= 12; a++) {
      for (const j of [0, 0.25, 0.5, 0.75, 0.999999, 1]) {
        const d = backoffDelayMs(a, DEFAULT_RETRY, () => j);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(DEFAULT_RETRY.maxDelayMs);
      }
    }
  });

  it('respects a custom policy', () => {
    const tight: RetryPolicy = { maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 250 };
    expect([1, 2, 3, 4].map((a) => backoffDelayMs(a, tight, full))).toEqual([100, 200, 250, 250]);
  });

  it('stays 0 for a zero base even when 2^(attempt-1) overflows (regression: P03-D21)', () => {
    const noBase: RetryPolicy = { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 15_000 };
    expect(backoffDelayMs(1100, noBase, full)).toBe(0);
  });

  it('rejects delays that are not integers in [0, MAX_DELAY_MS] (regression: P03-D21)', () => {
    for (const bad of [
      { baseDelayMs: -1000, maxDelayMs: 15_000 },
      { baseDelayMs: 1.5, maxDelayMs: 15_000 },
      { baseDelayMs: Number.NaN, maxDelayMs: 15_000 },
      { baseDelayMs: 1000, maxDelayMs: 1e12 },
      { baseDelayMs: 1000, maxDelayMs: MAX_DELAY_MS + 1 },
      { baseDelayMs: 1000, maxDelayMs: Number.POSITIVE_INFINITY },
    ]) {
      expect(() => backoffDelayMs(1, { maxAttempts: 3, ...bad }, full), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(backoffDelayMs(40, { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: MAX_DELAY_MS }, full)).toBe(MAX_DELAY_MS);
  });
});

describe('withRetry', () => {
  it('returns the value of a first-try success without sleeping', async () => {
    const rec = makeRecordingSleeper();
    const seen: number[] = [];
    const out = await withRetry((attempt) => { seen.push(attempt); return Promise.resolve('ok'); },
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full });
    expect(out).toEqual({ value: 'ok', attempts: 1, waitedMs: 0 });
    expect(rec.calls).toEqual([]);
    expect(seen).toEqual([1]);
  });

  it('retries one transient failure and reports the wait', async () => {
    const rec = makeRecordingSleeper();
    const seen: number[] = [];
    const onRetry: { attempt: number; delayMs: number; status: number | null }[] = [];
    const out = await withRetry((attempt) => {
      seen.push(attempt);
      if (attempt === 1) return Promise.reject(httpError(503));
      return Promise.resolve(attempt * 10);
    }, {
      policy: DEFAULT_RETRY,
      sleep: rec.sleep,
      random: full,
      onRetry: (attempt, delayMs, err) => {
        onRetry.push({ attempt, delayMs, status: err instanceof HttpStatusError ? err.status : null });
      },
    });
    expect(out).toEqual({ value: 20, attempts: 2, waitedMs: 1000 });
    expect(rec.calls).toEqual([1000]);
    expect(seen).toEqual([1, 2]);
    expect(onRetry).toEqual([{ attempt: 1, delayMs: 1000, status: 503 }]);
  });

  it('stops when the caller aborts a delay() inside fn (regression: P03-D12)', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const rec = makeRecordingSleeper();
    let calls = 0;
    await expect(withRetry(() => { calls++; return delay(10, ctrl.signal); },
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full })).rejects.toThrow('aborted');
    expect(calls).toBe(1);
    expect(rec.calls).toEqual([]);
  });

  it('retries network errors the same way, with growing backoff', async () => {
    const rec = makeRecordingSleeper();
    const out = await withRetry((attempt) => attempt < 3 ? Promise.reject(new Error('fetch failed')) : Promise.resolve('recovered'),
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full });
    expect(out.attempts).toBe(3);
    expect(rec.calls).toEqual([1000, 2000]);
    expect(out.waitedMs).toBe(3000);
  });

  it('never retries a non-transient error and propagates it unchanged', async () => {
    for (const failure of [httpError(404), new Error('not a hiccup'), 'plain string failure']) {
      const rec = makeRecordingSleeper();
      let calls = 0;
      // The string case deliberately rejects with a non-Error value: withRetry must
      // propagate whatever was thrown, unchanged.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- non-Error rejection is the input under test
      const r = await captureRejection(() => withRetry(() => { calls++; return Promise.reject(failure); },
        { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full }));
      expect(r.threw).toBe(true);
      expect(r.err).toBe(failure);
      expect(calls).toBe(1);
      expect(rec.calls).toEqual([]);
    }
  });

  it('rethrows the LAST error after exhausting maxAttempts, without sleeping after it', async () => {
    const rec = makeRecordingSleeper();
    const thrown: HttpStatusError[] = [];
    const r = await captureRejection(() => withRetry((attempt) => {
      const e = httpError(500, `https://example.org/attempt-${attempt}`);
      thrown.push(e);
      return Promise.reject(e);
    }, { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full }));
    expect(r.threw).toBe(true);
    expect(thrown).toHaveLength(3);
    expect(r.err).toBe(thrown[2]);
    expect(rec.calls).toEqual([1000, 2000]);
  });

  it('makes exactly one attempt when maxAttempts is 1', async () => {
    const rec = makeRecordingSleeper();
    let calls = 0;
    const single: RetryPolicy = { maxAttempts: 1, baseDelayMs: 1000, maxDelayMs: 15_000 };
    const r = await captureRejection(() => withRetry(() => { calls++; return Promise.reject(httpError(429)); },
      { policy: single, sleep: rec.sleep, random: full }));
    expect(r.threw).toBe(true);
    expect(calls).toBe(1);
    expect(rec.calls).toEqual([]);
  });

  it('uses an explicit retryAfterMs value instead of the backoff', async () => {
    const rec = makeRecordingSleeper();
    const out = await withRetry((attempt) => attempt === 1 ? Promise.reject(httpError(429)) : Promise.resolve('done'),
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full, retryAfterMs: () => 5000 }); // backoff would be 1000
    expect(rec.calls).toEqual([5000]);
    expect(out).toEqual({ value: 'done', attempts: 2, waitedMs: 5000 });
  });

  it('falls back to the backoff when retryAfterMs returns null', async () => {
    const rec = makeRecordingSleeper();
    await withRetry((attempt) => attempt === 1 ? Promise.reject(httpError(503)) : Promise.resolve('done'),
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full, retryAfterMs: () => null });
    expect(rec.calls).toEqual([1000]);
  });

  it('retries immediately, without calling the sleeper, when retryAfterMs returns 0', async () => {
    const rec = makeRecordingSleeper();
    const out = await withRetry((attempt) => attempt === 1 ? Promise.reject(httpError(503)) : Promise.resolve('done'),
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full, retryAfterMs: () => 0 });
    expect(rec.calls).toEqual([]);
    expect(out).toEqual({ value: 'done', attempts: 2, waitedMs: 0 });
  });

  it('passes the failing error to the retryAfterMs hook', async () => {
    const rec = makeRecordingSleeper();
    const seen: unknown[] = [];
    const failure = httpError(429, 'https://example.org/rate-limited');
    await withRetry((attempt) => attempt === 1 ? Promise.reject(failure) : Promise.resolve(1), {
      policy: DEFAULT_RETRY, sleep: rec.sleep, random: full,
      retryAfterMs: (err) => { seen.push(err); return 250; },
    });
    expect(seen).toEqual([failure]);
    expect(rec.calls).toEqual([250]);
  });

  it('clamps an explicit retryAfterMs value to policy.maxDelayMs', async () => {
    // A hook returning a raw header value must not bypass the policy ceiling and
    // stall a run for a minute against a 15 s policy.
    const rec = makeRecordingSleeper();
    const out = await withRetry((attempt) => attempt === 1 ? Promise.reject(httpError(429)) : Promise.resolve('done'),
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full, retryAfterMs: () => 60_000 });
    expect(rec.calls).toEqual([15_000]);
    expect(out.waitedMs).toBe(15_000);
  });

  it('falls back to the backoff when retryAfterMs returns NaN (regression: P03-D21)', async () => {
    const rec = makeRecordingSleeper();
    const out = await withRetry((attempt) => attempt === 1 ? Promise.reject(httpError(503)) : Promise.resolve('done'),
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full, retryAfterMs: () => Number.NaN });
    expect(rec.calls).toEqual([1000]);
    expect(out).toEqual({ value: 'done', attempts: 2, waitedMs: 1000 });
  });

  it('clamps an infinite retryAfterMs value to policy.maxDelayMs', async () => {
    const rec = makeRecordingSleeper();
    await withRetry((attempt) => attempt === 1 ? Promise.reject(httpError(429)) : Promise.resolve('done'),
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full, retryAfterMs: () => Number.POSITIVE_INFINITY });
    expect(rec.calls).toEqual([15_000]);
  });

  it('accumulates every honoured delay in waitedMs', async () => {
    const rec = makeRecordingSleeper();
    const out = await withRetry((attempt) => attempt < 3 ? Promise.reject(httpError(503)) : Promise.resolve(attempt),
      { policy: DEFAULT_RETRY, sleep: rec.sleep, random: full, retryAfterMs: () => 250 });
    expect(out).toEqual({ value: 3, attempts: 3, waitedMs: 500 });
    expect(rec.calls).toEqual([250, 250]);
  });

  it('rejects an invalid attempt budget with a descriptive Error instead of calling fn', async () => {
    for (const maxAttempts of [0, -1, 1.5, Number.NaN]) {
      let calls = 0;
      const policy: RetryPolicy = { maxAttempts, baseDelayMs: 1000, maxDelayMs: 15_000 };
      const r = await captureRejection(() => withRetry(() => { calls++; return Promise.resolve('never'); }, { policy }));
      expect(calls).toBe(0);
      expect(r.err).toBeInstanceOf(Error);
      expect((r.err as Error).message).toMatch(/maxAttempts must be a positive integer/);
    }
  });

  it('rejects an invalid delay policy instead of calling fn (regression: P03-D21)', async () => {
    for (const policy of [
      { maxAttempts: 3, baseDelayMs: -1000, maxDelayMs: 15_000 },
      { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 1e12 },
    ]) {
      let calls = 0;
      const r = await captureRejection(() => withRetry(() => { calls++; return Promise.resolve('never'); }, { policy }));
      expect(calls).toBe(0);
      expect(r.err).toBeInstanceOf(RangeError);
      expect((r.err as Error).message).toMatch(/withRetry: (baseDelayMs|maxDelayMs) must be an integer/);
    }
  });
});
