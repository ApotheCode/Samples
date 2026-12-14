// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-03-50, M-03-51, M-03-61, M-03-66

import Anthropic, { APIConnectionTimeoutError } from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { ClaudeTextProvider, DEFAULT_BASE_URL, MAX_RETRIES_LIMIT, MAX_TIMER_MS, sdkClientOptions } from '../src/claudeProvider';
import type { ClaudeProviderConfig, MessageRequestBody, MessageResponseLike, MessagesClient } from '../src/claudeProvider';
import { LlmError } from '../src/errors';
import type { Logger } from '../src/types';

const KEY = 'test-key-not-a-secret';
const MODEL = 'example-model';

type Create = (body: MessageRequestBody, opts: { signal: AbortSignal }) => Promise<MessageResponseLike>;

function client(create: Create): MessagesClient {
  return { messages: { create } };
}

interface Harness {
  provider: ClaudeTextProvider;
  /** Every backoff the provider asked for, in order. */
  sleeps: number[];
}

/** Builds a provider over a fake client. Backoff sleeps are recorded and resolve at once. */
function provider(c: MessagesClient, opts: Partial<ClaudeProviderConfig> = {}, logger?: Logger): Harness {
  const sleeps: number[] = [];
  const p = new ClaudeTextProvider(
    {
      apiKey: KEY,
      model: MODEL,
      clientFactory: () => Promise.resolve(c),
      baseDelayMs: 1,
      maxRetries: 0,
      timeoutMs: 5000,
      sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); },
      now: () => 0,
      ...opts,
    },
    logger,
  );
  return { provider: p, sleeps };
}

const ok = (text = 'hello', usage = { input_tokens: 5, output_tokens: 3 }): MessageResponseLike => ({
  content: [{ type: 'text', text }],
  usage,
});

/** An error shaped like the SDK's APIError: a numeric status and optional headers. */
function httpError(status: number, message = `status ${status}`, headers?: Record<string, string>): Error {
  return Object.assign(new Error(message), { status, ...(headers ? { headers } : {}) });
}

async function caught(fn: () => Promise<unknown>): Promise<LlmError> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof LlmError) return e;
    throw e;
  }
  throw new Error('expected a rejection');
}

describe('ClaudeTextProvider: transport behaviour', () => {
  it('returns text and usage from a successful request', async () => {
    const { provider: p } = provider(client(() => Promise.resolve(ok('the answer', { input_tokens: 10, output_tokens: 4 }))));
    const r = await p.generate({ prompt: 'q' });
    expect(r.text).toBe('the answer');
    expect(r.usage?.input_tokens).toBe(10);
    expect(r.usage?.output_tokens).toBe(4);
    expect(r.modelLabel).toBe(MODEL);
  });

  it('treats 401 as a non-retriable bad_request', async () => {
    let calls = 0;
    const { provider: p } = provider(client(() => { calls++; return Promise.reject(httpError(401, 'unauth')); }), { maxRetries: 3 });
    const err = await caught(() => p.generate({ prompt: 'q' }));
    expect(err.kind).toBe('bad_request');
    expect(calls).toBe(1);
  });

  it('treats 403 as a non-retriable bad_request', async () => {
    const { provider: p } = provider(client(() => Promise.reject(httpError(403, 'forbidden'))), { maxRetries: 3 });
    expect((await caught(() => p.generate({ prompt: 'q' }))).kind).toBe('bad_request');
  });

  it('retries a 429 and then succeeds', async () => {
    let n = 0;
    const { provider: p } = provider(
      client(() => { n++; return n === 1 ? Promise.reject(httpError(429, 'rate')) : Promise.resolve(ok('recovered')); }),
      { maxRetries: 2 },
    );
    const r = await p.generate({ prompt: 'q' });
    expect(r.text).toBe('recovered');
    expect(n).toBe(2);
  });

  it('treats 500 as retriable and exhausts the budget to server_error', async () => {
    let n = 0;
    const { provider: p } = provider(client(() => { n++; return Promise.reject(httpError(500, 'boom')); }), { maxRetries: 1 });
    const err = await caught(() => p.generate({ prompt: 'q' }));
    expect(err.kind).toBe('server_error');
    expect(n).toBe(2);
  });

  it('classifies a network failure as retriable network', async () => {
    const { provider: p } = provider(client(() => Promise.reject(new Error('fetch failed'))));
    const err = await caught(() => p.generate({ prompt: 'q' }));
    expect(err.kind).toBe('network');
    expect(err.retriable).toBe(true);
  });

  it('rejects an empty text response', async () => {
    const { provider: p } = provider(client(() => Promise.resolve({ content: [{ type: 'text', text: '' }] })));
    const err = await caught(() => p.generate({ prompt: 'q' }));
    expect(err.message).toMatch(/empty text/);
  });

  it('aborts on timeout and classifies the failure as timeout', async () => {
    // AbortSignal.timeout uses an unref'd timer. In a real call the socket keeps the
    // event loop alive; here a ref'd keep-alive timer stands in for it and is cleared
    // as soon as the abort lands.
    const hanging = client((_body, opts) => new Promise((_resolve, reject) => {
      const fail = (): void => { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
      if (opts.signal.aborted) { fail(); return; }
      const keepAlive = setTimeout(() => undefined, 1000);
      opts.signal.addEventListener('abort', () => { clearTimeout(keepAlive); fail(); });
    }));
    const { provider: p } = provider(hanging, { timeoutMs: 10 });
    expect((await caught(() => p.generate({ prompt: 'q' }))).kind).toBe('timeout');
  });

  it('classifies caller cancellation as cancelled and does not retry it', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    let calls = 0;
    const c = client((_body, opts) => {
      calls++;
      return opts.signal.aborted
        ? Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        : Promise.resolve(ok());
    });
    const { provider: p } = provider(c, { maxRetries: 3 });
    const err = await caught(() => p.generate({ prompt: 'q', signal: ctrl.signal }));
    expect(err.kind).toBe('cancelled');
    expect(calls).toBe(1);
  });

  it('drops a deprecated temperature and retries once without spending the retry budget', async () => {
    let calls = 0;
    const seen = { temperatureFirst: false, omittedAfter: false };
    const c = client((body) => {
      calls++;
      if (calls === 1) {
        seen.temperatureFirst = 'temperature' in body;
        const e = Object.assign(
          new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"`temperature` is deprecated for this model."}}'),
          { status: 400, error: { error: { message: '`temperature` is deprecated for this model.' } } },
        );
        return Promise.reject(e);
      }
      seen.omittedAfter = !('temperature' in body);
      return Promise.resolve(ok('recovered without temperature'));
    });
    // maxRetries 0: the adaptive retry must NOT consume the budget.
    const { provider: p } = provider(c, { temperature: 0 });
    const r = await p.generate({ prompt: 'q' });
    expect(r.text).toBe('recovered without temperature');
    expect(calls).toBe(2);
    expect(seen).toEqual({ temperatureFirst: true, omittedAfter: true });
  });

  it('omits temperature from the request when none is configured', async () => {
    let body: MessageRequestBody | undefined;
    const { provider: p } = provider(client((b) => { body = b; return Promise.resolve(ok()); }));
    await p.generate({ prompt: 'q', system: 'sys' });
    expect(body).toEqual({ model: MODEL, max_tokens: 4096, system: 'sys', messages: [{ role: 'user', content: 'q' }] });
  });
});

describe('ClaudeTextProvider: no key (fail closed, no environment fallback)', () => {
  it('is unavailable and fails with no_api_key before any client is built', async () => {
    let factoryCalls = 0;
    const p = new ClaudeTextProvider({
      apiKey: null,
      model: MODEL,
      clientFactory: () => { factoryCalls++; return Promise.resolve(client(() => Promise.resolve(ok()))); },
    });
    expect(p.isAvailable()).toBe(false);
    expect((await caught(() => p.generate({ prompt: 'q' }))).kind).toBe('no_api_key');
    expect(factoryCalls).toBe(0);
  });

  it('reports an unhealthy health check and a failing generate without a key', async () => {
    const p = new ClaudeTextProvider({ model: MODEL });
    expect(p.isAvailable()).toBe(false);
    const h = await p.healthCheck();
    expect(h.ok).toBe(false);
    await expect(p.generate({ prompt: 'x' })).rejects.toThrow(LlmError);
  });

  it('ignores ANTHROPIC_API_KEY in the environment (regression: P03-D04)', async () => {
    // The source provider fell back to ANTHROPIC_API_KEY (and a .env loader), so the
    // outcome of a no-key test depended on the environment and on suite order.
    const saved = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'env-value-not-a-secret';
    try {
      const p = new ClaudeTextProvider({ model: MODEL });
      expect(p.isAvailable()).toBe(false);
      expect((await caught(() => p.generate({ prompt: 'q' }))).kind).toBe('no_api_key');
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  it('treats an empty-string key as no key', () => {
    expect(new ClaudeTextProvider({ apiKey: '', model: MODEL }).isAvailable()).toBe(false);
  });
});

describe('ClaudeTextProvider: constructor configuration', () => {
  it('reads no environment variables while constructing (regression: P03-D05)', () => {
    // The source constructor read its timeout from an environment variable and threw
    // on a non-integer value. Configuration is now injected only: replace
    // process.env with a proxy that records every read, and expect none.
    const reads: PropertyKey[] = [];
    const realEnv = process.env;
    process.env = new Proxy({ ...realEnv }, {
      get(target, key) { reads.push(key); return Reflect.get(target, key) as unknown; },
      has(target, key) { reads.push(key); return Reflect.has(target, key); },
    });
    try {
      const p = new ClaudeTextProvider({ apiKey: KEY, model: MODEL });
      expect(p.isAvailable()).toBe(true);
    } finally {
      process.env = realEnv;
    }
    expect(reads).toEqual([]);
  });

  it('rejects invalid injected values at construction', () => {
    expect(() => new ClaudeTextProvider({ apiKey: KEY, model: '' })).toThrow(TypeError);
    expect(() => new ClaudeTextProvider({ apiKey: KEY, model: MODEL, timeoutMs: 0 })).toThrow(RangeError);
    expect(() => new ClaudeTextProvider({ apiKey: KEY, model: MODEL, timeoutMs: Number.NaN })).toThrow(RangeError);
    expect(() => new ClaudeTextProvider({ apiKey: KEY, model: MODEL, maxRetries: -1 })).toThrow(RangeError);
    expect(() => new ClaudeTextProvider({ apiKey: KEY, model: MODEL, baseDelayMs: 1.5 })).toThrow(RangeError);
  });

  it('rejects values above the timer and retry limits (regression: P03-D11)', () => {
    // A Node.js timer longer than 2^31-1 ms fires after 1 ms (or throws), so an
    // oversized timeout made every attempt time out at once.
    const make = (o: Partial<ClaudeProviderConfig>): ClaudeTextProvider => new ClaudeTextProvider({ apiKey: KEY, model: MODEL, ...o });
    expect(() => make({ timeoutMs: MAX_TIMER_MS + 1 })).toThrow(RangeError);
    expect(() => make({ timeoutMs: 5_000_000_000 })).toThrow(RangeError);
    expect(() => make({ baseDelayMs: MAX_TIMER_MS + 1 })).toThrow(RangeError);
    expect(() => make({ maxRetries: MAX_RETRIES_LIMIT + 1 })).toThrow(RangeError);
    expect(() => make({ timeoutMs: MAX_TIMER_MS, baseDelayMs: MAX_TIMER_MS, maxRetries: MAX_RETRIES_LIMIT })).not.toThrow();
  });
});

describe('ClaudeTextProvider: SDK client options', () => {
  const ENV_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'] as const;

  function withEnv(values: Record<(typeof ENV_KEYS)[number], string>, fn: () => void): void {
    const saved = ENV_KEYS.map((k) => [k, process.env[k]] as const);
    try {
      for (const k of ENV_KEYS) process.env[k] = values[k];
      fn();
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) Reflect.deleteProperty(process.env, k);
        else process.env[k] = v;
      }
    }
  }

  it('pins key, host and bearer token so ambient ANTHROPIC_* variables cannot redirect it (regression: P03-D10)', () => {
    withEnv({
      ANTHROPIC_API_KEY: 'env-key-not-a-secret',
      ANTHROPIC_BASE_URL: 'http://ambient.example.test',
      ANTHROPIC_AUTH_TOKEN: 'env-token-not-a-secret',
    }, () => {
      const opts = sdkClientOptions(KEY, undefined);
      expect(opts).toEqual({
        apiKey: KEY,
        authToken: null,
        webhookKey: null,
        baseURL: DEFAULT_BASE_URL,
        maxRetries: 0,
        defaultHeaders: { 'x-api-key': KEY, authorization: null },
        logLevel: 'warn',
      });
      // Constructing the real SDK client sends no request; it only resolves options.
      const sdk = new Anthropic(opts);
      expect(sdk.baseURL).toBe(DEFAULT_BASE_URL);
      expect(sdk.apiKey).toBe(KEY);
      expect(sdk.authToken).toBeNull();
      expect(sdk.maxRetries).toBe(0);

      const injected = new Anthropic(sdkClientOptions(KEY, 'http://gateway.example.test'));
      expect(injected.baseURL).toBe('http://gateway.example.test');
      expect(injected.authToken).toBeNull();
    });
  });

  it('pins the SDK log level so ANTHROPIC_LOG=debug cannot print request bodies (regression: P03-D19)', () => {
    const saved = process.env.ANTHROPIC_LOG;
    process.env.ANTHROPIC_LOG = 'debug';
    try {
      // At the debug level the SDK prints every request body, prompts included.
      const sdk = new Anthropic(sdkClientOptions(KEY, undefined));
      expect(sdk.logLevel).toBe('warn');
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, 'ANTHROPIC_LOG');
      else process.env.ANTHROPIC_LOG = saved;
    }
  });

  it('treats an empty baseURL as absent', () => {
    expect(sdkClientOptions(KEY, '').baseURL).toBe(DEFAULT_BASE_URL);
  });
});

describe('ClaudeTextProvider: retry budget and backoff', () => {
  it('exhausts the retry budget with doubling backoff durations', async () => {
    let calls = 0;
    const { provider: p, sleeps } = provider(
      client(() => { calls++; return Promise.reject(httpError(503)); }),
      { maxRetries: 3, baseDelayMs: 100 },
    );
    const err = await caught(() => p.generate({ prompt: 'q' }));
    expect(err.kind).toBe('server_error');
    expect(err.status).toBe(503);
    expect(calls).toBe(4); // initial attempt + 3 retries
    expect(sleeps).toEqual([100, 200, 400]); // no sleep after the final attempt
  });

  it('caps the exponential backoff at the timer limit (regression: P03-D11)', async () => {
    const { provider: p, sleeps } = provider(
      client(() => Promise.reject(httpError(503))),
      { maxRetries: 3, baseDelayMs: MAX_TIMER_MS },
    );
    await caught(() => p.generate({ prompt: 'q' }));
    expect(sleeps).toEqual([MAX_TIMER_MS, MAX_TIMER_MS, MAX_TIMER_MS]);
  });

  it('retries the SDK connection-timeout error (regression: P03-D09)', async () => {
    let calls = 0;
    const { provider: p, sleeps } = provider(
      client(() => { calls++; return calls === 1 ? Promise.reject(new APIConnectionTimeoutError()) : Promise.resolve(ok('after timeout')); }),
      { maxRetries: 1, baseDelayMs: 50 },
    );
    const r = await p.generate({ prompt: 'q' });
    expect(r.text).toBe('after timeout');
    expect(calls).toBe(2);
    expect(sleeps).toEqual([50]);
  });

  it('retries 529 (overloaded) as a server error', async () => {
    let calls = 0;
    const { provider: p, sleeps } = provider(
      client(() => { calls++; return calls === 1 ? Promise.reject(httpError(529, 'Overloaded')) : Promise.resolve(ok('after overload')); }),
      { maxRetries: 1, baseDelayMs: 250 },
    );
    const r = await p.generate({ prompt: 'q' });
    expect(r.text).toBe('after overload');
    expect(calls).toBe(2);
    expect(sleeps).toEqual([250]);
  });

  it('raises the backoff to a longer Retry-After, but never shortens it', async () => {
    let calls = 0;
    const { provider: p, sleeps } = provider(
      client(() => {
        calls++;
        if (calls === 1) return Promise.reject(httpError(429, 'rate', { 'retry-after': '3' }));
        if (calls === 2) return Promise.reject(httpError(503, 'busy', { 'retry-after': '0' }));
        return Promise.resolve(ok('done'));
      }),
      { maxRetries: 3, baseDelayMs: 100 },
    );
    await p.generate({ prompt: 'q' });
    expect(sleeps).toEqual([3000, 200]);
  });

  it('reads Retry-After from a plain header record in any letter case (regression: P03-D22)', async () => {
    let calls = 0;
    const { provider: p, sleeps } = provider(
      client(() => { calls++; return calls === 1 ? Promise.reject(httpError(429, 'rate', { 'Retry-After': '3' })) : Promise.resolve(ok()); }),
      { maxRetries: 1, baseDelayMs: 100 },
    );
    await p.generate({ prompt: 'q' });
    expect(sleeps).toEqual([3000]);
  });

  it('clamps an absurd Retry-After to the 60 s ceiling', async () => {
    let calls = 0;
    const { provider: p, sleeps } = provider(
      client(() => { calls++; return calls === 1 ? Promise.reject(httpError(429, 'rate', { 'retry-after': '86400' })) : Promise.resolve(ok()); }),
      { maxRetries: 1, baseDelayMs: 100 },
    );
    await p.generate({ prompt: 'q' });
    expect(sleeps).toEqual([60_000]);
  });

  it('stops with cancelled when the caller aborts during a backoff sleep', async () => {
    const ctrl = new AbortController();
    let calls = 0;
    const c = client(() => {
      calls++;
      // Abort after the provider has started its backoff sleep (a macrotask runs
      // after the rejection's microtask chain has reached the sleep).
      setTimeout(() => { ctrl.abort(); }, 0);
      return Promise.reject(httpError(503));
    });
    // Use the real abortable delay with a long backoff: only the abort can end it.
    const p = new ClaudeTextProvider({
      apiKey: KEY,
      model: MODEL,
      clientFactory: () => Promise.resolve(c),
      maxRetries: 3,
      baseDelayMs: 60_000,
    });
    const err = await caught(() => p.generate({ prompt: 'q', signal: ctrl.signal }));
    expect(err.kind).toBe('cancelled');
    expect(err.message).toBe('cancelled during backoff');
    expect(calls).toBe(1);
  });
});

describe('ClaudeTextProvider: Retry-After policy', () => {
  // Pins existing behaviour. The header is parsed by parseRetryAfterMs at the
  // injected clock; the wait is max(exponential backoff, parsed value).
  const NOW = Date.UTC(2030, 0, 15, 10, 0, 0);

  async function firstBackoff(retryAfter: string): Promise<number[]> {
    let calls = 0;
    const { provider: p, sleeps } = provider(
      client(() => { calls++; return calls === 1 ? Promise.reject(httpError(429, 'rate', { 'retry-after': retryAfter })) : Promise.resolve(ok()); }),
      { maxRetries: 1, baseDelayMs: 100, now: () => NOW },
    );
    await p.generate({ prompt: 'q' });
    return sleeps;
  }

  it.each([
    ['delta-seconds', '5', 5000],
    ['delta-seconds with surrounding whitespace', ' 7 ', 7000],
    ['an IMF-fixdate 30 s ahead of the clock', 'Tue, 15 Jan 2030 10:00:30 GMT', 30_000],
    ['an RFC 850 date 30 s ahead', 'Tuesday, 15-Jan-30 10:00:30 GMT', 30_000],
    ['an asctime date 30 s ahead', 'Tue Jan 15 10:00:30 2030', 30_000],
    ['a date beyond the ceiling', 'Tue, 15 Jan 2030 11:00:00 GMT', 60_000],
  ])('waits for %s', async (_label, header, expected) => {
    expect(await firstBackoff(header)).toEqual([expected]);
  });

  it.each([
    ['zero', '0'],
    ['a negative number', '-5'],
    ['a fraction', '1.5'],
    ['a signed number', '+5'],
    ['an exponent', '1e3'],
    ['a list of values', '5, 10'],
    ['text', 'soon'],
    ['a date in the past', 'Tue, 15 Jan 2030 09:00:00 GMT'],
    ['a date followed by other text', 'Tue, 15 Jan 2030 10:00:30 GMT x'],
    ['an impossible date', 'Thu, 31 Feb 2030 10:00:00 GMT'],
  ])('falls back to the exponential backoff for %s', async (_label, header) => {
    expect(await firstBackoff(header)).toEqual([100]);
  });

  it('bounds every wait by max(exponential backoff, 60 s), with no overall deadline', async () => {
    const { provider: p, sleeps } = provider(
      client(() => Promise.reject(httpError(429, 'rate', { 'retry-after': '120' }))),
      { maxRetries: 3, baseDelayMs: 1000 },
    );
    expect((await caught(() => p.generate({ prompt: 'q' }))).kind).toBe('rate_limit');
    expect(sleeps).toEqual([60_000, 60_000, 60_000]);
  });
});

describe('ClaudeTextProvider: retry safety', () => {
  // Pins existing behaviour. generate() sends a non-idempotent POST with no
  // idempotency key. A retry after a timeout, a 5xx or a dropped connection
  // sends the identical body again, so a request the API had already processed
  // runs, and may be billed, twice.
  function recording(failures: Error[]): { c: MessagesClient; bodies: MessageRequestBody[] } {
    const bodies: MessageRequestBody[] = [];
    const c = client((body) => {
      bodies.push(structuredClone(body));
      const failure = failures[bodies.length - 1];
      return failure === undefined ? Promise.resolve(ok()) : Promise.reject(failure);
    });
    return { c, bodies };
  }

  it.each([
    ['a 500', httpError(500)],
    ['a 503', httpError(503)],
    ['a 529', httpError(529)],
    ['a 429', httpError(429)],
    ['a connection-timeout error', new APIConnectionTimeoutError()],
    ['a network failure', new Error('fetch failed')],
  ])('resends the identical request after %s', async (_label, failure) => {
    const { c, bodies } = recording([failure]);
    const { provider: p } = provider(c, { maxRetries: 1, temperature: 0.2 });
    await p.generate({ prompt: 'same prompt', system: 'sys' });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
  });

  it('resends the identical request after its own per-attempt timeout', async () => {
    const bodies: MessageRequestBody[] = [];
    const c = client((body, opts) => new Promise((resolve, reject) => {
      bodies.push(structuredClone(body));
      if (bodies.length > 1) { resolve(ok()); return; }
      const keepAlive = setTimeout(() => undefined, 1000);
      opts.signal.addEventListener('abort', () => {
        clearTimeout(keepAlive);
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));
    const { provider: p } = provider(c, { maxRetries: 1, timeoutMs: 10 });
    await p.generate({ prompt: 'same prompt' });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
  });

  it.each([400, 401, 403, 404, 408, 409, 413, 422])('sends a request answered with %i exactly once', async (status) => {
    const { c, bodies } = recording([httpError(status)]);
    const { provider: p } = provider(c, { maxRetries: 3 });
    expect((await caught(() => p.generate({ prompt: 'q' }))).kind).toBe('bad_request');
    expect(bodies).toHaveLength(1);
  });

  it('sends a request exactly once when maxRetries is 0', async () => {
    const { c, bodies } = recording([httpError(503)]);
    const { provider: p } = provider(c, { maxRetries: 0 });
    expect((await caught(() => p.generate({ prompt: 'q' }))).kind).toBe('server_error');
    expect(bodies).toHaveLength(1);
  });
});

describe('ClaudeTextProvider: response content blocks', () => {
  it('skips a non-text first block and returns the text (regression: P03-D06)', async () => {
    // The source read only content[0], so a leading thinking or tool_use block made
    // a valid response fail as "empty text response".
    const { provider: p } = provider(client(() => Promise.resolve({
      content: [{ type: 'thinking', thinking: '' } as { type: string }, { type: 'text', text: 'final answer' }],
    })));
    expect((await p.generate({ prompt: 'q' })).text).toBe('final answer');
  });

  it('concatenates multiple text blocks in order', async () => {
    const { provider: p } = provider(client(() => Promise.resolve({
      content: [{ type: 'text', text: 'part one, ' }, { type: 'tool_use' }, { type: 'text', text: 'part two' }],
    })));
    expect((await p.generate({ prompt: 'q' })).text).toBe('part one, part two');
  });

  it('still rejects a response with no text blocks at all', async () => {
    const { provider: p } = provider(client(() => Promise.resolve({ content: [{ type: 'tool_use' }] })));
    expect((await caught(() => p.generate({ prompt: 'q' }))).message).toMatch(/empty text/);
  });
});

describe('ClaudeTextProvider: logging', () => {
  it('logs each failed attempt and the final success', async () => {
    const records: { level: string; msg: string; fields?: Record<string, unknown> }[] = [];
    const logger: Logger = {
      info: (msg, fields) => { records.push({ level: 'info', msg, fields }); },
      warn: (msg, fields) => { records.push({ level: 'warn', msg, fields }); },
    };
    let calls = 0;
    const { provider: p } = provider(
      client(() => { calls++; return calls === 1 ? Promise.reject(httpError(503)) : Promise.resolve(ok()); }),
      { maxRetries: 1 },
      logger,
    );
    await p.generate({ prompt: 'q' });
    expect(records.map((r) => [r.level, r.msg])).toEqual([
      ['warn', 'claude.generate attempt failed'],
      ['info', 'claude.generate ok'],
    ]);
    expect(records[0]!.fields).toMatchObject({ attempt: 1, kind: 'server_error', status: 503 });
    expect(records[1]!.fields).toMatchObject({ attempt: 2, model: MODEL });
  });
});
