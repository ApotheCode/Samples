// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-03-52

import { APIConnectionError, APIConnectionTimeoutError, APIUserAbortError } from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { LlmError, classifyError } from '../src/errors';

describe('classifyError', () => {
  it('is deterministic and kind-based', () => {
    expect(classifyError({ status: 429 }).kind).toBe('rate_limit');
    expect(classifyError({ status: 429 }).retriable).toBe(true);
    expect(classifyError({ status: 503 }).kind).toBe('server_error');
    expect(classifyError({ status: 400 }).kind).toBe('bad_request');
    expect(classifyError({ status: 400 }).retriable).toBe(false);
    expect(classifyError({ name: 'AbortError' }).kind).toBe('timeout');
    expect(classifyError(new Error('x'), { cancelled: true }).kind).toBe('cancelled');
  });

  it('treats 529 (overloaded) as a retriable server error', () => {
    const err = classifyError({ status: 529, message: 'Overloaded' });
    expect(err.kind).toBe('server_error');
    expect(err.status).toBe(529);
    expect(err.retriable).toBe(true);
  });

  it('classifies 408 and 409 as non-retriable bad_request (documented limitation)', () => {
    expect(classifyError({ status: 408 }).kind).toBe('bad_request');
    expect(classifyError({ status: 409 }).retriable).toBe(false);
  });

  it('prefers the caller flags over the error shape', () => {
    expect(classifyError({ status: 503 }, { timedOut: true }).kind).toBe('timeout');
    expect(classifyError({ status: 503 }, { cancelled: true, timedOut: true }).kind).toBe('cancelled');
  });

  it('passes an LlmError through unchanged', () => {
    const original = new LlmError('rate_limit', 'boom', { retriable: true });
    expect(classifyError(original)).toBe(original);
  });

  it('tolerates null, undefined and primitive throwables', () => {
    expect(classifyError(null).kind).toBe('unknown');
    expect(classifyError(undefined).kind).toBe('unknown');
    expect(classifyError('ECONNREFUSED').kind).toBe('network');
  });

  it('classifies the SDK connection error as retriable network via its cause (regression: P03-D08)', () => {
    // The SDK wraps the fetch failure: message "Connection error.", cause TypeError("fetch failed").
    // Matching only the top-level message classified it as non-retriable "unknown".
    const sdkError = new APIConnectionError({ cause: new TypeError('fetch failed') });
    expect(sdkError.message).toBe('Connection error.');
    const err = classifyError(sdkError);
    expect(err.kind).toBe('network');
    expect(err.retriable).toBe(true);
  });

  it('leaves a connection error without a network cause as unknown', () => {
    expect(classifyError(new APIConnectionError({ cause: new Error('something else') })).kind).toBe('unknown');
  });

  it('classifies the SDK connection-timeout error as a retriable timeout (regression: P03-D09)', () => {
    // With SDK retries disabled, a connect timeout or the SDK's own request timeout
    // surfaces as APIConnectionTimeoutError("Request timed out.") with no cause and
    // no status. The previous classification returned non-retriable "unknown".
    const sdkError = new APIConnectionTimeoutError();
    expect(sdkError.message).toBe('Request timed out.');
    const err = classifyError(sdkError);
    expect(err.kind).toBe('timeout');
    expect(err.retriable).toBe(true);
    expect(err.status).toBeNull();
  });

  it('recognises a timeout carried in the cause chain', () => {
    const wrapped = new APIConnectionError({ cause: new Error('connect ETIMEDOUT 192.0.2.1:443') });
    expect(classifyError(wrapped).kind).toBe('timeout');
    expect(classifyError(wrapped).retriable).toBe(true);
  });

  it('lets an HTTP status outrank timeout wording in the message', () => {
    expect(classifyError({ status: 504, message: 'Gateway Timeout' }).kind).toBe('server_error');
    expect(classifyError({ status: 408, message: 'Request Timeout' }).kind).toBe('bad_request');
  });

  it('does not treat an SDK user-abort as retriable unless the caller flags explain it', () => {
    expect(classifyError(new APIUserAbortError()).retriable).toBe(false);
  });
});
