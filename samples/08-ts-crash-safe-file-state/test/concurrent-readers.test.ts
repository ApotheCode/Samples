// @provenance new

/**
 * READERS NEVER OBSERVE A TRUNCATED FILE (real processes, test/workers/file-worker.ts).
 *
 * 1. Deterministic handshake: a writer process is paused half-way through a write, and this process reads the target
 *    at exactly that point. The atomic writer must show the previous complete document; the in-place writer (the
 *    negative control) must show a truncated one, which proves the read really happens mid-write.
 * 2. A crash at that point (the paused writer's process tree is killed) leaves the previous document intact.
 * 3. Free-running: two writer processes publish documents of varying size while three reader processes read in a
 *    tight loop. Every successful read must parse and pass its self-check, and no read may find the file missing.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PUBLISH_RETRY_BUDGET_MS, atomicWriteJson, readJsonFile } from '../src/index.ts';
import { doneCount, finish, killAll, killTree, startWorker, waitUntil } from './helpers/process-tree.ts';
import { scratchDir, tempFiles } from './helpers/scratch.ts';

after(() => killAll());

const OLD = { writer: 'previous', seq: 0, len: 3, payload: 'old' };

async function pausedWrite(variant: 'atomic' | 'in-place'): Promise<{ dir: string; target: string; midWrite: string; stagedPath: string; finishWrite: () => Promise<void>; kill: () => Promise<void> }> {
  const dir = scratchDir(`paused-${variant}`);
  const target = join(dir, 'state.json');
  atomicWriteJson(target, OLD);
  const w = startWorker('file', ['pause-writer', target, dir, variant], `pause-writer ${variant}`);
  await waitUntil(() => existsSync(join(dir, 'paused')), `the ${variant} writer to pause mid-write`, 60_000);
  const stagedPath = readFileSync(join(dir, 'paused'), 'utf8');
  const midWrite = readFileSync(target, 'utf8');
  return {
    dir,
    target,
    midWrite,
    stagedPath,
    finishWrite: async () => {
      writeFileSync(join(dir, 'go'), '1');
      const r = await finish(w, 60_000);
      assert.equal(r.code, 0, r.stderr.slice(-1500));
      assert.equal(doneCount(r.stdout, 'pause-writer', variant), 1);
    },
    kill: async () => {
      killTree(w.child);
      await finish(w, 30_000);
    },
  };
}

test('PAUSED MID-WRITE: a reader sees the previous complete document while the atomic writer is between write and rename', async () => {
  const p = await pausedWrite('atomic');
  assert.deepEqual(JSON.parse(p.midWrite), OLD, 'the target still holds the previous complete document');
  assert.ok(existsSync(p.stagedPath) && basename(p.stagedPath).startsWith('state.json.'), 'precondition: the new content is staged in a temp file beside the target');
  assert.equal(JSON.parse(readFileSync(p.stagedPath, 'utf8')).writer, 'next', 'precondition: the staged temp file is complete');
  await p.finishWrite();
  assert.equal(readJsonFile<{ writer: string }>(p.target).writer, 'next', 'after the rename the reader sees the new document');
  assert.deepEqual(tempFiles(p.dir), []);
});

test('PAUSED MID-WRITE NEGATIVE CONTROL: with an in-place writer the same read observes truncated JSON', async () => {
  const p = await pausedWrite('in-place');
  assert.throws(() => JSON.parse(p.midWrite), SyntaxError, 'the read happened mid-write, so in-place writing exposes a torn file');
  assert.ok(p.midWrite.length > 0, 'the first half of the document was visible');
  await p.finishWrite();
  assert.equal(readJsonFile<{ writer: string }>(p.target).writer, 'next');
});

test('CRASH BETWEEN WRITE AND RENAME: killing the writer leaves the previous document intact; only a named temp file remains', async () => {
  const p = await pausedWrite('atomic');
  await p.kill();
  assert.deepEqual(readJsonFile(p.target), OLD, 'the target is the previous complete document');
  const left = tempFiles(p.dir);
  assert.deepEqual(left, [basename(p.stagedPath)], 'the crashed write leaves exactly its own temp file');
  assert.match(left[0] ?? '', /^state\.json\.\d+\.[0-9a-f-]{36}\.tmp$/, 'named <target>.<pid>.<random id>.tmp, so its origin is identifiable');
});

test('CONCURRENT READERS: two writers and three readers in separate processes; no truncated or missing file is ever read', async () => {
  const dir = scratchDir('readers');
  const target = join(dir, 'state.json');
  atomicWriteJson(target, OLD);
  const WRITES = 100;
  const READER_GAP_US = '200'; // a gap between reads; see the README on rename starvation by gapless readers
  const writers = [0, 1].map((i) => startWorker('file', ['writer', target, dir, String(i), String(WRITES)], `writer ${i}`));
  const readers = [0, 1, 2].map((i) => startWorker('file', ['reader', target, dir, String(i), READER_GAP_US], `reader ${i}`));
  await waitUntil(() => readdirSync(dir).filter((n) => n.startsWith('ready-')).length === 5, 'all workers ready', 60_000);
  writeFileSync(join(dir, 'go'), '1');
  for (const [i, w] of writers.entries()) {
    const r = await finish(w, 120_000);
    assert.equal(r.code, 0, `writer ${i}: ${r.stderr.slice(-1500)}`);
    assert.equal(doneCount(r.stdout, 'writer', String(i)), WRITES, `writer ${i} published every document`);
  }
  writeFileSync(join(dir, 'writers-done'), '1');
  const results = [];
  for (const [i, w] of readers.entries()) {
    const r = await finish(w, 60_000);
    assert.equal(r.code, 0, `reader ${i}: ${r.stderr.slice(-1500)}`);
    const stats = JSON.parse(readFileSync(join(dir, `reader-${i}.json`), 'utf8')) as { ok: number; torn: number; enoent: number; transient: number; samples: string[] };
    assert.equal(doneCount(r.stdout, 'reader', String(i)), stats.ok);
    results.push(stats);
  }
  const writerStats = [0, 1].map((i) => JSON.parse(readFileSync(join(dir, `writer-${i}.json`), 'utf8')) as { renameRetries: number; maxRetriesOneWrite: number; maxMsOneWrite: number; failures: string[] });
  assert.deepEqual(results.map((s) => s.torn), [0, 0, 0], `no reader ever saw a truncated or spliced document: ${JSON.stringify(results.map((s) => s.samples))}`);
  assert.deepEqual(results.map((s) => s.enoent), [0, 0, 0], 'no reader ever found the file missing (no unlink before rename)');
  assert.ok(results.every((s) => s.ok > 0), 'precondition: every reader completed reads while the writers ran');
  assert.deepEqual(writerStats.flatMap((s) => s.failures), [], 'no write failed');
  const final = readJsonFile<{ payload: string; len: number }>(target);
  assert.equal(final.payload.length, final.len, 'the final document is complete');
  assert.deepEqual(tempFiles(dir), [], 'no temp file remains');
  console.log(`# info: reads ok ${results.map((s) => s.ok).join('/')}, transient read errors ${results.map((s) => s.transient).join('/')}, rename retries ${writerStats.map((s) => s.renameRetries).join('/')} (at most ${Math.max(...writerStats.map((s) => s.maxRetriesOneWrite))} for one write, slowest write ${Math.max(...writerStats.map((s) => s.maxMsOneWrite))} ms of the ${PUBLISH_RETRY_BUDGET_MS} ms budget)`);
});
