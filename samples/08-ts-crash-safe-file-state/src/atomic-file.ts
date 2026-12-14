// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-08-09, M-08-10, M-08-11, M-08-12, M-08-13, M-08-14, M-08-15

/**
 * Atomic file publish (temp file -> rename) and JSON read/write.
 *
 * A writer stages the complete new content in a temp file beside the target and then renames the temp file over the
 * target. A concurrent reader therefore observes the previous complete file or the new complete file, never a
 * half-written one, and a crash before the rename leaves the previous file untouched.
 *
 * NO UNLINK BEFORE THE RENAME. Removing the old file first ("rename fails if the target exists") is unnecessary on
 * Windows with Node: `renameSync` replaces an existing target. The unlink would also open a window in which a
 * concurrent reader finds no file at all. test/concurrent-readers.test.ts gates on zero ENOENT reads.
 *
 * Durability: the plain writers do not fsync, so after a power loss the renamed file can be empty or partial on some
 * file systems. `durableWriteText` fsyncs the temp file before the rename. The directory entry itself is not flushed;
 * Windows offers no directory fsync, and on POSIX a caller that needs the rename itself to survive a power loss must
 * also fsync the directory.
 *
 * Every file-system call goes through an injectable `AtomicFsOps` (tests use it for fault injection);
 * the module-level functions use node:fs.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sleepSync } from './lock-env.ts';

export interface AtomicFsOps {
  mkdirp(dir: string): void;
  /** Create or truncate `path` and write all of `data`. */
  writeFile(path: string, data: string | Uint8Array): void;
  open(path: string, flags: 'a' | 'wx'): number;
  writeFd(fd: number, data: string | Uint8Array): void;
  fsync(fd: number): void;
  close(fd: number): void;
  rename(from: string, to: string): void;
  unlink(path: string): void;
  readText(path: string): string;
  now(): number;
  sleepSync(ms: number): void;
  readonly pid: number;
  randomId(): string;
}

export const nodeAtomicFsOps: AtomicFsOps = {
  mkdirp: (dir) => {
    mkdirSync(dir, { recursive: true });
  },
  writeFile: (path, data) => writeFileSync(path, data),
  open: (path, flags) => openSync(path, flags),
  writeFd: (fd, data) => writeFileSync(fd, data),
  fsync: (fd) => fsyncSync(fd),
  close: (fd) => closeSync(fd),
  rename: (from, to) => renameSync(from, to),
  unlink: (path) => unlinkSync(path),
  readText: (path) => readFileSync(path, 'utf8'),
  now: () => Date.now(),
  sleepSync,
  pid: process.pid,
  randomId: () => randomUUID(),
};

/** How long a rename that fails with a transient sharing error is retried before the write fails. */
export const PUBLISH_RETRY_BUDGET_MS = 2000;
/** EPERM / EACCES / EBUSY: on Windows, another handle (a reader, a scanner) briefly blocks the replace. ENOENT is
 *  retried too; when the temp file really is gone the write still fails once the budget is spent. */
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOENT']);

const errnoCode = (e: unknown): string => String((e as NodeJS.ErrnoException | null)?.code ?? '');

/**
 * A JSON file that exists but cannot be parsed: empty, truncated, hand-edited, or saved with a UTF-8 byte-order mark.
 *
 * STILL A SyntaxError, AND STILL THROWN: every caller that fails closed on a parse failure keeps doing so. The error
 * NAMES THE FILE (a bare `JSON.parse` message does not), so it can be reported as an actionable refusal. A BOM is
 * reported, never silently stripped: the bytes on disk are not what this module writes.
 */
export class InvalidJsonFileError extends SyntaxError {
  readonly path: string;
  readonly detail: string;
  constructor(path: string, detail: string) {
    super(`${path} is not readable JSON: ${detail}`);
    this.name = 'InvalidJsonFileError';
    this.path = path;
    this.detail = detail;
  }
}

export interface AtomicFile {
  /** Atomically write `data` as pretty JSON with a trailing newline. Creates parent directories. */
  atomicWriteJson(path: string, data: unknown): void;
  /** Atomically write text (same temp -> rename guarantee). */
  atomicWriteText(path: string, text: string): void;
  /** Atomically write raw bytes; no text encoding anywhere. */
  atomicWriteBytes(path: string, bytes: Uint8Array): void;
  /** `atomicWriteText` with the temp file fsynced before the rename. */
  durableWriteText(path: string, text: string): void;
  /** Write through one descriptor and fsync before the close: `a` appends, `wx` refuses a path that exists. */
  writeSynced(path: string, flags: 'a' | 'wx', data: string | Uint8Array): void;
  readJsonFile<T = unknown>(path: string): T;
  /** null when the file does not exist (also when it disappears between the existence check and the read). */
  readJsonFileIfExists<T = unknown>(path: string): T | null;
}

export function createAtomicFile(overrides: Partial<AtomicFsOps> = {}): AtomicFile {
  const ops: AtomicFsOps = { ...nodeAtomicFsOps, ...overrides };

  /**
   * A temp path NO OTHER WRITER CAN BE USING. A temp name derived from the target alone lets two writers of the same
   * target open the SAME temp file. Each holds its own descriptor and offset, so one writer's shorter payload can be
   * followed by the tail of the other's longer one, and the rename publishes a complete-looking document with a foreign
   * fragment glued to it, or one writer's rename finds its temp file already renamed away. The pid AND a random id: the
   * pid alone collides with the same process's own concurrent writes, and the random id alone says nothing about who
   * left a stray file.
   */
  const tempFor = (path: string): string => `${path}.${ops.pid}.${ops.randomId()}.tmp`;

  const discard = (tmp: string): void => {
    try { ops.unlink(tmp); } catch { /* best effort; the rethrown error is the report */ }
  };

  /**
   * Publish a temp file over its target, or discard it and rethrow. A rename blocked by another handle (EPERM / EACCES
   * / EBUSY on Windows) is retried with a short, growing pause for at most PUBLISH_RETRY_BUDGET_MS. A temp file left
   * behind on failure is debris a later reader would have to reason about, so it is removed before the error is thrown.
   */
  function publish(tmp: string, path: string): void {
    const deadline = ops.now() + PUBLISH_RETRY_BUDGET_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        ops.rename(tmp, path);
        return;
      } catch (err) {
        if (!RETRYABLE_RENAME_CODES.has(errnoCode(err)) || ops.now() >= deadline) {
          discard(tmp);
          throw err;
        }
        ops.sleepSync(Math.min(25, 1 + attempt));
      }
    }
  }

  /** Stage the content in a fresh temp file and publish it. A failed stage removes its partial temp file. */
  function stageAndPublish(path: string, stage: (tmp: string) => void): void {
    ops.mkdirp(dirname(path));
    const tmp = tempFor(path);
    try {
      stage(tmp);
    } catch (err) {
      if (errnoCode(err) !== 'EEXIST') discard(tmp); // EEXIST: the file is not ours, never remove it
      throw err;
    }
    publish(tmp, path);
  }

  function writeSynced(path: string, flags: 'a' | 'wx', data: string | Uint8Array): void {
    const fd = ops.open(path, flags);
    try {
      ops.writeFd(fd, data);
      ops.fsync(fd);
    } finally {
      ops.close(fd);
    }
  }

  function parseJsonText<T>(path: string, text: string): T {
    try {
      return JSON.parse(text) as T;
    } catch (err) {
      const detail = text.charCodeAt(0) === 0xfeff
        ? 'it starts with a UTF-8 byte-order mark (BOM); save it as UTF-8 without a BOM'
        : text.trim() === '' ? 'the file is empty' : (err as Error).message;
      throw new InvalidJsonFileError(path, detail);
    }
  }

  return {
    atomicWriteJson(path, data) {
      const json = JSON.stringify(data, null, 2) as string | undefined;
      if (json === undefined) throw new TypeError(`refusing to write ${path}: the value has no JSON representation (${typeof data})`);
      stageAndPublish(path, (tmp) => ops.writeFile(tmp, `${json}\n`));
    },
    atomicWriteText(path, text) {
      stageAndPublish(path, (tmp) => ops.writeFile(tmp, text));
    },
    atomicWriteBytes(path, bytes) {
      // Separate from the text writer because a decode / re-encode round trip is lossy exactly where byte-exact output
      // matters: invalid UTF-8 sequences collapse to U+FFFD and a BOM may be consumed. This writer never sees a string.
      stageAndPublish(path, (tmp) => ops.writeFile(tmp, bytes));
    },
    durableWriteText(path, text) {
      stageAndPublish(path, (tmp) => writeSynced(tmp, 'wx', text));
    },
    writeSynced,
    readJsonFile<T = unknown>(path: string): T {
      return parseJsonText<T>(path, ops.readText(path));
    },
    readJsonFileIfExists<T = unknown>(path: string): T | null {
      let text: string;
      try {
        text = ops.readText(path);
      } catch (err) {
        if (errnoCode(err) === 'ENOENT') return null;
        throw err;
      }
      return parseJsonText<T>(path, text);
    },
  };
}

const defaultFile = createAtomicFile();
export const atomicWriteJson = defaultFile.atomicWriteJson;
export const atomicWriteText = defaultFile.atomicWriteText;
export const atomicWriteBytes = defaultFile.atomicWriteBytes;
export const durableWriteText = defaultFile.durableWriteText;
export const writeSynced = defaultFile.writeSynced;
export const readJsonFile = defaultFile.readJsonFile;
export const readJsonFileIfExists = defaultFile.readJsonFileIfExists;
