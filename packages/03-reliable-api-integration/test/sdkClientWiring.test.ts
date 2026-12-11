// @provenance new

// The provider must build its SDK client from sdkClientOptions(). This file replaces
// the SDK's default export with a subclass that records the options the provider
// passes and sends requests through a recording fetch. A request addressed to the
// 127.0.0.1 test server is forwarded to it; any other request is answered locally,
// so no test request leaves the machine.

import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type * as Sdk from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeTextProvider, DEFAULT_BASE_URL, sdkClientOptions } from '../src/claudeProvider';

const KEY = 'test-key-not-a-secret';
const MODEL = 'example-model';

const state = vi.hoisted(() => ({
  /** The options the provider passed to each SDK client, and the client's resolved settings. */
  constructed: [] as { options: unknown; baseURL: string; logLevel: unknown }[],
  /** Every URL the SDK fetched. */
  fetched: [] as string[],
}));

vi.mock('@anthropic-ai/sdk', async (importOriginal) => {
  const mod = await importOriginal<typeof Sdk>();
  const Real = mod.default;
  const localReply = (): Response => new Response(JSON.stringify({
    id: 'msg_test_0002',
    type: 'message',
    role: 'assistant',
    model: 'example-model',
    content: [{ type: 'text', text: 'answered locally' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const recordingFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    state.fetched.push(url);
    return new URL(url).hostname === '127.0.0.1' ? fetch(input, init) : Promise.resolve(localReply());
  };
  class RecordingAnthropic extends Real {
    constructor(options?: ConstructorParameters<typeof Real>[0]) {
      super({ ...options, fetch: recordingFetch });
      state.constructed.push({ options, baseURL: this.baseURL, logLevel: this.logLevel });
    }
  }
  return { ...mod, default: RecordingAnthropic };
});

let server: Server | null = null;

afterEach(async () => {
  state.constructed.length = 0;
  state.fetched.length = 0;
  const srv = server;
  server = null;
  if (srv) {
    srv.closeAllConnections();
    await new Promise<void>((resolve) => { srv.close(() => { resolve(); }); });
  }
});

/** A loopback server that counts requests and answers each with a server error. */
async function startCountingServer(): Promise<{ origin: string; hits: () => number }> {
  let hits = 0;
  const srv = createServer((_req, res) => {
    hits++;
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'should not be reached' } }));
  });
  server = srv;
  await new Promise<void>((resolve) => { srv.listen(0, '127.0.0.1', resolve); });
  const { port } = srv.address() as AddressInfo;
  const url = new URL('http://127.0.0.1/');
  url.port = String(port);
  return { origin: url.origin, hits: () => hits };
}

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

describe('ClaudeTextProvider: SDK client construction', () => {
  it('sends no request to an ambient ANTHROPIC_BASE_URL when no baseURL is injected (regression: P03-D10)', async () => {
    const ambient = await startCountingServer();
    const provider = new ClaudeTextProvider({ apiKey: KEY, model: MODEL, maxRetries: 0 });

    const r = await withEnv({
      ANTHROPIC_BASE_URL: ambient.origin,
      ANTHROPIC_API_KEY: 'env-key-not-a-secret',
      ANTHROPIC_AUTH_TOKEN: 'env-token-not-a-secret',
      ANTHROPIC_LOG: 'debug',
    }, () => provider.generate({ prompt: 'hello' }));

    expect(r.text).toBe('answered locally');
    expect(ambient.hits()).toBe(0);
    expect(state.fetched).toEqual([`${DEFAULT_BASE_URL}/v1/messages`]);
    // The provider passed exactly the pinned options, and the SDK resolved them.
    expect(state.constructed).toHaveLength(1);
    expect(state.constructed[0]?.options).toEqual(sdkClientOptions(KEY, undefined));
    expect(state.constructed[0]?.baseURL).toBe(DEFAULT_BASE_URL);
    expect(state.constructed[0]?.logLevel).toBe('warn');
  });
});
