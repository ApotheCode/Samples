// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-22, M-02-31, M-02-32

import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkAssetId, safeResolve } from '../../src/audio/sanitize';
import { validateAudioRequest } from '../../src/audio/requestValidation';

const ID = 'collection-001';
// An absolute base on the host flavour ('/base' on posix, '<current drive>:\base' on Windows).
const BASE = path.resolve('/base');

describe('audio ids (adapted)', () => {
  it('unsafe asset ids are rejected and path traversal is blocked', () => {
    expect(checkAssetId('../../etc/passwd').ok).toBe(false); // traversal id rejected
    expect(checkAssetId('a/b').ok).toBe(false); // separator rejected
    expect(checkAssetId('speech-001').ok).toBe(true); // safe id accepted
    // validator rejects unsafe asset id
    expect(validateAudioRequest({ text: 'hi', voiceId: 'v', model: 'm', assetId: '../escape', collectionId: ID, policyMaxInputChars: 800 }).ok).toBe(false);
    expect(safeResolve(BASE, '..', '..', 'etc')).toBeNull(); // safeResolve blocks escape
    expect(safeResolve(BASE, 'assets', 'x.mp3')).not.toBeNull(); // safeResolve allows in-bounds
  });
});
