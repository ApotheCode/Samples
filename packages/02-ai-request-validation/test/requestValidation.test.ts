// @provenance new

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as api from '../src/index';
import { validateAudioRequest, type AudioRequestSpec } from '../src/audio/requestValidation';
import { validateImageRequest, type ImageRequestSpec } from '../src/images/requestValidation';
import { validateLiveRequest, type LiveRequestSpec } from '../src/llm/requestValidation';
import { policyCapError } from '../src/policyCap';

const audio: AudioRequestSpec = { text: 'hello', voiceId: 'voice-a', model: 'tts-model-a', assetId: 'speech-001', collectionId: 'collection-001', policyMaxInputChars: 10 };
const image: ImageRequestSpec = { prompt: 'a red square', model: 'image-model-a', resolution: '1080p', aspectRatio: '16:9', assetId: 'image-001', collectionId: 'collection-001', policyMaxPromptChars: 20 };
const text: LiveRequestSpec = {
  promptText: 'hello', promptId: 'p', promptVersion: 'v1', promptHash: createHash('sha256').update('hello').digest('hex'),
  model: 'example-model', temperature: 0.5, maxOutputTokens: 256, stage: 'draft', policyMaxOutputTokens: 1024,
};

/** Caps that must be rejected; a non-number simulates an untyped JSON caller. */
const BAD_CAPS: unknown[] = [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5, '100', null, undefined];

describe('policyCapError', () => {
  it('accepts positive safe integers', () => {
    for (const cap of [1, 800, Number.MAX_SAFE_INTEGER]) expect(policyCapError('cap', cap)).toBeNull();
  });

  it.each(BAD_CAPS)('rejects %s', (cap) => {
    expect(policyCapError('cap', cap)).toMatch(/must be a positive integer/);
  });
});

// Regression: in the original validators `length > NaN` is false, so a NaN cap
// let any length through.
describe('NaN and other unusable caps fail closed', () => {
  it.each(BAD_CAPS)('audio: cap %s rejects the request', (cap) => {
    const r = validateAudioRequest({ ...audio, policyMaxInputChars: cap as number });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/policyMaxInputChars/);
  });

  it.each(BAD_CAPS)('image: cap %s rejects the request', (cap) => {
    const r = validateImageRequest({ ...image, policyMaxPromptChars: cap as number });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/policyMaxPromptChars/);
  });

  it.each(BAD_CAPS)('text: cap %s rejects the request', (cap) => {
    const r = validateLiveRequest({ ...text, policyMaxOutputTokens: cap as number });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/policyMaxOutputTokens/);
  });

  it('a NaN cap rejects even a very long input', () => {
    expect(validateAudioRequest({ ...audio, text: 'x'.repeat(100_000), policyMaxInputChars: Number.NaN }).ok).toBe(false);
    expect(validateImageRequest({ ...image, prompt: 'x'.repeat(100_000), policyMaxPromptChars: Number.NaN }).ok).toBe(false);
    expect(validateLiveRequest({ ...text, maxOutputTokens: 1_000_000, policyMaxOutputTokens: Number.NaN }).ok).toBe(false);
  });
});

describe('cap boundaries', () => {
  it('accepts input exactly at the cap and rejects one unit over', () => {
    expect(validateAudioRequest({ ...audio, text: 'x'.repeat(10) }).ok).toBe(true);
    expect(validateAudioRequest({ ...audio, text: 'x'.repeat(11) }).errors).toEqual(['input text 11 chars exceeds policy cap 10']);
    expect(validateImageRequest({ ...image, prompt: 'x'.repeat(20) }).ok).toBe(true);
    expect(validateImageRequest({ ...image, prompt: 'x'.repeat(21) }).ok).toBe(false);
    expect(validateLiveRequest({ ...text, maxOutputTokens: 1024 }).ok).toBe(true);
    expect(validateLiveRequest({ ...text, maxOutputTokens: 1025 }).ok).toBe(false);
  });
});

describe('validateAudioRequest', () => {
  it('accepts a well-formed request', () => {
    expect(validateAudioRequest(audio)).toEqual({ ok: true, errors: [] });
  });

  it('accumulates every error instead of stopping at the first', () => {
    const r = validateAudioRequest({ text: '  ', voiceId: null, model: '', assetId: 'A/B', collectionId: '', policyMaxInputChars: 10 });
    expect(r.errors).toEqual([
      'input text is empty',
      'voice id is missing',
      'model is missing',
      'unsafe asset id: id contains a path separator (suggested: a_b)',
      'unsafe collection id: id is empty (suggested: _)',
    ]);
  });
});

describe('validateImageRequest', () => {
  it('accepts every known resolution and common aspect ratios', () => {
    for (const resolution of api.KNOWN_RESOLUTIONS) expect(validateImageRequest({ ...image, resolution }).ok).toBe(true);
    for (const aspectRatio of ['1:1', '4:3', '9:16', '21:9']) expect(validateImageRequest({ ...image, aspectRatio }).ok).toBe(true);
  });

  it('rejects zero terms and malformed ratios', () => {
    for (const aspectRatio of ['0:9', '16:0', '00:00']) expect(validateImageRequest({ ...image, aspectRatio }).errors).toEqual([`aspect ratio '${aspectRatio}' has a zero term`]);
    for (const aspectRatio of ['16x9', '16:9:1', ' 16:9', '-1:9', '1.5:1']) expect(validateImageRequest({ ...image, aspectRatio }).ok).toBe(false);
  });

  it('rejects ratios with three-digit terms (documented limit of the format check)', () => {
    expect(validateImageRequest({ ...image, aspectRatio: '256:135' }).ok).toBe(false);
  });

  it('rejects an unknown resolution', () => {
    expect(validateImageRequest({ ...image, resolution: '4k' }).errors[0]).toMatch(/unknown resolution '4k'/);
  });
});

describe('validateLiveRequest', () => {
  it('accepts temperature at both ends of [0, 1] and rejects NaN', () => {
    expect(validateLiveRequest({ ...text, temperature: 0 }).ok).toBe(true);
    expect(validateLiveRequest({ ...text, temperature: 1 }).ok).toBe(true);
    expect(validateLiveRequest({ ...text, temperature: Number.NaN }).ok).toBe(false);
    expect(validateLiveRequest({ ...text, temperature: -0.01 }).ok).toBe(false);
  });

  it('rejects non-integer and non-positive output budgets', () => {
    for (const maxOutputTokens of [0, -5, 1.5, Number.NaN]) expect(validateLiveRequest({ ...text, maxOutputTokens }).ok).toBe(false);
  });

  it('rejects an uppercase or truncated prompt hash', () => {
    expect(validateLiveRequest({ ...text, promptHash: text.promptHash!.toUpperCase() }).ok).toBe(false);
    expect(validateLiveRequest({ ...text, promptHash: text.promptHash!.slice(1) }).ok).toBe(false);
    expect(validateLiveRequest({ ...text, promptHash: null }).ok).toBe(false);
  });

  it('does not gate stages outside the approval set', () => {
    expect(validateLiveRequest({ ...text, stage: 'draft' }).ok).toBe(true);
    expect(validateLiveRequest({ ...text, stage: 'review' }).ok).toBe(true);
  });

  // Regression: the original only rejected `approvalSatisfied === false`, so a
  // gated stage with the flag omitted was allowed through.
  it('rejects a gated stage unless approval is explicitly true', () => {
    const withoutFlag: LiveRequestSpec = { ...text, stage: 'publish' };
    expect('approvalSatisfied' in withoutFlag).toBe(false);
    const missing = validateLiveRequest(withoutFlag);
    expect(missing.ok).toBe(false);
    expect(missing.errors).toEqual(["stage 'publish' requires a satisfied prior approval"]);
    expect(validateLiveRequest({ ...text, stage: 'publish', approvalSatisfied: undefined }).ok).toBe(false);
    expect(validateLiveRequest({ ...text, stage: 'publish', approvalSatisfied: false }).ok).toBe(false);
    expect(validateLiveRequest({ ...text, stage: 'publish', approvalSatisfied: 'yes' as unknown as boolean }).ok).toBe(false);
    expect(validateLiveRequest({ ...text, stage: 'publish', approvalSatisfied: true }).ok).toBe(true);
  });
});

// Regression (P02-D09, P02-D10, P02-D11): the original validators called .trim()
// or .split() on fields without checking their type, so input from an untyped
// caller (for example parsed JSON) threw a TypeError instead of returning
// { ok: false, errors }, and a non-string prompt hash could pass the regex test
// through string coercion.
describe('untyped input fails closed without throwing', () => {
  /** Values of the wrong type for a string field; none may throw or be accepted. */
  const NOT_STRINGS: unknown[] = [null, undefined, 0, 5, true, {}, [], ['x'], Symbol('x'), () => 'x'];
  /** Values of the wrong type for a numeric field. */
  const NOT_NUMBERS: unknown[] = [null, undefined, '0.5', '5', true, {}, [], [1], Symbol('x')];
  const NOT_OBJECTS: unknown[] = [null, undefined, 0, 42, 'request', true, [], [{}]];

  type Validator = (spec: never) => { ok: boolean; errors: string[] };
  const validators: [string, Validator, Record<string, unknown>][] = [
    ['audio', validateAudioRequest, audio as unknown as Record<string, unknown>],
    ['image', validateImageRequest, image as unknown as Record<string, unknown>],
    ['text', validateLiveRequest, text as unknown as Record<string, unknown>],
  ];

  const run = (validate: Validator, spec: unknown) => validate(spec as never);
  /** Test label for a value; JSON.stringify returns undefined for some inputs and throws for none of these. */
  const show = (value: unknown): string =>
    typeof value === 'symbol' || typeof value === 'function' || value === undefined ? typeof value : JSON.stringify(value);

  /** Fields to corrupt, with the pattern their error must match. */
  const stringFields: Record<string, [string, RegExp][]> = {
    audio: [['text', /input text/], ['voiceId', /voice id/], ['model', /model/], ['assetId', /asset id/], ['collectionId', /collection id/]],
    image: [['prompt', /image prompt/], ['model', /model/], ['resolution', /resolution/], ['aspectRatio', /aspect ratio/], ['assetId', /asset id/], ['collectionId', /collection id/]],
    text: [['promptText', /prompt is empty/], ['promptId', /prompt_id/], ['promptVersion', /prompt_version/], ['promptHash', /prompt_hash/], ['model', /model/], ['stage', /stage/]],
  };
  const numberFields: Record<string, [string, RegExp][]> = {
    audio: [['policyMaxInputChars', /policyMaxInputChars/]],
    image: [['policyMaxPromptChars', /policyMaxPromptChars/]],
    text: [['temperature', /temperature/], ['maxOutputTokens', /maxOutputTokens/], ['policyMaxOutputTokens', /policyMaxOutputTokens/]],
  };

  it.each(validators)('%s: a request that is not an object is rejected', (_name, validate) => {
    for (const spec of NOT_OBJECTS) {
      const r = run(validate, spec);
      expect(r.ok, String(spec)).toBe(false);
      expect(r.errors).toEqual([expect.stringMatching(/^request must be an object \(got /)]);
    }
  });

  it.each(validators)('%s: wrongly typed string fields are reported, not thrown', (name, validate, valid) => {
    for (const [field, pattern] of stringFields[name]!) {
      for (const value of NOT_STRINGS) {
        const label = `${field} = ${show(value)}`;
        const r = run(validate, { ...valid, [field]: value });
        expect(r.ok, label).toBe(false);
        expect(r.errors.join('\n'), label).toMatch(pattern);
      }
    }
  });

  it.each(validators)('%s: wrongly typed numeric fields are reported, not thrown', (name, validate, valid) => {
    for (const [field, pattern] of numberFields[name]!) {
      for (const value of NOT_NUMBERS) {
        const label = `${field} = ${show(value)}`;
        const r = run(validate, { ...valid, [field]: value });
        expect(r.ok, label).toBe(false);
        expect(r.errors.join('\n'), label).toMatch(pattern);
      }
    }
  });

  it('an empty object lists every missing field', () => {
    expect(run(validateAudioRequest, {}).errors).toEqual([
      'policy cap policyMaxInputChars must be a positive integer (got undefined)',
      'input text is empty',
      'voice id is missing',
      'model is missing',
      'unsafe asset id: id is empty (suggested: _)',
      'unsafe collection id: id is empty (suggested: _)',
    ]);
    expect(run(validateImageRequest, {}).errors).toEqual([
      'policy cap policyMaxPromptChars must be a positive integer (got undefined)',
      'image prompt is empty',
      'model is missing',
      'resolution must be a string (got undefined)',
      'aspect ratio must be a string (got undefined)',
      'unsafe asset id: id is empty (suggested: _)',
      'unsafe collection id: id is empty (suggested: _)',
    ]);
    expect(run(validateLiveRequest, {}).errors).toEqual([
      'prompt is empty',
      'prompt_id is missing',
      'prompt_version is missing',
      'prompt_hash is missing or not a sha256',
      'model is missing',
      'temperature must be a number (got undefined)',
      'policy cap policyMaxOutputTokens must be a positive integer (got undefined)',
      'maxOutputTokens must be a positive integer (got undefined)',
      'unknown request stage (got undefined)',
    ]);
  });

  it('names the type of a wrongly typed field and keeps collecting errors', () => {
    expect(run(validateAudioRequest, { ...audio, voiceId: 5, model: {} }).errors).toEqual([
      'voice id must be a string (got 5)',
      'model must be a string (got object)',
    ]);
    expect(run(validateImageRequest, { ...image, aspectRatio: ['16:9'], resolution: ['1080p'] }).errors).toEqual([
      'resolution must be a string (got array)',
      'aspect ratio must be a string (got array)',
    ]);
    expect(run(validateLiveRequest, { ...text, promptId: 5, stage: Symbol('draft') }).errors).toEqual([
      'prompt_id must be a string (got 5)',
      'unknown request stage (got symbol)',
    ]);
  });

  it('does not accept a non-string prompt hash that coerces to a valid hash', () => {
    const hash = text.promptHash!;
    expect(run(validateLiveRequest, { ...text, promptHash: [hash] }).ok).toBe(false);
    expect(run(validateLiveRequest, { ...text, promptHash: { toString: () => hash } }).ok).toBe(false);
  });
});

describe('public index', () => {
  it('exposes the validators and helpers', () => {
    expect(Object.keys(api).sort()).toEqual([
      'APPROVAL_GATED_STAGES', 'KNOWN_RESOLUTIONS', 'MAX_ID_LENGTH', 'MAX_IMAGE_DIMENSION', 'REQUEST_STAGES',
      'checkAssetId', 'createSafeResolve', 'inspectImage', 'policyCapError', 'safeResolve',
      'validateAudioRequest', 'validateImageBytes', 'validateImageRequest', 'validateLiveRequest',
    ]);
  });
});
