// @provenance new

/**
 * A scenario is a check that takes the library as a parameter. The test files run every scenario against src/; the
 * mutation test runs selected scenarios against deliberately broken copies of src/ and requires them to fail.
 */
import assert from 'node:assert/strict';

export type Lib = typeof import('../../src/index.ts');
export type Scenario = (lib: Lib) => void | Promise<void>;

/** Asserts that `fn` throws the library's GraphGuardError and that its reason contains `fragment`. */
export function assertGuardRejects(lib: Lib, fn: () => unknown, fragment: string, label: string): void {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof lib.GraphGuardError, `${label}: expected GraphGuardError, got ${String(e)}`);
    assert.ok(e.reason.includes(fragment), `${label}: reason '${e.reason}' should contain '${fragment}'`);
    return;
  }
  assert.fail(`${label}: expected a rejection containing '${fragment}', but the call was accepted`);
}

/** Async counterpart of assertGuardRejects. */
export async function assertGuardRejectsAsync(lib: Lib, p: Promise<unknown>, fragment: string, label: string): Promise<void> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof lib.GraphGuardError, `${label}: expected GraphGuardError, got ${String(e)}`);
    assert.ok(e.reason.includes(fragment), `${label}: reason '${e.reason}' should contain '${fragment}'`);
    return;
  }
  assert.fail(`${label}: expected a rejection containing '${fragment}', but the call resolved`);
}
