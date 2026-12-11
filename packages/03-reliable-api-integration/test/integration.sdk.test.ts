// @provenance new

// INTEGRATION: the real @anthropic-ai/sdk client, pointed (baseURL) at a local HTTP
// server bound to 127.0.0.1 on an ephemeral port. No external network is used.
// Backoff sleeps are recorded by an injected sleeper and resolve at once, so the
// test does not wait for the real Retry-After or backoff durations.

import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeTextProvider } from '../src/claudeProvider';
import { LlmError } from '../src/errors';

const KEY = 'test-key-not-a-secret';
const MODEL = 'example-model';

interface Seen {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

type Reply = (res: ServerResponse) => void;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Reply {
  return (res) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
}

const errorBody = (type: string, message: string): unknown => ({ type: 'error', error: { type, message } });

const messageBody = (text: string): unknown => ({
  id: 'msg_test_0001',
  type: 'message',
  role: 'assistant',
  model: MODEL,
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 7, output_tokens: 3 },
});

let server: Server | null = null;

/** Starts a server that answers the n-th request with replies[n], and records every request. */
async function startServer(replies: (Reply | 'drop-connection')[]): Promise<{ baseURL: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { chunks.push(c); });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      });
      const reply = replies[seen.length - 1];
      if (reply === undefined) {
        json(500, errorBody('api_error', 'unexpected extra request'))(res);
      } else if (reply === 'drop-connection') {
        req.socket.destroy();
      } else {
        reply(res);
      }
    });
  });
  server = srv;
  await new Promise<void>((resolve) => { srv.listen(0, '127.0.0.1', resolve); });
  const { port } = srv.address() as AddressInfo;
  const url = new URL('http://127.0.0.1/');
  url.port = String(port);
  return { baseURL: url.origin, seen };
}

afterEach(async () => {
  const srv = server;
  server = null;
  if (srv) {
    srv.closeAllConnections();
    await new Promise<void>((resolve) => { srv.close(() => { resolve(); }); });
  }
});

/** Sets environment variables for the duration of `fn`, then restores them. */
async function withEnv<T>(values: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.keys(values).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, values);
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) Reflect.deleteProperty(process.env, k);
      else process.env[k] = v;
    }
  }
}

function makeProvider(baseURL: string, maxRetries = 3): { provider: ClaudeTextProvider; sleeps: number[] } {
  const sleeps: number[] = [];
  const provider = new ClaudeTextProvider({
    apiKey: KEY,
    model: MODEL,
    baseURL,
    maxRetries,
    baseDelayMs: 100,
    timeoutMs: 10_000,
    sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); },
  });
  return { provider, sleeps };
}

describe('ClaudeTextProvider against the real SDK and a local HTTP server', () => {
  it('retries 429 (Retry-After) then 529, and returns the text of the third response', async () => {
    const { baseURL, seen } = await startServer([
      json(429, errorBody('rate_limit_error', 'rate limited'), { 'retry-after': '2' }),
      json(529, errorBody('overloaded_error', 'Overloaded')),
      json(200, messageBody('integration ok')),
    ]);
    const { provider, sleeps } = makeProvider(baseURL);

    const r = await provider.generate({ prompt: 'hello', maxTokens: 64 });

    expect(r.text).toBe('integration ok');
    expect(r.usage).toEqual({ input_tokens: 7, output_tokens: 3 });
    // Exactly three HTTP requests: the SDK made no retries of its own.
    expect(seen).toHaveLength(3);
    for (const s of seen) {
      expect(s.method).toBe('POST');
      expect(s.url).toBe('/v1/messages');
      expect(s.headers['x-api-key']).toBe(KEY);
      expect(s.headers['x-stainless-retry-count']).toBe('0');
      expect(s.body).toEqual({ model: MODEL, max_tokens: 64, messages: [{ role: 'user', content: 'hello' }] });
    }
    // First wait: Retry-After 2 s outranks the 100 ms backoff. Second: 2nd backoff step.
    expect(sleeps).toEqual([2000, 200]);
  });

  it('sends no bearer token from ambient ANTHROPIC_AUTH_TOKEN, and keeps the injected key and host (regression: P03-D10)', async () => {
    // The provider here injects baseURL, which the SDK always prefers to
    // ANTHROPIC_BASE_URL, so this test detects the bearer-token half of P03-D10.
    // sdkClientWiring.test.ts covers the case where no baseURL is injected.
    const { baseURL, seen } = await startServer([json(200, messageBody('pinned'))]);
    const r = await withEnv(
      {
        // A closed local port: a request sent there would fail, not reach the test server.
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
        ANTHROPIC_AUTH_TOKEN: 'env-token-not-a-secret',
        ANTHROPIC_API_KEY: 'env-key-not-a-secret',
      },
      // The SDK client is built lazily, on the first generate(), so the variables are set by then.
      () => makeProvider(baseURL).provider.generate({ prompt: 'hello' }),
    );
    expect(r.text).toBe('pinned');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers['x-api-key']).toBe(KEY);
    expect(seen[0]?.headers.authorization).toBeUndefined();
  });

  it('keeps the injected key and no bearer token under ambient ANTHROPIC_CUSTOM_HEADERS (regression: P03-D18)', async () => {
    const { baseURL, seen } = await startServer([json(200, messageBody('headers pinned'))]);
    // Credential-shaped values are assembled at run time, so none appears in the source.
    const envKey = ['env', 'override', 'key'].join('-');
    const envBearer = ['Bearer', ['env', 'custom', 'token'].join('-')].join(' ');
    const customHeaders = [`x-api-key: ${envKey}`, `Authorization: ${envBearer}`, 'x-example-trace: kept'].join('\n');

    const r = await withEnv({ ANTHROPIC_CUSTOM_HEADERS: customHeaders }, () => makeProvider(baseURL).provider.generate({ prompt: 'hello' }));

    expect(r.text).toBe('headers pinned');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers['x-api-key']).toBe(KEY);
    expect(seen[0]?.headers.authorization).toBeUndefined();
    // Headers other than the credentials still come from the variable (a documented limitation).
    expect(seen[0]?.headers['x-example-trace']).toBe('kept');
  });

  it('prints no request body under ambient ANTHROPIC_LOG=debug (regression: P03-D19)', async () => {
    const { baseURL, seen } = await startServer([json(200, messageBody('quiet'))]);
    const marker = ['prompt', 'marker', String(Date.now())].join('-');
    const spies = (['debug', 'info', 'log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined));
    try {
      const r = await withEnv({ ANTHROPIC_LOG: 'debug' }, () => makeProvider(baseURL).provider.generate({ prompt: marker }));
      expect(r.text).toBe('quiet');
      expect(seen).toHaveLength(1);
      const printed = spies.flatMap((spy) => spy.mock.calls).map((args) => JSON.stringify(args));
      expect(printed.filter((line) => line.includes(marker))).toEqual([]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('retries a dropped connection as a network error (regression: P03-D08)', async () => {
    const { baseURL, seen } = await startServer(['drop-connection', json(200, messageBody('after reconnect'))]);
    const { provider, sleeps } = makeProvider(baseURL);

    const r = await provider.generate({ prompt: 'hello' });

    expect(r.text).toBe('after reconnect');
    expect(seen).toHaveLength(2);
    expect(sleeps).toEqual([100]);
  });

  it('surfaces a 401 as a non-retriable bad_request after one request', async () => {
    const { baseURL, seen } = await startServer([json(401, errorBody('authentication_error', 'invalid x-api-key'))]);
    const { provider, sleeps } = makeProvider(baseURL);

    const err = await provider.generate({ prompt: 'hello' }).then(
      () => { throw new Error('expected a rejection'); },
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).kind).toBe('bad_request');
    expect((err as LlmError).status).toBe(401);
    expect(seen).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('gives up with server_error when every attempt is overloaded', async () => {
    const overloaded = json(529, errorBody('overloaded_error', 'Overloaded'));
    const { baseURL, seen } = await startServer([overloaded, overloaded, overloaded]);
    const { provider, sleeps } = makeProvider(baseURL, 2);

    await expect(provider.generate({ prompt: 'hello' })).rejects.toMatchObject({ kind: 'server_error', status: 529 });
    expect(seen).toHaveLength(3);
    expect(sleeps).toEqual([100, 200]);
  });
});
