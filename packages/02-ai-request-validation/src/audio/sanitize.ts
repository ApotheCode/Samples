// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-01, M-02-02, M-02-03, M-02-04, M-02-05, M-02-06, M-02-07, M-02-30, M-02-34

/**
 * Filename / id safety for generated assets. Any id that becomes part of a write
 * path is validated BEFORE it reaches the filesystem, and every resolved output
 * path is checked to stay inside its base directory.
 *
 * Fail-closed: an id that cannot be made safe is rejected, not silently coerced.
 */
import * as nodePath from 'node:path';
import type { PlatformPath } from 'node:path';

/**
 * Allowed id charset: lowercase alnum plus `.`, `_`, `-`. No separators, no `..`.
 * Lowercase only, so two accepted ids can never name the same file on a
 * case-insensitive filesystem.
 */
const SAFE_ID_RE = /^[a-z0-9._-]+$/;

/** Longest accepted id, in UTF-16 code units (all accepted ids are ASCII). */
export const MAX_ID_LENGTH = 128;

/** Windows reserved device names, alone or followed by an extension. */
const RESERVED_DEVICE_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
/** The same names as a leading stem of an already-lowercased suggestion. */
const RESERVED_STEM_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?=\.|$)/;

export interface IdCheck {
  ok: boolean;
  /**
   * A suggested safe id. Present even when ok=false for diagnostics, and always
   * itself accepted by checkAssetId. It is a suggestion only: callers must not
   * substitute it for the rejected id.
   */
  sanitized: string;
  reason: string | null;
}

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 0x20) return true;
  return false;
}

/** Map any string to an id that checkAssetId accepts. */
function suggestSafeId(s: string): string {
  const out = s
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.') // collapse dot runs: 'a..b' -> 'a.b'
    .replace(/^\./, '_')
    .replace(RESERVED_STEM_RE, '$1_') // 'nul' -> 'nul_', 'con.txt' -> 'con_.txt'
    .slice(0, MAX_ID_LENGTH)
    .replace(/\.$/, '_');
  return out || '_';
}

/**
 * Validate an id used in an output filename. Rejects path separators, `..`, control
 * characters, leading or trailing dots, uppercase letters, Windows reserved device
 * names, and empty/over-long ids. `sanitized` is a safe suggestion so callers can
 * surface it, but ok=false must fail closed.
 */
export function checkAssetId(raw: unknown): IdCheck {
  const s = typeof raw === 'string' ? raw : '';
  const sanitized = suggestSafeId(s);
  if (s.length === 0) return { ok: false, sanitized, reason: 'id is empty' };
  if (s.length > MAX_ID_LENGTH) return { ok: false, sanitized, reason: `id exceeds ${MAX_ID_LENGTH} chars` };
  if (s.includes('/') || s.includes('\\')) return { ok: false, sanitized, reason: 'id contains a path separator' };
  if (s.includes('..')) return { ok: false, sanitized, reason: 'id contains ".."' };
  if (hasControlChar(s)) return { ok: false, sanitized, reason: 'id contains a control character' };
  if (s.startsWith('.')) return { ok: false, sanitized, reason: 'id starts with "."' };
  if (/[A-Z]/.test(s)) return { ok: false, sanitized, reason: 'id contains uppercase letters (ids are lowercase so they cannot collide on case-insensitive filesystems)' };
  if (!SAFE_ID_RE.test(s)) return { ok: false, sanitized, reason: 'id contains characters outside [a-z0-9._-]' };
  if (s.endsWith('.')) return { ok: false, sanitized, reason: 'id ends with "." (Windows strips trailing dots)' };
  if (RESERVED_DEVICE_RE.test(s)) return { ok: false, sanitized, reason: 'id is a Windows reserved device name' };
  return { ok: true, sanitized: s, reason: null };
}

/** The subset of node:path that safeResolve needs (path.posix, path.win32 or path). */
export type PathApi = Pick<PlatformPath, 'resolve' | 'sep' | 'isAbsolute'>;

export type SafeResolve = (baseDir: string, ...parts: string[]) => string | null;

/**
 * A win32 base must start with a drive root (`C:\`), a UNC `\\server\share`
 * root, or a device-namespace prefix (`\\?\`, `\\.\`).
 */
const WIN32_ROOTED_RE = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/])/;

/**
 * Whether `baseDir` is absolute under the bound flavour, so that resolving it
 * never consults the process working directory. A relative base ('', '.', 'out')
 * fails, and so does a win32 base with no drive or no complete UNC root ('\x',
 * 'C:', '\\server'), which would resolve against the current drive.
 */
function isRootedBase(p: PathApi, baseDir: string): boolean {
  if (!p.isAbsolute(baseDir)) return false;
  return p.sep !== '\\' || WIN32_ROOTED_RE.test(baseDir);
}

/**
 * Build a safeResolve bound to one path flavour. Inject path.posix or path.win32
 * (as the tests do) to compute or test paths for that operating system on any
 * host. The guarantee holds only for the operating system whose rules the
 * flavour implements: for real filesystem paths, use safeResolve (the host
 * flavour). The base must be absolute under that flavour (for win32, rooted
 * at a drive, a UNC share or a device-namespace prefix); otherwise the result
 * is null, so it never depends on the process working directory.
 */
export function createSafeResolve(p: PathApi): SafeResolve {
  return (baseDir, ...parts) => {
    // A relative or drive-less base would silently resolve against the process
    // working directory (or the current drive).
    if (baseDir.length === 0 || !isRootedBase(p, baseDir)) return null;
    // A NUL byte truncates or fails in the OS layer; reject it up front.
    if (baseDir.includes('\0') || parts.some((part) => part.includes('\0'))) return null;
    const base = p.resolve(baseDir);
    const full = p.resolve(base, ...parts);
    if (full === base) return full;
    // A filesystem root ('/', a drive root, a UNC share root) already ends with
    // the separator; appending another one would reject every child.
    const prefix = base.endsWith(p.sep) ? base : base + p.sep;
    return full.startsWith(prefix) ? full : null;
  };
}

/**
 * Resolve `parts` under `baseDir` and check that the result stays inside it. Returns
 * null if the resolved path would escape the base (defence in depth against traversal
 * even if an id check were bypassed), and null if `baseDir` is not absolute for the
 * host's path flavour (see createSafeResolve). Never touches the filesystem: the check is
 * lexical, so a symlink or junction inside baseDir can still point elsewhere. The
 * comparison is case-sensitive, so on Windows a differently cased absolute part is
 * rejected (fail closed).
 */
export const safeResolve: SafeResolve = createSafeResolve(nodePath);
