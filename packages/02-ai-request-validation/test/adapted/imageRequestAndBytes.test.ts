// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-23, M-02-33, M-02-37

import { describe, expect, it } from 'vitest';
import { validateImageRequest } from '../../src/images/requestValidation';
import { inspectImage, validateImageBytes } from '../../src/images/imageValidation';
import {
  GARBAGE, JPEG_1280x720, JPEG_200x100, JPEG_NO_EOI, PNG_720, PNG_NO_IEND, PNG_SQUARE, TRUNCATED_PNG,
} from '../fixtures/imageBytes';

const ID = 'collection-001';

describe('image request validation (adapted)', () => {
  it('rejects empty prompt, bad resolution/aspect, unsafe ids', () => {
    const ok = validateImageRequest({ prompt: 'x', model: 'image-model-a', resolution: '720p', aspectRatio: '16:9', assetId: 'image-001', collectionId: ID, policyMaxPromptChars: 100 });
    expect(ok.ok).toBe(true); // valid request passes
    const bad = validateImageRequest({ prompt: '', model: '', resolution: '999p', aspectRatio: 'wide', assetId: '../evil', collectionId: ID, policyMaxPromptChars: 100 });
    // empty prompt + no model + bad res + bad aspect + unsafe id all flagged
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(4);
    const tooLong = validateImageRequest({ prompt: 'x'.repeat(200), model: 'm', resolution: '720p', aspectRatio: '16:9', assetId: 'a', collectionId: ID, policyMaxPromptChars: 100 });
    expect(tooLong.ok).toBe(false); // over-cap prompt rejected
  });
});

describe('image byte validation (adapted)', () => {
  it('inspectImage parses PNG + JPEG and rejects garbage/partial/empty', () => {
    const png = inspectImage(PNG_720);
    expect(png).toMatchObject({ ok: true, mime: 'image/png', width: 1280, height: 720 }); // PNG dims parsed
    const jpg = inspectImage(JPEG_200x100);
    expect(jpg).toMatchObject({ ok: true, mime: 'image/jpeg', width: 200, height: 100 }); // JPEG dims parsed
    expect(inspectImage(GARBAGE).ok).toBe(false); // garbage -> unsupported
    expect(inspectImage(GARBAGE).mime).toBeNull();
    expect(inspectImage(TRUNCATED_PNG).ok).toBe(false); // PNG cut before IHDR -> rejected
    expect(inspectImage(new Uint8Array(0)).ok).toBe(false); // empty -> rejected
  });

  it('header-valid but truncated images are rejected (partial-download defence)', () => {
    const png = inspectImage(PNG_NO_IEND);
    expect(png.ok).toBe(false); // PNG without an IEND end chunk is rejected
    expect(png.reason ?? '').toMatch(/IEND/);
    const jpg = inspectImage(JPEG_NO_EOI);
    expect(jpg.ok).toBe(false); // JPEG without an EOI end marker is rejected
    expect(jpg.reason ?? '').toMatch(/EOI/);
    // A structurally complete JPEG (with EOI) still parses.
    expect(inspectImage(JPEG_1280x720)).toMatchObject({ ok: true, width: 1280, height: 720 });
  });

  it('validateImageBytes enforces aspect within tolerance + min size', () => {
    const good = validateImageBytes(PNG_720, { expectedWidth: 1280, expectedHeight: 720 });
    expect(good.ok).toBe(true); // 16:9 PNG matches requested 16:9
    expect(good.aspect_match).toBe(true);
    const wrongAspect = validateImageBytes(PNG_SQUARE, { expectedWidth: 1280, expectedHeight: 720 });
    expect(wrongAspect.ok).toBe(false); // square image vs 16:9 request rejected
    expect(wrongAspect.aspect_match).toBe(false);
    const partial = validateImageBytes(JPEG_200x100, { minBytes: 1024 });
    expect(partial.ok).toBe(false); // below minBytes -> rejected
  });
});
