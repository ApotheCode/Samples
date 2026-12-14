// @provenance new

/** Deterministic tests of the file mutex and the dead-lock breaker (in-process, injected clock, pids and faults). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import * as lib from '../src/index.ts';
import { scenarios, type ScenarioName } from './scenarios.ts';
import { scratchDir } from './helpers/scratch.ts';

const MUTEX_SCENARIOS: ScenarioName[] = [
  'releaseKeepsSuccessorLock',
  'releaseNeverRemovesSuccessorTakenDuringRelease',
  'releaseWaitsForBreakerOfItsInstance',
  'releaseRecoversFromItsOwnLeftoverGuard',
  'deadLockRemovalIsInstanceScoped',
  'transientErrorsRetried',
  'transientBeyondBudgetTimesOut',
  'liveHolderTimesOutClosed',
  'interruptedReclaim',
  'stuckAfterMaxGuards',
  'unreadableLockGrace',
  'ownerLiveness',
  'thenableRejected',
  'relativeTargetRejected',
  'reentrantCallRefused',
];

for (const name of MUTEX_SCENARIOS) {
  test(`mutex: ${name}`, () => scenarios[name](lib, scratchDir(name)));
}

test('mutex: the section result is returned and nested mutexes on different targets compose', () => {
  const dir = scratchDir('nested');
  const r = lib.withFileMutex(join(dir, 'a.json'), () => lib.withFileMutex(join(dir, 'b.json'), () => 41) + 1);
  assert.equal(r, 42);
});

test('mutex: a section that throws still releases the lock', () => {
  const dir = scratchDir('throws');
  const target = join(dir, 'a.json');
  assert.throws(() => lib.withFileMutex(target, () => { throw new Error('boom'); }), /boom/);
  assert.equal(lib.withFileMutex(target, () => 'taken again', { timeoutMs: 1000 }), 'taken again');
});

test('mutex: a promise-returning section is a compile-time error (type-level negative control)', () => {
  const dir = scratchDir('types');
  // The directive below fails the typecheck step if withFileMutex ever accepts an async section.
  // @ts-expect-error an async section is rejected by the type of fn
  assert.throws(() => lib.withFileMutex(join(dir, 'a.json'), async () => 1), TypeError);
});
