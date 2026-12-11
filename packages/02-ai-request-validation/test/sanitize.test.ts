// @provenance new

import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkAssetId, createSafeResolve, MAX_ID_LENGTH, safeResolve } from '../src/audio/sanitize';

const posix = createSafeResolve(path.posix);
const win32 = createSafeResolve(path.win32);

/** Deterministic PRNG (mulberry32, a public-domain generator by Tommy Ettinger) so the property test is reproducible. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('safeResolve containment (posix flavour)', () => {
  const base = '/srv/base';

  it('allows paths inside the base, including the base itself', () => {
    expect(posix(base, 'assets', 'x.mp3')).toBe('/srv/base/assets/x.mp3');
    expect(posix(base)).toBe('/srv/base');
    expect(posix(base, '.')).toBe('/srv/base');
    expect(posix(base, 'a/../b')).toBe('/srv/base/b');
    expect(posix('/srv/base/', 'x')).toBe('/srv/base/x'); // trailing separator on the base
  });

  it('treats a name that merely starts with ".." as a child, not a traversal', () => {
    expect(posix(base, '..foo')).toBe('/srv/base/..foo');
  });

  it('rejects ".." traversal', () => {
    expect(posix(base, '..')).toBeNull();
    expect(posix(base, '..', '..', 'etc')).toBeNull();
    expect(posix(base, 'a/../../x')).toBeNull();
  });

  it('rejects prefix-sibling directories (/base vs /base-evil)', () => {
    expect(posix(base, '../base-evil/x')).toBeNull();
    expect(posix(base, '/srv/base-evil/x')).toBeNull();
    expect(posix(base, '/srv/basement')).toBeNull();
  });

  it('rejects absolute-path injection outside the base', () => {
    expect(posix(base, '/etc/passwd')).toBeNull();
    expect(posix(base, 'assets', '/etc/passwd')).toBeNull();
  });

  it('accepts an absolute part that still lands inside the base', () => {
    expect(posix(base, '/srv/base/inner')).toBe('/srv/base/inner');
  });

  it('treats a backslash as an ordinary filename character on posix', () => {
    // On posix '..\\..\\x' is a single (odd) file name inside the base, not a traversal.
    expect(posix(base, '..\\..\\x')).toBe('/srv/base/..\\..\\x');
  });

  it('rejects NUL bytes in a part or in the base', () => {
    expect(posix(base, 'a\0b')).toBeNull();
    expect(posix(base, 'ok', 'x.mp3\0.txt')).toBeNull();
    expect(posix('/srv/ba\0se', 'x')).toBeNull();
  });

  it('rejects an empty base instead of falling back to the working directory', () => {
    expect(posix('', 'x')).toBeNull();
  });

  // Regression (M-02-30): a relative base was resolved against process.cwd(),
  // so the result depended on the host even with path.posix injected.
  it('rejects a relative base instead of resolving it against the working directory', () => {
    for (const relative of ['.', ' ', 'out', './out', '../out', 'srv/base']) {
      expect(posix(relative, 'x'), relative).toBeNull();
      expect(posix(relative), relative).toBeNull();
    }
  });

  // Regression: the original compared against base + sep, which is '//' for '/',
  // so every child of a filesystem-root base was rejected.
  it('allows children of the filesystem root', () => {
    expect(posix('/', 'a')).toBe('/a');
    expect(posix('/', 'a', 'b.txt')).toBe('/a/b.txt');
    expect(posix('/', '..', 'a')).toBe('/a'); // '..' cannot climb above the root
    expect(posix('/')).toBe('/');
  });
});

describe('safeResolve containment (win32 flavour)', () => {
  const base = 'C:\\data\\base';

  it('allows paths inside the base with either separator', () => {
    expect(win32(base, 'assets', 'x.png')).toBe('C:\\data\\base\\assets\\x.png');
    expect(win32(base, 'a/b\\c')).toBe('C:\\data\\base\\a\\b\\c');
    // The same base written with forward slashes and a trailing separator.
    expect(win32(base.replaceAll('\\', '/') + '/', 'x')).toBe('C:\\data\\base\\x');
  });

  it('rejects ".." traversal with backslashes, forward slashes or a mix', () => {
    expect(win32(base, '..\\..\\x')).toBeNull();
    expect(win32(base, '../..', 'x')).toBeNull();
    expect(win32(base, 'a\\../..\\x')).toBeNull();
  });

  it('rejects prefix-sibling directories', () => {
    expect(win32(base, '..\\base-evil\\x')).toBeNull();
    expect(win32(base, 'C:\\data\\base-evil\\x')).toBeNull();
  });

  it('rejects absolute injection: other drive, UNC share, drive-root-relative', () => {
    expect(win32(base, 'D:\\x')).toBeNull();
    expect(win32(base, '\\\\server\\share\\x')).toBeNull();
    expect(win32(base, '/x')).toBeNull(); // root of the current drive
    expect(win32(base, '\\x')).toBeNull();
  });

  it('resolves a drive-relative part against the base on the same drive', () => {
    expect(win32(base, 'C:x')).toBe('C:\\data\\base\\x');
  });

  it('fails closed on a differently cased absolute part (comparison is case-sensitive)', () => {
    expect(win32(base, 'c:\\DATA\\base\\x')).toBeNull();
  });

  it('rejects NUL bytes', () => {
    expect(win32(base, 'x\0.png')).toBeNull();
  });

  // Regression (M-02-30): a base without a drive or a complete UNC root was
  // resolved against the current drive or working directory of the host.
  it('rejects a relative, drive-relative or drive-less base', () => {
    for (const unrooted of ['.', ' ', 'out', 'data\\base', 'C:', 'C:data', '\\', '\\data\\base', '/data/base', '\\\\server', '\\\\server\\', '//server']) {
      expect(win32(unrooted, 'x'), unrooted).toBeNull();
      expect(win32(unrooted), unrooted).toBeNull();
    }
  });

  it('accepts bases rooted at a drive, a UNC share or a device path', () => {
    expect(win32('c:\\data', 'x')).toBe('c:\\data\\x');
    expect(win32('//server/share/dir', 'x')).toBe('\\\\server\\share\\dir\\x');
    expect(win32('\\\\?\\C:\\data\\base', 'x')).toBe('\\\\?\\C:\\data\\base\\x');
    expect(win32('\\\\?\\UNC\\server\\share', 'x')).toBe('\\\\?\\UNC\\server\\share\\x');
  });

  // Regression: a drive root or UNC share root already ends with '\', so the
  // original 'base + sep' prefix ('C:\\\\') rejected every child.
  it('allows children of a drive root and of a UNC share root', () => {
    expect(win32('C:\\', 'a')).toBe('C:\\a');
    expect(win32('C:/', 'a', 'b.png')).toBe('C:\\a\\b.png');
    expect(win32('\\\\server\\share', 'a')).toBe('\\\\server\\share\\a');
    expect(win32('\\\\server\\share', '..', 'other', 'x')).toBe('\\\\server\\share\\other\\x');
  });
});

describe('safeResolve (host flavour)', () => {
  it('matches the injected implementation for the host path module', () => {
    const host = createSafeResolve(path);
    const base = path.resolve('portfolio-test-base');
    expect(safeResolve(base, 'a', 'b')).toBe(host(base, 'a', 'b'));
    expect(safeResolve(base, '..', 'x')).toBeNull();
    expect(safeResolve('portfolio-test-base', 'x')).toBeNull(); // relative base
  });
});

describe('checkAssetId', () => {
  it('accepts lowercase ids built from [a-z0-9._-]', () => {
    for (const id of ['a', 'image-001', 'speech_01', 'clip.v2', 'x'.repeat(MAX_ID_LENGTH), 'console', 'nul-1', 'com10', 'auxiliary']) {
      expect(checkAssetId(id), id).toEqual({ ok: true, sanitized: id, reason: null });
    }
  });

  it.each([
    ['', 'id is empty'],
    ['x'.repeat(MAX_ID_LENGTH + 1), 'exceeds'],
    ['a/b', 'path separator'],
    ['a\\b', 'path separator'],
    ['..', 'separator|".."'],
    ['a..b', '".."'],
    ['a\0b', 'control character'],
    ['a\nb', 'control character'],
    ['.hidden', 'starts with "."'],
    ['a b', 'outside'],
    ['a:b', 'outside'],
    ['caf\u00e9', 'outside'],
  ])('rejects %j', (id, reason) => {
    const r = checkAssetId(id);
    expect(r.ok).toBe(false);
    expect(r.reason ?? '').toMatch(new RegExp(reason));
  });

  it('rejects non-string input', () => {
    for (const v of [undefined, null, 42, {}, ['a']]) expect(checkAssetId(v)).toMatchObject({ ok: false, sanitized: '_' });
  });

  // Regression (P02-D03 hardening): names the original accepted but that are unsafe
  // or ambiguous as Windows file names.
  it.each(['con', 'CON', 'prn', 'aux', 'nul', 'nul.mp3', 'com1', 'com0', 'lpt9', 'lpt1.txt', 'con.tar.gz'])(
    'rejects the Windows reserved device name %j',
    (id) => {
      expect(checkAssetId(id).ok).toBe(false);
    },
  );

  it('rejects a trailing dot, which Windows strips (so "abc." would alias "abc")', () => {
    expect(checkAssetId('abc.')).toMatchObject({ ok: false, reason: expect.stringMatching(/ends with/) });
  });

  it('rejects uppercase so ids differing only in case cannot alias one file', () => {
    expect(checkAssetId('Intro')).toMatchObject({ ok: false, reason: expect.stringMatching(/uppercase/) });
    expect(checkAssetId('intro').ok).toBe(true);
  });

  // Regression: the original suggestion for 'a..b' was 'a..b', which it rejects.
  it('suggests an id that is itself accepted for "a..b"', () => {
    const r = checkAssetId('a..b');
    expect(r.ok).toBe(false);
    expect(r.sanitized).toBe('a.b');
    expect(checkAssetId(r.sanitized).ok).toBe(true);
  });

  it.each([
    ['', '_'],
    ['../../etc/passwd', '__._etc_passwd'],
    ['item 01', 'item_01'],
    ['NUL', 'nul_'],
    ['con.txt', 'con_.txt'],
    ['abc.', 'abc_'],
    ['...', '_'],
    ['Intro', 'intro'],
  ])('suggests a safe replacement for %j', (raw, suggestion) => {
    const r = checkAssetId(raw);
    expect(r.ok).toBe(false);
    expect(r.sanitized).toBe(suggestion);
    expect(checkAssetId(r.sanitized).ok).toBe(true);
  });

  it('property: every suggestion is accepted, and accepted ids are returned unchanged', () => {
    const alphabet = ['a', 'b', 'z', '0', '9', '.', '.', '-', '_', '/', '\\', ' ', ':', '\0', '\n', 'A', 'Z', '\u00e9', '\u{1F600}', 'c', 'o', 'n', 'u', 'l', 'p', 't', 'm', '1'];
    const rand = prng(0x5eed);
    for (let i = 0; i < 5000; i++) {
      const len = Math.floor(rand() * 140);
      let s = '';
      for (let j = 0; j < len; j++) s += alphabet[Math.floor(rand() * alphabet.length)]!;
      if (i % 7 === 0) s = ['con', 'nul', 'lpt3', 'com7', 'aux', 'prn'][i % 6]! + s.slice(0, 5);
      const r = checkAssetId(s);
      const again = checkAssetId(r.sanitized);
      expect(again.ok, `suggestion for ${JSON.stringify(s)} -> ${JSON.stringify(r.sanitized)}`).toBe(true);
      if (r.ok) expect(r.sanitized).toBe(s);
    }
  });
});
