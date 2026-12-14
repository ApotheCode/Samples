// @provenance new
//
// Continuous-integration report for a verify-all receipt.
//
// verify-all (scripts/verify-all.mjs) writes a receipt with a verdict of PASS,
// FAIL or INCOMPLETE. A hosted CI runner legitimately lacks some capabilities
// (a CUDA GPU, Unreal Engine) or platforms (the isolated samples declare
// windows-x64 only), so its honest verdict is INCOMPLETE. This script turns the
// receipt into a table of every gate and step, marked EXECUTED-PASS,
// EXECUTED-FAIL or SKIPPED with the reason, and applies the CI policy:
//
//   - any FAIL (a gate, a toolchain probe or a step) fails the job;
//   - every SKIPPED item must be expected: either named with --expect-skip
//     (<sample id> for a whole sample, <sample id>/<step> for one step, `*`
//     matching any characters), or, with --expect-platform-skips, a whole sample
//     skipped because its declared platforms exclude this host;
//   - a filtered run (--only, --skip-npm) or an unclean working tree fails.
//
// An expected skip is reported, never counted as a pass. The table goes to
// stdout and, with --summary <file>, is appended to that file (for example
// $GITHUB_STEP_SUMMARY). Exit 0 when the policy holds, 1 otherwise.
//
// Usage: node scripts/ci-report.mjs --receipt <file> [--expect-skip <pattern>]...
//          [--expect-platform-skips] [--summary <file>] [--title <text>]

import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** `*` matches any run of characters; everything else is literal. */
export function patternMatches(pattern, value) {
  const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(value);
}

/** One row per static gate, per sample-level outcome without steps, and per step. */
export function receiptRows(receipt) {
  const rows = [];
  for (const s of receipt.results?.static ?? []) rows.push({ unit: "static", step: s.step, verdict: s.verdict, reasons: s.reasons ?? [] });
  for (const sample of receipt.results?.samples ?? []) {
    if (sample.verdict === "SKIPPED") {
      rows.push({ unit: sample.id, step: null, verdict: "SKIPPED", reasons: [sample.skipped ?? "skipped"] });
      continue;
    }
    for (const st of sample.steps ?? []) rows.push({ unit: sample.id, step: st.step, verdict: st.verdict, reasons: st.reasons ?? [] });
    // A required toolchain probe that fails makes verify-all fail the sample before any step runs. Optional probes
    // (marked `optional` in the receipt; an absent optional tool is not a failure) are left out of the reasons.
    if (sample.verdict === "FAIL" && !rows.some((r) => r.unit === sample.id && r.verdict === "FAIL")) {
      const probes = (receipt.results?.toolchains?.[sample.id] ?? []).filter((t) => !t.ok && !t.optional).map((t) => `toolchain ${t.tool}: ${t.note ?? "probe failed"}`);
      rows.push({ unit: sample.id, step: "toolchain", verdict: "FAIL", reasons: probes.length ? probes : ["sample failed before any step ran"] });
    }
  }
  return rows;
}

/** Applies the CI policy. Returns { rows, counts, violations, ok }. */
export function evaluate(receipt, { expectSkips = [], expectPlatformSkips = false } = {}) {
  const rows = receiptRows(receipt).map((r) => {
    if (r.verdict !== "SKIPPED") return { ...r, expected: null };
    const name = r.step ? `${r.unit}/${r.step}` : r.unit;
    const platformSkip = !r.step && expectPlatformSkips && r.reasons.some((x) => String(x).startsWith("platform not available"));
    return { ...r, expected: platformSkip || expectSkips.some((p) => patternMatches(p, name)) };
  });
  const violations = [];
  if (!["PASS", "FAIL", "INCOMPLETE"].includes(receipt.verdict)) violations.push(`receipt verdict is missing or unknown: ${receipt.verdict}`);
  if (receipt.verdict === "FAIL") violations.push("verify-all verdict is FAIL");
  for (const r of rows) {
    if (r.verdict === "FAIL") violations.push(`FAIL ${r.step ? `${r.unit}/${r.step}` : r.unit}: ${r.reasons.join("; ")}`);
    if (r.verdict === "SKIPPED" && !r.expected) violations.push(`unexpected skip ${r.step ? `${r.unit}/${r.step}` : r.unit}: ${r.reasons.join("; ")}`);
    if (!["PASS", "FAIL", "SKIPPED"].includes(r.verdict)) violations.push(`unknown verdict ${r.verdict} for ${r.unit}/${r.step}`);
  }
  if (receipt.options?.only) violations.push(`filtered run (--only ${receipt.options.only})`);
  if (receipt.options?.skipNpm) violations.push("npm gates skipped (--skip-npm)");
  if (receipt.workingTreeClean !== true) violations.push("working tree was not clean before and after the run");
  if (!rows.length) violations.push("the receipt records no gate or step");
  const counts = {
    executed: rows.filter((r) => r.verdict === "PASS" || r.verdict === "FAIL").length,
    passed: rows.filter((r) => r.verdict === "PASS").length,
    failed: rows.filter((r) => r.verdict === "FAIL").length,
    skippedExpected: rows.filter((r) => r.verdict === "SKIPPED" && r.expected).length,
    skippedUnexpected: rows.filter((r) => r.verdict === "SKIPPED" && !r.expected).length,
  };
  return { rows, counts, violations, ok: violations.length === 0 };
}

const cell = (s) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");

/** Markdown report. */
export function renderMarkdown(receipt, result, title = "verify-all") {
  const { counts, rows, violations, ok } = result;
  const label = (r) => (r.verdict === "SKIPPED" ? (r.expected ? "SKIPPED (expected)" : "SKIPPED (unexpected)") : r.verdict === "PASS" ? "EXECUTED: PASS" : r.verdict === "FAIL" ? "EXECUTED: FAIL" : r.verdict);
  const out = [
    `## ${cell(title)}: ${ok ? "policy satisfied" : "FAILED"}`,
    "",
    `verify-all verdict \`${receipt.verdict}\` on ${cell(receipt.host?.platform ?? "?")}-${cell(receipt.host?.arch ?? "?")}, Node ${cell(receipt.host?.node ?? "?")}, commit \`${cell(String(receipt.commit ?? "?").slice(0, 12))}\`.`,
    "",
    `Executed ${counts.executed} (passed ${counts.passed}, failed ${counts.failed}); skipped ${counts.skippedExpected + counts.skippedUnexpected} (expected ${counts.skippedExpected}, unexpected ${counts.skippedUnexpected}). A skipped check is not verified by this run.`,
    "",
    "| Unit | Step | Result | Reason |",
    "| --- | --- | --- | --- |",
    ...rows.map((r) => `| ${cell(r.unit)} | ${cell(r.step ?? "(whole sample)")} | ${label(r)} | ${cell(r.reasons.join("; "))} |`),
    "",
  ];
  if (violations.length) out.push("Policy violations:", "", ...violations.map((v) => `- ${cell(v)}`), "");
  return out.join("\n");
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const expectSkips = [];
  let receiptPath;
  let summary;
  let title = "verify-all";
  let expectPlatformSkips = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--receipt") receiptPath = args[++i];
    else if (a === "--expect-skip") expectSkips.push(args[++i]);
    else if (a === "--expect-platform-skips") expectPlatformSkips = true;
    else if (a === "--summary") summary = args[++i];
    else if (a === "--title") title = args[++i];
    else {
      console.error(`ci-report: unexpected argument ${a}`);
      process.exit(1);
    }
  }
  if (!receiptPath || expectSkips.some((p) => !p)) {
    console.error("usage: node scripts/ci-report.mjs --receipt <file> [--expect-skip <pattern>]... [--expect-platform-skips] [--summary <file>] [--title <text>]");
    process.exit(1);
  }
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch (e) {
    console.error(`ci-report: FAIL: no readable verify-all receipt at ${receiptPath} (${e.message})`);
    process.exit(1);
  }
  const result = evaluate(receipt, { expectSkips, expectPlatformSkips });
  const md = renderMarkdown(receipt, result, title);
  console.log(md);
  if (summary) appendFileSync(summary, md + "\n");
  console.log(result.ok ? "ci-report: policy satisfied" : `ci-report: FAIL (${result.violations.length} policy violation(s))`);
  process.exit(result.ok ? 0 : 1);
}
