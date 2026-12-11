// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-03-03

/**
 * Minimal provider and logging contracts used by the text provider.
 *
 * Callers depend on these interfaces rather than on a concrete provider, so a
 * test double or a different vendor can be substituted without touching them.
 */

export interface ProviderHealth {
  ok: boolean;
  reason?: string;
}

export interface TextRequest {
  system?: string;
  prompt: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  /** Caller-supplied cancellation. Merged with the provider's own timeout. */
  signal?: AbortSignal;
}

export interface TextResponse {
  text: string;
  modelLabel: string;
  usage?: { input_tokens?: number; output_tokens?: number } | null;
}

export interface TextProvider {
  readonly kind: 'text';
  readonly id: string;
  readonly displayName: string;
  /** True iff the provider can run right now (for example, a key is configured). Must NOT throw. */
  isAvailable(): boolean;
  /** One-line operator-facing reason when unavailable. */
  unavailableReason?(): string;
  /** Optional liveness/credential probe. Must NOT throw; returns a structured result. */
  healthCheck?(): Promise<ProviderHealth>;
  generate(req: TextRequest): Promise<TextResponse>;
}

/** Structured logging sink: a message plus a flat bag of fields. */
export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
}

/** A no-op logger for code paths that do not care to log. */
export function silentLogger(): Logger {
  return {
    info: () => undefined,
    warn: () => undefined,
  };
}
