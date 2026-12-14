// @provenance new

/** Deterministic tests of the atomic writer and the JSON reader (in-process fault injection). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as lib from '../src/index.ts';
import { scenarios, type ScenarioName } from './scenarios.ts';
import { hookAtomicOps } from './helpers/faults.ts';
import { scratchDir, tempFiles } from './helpers/scratch.ts';

const ATOMIC_SCENARIOS: ScenarioName[] = [
  'faultBetweenWriteAndRename',
  'faultDuringTempWrite',
  'transientRenameRetriedWithBackoff',
  'retryBudgetExhausted',
  'readIfExistsRace',
  'nonJsonValueRefused',
  'interleavedWritersUseDistinctTemps',
];

for (const name of ATOMIC_SCENARIOS) {
  test(`atomic: ${name}`, () => scenarios[name](lib, scratchDir(name)));
}

test('atomic: JSON round trip, pretty-printed with a trailing newline, parent directories created', () => {
  const dir = scratchDir('roundtrip');
  const target = join(dir, 'nested', 'deeper', 'state.json');
  lib.atomicWriteJson(target, { b: [1, 2], a: 'x' });
  assert.equal(readFileSync(target, 'utf8'), '{\n  "b": [\n    1,\n    2\n  ],\n  "a": "x"\n}\n');
  assert.deepEqual(lib.readJsonFile(target), { b: [1, 2], a: 'x' });
  assert.deepEqual(tempFiles(join(dir, 'nested', 'deeper')), []);
});

test('atomic: an unreadable JSON file is a SyntaxError that names the file and says why', () => {
  const dir = scratchDir('invalid');
  const cases: [string, string, RegExp][] = [
    ['bom.json', '﻿{"a":1}', /byte-order mark/],
    ['empty.json', '  \n', /the file is empty/],
    ['torn.json', '{"a": [1, 2', /not readable JSON/],
  ];
  for (const [name, text, why] of cases) {
    const path = join(dir, name);
    writeFileSync(path, text, 'utf8');
    assert.throws(() => lib.readJsonFile(path), (e: unknown) => {
      assert.ok(e instanceof lib.InvalidJsonFileError && e instanceof SyntaxError);
      assert.equal(e.path, path);
      assert.match(e.message, why);
      assert.ok(e.message.includes(path));
      return true;
    });
  }
});

test('atomic: bytes are written exactly (invalid UTF-8 and a BOM survive)', () => {
  const dir = scratchDir('bytes');
  const target = join(dir, 'blob.bin.json');
  const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, 0xff, 0xc3, 0x28, 0x41, 0x00, 0x0a]);
  lib.atomicWriteBytes(target, bytes);
  assert.deepEqual(new Uint8Array(readFileSync(target)), bytes);
});

test('atomic: the durable writer fsyncs the exclusively created temp file before the rename', () => {
  const dir = scratchDir('durable');
  const target = join(dir, 'audit.log.json');
  writeFileSync(target, 'old\n');
  const calls: string[] = [];
  const file = lib.createAtomicFile(hookAtomicOps(lib.nodeAtomicFsOps, (op, arg, call) => {
    if (op !== 'now' && op !== 'randomId' && op !== 'mkdirp') calls.push(op === 'open' ? `open:${String(arg).endsWith('.tmp') ? 'temp' : 'other'}` : op);
    return call();
  }));
  file.durableWriteText(target, 'new\n');
  assert.deepEqual(calls, ['open:temp', 'writeFd', 'fsync', 'close', 'rename']);
  assert.equal(readFileSync(target, 'utf8'), 'new\n');
});

test('atomic: writeSynced appends with "a" and refuses an existing path with "wx"', () => {
  const dir = scratchDir('synced');
  const path = join(dir, 'log.txt');
  lib.writeSynced(path, 'a', 'one\n');
  lib.writeSynced(path, 'a', 'two\n');
  assert.equal(readFileSync(path, 'utf8'), 'one\ntwo\n');
  assert.throws(() => lib.writeSynced(path, 'wx', 'three\n'), { code: 'EEXIST' });
  assert.equal(readFileSync(path, 'utf8'), 'one\ntwo\n');
});
