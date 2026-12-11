// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-24

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validateLiveRequest } from '../../src/llm/requestValidation';

const validHash = createHash('sha256').update('prompt').digest('hex');

describe('text request validation (adapted)', () => {
  it('accepts a well-formed request and rejects malformed ones', () => {
    const base = { promptText: 'hello', promptId: 'p', promptVersion: 'v1', promptHash: validHash, model: 'example-model', temperature: 0, maxOutputTokens: 256, stage: 'draft' as const, policyMaxOutputTokens: 1024 };
    expect(validateLiveRequest(base).ok).toBe(true); // valid request passes
    expect(validateLiveRequest({ ...base, promptText: '  ' }).ok).toBe(false); // empty prompt rejected
    expect(validateLiveRequest({ ...base, promptHash: 'nope' }).ok).toBe(false); // non-sha256 hash rejected
    expect(validateLiveRequest({ ...base, temperature: 2 }).ok).toBe(false); // temperature out of range rejected
    expect(validateLiveRequest({ ...base, maxOutputTokens: 99999 }).ok).toBe(false); // over policy output cap rejected
    expect(validateLiveRequest({ ...base, stage: 'nonsense' as never }).ok).toBe(false); // unknown stage rejected
    expect(validateLiveRequest({ ...base, stage: 'publish', approvalSatisfied: false }).ok).toBe(false); // gated stage without approval rejected
  });
});
