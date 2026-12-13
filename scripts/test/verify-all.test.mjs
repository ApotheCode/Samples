// @provenance new
//
// Tests for the step runner and verdict rules of scripts/verify-all.mjs:
// markers, forbidden output, expected artefacts, CTest counts, deadlines with
// process-tree kill, and the progress-based stall rule.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { runStep, judge, overallVerdict } from "../verify-all.mjs";
import { fixture, cleanup } from "./helpers.mjs";

const node = process.execPath;
const env = process.env;

test("a step passes only with exit 0 and its own completion marker", async () => {
  const dir = fixture();
  try {
    const step = { name: "s", timeoutSec: 30, marker: "STEP-DONE" };
    const ok = await runStep([node, "-e", "console.log('STEP-' + 'DONE')"], { cwd: dir, env, timeoutSec: 30 });
    assert.equal(judge(step, ok, dir, Date.now() - 1000).verdict, "PASS");
    const noMarker = await runStep([node, "-e", "console.log('finished')"], { cwd: dir, env, timeoutSec: 30 });
    assert.match(judge(step, noMarker, dir, Date.now()).reasons.join(), /completion marker not found/);
    const badExit = await runStep([node, "-e", "console.log('STEP-'+'DONE'); process.exit(3)"], { cwd: dir, env, timeoutSec: 30 });
    assert.match(judge(step, badExit, dir, Date.now()).reasons.join(), /exit code 3/);
  } finally {
    cleanup(dir);
  }
});

test("forbidden output turns a passing step into FAIL (skipped tests never pass)", async () => {
  const dir = fixture();
  try {
    const step = { name: "t", timeoutSec: 30, marker: "100% tests passed", forbid: ["The following tests did not run"] };
    const r = await runStep([node, "-e", "console.log('100% tests passed, 0 tests failed out of 4'); console.log('The following tests did not run:')"], { cwd: dir, env, timeoutSec: 30 });
    assert.equal(judge(step, r, dir, Date.now()).verdict, "FAIL");
  } finally {
    cleanup(dir);
  }
});

test("the CTest test count must equal expectedTests", async () => {
  const dir = fixture();
  try {
    const step = { name: "t", timeoutSec: 30, marker: "100% tests passed", expectedTests: 10 };
    const r = await runStep([node, "-e", "console.log('100% tests passed, 0 tests failed out of 9')"], { cwd: dir, env, timeoutSec: 30 });
    assert.match(judge(step, r, dir, Date.now()).reasons.join(), /ran 9 tests; expected 10/);
  } finally {
    cleanup(dir);
  }
});

test("expected artefacts must exist and be refreshed by the step", async () => {
  const dir = fixture({ "stale.txt": "old\n" });
  try {
    const old = new Date(Date.now() - 3600_000);
    utimesSync(join(dir, "stale.txt"), old, old);
    const start = Date.now();
    const r = await runStep([node, "-e", "require('fs').writeFileSync('fresh.txt','x')"], { cwd: dir, env, timeoutSec: 30 });
    assert.equal(judge({ name: "b", timeoutSec: 30, expects: ["fresh.txt"] }, r, dir, start).verdict, "PASS");
    assert.match(judge({ name: "b", timeoutSec: 30, expects: ["missing.txt"] }, r, dir, start).reasons.join(), /missing/);
    assert.match(judge({ name: "b", timeoutSec: 30, expects: ["stale.txt"] }, r, dir, start).reasons.join(), /not refreshed/);
  } finally {
    cleanup(dir);
  }
});

test("a step past its deadline is killed with its whole process tree", async () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, "parent.js"), "require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'inherit' }); setInterval(()=>{},1000);\n");
    const t0 = Date.now();
    const r = await runStep([node, "parent.js"], { cwd: dir, env, timeoutSec: 2 });
    assert.ok(r.timedOut);
    assert.ok(Date.now() - t0 < 20_000, "runner returned promptly, so no child kept the pipes open");
    assert.match(judge({ name: "x", timeoutSec: 2, marker: "never" }, r, dir, t0).reasons.join(), /timed out/);
  } finally {
    cleanup(dir);
  }
});

test("the stall rule uses progress markers, not output volume", async () => {
  const dir = fixture();
  try {
    const noisy = "setInterval(()=>console.log('chatter'),100)";
    const r = await runStep([node, "-e", noisy], { cwd: dir, env, timeoutSec: 30, stallSec: 2, progress: "PROGRESS" });
    assert.ok(r.stalled, "output without progress markers counts as a stall");
  } finally {
    cleanup(dir);
  }
});

// Regression tests for the tranche-0 independent review (findings 8 and 9).
test("review regression: a TAP run with zero, skipped, todo or cancelled tests never passes (finding 9)", () => {
  const step = { marker: "# fail 0", tap: { minTests: 1 } };
  const tap = (o) => ["1..0", ...Object.entries(o).map(([k, v]) => `# ${k} ${v}`)].join("\n") + "\n";
  const ok = { code: 0, timedOut: false, stalled: false };
  assert.equal(judge(step, { ...ok, output: tap({ tests: 0, pass: 0, fail: 0 }) }, ".", 0).verdict, "FAIL");
  assert.equal(judge(step, { ...ok, output: tap({ tests: 1, pass: 0, fail: 0, skipped: 1 }) }, ".", 0).verdict, "FAIL");
  assert.equal(judge(step, { ...ok, output: tap({ tests: 1, pass: 0, fail: 0, todo: 1 }) }, ".", 0).verdict, "FAIL");
  assert.equal(judge(step, { ...ok, output: tap({ tests: 2, pass: 1, fail: 0, cancelled: 1 }) }, ".", 0).verdict, "FAIL");
  assert.equal(judge({ ...step, tap: { minTests: 5 } }, { ...ok, output: tap({ tests: 3, pass: 3, fail: 0 }) }, ".", 0).verdict, "FAIL");
  assert.equal(judge(step, { ...ok, output: "# fail 0\n" }, ".", 0).verdict, "FAIL", "a missing summary fails");
  assert.equal(judge(step, { ...ok, output: tap({ tests: 3, pass: 3, fail: 0, skipped: 0, todo: 0, cancelled: 0 }) }, ".", 0).verdict, "PASS");
});

test("review regression: skipped steps or samples, --only, --skip-npm and a dirty tree are INCOMPLETE, never PASS (finding 8)", () => {
  const base = { failed: 0, samples: [{ id: "05-x", verdict: "PASS" }], skipNpm: false, only: undefined, clean: true };
  assert.equal(overallVerdict(base).verdict, "PASS");
  assert.equal(overallVerdict({ ...base, samples: [{ id: "05-x", verdict: "PARTIAL" }] }).verdict, "INCOMPLETE");
  assert.equal(overallVerdict({ ...base, samples: [{ id: "05-x", verdict: "SKIPPED" }] }).verdict, "INCOMPLETE");
  assert.equal(overallVerdict({ ...base, skipNpm: true }).verdict, "INCOMPLETE");
  assert.equal(overallVerdict({ ...base, only: "05-x" }).verdict, "INCOMPLETE");
  assert.equal(overallVerdict({ ...base, clean: false }).verdict, "INCOMPLETE");
  assert.equal(overallVerdict({ ...base, failed: 1, skipNpm: true }).verdict, "FAIL");
});
