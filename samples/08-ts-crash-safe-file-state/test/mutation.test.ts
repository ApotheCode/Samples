// @provenance new

/**
 * MUTATION CONTROLS: each test copies src/ into build/mutants/<id>/, applies ONE deliberate defect there (a fix
 * reverted, or a design decision removed), imports the mutated copy and runs the scenarios that guard that decision.
 * The real modules must pass them; the mutant must fail at least one. A replacement that does not match exactly once
 * fails the test, so a mutation can never silently become a no-op. The tracked sources are only read.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as real from '../src/index.ts';
import { scenarios, type Lib, type ScenarioName } from './scenarios.ts';
import { BUILD_ROOT, SAMPLE_ROOT, scratchDir } from './helpers/scratch.ts';

interface Mutation {
  id: string;
  what: string;
  file: string;
  find: string;
  replace: string;
  scenarios: ScenarioName[];
}

const MUTATIONS: Mutation[] = [
  {
    id: 'release-removes-any-lock',
    what: 'release unlinks the lock without checking that it still carries this holder\'s record',
    file: 'file-mutex.ts',
    find: "    if (got.snap.raw !== record) return; // broken and re-taken: not this holder's lock any more\n",
    replace: '',
    scenarios: ['releaseKeepsSuccessorLock'],
  },
  {
    id: 'release-unguarded-unlink',
    what: 'release reads its record and then unlinks the path directly, without the instance-scoped guard (P08-D09 reverted)',
    file: 'file-mutex.ts',
    find: "    try {\n      removed = removeLockInstance(lockPath, got.snap, env, 'release');\n    } catch {\n      return; // an unexpected file-system error: left to the stale rules\n    }\n",
    replace: '    try { env.fs.unlink(lockPath); return; } catch (e) { if (!isTransientFsError(e)) return; continue; }\n',
    scenarios: ['releaseNeverRemovesSuccessorTakenDuringRelease', 'releaseWaitsForBreakerOfItsInstance'],
  },
  {
    id: 'own-leftover-guard-blocks',
    what: 'a guard this process could not remove is treated like a live process\'s guard, so its own release waits behind it (P08-D10 reverted)',
    file: 'stale-lock.ts',
    find: '      const mine = leftByThisProcess.get(leftKey(env, guard));\n',
    replace: '      const mine: string | undefined = undefined;\n',
    scenarios: ['releaseRecoversFromItsOwnLeftoverGuard'],
  },
  {
    id: 'no-instance-recheck',
    what: 'the dead lock is removed under the guard without re-checking that it is still the inspected instance',
    file: 'stale-lock.ts',
    find: "  if (now.snap.raw !== inspected.raw || now.snap.identity !== inspected.identity) return 'changed';\n",
    replace: '',
    scenarios: ['deadLockRemovalIsInstanceScoped'],
  },
  {
    id: 'transient-codes-fatal',
    what: 'EPERM / EACCES / EBUSY are treated as fatal instead of as contention',
    file: 'stale-lock.ts',
    find: "const TRANSIENT_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);",
    replace: 'const TRANSIENT_FS_CODES = new Set<string>([]);',
    scenarios: ['transientErrorsRetried'],
  },
  {
    id: 'stepped-over-guards-kept',
    what: 'dead guards stepped over are left behind after the instance is gone (the rule the P08-D05 comment fix documents)',
    file: 'stale-lock.ts',
    find: '        for (let k = 1; k < n; k++) { try { env.fs.unlink(reclaimGuardPath(lockPath, inspected, k)); } catch { /* gone */ } }\n',
    replace: '',
    scenarios: ['interruptedReclaim'],
  },
  {
    id: 'promise-section-accepted',
    what: 'a promise-returning section is accepted at run time (P08-D06 reverted)',
    file: 'file-mutex.ts',
    find: '  if (isThenable(result)) {',
    replace: '  if (false && isThenable(result)) {',
    scenarios: ['thenableRejected'],
  },
  {
    id: 'reentrant-call-accepted',
    what: 'a nested call on a target this process already holds is not refused (P08-D08 reverted)',
    file: 'file-mutex.ts',
    find: '  if (heldInThisProcess.has(key)) throw new TypeError(',
    replace: '  if (false) throw new TypeError(',
    scenarios: ['reentrantCallRefused'],
  },
  {
    id: 'publish-busy-spin',
    what: 'the rename retry loop retries without pausing (P08-D01 reverted)',
    file: 'atomic-file.ts',
    find: '        ops.sleepSync(Math.min(25, 1 + attempt));\n',
    replace: '',
    scenarios: ['transientRenameRetriedWithBackoff'],
  },
  {
    id: 'failed-stage-keeps-temp',
    what: 'a failed temp write leaves its partial temp file behind (P08-D02 reverted)',
    file: 'atomic-file.ts',
    find: "      if (errnoCode(err) !== 'EEXIST') discard(tmp); // EEXIST: the file is not ours, never remove it\n",
    replace: '',
    scenarios: ['faultDuringTempWrite'],
  },
  {
    id: 'vanished-file-throws',
    what: 'a file that disappears before the read throws ENOENT from readJsonFileIfExists (P08-D03 reverted)',
    file: 'atomic-file.ts',
    find: "        if (errnoCode(err) === 'ENOENT') return null;\n",
    replace: '',
    scenarios: ['readIfExistsRace'],
  },
  {
    id: 'undefined-written',
    what: 'a value without a JSON representation is written as the text "undefined" (P08-D07 reverted)',
    file: 'atomic-file.ts',
    find: '      if (json === undefined) throw new TypeError(',
    replace: '      if (false) throw new TypeError(',
    scenarios: ['nonJsonValueRefused'],
  },
  {
    id: 'write-in-place',
    what: 'the writer writes the target itself instead of a temp file',
    file: 'atomic-file.ts',
    find: 'const tempFor = (path: string): string => `${path}.${ops.pid}.${ops.randomId()}.tmp`;',
    replace: 'const tempFor = (path: string): string => path;',
    scenarios: ['faultBetweenWriteAndRename'],
  },
  {
    id: 'temp-named-from-target',
    what: 'the temp name is derived from the target alone, so two writers share it',
    file: 'atomic-file.ts',
    find: 'const tempFor = (path: string): string => `${path}.${ops.pid}.${ops.randomId()}.tmp`;',
    replace: 'const tempFor = (path: string): string => `${path}.tmp`;',
    scenarios: ['interleavedWritersUseDistinctTemps'],
  },
];

const SRC = join(SAMPLE_ROOT, 'src');

async function loadVariant(id: string, mutation: Mutation | null): Promise<Lib> {
  const dir = join(BUILD_ROOT, 'mutants', id, 'src');
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(SRC).filter((n) => n.endsWith('.ts'))) {
    let text = readFileSync(join(SRC, name), 'utf8');
    if (mutation && name === mutation.file) {
      const count = text.split(mutation.find).length - 1;
      assert.equal(count, 1, `mutation ${mutation.id}: the text to replace must occur exactly once in ${name} (found ${count})`);
      text = text.replace(mutation.find, () => mutation.replace);
    }
    writeFileSync(join(dir, name), text);
  }
  return (await import(pathToFileURL(join(dir, 'index.ts')).href)) as Lib;
}

/** Runs a scenario; returns null when it passed, or the failure message. */
function outcome(lib: Lib, name: ScenarioName): string | null {
  try {
    scenarios[name](lib, scratchDir(`mut-${name}`));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message.split('\n')[0] ?? e.name : String(e);
  }
}

test('mutation harness control: an unmodified copy passes every scenario the mutants are checked with', async () => {
  const copy = await loadVariant('unmodified', null);
  const names = [...new Set(MUTATIONS.flatMap((m) => m.scenarios))];
  for (const name of names) assert.equal(outcome(copy, name), null, `unmodified copy failed ${name}`);
});

for (const m of MUTATIONS) {
  test(`mutation ${m.id}: ${m.what} -> detected`, async () => {
    for (const name of m.scenarios) assert.equal(outcome(real, name), null, `the real modules must pass ${name}`);
    const mutant = await loadVariant(m.id, m);
    const failures = m.scenarios.map((name) => [name, outcome(mutant, name)] as const).filter(([, why]) => why !== null);
    assert.ok(failures.length > 0, `mutant ${m.id} survived: ${m.scenarios.join(', ')} all passed`);
    for (const [name, why] of failures) console.log(`# mutant ${m.id} killed by ${name}: ${why}`);
  });
}
