// @provenance new
//
// Tests for scripts/ci-report.mjs: every gate and step is reported as executed
// (pass or fail) or skipped, an unexpected skip or any failure fails the policy,
// and filtered or unclean runs are refused.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { evaluate, patternMatches, receiptRows, renderMarkdown } from "../ci-report.mjs";
import { fixture, cleanup, repoRoot } from "./helpers.mjs";

const pass = (step) => ({ step, verdict: "PASS", reasons: [] });

/** A Windows-like receipt: static gates pass, one GPU step is skipped, one sample is skipped by platform. */
function receipt(overrides = {}) {
  return {
    schema: "apothecode.verify-all/1",
    commit: "0123456789abcdef",
    workingTreeClean: true,
    options: { only: null, skipNpm: false, pwshModules: null },
    host: { platform: "win32", arch: "x64", node: "v24.18.0" },
    results: {
      static: [pass("verify-provenance"), pass("npm-verify")],
      toolchains: { "09-gpu": [{ tool: "cmake", ok: true }, { tool: "nvcc", optional: true, ok: false, note: "no probe succeeded" }] },
      samples: [
        { id: "09-gpu", verdict: "PARTIAL", steps: [pass("build-cpu"), { step: "build-cuda", verdict: "SKIPPED", reasons: ["capability absent: cuda-gpu"] }], skipped: null },
        { id: "13-linux", verdict: "SKIPPED", steps: [], skipped: "platform not available (needs linux-x64)" },
      ],
    },
    incomplete: ["09-gpu partial", "13-linux skipped"],
    verdict: "INCOMPLETE",
    ...overrides,
  };
}

test("patterns: `*` is the only wildcard; everything else is literal", () => {
  assert.ok(patternMatches("09-gpu/*", "09-gpu/build-cuda"));
  assert.ok(patternMatches("09-gpu/build-cuda", "09-gpu/build-cuda"));
  assert.ok(!patternMatches("09-gpu", "09-gpu/build-cuda"), "a sample pattern does not cover its steps");
  assert.ok(!patternMatches("09.gpu/*", "09-gpu/build-cuda"), "a dot is literal");
});

test("every gate and step is a row; an optional toolchain that failed to probe is not a failure", () => {
  const rows = receiptRows(receipt());
  assert.deepEqual(rows.map((r) => `${r.unit}/${r.step ?? "-"}=${r.verdict}`), [
    "static/verify-provenance=PASS",
    "static/npm-verify=PASS",
    "09-gpu/build-cpu=PASS",
    "09-gpu/build-cuda=SKIPPED",
    "13-linux/-=SKIPPED",
  ]);
});

test("expected skips satisfy the policy and are counted separately from passes", () => {
  const r = receipt();
  const res = evaluate(r, { expectSkips: ["09-gpu/build-cuda"], expectPlatformSkips: true });
  assert.ok(res.ok, res.violations.join("\n"));
  assert.deepEqual(res.counts, { executed: 3, passed: 3, failed: 0, skippedExpected: 2, skippedUnexpected: 0 });
  assert.match(renderMarkdown(r, res), /SKIPPED \(expected\)/);
});

test("negative controls: an unexpected skip, a failed step, a failed probe, a filtered or unclean run each fail the policy", () => {
  const base = receipt();
  const opts = { expectSkips: ["09-gpu/build-cuda"], expectPlatformSkips: true };

  assert.match(evaluate(base, { expectPlatformSkips: true }).violations.join(), /unexpected skip 09-gpu\/build-cuda/);
  assert.match(evaluate(base, { expectSkips: ["09-gpu/build-cuda"] }).violations.join(), /unexpected skip 13-linux/);

  const failedStep = structuredClone(base);
  failedStep.results.samples[0].steps[0] = { step: "build-cpu", verdict: "FAIL", reasons: ["exit code 1"] };
  failedStep.verdict = "FAIL";
  const f = evaluate(failedStep, opts);
  assert.ok(!f.ok);
  assert.match(f.violations.join(), /FAIL 09-gpu\/build-cpu: exit code 1/);

  const failedProbe = structuredClone(base);
  failedProbe.results.toolchains["09-gpu"][0] = { tool: "cmake", optional: false, ok: false, note: "no probe succeeded" };
  failedProbe.results.samples[0] = { id: "09-gpu", verdict: "FAIL", steps: [], skipped: null };
  assert.match(evaluate(failedProbe, opts).violations.join(), /FAIL 09-gpu\/toolchain: toolchain cmake: no probe succeeded$/);

  assert.match(evaluate({ ...base, options: { only: "09-gpu" } }, opts).violations.join(), /filtered run/);
  assert.match(evaluate({ ...base, options: { skipNpm: true } }, opts).violations.join(), /--skip-npm/);
  assert.match(evaluate({ ...base, workingTreeClean: false }, opts).violations.join(), /not clean/);
  assert.match(evaluate({ ...base, verdict: undefined }, opts).violations.join(), /verdict is missing/);
  assert.match(evaluate({ ...base, results: { static: [], samples: [] } }, opts).violations.join(), /records no gate or step/);
});

test("the command line exits 0 only when the policy holds, and appends the table to --summary", () => {
  const dir = fixture();
  try {
    const r = receipt();
    const file = join(dir, "receipt.json");
    const summary = join(dir, "summary.md");
    writeFileSync(file, JSON.stringify(r));
    writeFileSync(summary, "");
    const script = join(repoRoot, "scripts", "ci-report.mjs");
    const run = (...a) => spawnSync(process.execPath, [script, "--receipt", file, ...a], { encoding: "utf8" });
    const ok = run("--expect-skip", "09-gpu/build-*", "--expect-platform-skips", "--summary", summary, "--title", "test");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /ci-report: policy satisfied/);
    assert.match(readFileSync(summary, "utf8"), /## test: policy satisfied/);
    const bad = run("--expect-platform-skips");
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /unexpected skip 09-gpu\/build-cuda/);
    const missing = spawnSync(process.execPath, [script, "--receipt", join(dir, "absent.json")], { encoding: "utf8" });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /no readable verify-all receipt/);
  } finally {
    cleanup(dir);
  }
});
