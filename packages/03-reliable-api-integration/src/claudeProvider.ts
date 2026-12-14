// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-03-30, M-03-31, M-03-32, M-03-33, M-03-34, M-03-35, M-03-36, M-03-37, M-03-38, M-03-39, M-03-40, M-03-41, M-03-58, M-03-59, M-03-60, M-03-64

/**
 * Text provider for the Anthropic Messages API.
 *
 * - Lazy SDK load (no @anthropic-ai/sdk at module load; importing this file is cheap).
 * - Every setting (API key, model, timeout, retry budget, base URL) is injected
 *   through the constructor. This class reads nothing from the environment or a
 *   .env file. The SDK client it builds is pinned to the injected key, to the
 *   injected base URL (or the public default), to no bearer token and to the
 *   'warn' log level, so the SDK's ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL,
 *   ANTHROPIC_AUTH_TOKEN and ANTHROPIC_LOG variables have no effect. The SDK still
 *   adds the extra request headers named in ANTHROPIC_CUSTOM_HEADERS, but the
 *   x-api-key and Authorization headers are pinned, so that variable cannot replace
 *   the key or add a bearer token. It can still add or change other headers.
 * - Retry with exponential backoff on retriable errors (429/5xx/network/timeout).
 *   A Retry-After header on a failed response can lengthen, never shorten, the wait:
 *   it is parsed by parseRetryAfterMs (delta-seconds or an exact HTTP-date, capped at
 *   60 s), and a missing, unparsable or past value leaves the exponential backoff.
 *   There is no overall deadline; each attempt has its own timeout.
 * - Retry safety: a Messages API call is a POST that is not idempotent, and no
 *   idempotency key is sent. After a timeout, a dropped connection or a 5xx, the API
 *   may already have processed the request, and the retry sends the identical body
 *   again, so the generation can run, and be billed, more than once; any result of
 *   the earlier attempt is lost. A 4xx other than 429 is not retried, apart from the
 *   single resend without `temperature` after a 400 that rejects it. Callers that
 *   cannot accept a duplicate set maxRetries to 0 and decide for themselves.
 * - Timeout + caller cancellation via merged AbortSignals. A cancelled caller is
 *   never retried, including while a backoff sleep is in progress.
 * - SDK-internal retries are disabled, so this class owns the retry policy.
 * - Deterministic error reporting via LlmError (kind-based, SDK-agnostic).
 * - Structured logging of every attempt.
 */
import type AnthropicSdk from '@anthropic-ai/sdk';
import type { Logger, ProviderHealth, TextProvider, TextRequest, TextResponse } from './types';
import { silentLogger } from './types';
import { LlmError, classifyError } from './errors';
import { delay } from './async';
import { parseRetryAfterMs } from './rateLimiter';

/** The subset of a Messages API request body this provider sends. */
export interface MessageRequestBody {
  model: string;
  max_tokens: number;
  temperature?: number;
  system?: string;
  messages: { role: 'user'; content: string }[];
}

/** The subset of a Messages API response this provider reads. */
export interface MessageResponseLike {
  content?: readonly { type: string; text?: unknown }[] | null;
  usage?: { input_tokens?: number; output_tokens?: number } | null;
}

/** The SDK surface this provider depends on. The real SDK client is adapted to it. */
export interface MessagesClient {
  messages: {
    create(body: MessageRequestBody, options: { signal: AbortSignal }): Promise<MessageResponseLike>;
  };
}

export type BackoffSleeper = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface ClaudeProviderConfig {
  /** API key. Null, empty or absent leaves the provider unavailable (fail closed). */
  apiKey?: string | null;
  /** Model id used unless a request names its own. */
  model: string;
  /** Sampling temperature. Omitted from the request unless configured here or per request. */
  temperature?: number;
  /** Default max output tokens. Default 4096. */
  maxTokens?: number;
  /** Per-attempt timeout in milliseconds. Default 180000. */
  timeoutMs?: number;
  /** Retries after the first attempt. Default 3. */
  maxRetries?: number;
  /** First backoff in milliseconds; doubles on each retry. Default 1000. */
  baseDelayMs?: number;
  /** Override the API base URL (a gateway, or a local server in tests). */
  baseURL?: string;
  /**
   * Test/operational seam: supply a pre-built SDK-shaped client
   * (`{ messages: { create() } }`) instead of lazily importing @anthropic-ai/sdk.
   * Used to exercise the live execution path under unit tests with a mock — a key
   * is still required (so the no-key fail-closed path is preserved).
   */
  clientFactory?: () => Promise<MessagesClient>;
  /** Backoff sleeper; must reject when `signal` aborts. Defaults to an abortable timer. */
  sleep?: BackoffSleeper;
  /** Clock in milliseconds, used for Retry-After dates and attempt timing. Defaults to Date.now. */
  now?: () => number;
}

let sdkPromise: Promise<{ default: typeof AnthropicSdk }> | null = null;
async function loadSdk(): Promise<typeof AnthropicSdk> {
  sdkPromise ??= import('@anthropic-ai/sdk');
  const mod = await sdkPromise;
  return mod.default;
}

/**
 * Largest delay a Node.js timer honours. A longer AbortSignal.timeout or setTimeout
 * is clamped to 1 ms (or throws), so a value above this would fire at once.
 */
export const MAX_TIMER_MS = 2_147_483_647;

/** Upper bound on maxRetries: a sanity limit on one call's retry budget. */
export const MAX_RETRIES_LIMIT = 100;

/** The public API host, used when no baseURL is injected. */
export const DEFAULT_BASE_URL = 'https://api.anthropic.com';

function requireInteger(name: string, value: number, min: number, max: number = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer in [${String(min)}, ${String(max)}] (got ${String(value)})`);
  }
  return value;
}

/**
 * Constructor options for the SDK client. Every credential and host option the
 * SDK would otherwise default from the environment is set explicitly: the key, the
 * base URL (injected or the public default), the bearer token (none) and the
 * webhook key (none).
 *
 * The SDK merges the headers named in ANTHROPIC_CUSTOM_HEADERS into its default
 * headers, which it applies after its own auth headers. Explicit default headers
 * take precedence over that variable, so the key header is set again here and the
 * Authorization header is removed (null).
 *
 * The log level is pinned to 'warn', the SDK's default, because an explicit level
 * takes precedence over ANTHROPIC_LOG, and ANTHROPIC_LOG=debug would print every
 * request body, prompts included, to the console.
 *
 * SDK-internal retries are disabled, so the provider owns retry and backoff and
 * every attempt is logged.
 */
export function sdkClientOptions(apiKey: string, baseURL: string | undefined): {
  apiKey: string;
  authToken: null;
  webhookKey: null;
  baseURL: string;
  maxRetries: 0;
  defaultHeaders: { 'x-api-key': string; authorization: null };
  logLevel: 'warn';
} {
  return {
    apiKey,
    authToken: null,
    webhookKey: null,
    baseURL: baseURL !== undefined && baseURL.length > 0 ? baseURL : DEFAULT_BASE_URL,
    maxRetries: 0,
    defaultHeaders: { 'x-api-key': apiKey, authorization: null },
    logLevel: 'warn',
  };
}

/** True when a 400 reports that `temperature` is deprecated/unsupported for the model. */
function isTemperatureDeprecated(e: unknown): boolean {
  const err = e as { status?: number; message?: unknown; error?: unknown } | null | undefined;
  if (err?.status !== 400) return false;
  let blob = typeof err.message === 'string' ? err.message : '';
  try { blob += ' ' + JSON.stringify(err.error ?? ''); } catch { /* ignore */ }
  return /temperature/i.test(blob) && /deprecat|not supported|unsupported/i.test(blob);
}

/**
 * Reads a Retry-After header from an SDK error (`Headers`) or a plain header record.
 * Header names are case-insensitive, so a record key is matched in any case.
 */
function retryAfterHeader(e: unknown): string | null {
  if (typeof e !== 'object' || e === null || !('headers' in e)) return null;
  const headers = e.headers;
  if (headers instanceof Headers) return headers.get('retry-after');
  if (typeof headers === 'object' && headers !== null) {
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() === 'retry-after') return typeof value === 'string' ? value : null;
    }
  }
  return null;
}

/** Concatenates every text block, skipping non-text blocks (thinking, tool use). */
function extractText(resp: MessageResponseLike): string {
  let text = '';
  for (const block of resp.content ?? []) {
    if (block.type === 'text' && typeof block.text === 'string') text += block.text;
  }
  return text;
}

export class ClaudeTextProvider implements TextProvider {
  readonly kind = 'text' as const;
  readonly id = 'claude';
  readonly displayName = 'Anthropic Claude';

  private readonly model: string;
  private readonly temperature: number | undefined;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly apiKey: string | null;
  private readonly baseURL: string | undefined;
  private readonly clientFactory: (() => Promise<MessagesClient>) | null;
  private readonly sleep: BackoffSleeper;
  private readonly now: () => number;
  private client: MessagesClient | null = null;

  constructor(config: ClaudeProviderConfig, private readonly logger: Logger = silentLogger()) {
    if (typeof config.model !== 'string' || config.model.length === 0) {
      throw new TypeError('model must be a non-empty string');
    }
    this.apiKey = typeof config.apiKey === 'string' && config.apiKey.length > 0 ? config.apiKey : null;
    this.clientFactory = config.clientFactory ?? null;
    this.model = config.model;
    this.temperature = config.temperature;
    this.maxTokens = requireInteger('maxTokens', config.maxTokens ?? 4096, 1);
    this.timeoutMs = requireInteger('timeoutMs', config.timeoutMs ?? 180_000, 1, MAX_TIMER_MS);
    this.maxRetries = requireInteger('maxRetries', config.maxRetries ?? 3, 0, MAX_RETRIES_LIMIT);
    this.baseDelayMs = requireInteger('baseDelayMs', config.baseDelayMs ?? 1000, 0, MAX_TIMER_MS);
    this.baseURL = config.baseURL;
    this.sleep = config.sleep ?? delay;
    this.now = config.now ?? ((): number => Date.now());
  }

  isAvailable(): boolean {
    return this.apiKey !== null;
  }

  unavailableReason(): string {
    return 'No API key configured (pass apiKey to the constructor).';
  }

  private async getClient(): Promise<MessagesClient> {
    if (this.client) return this.client;
    const key = this.apiKey;
    if (!key) throw new LlmError('no_api_key', this.unavailableReason());
    if (this.clientFactory) {
      this.client = await this.clientFactory();
      return this.client;
    }
    const Anthropic = await loadSdk();
    const sdk = new Anthropic(sdkClientOptions(key, this.baseURL));
    this.client = { messages: { create: (body, options) => sdk.messages.create(body, options) } };
    return this.client;
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.isAvailable()) return { ok: false, reason: this.unavailableReason() };
    try {
      await this.generate({ prompt: 'ping', maxTokens: 1 });
      return { ok: true };
    } catch (e) {
      const err = classifyError(e);
      return { ok: false, reason: `${err.kind}: ${err.message}` };
    }
  }

  /**
   * Exponential backoff for this retry, raised to the server's Retry-After when that
   * is longer. Capped at MAX_TIMER_MS so a large base delay or retry count cannot
   * overflow the timer and turn into an immediate retry.
   */
  private backoffMs(attempt: number, e: unknown): number {
    const exponential = Math.min(this.baseDelayMs * Math.pow(2, attempt - 1), MAX_TIMER_MS);
    const serverMs = parseRetryAfterMs(retryAfterHeader(e), this.now());
    return serverMs === null ? exponential : Math.max(exponential, serverMs);
  }

  async generate(req: TextRequest): Promise<TextResponse> {
    const model = req.model ?? this.model;
    const maxTokens = req.maxTokens ?? this.maxTokens;
    const temperature = req.temperature ?? this.temperature;
    const client = await this.getClient();

    let attempt = 0;
    // Some models reject the `temperature` parameter with a 400 ("temperature is
    // deprecated for this model"). We can't know which models accept it, so when a
    // caller sets it we send it and, on that specific rejection, drop it and retry
    // once — preserving the parameter for models that still honour it.
    let omitTemperature = false;
    for (;;) {
      attempt++;
      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const signals: AbortSignal[] = req.signal ? [req.signal, timeoutSignal] : [timeoutSignal];
      const combined = AbortSignal.any(signals);
      const started = this.now();
      try {
        const resp = await client.messages.create(
          {
            model,
            max_tokens: maxTokens,
            ...(omitTemperature || temperature === undefined ? {} : { temperature }),
            ...(req.system ? { system: req.system } : {}),
            messages: [{ role: 'user', content: req.prompt }],
          },
          { signal: combined },
        );
        const text = extractText(resp);
        if (!text) throw new LlmError('unknown', 'empty text response from model');
        this.logger.info('claude.generate ok', { model, attempt, ms: this.now() - started });
        return {
          text,
          modelLabel: model,
          usage: { input_tokens: resp.usage?.input_tokens, output_tokens: resp.usage?.output_tokens },
        };
      } catch (e) {
        // Adaptive: a model that deprecates `temperature` rejects it with a 400 —
        // drop the parameter and retry the same attempt once (does not count as a retry).
        if (!omitTemperature && temperature !== undefined && isTemperatureDeprecated(e)) {
          omitTemperature = true;
          attempt--;
          this.logger.info('claude.generate retrying without temperature (deprecated for model)', { model });
          continue;
        }
        const cancelled = req.signal?.aborted ?? false;
        const timedOut = timeoutSignal.aborted && !cancelled;
        const err = classifyError(e, { cancelled, timedOut });
        this.logger.warn('claude.generate attempt failed', { model, attempt, kind: err.kind, status: err.status, ms: this.now() - started });
        if (err.retriable && attempt <= this.maxRetries && !cancelled) {
          const backoff = this.backoffMs(attempt, e);
          try {
            await this.sleep(backoff, req.signal);
          } catch {
            throw new LlmError('cancelled', 'cancelled during backoff');
          }
          continue;
        }
        throw err;
      }
    }
  }
}
