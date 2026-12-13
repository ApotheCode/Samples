// @provenance new
//
// Tests for npm-workspace platform declarations (package.json "apothecode":
// { "platforms": [...] }): validation, the host platform tags, verify-all's
// SKIPPED/INCOMPLETE treatment of a workspace that excludes the host,
// scripts/verify-summary.mjs, and the npm-verify step's TEMP/TMP isolation.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { spawnSync } from "node:child_process";
import { npmPackagePlatforms, hostPlatforms, platformSkipReason, npmPlatformSkips, validateCatalog, loadCatalog } from "../lib/catalog.mjs";
import { overallVerdict, staticGates, npmVerifyEnv, runStep } from "../verify-all.mjs";
import { fixture, cleanup, repoRoot } from "./helpers.mjs";

const WIN = new Set(["windows-x64"]);
const LINUX = new Set(["linux-x64"]);

/** A fixture repository with npm workspaces 01-03; decl maps a workspace number to its "apothecode" value (undefined: no key). */
function npmLayout(decl = {}) {
  const ids = ["01-alpha", "02-beta", "03-gamma"];
  const files = {
    "catalog.json": JSON.stringify({ schema: "apothecode.catalog/1", samples: ids.map((id, i) => ({ number: i + 1, id, path: `packages/${id}`, kind: "npm", languages: ["TypeScript"] })) }),
    "package.json": JSON.stringify({ name: "fixture", private: true, workspaces: ids.map((id) => `packages/${id}`) }),
  };
  ids.forEach((id, i) => {
    const pkg = { name: `@fixture/${id}`, version: "1.0.0", private: true };
    if (decl[i + 1] !== undefined) pkg.apothecode = decl[i + 1];
    files[`packages/${id}/package.json`] = JSON.stringify(pkg);
  });
  return fixture(files);
}
const within = (child, parent) => {
  const r = relative(parent, child);
  return r !== "" && !r.startsWith("..") && !isAbsolute(r);
};

test("host platform tags follow node:os platform and arch", () => {
  assert.deepEqual([...hostPlatforms({ platform: "win32", arch: "x64" })], ["windows-x64"]);
  assert.deepEqual([...hostPlatforms({ platform: "linux", arch: "x64" })], ["linux-x64"]);
  assert.deepEqual([...hostPlatforms({ platform: "darwin", arch: "arm64" })], []);
  assert.deepEqual([...hostPlatforms({ platform: "win32", arch: "arm64" })], []);
});

test("an npm workspace without a declaration runs anywhere; a declaration is read from its package.json", () => {
  const dir = npmLayout({ 2: { platforms: ["windows-x64"] }, 3: { platforms: ["linux-x64", "windows-x64"] } });
  try {
    const cat = loadCatalog(dir);
    assert.deepEqual(npmPackagePlatforms(dir, cat[0]), { platforms: ["any"], errors: [] });
    assert.deepEqual(npmPackagePlatforms(dir, cat[1]), { platforms: ["windows-x64"], errors: [] });
    assert.deepEqual(validateCatalog(dir, cat), []);
    assert.equal(platformSkipReason(["any"], new Set()), null);
    assert.equal(platformSkipReason(["windows-x64"], WIN), null);
    assert.equal(platformSkipReason(["windows-x64"], LINUX), "platform not available (needs windows-x64)");
  } finally {
    cleanup(dir);
  }
});

test("invalid platform declarations are catalogue errors (verify-provenance), never silently 'any'", () => {
  const dir = npmLayout({ 1: { platforms: [] }, 2: { platforms: ["macos-arm64"] }, 3: { platforms: ["any"], os: "win32" } });
  try {
    const errors = validateCatalog(dir, loadCatalog(dir)).join("\n");
    assert.match(errors, /packages\/01-alpha\/package\.json: "apothecode\.platforms" must be a non-empty list/);
    assert.match(errors, /packages\/02-beta\/package\.json: "apothecode\.platforms" must be a non-empty list/);
    assert.match(errors, /packages\/03-gamma\/package\.json: unknown "apothecode" key os/);
  } finally {
    cleanup(dir);
  }
  const bad = npmLayout({ 1: ["windows-x64"] });
  try {
    assert.match(validateCatalog(bad, loadCatalog(bad)).join("\n"), /"apothecode" must be an object/);
  } finally {
    cleanup(bad);
  }
});

test("verify-all: an npm workspace whose platforms exclude the host is SKIPPED and the run INCOMPLETE, never PASS", () => {
  const dir = npmLayout({ 2: { platforms: ["windows-x64"] }, 3: { platforms: ["linux-x64"] } });
  try {
    const cat = loadCatalog(dir);
    const onLinux = npmPlatformSkips(dir, cat, LINUX);
    assert.deepEqual(onLinux, [{ id: "02-beta", kind: "npm", verdict: "SKIPPED", skipped: "platform not available (needs windows-x64)" }]);
    const onWindows = npmPlatformSkips(dir, cat, WIN);
    assert.deepEqual(onWindows.map((s) => s.id), ["03-gamma"]);
    assert.deepEqual(npmPlatformSkips(dir, cat, new Set()).map((s) => s.id), ["02-beta", "03-gamma"]);
    const base = { failed: 0, skipNpm: false, only: undefined, clean: true };
    const v = overallVerdict({ ...base, samples: onLinux });
    assert.equal(v.verdict, "INCOMPLETE");
    assert.deepEqual(v.incomplete, ["02-beta skipped"]);
    assert.equal(overallVerdict({ ...base, failed: 1, samples: onLinux }).verdict, "FAIL");
  } finally {
    cleanup(dir);
  }
  const plain = npmLayout();
  try {
    assert.deepEqual(npmPlatformSkips(plain, loadCatalog(plain), new Set()), [], "undeclared workspaces are never skipped");
  } finally {
    cleanup(plain);
  }
});

test("verify-summary prints the package count and every workspace skipped on this host, and fails on an invalid declaration", () => {
  const script = join(repoRoot, "scripts", "verify-summary.mjs");
  const run = (dir, extra = []) => spawnSync(process.execPath, [script, "--root", dir, ...extra], { encoding: "utf8" });
  // Neither windows-x64 nor linux-x64 alone covers every host, so each fixture excludes the other one.
  const host = hostPlatforms({ platform: process.platform, arch: process.arch });
  const other = host.has("windows-x64") ? "linux-x64" : "windows-x64";
  const dir = npmLayout({ 3: { platforms: [other] } });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout.trim(), `VERIFY-SUMMARY: 3 packages; SKIPPED: 03-gamma (platform not available (needs ${other}))`);
    assert.equal(run(dir, ["--extra"]).status, 2, "unknown arguments are refused");
  } finally {
    cleanup(dir);
  }
  const none = npmLayout({ 1: { platforms: ["any"] } });
  try {
    assert.equal(run(none).stdout.trim(), "VERIFY-SUMMARY: 3 packages; SKIPPED: none");
  } finally {
    cleanup(none);
  }
  const bad = npmLayout({ 2: { platforms: [] } });
  try {
    const r = run(bad);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /ERROR packages\/02-beta\/package\.json/);
  } finally {
    cleanup(bad);
  }
});

test("the root verify script ends with verify-summary, keeps the npm-verify marker step, and the lockfile is not involved", () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  assert.match(pkg.scripts.verify, /&& npm run verify:provenance && npm run verify:summary$/);
  assert.equal(pkg.scripts["verify:summary"], "node scripts/verify-summary.mjs");
  // npm does not record root scripts or the "apothecode" key in package-lock.json.
  const lock = readFileSync(join(repoRoot, "package-lock.json"), "utf8");
  assert.doesNotMatch(lock, /"apothecode"\s*:/);
  assert.doesNotMatch(lock, /verify-summary/);
  // The real catalogue's npm workspaces all validate.
  assert.deepEqual(validateCatalog(repoRoot, loadCatalog(repoRoot)).filter((e) => /apothecode/.test(e)), []);
});

test("verify-all: the npm-verify step runs with TEMP, TMP and TMPDIR inside the scratch root; other gates are unchanged", async () => {
  const scratch = fixture();
  try {
    const gates = staticGates({ root: repoRoot, scratch, skipNpm: false });
    const npmStep = gates.find((s) => s.name === "npm-verify");
    assert.ok(npmStep, "npm-verify present without --skip-npm");
    for (const k of ["TEMP", "TMP", "TMPDIR"]) assert.ok(within(npmStep.env[k], scratch), `${k} inside the scratch root`);
    assert.equal(npmStep.env.PATH ?? npmStep.env.Path, process.env.PATH ?? process.env.Path, "the rest of the environment is inherited");
    for (const s of gates.filter((g) => g.name !== "npm-verify")) assert.equal(s.env, undefined, `${s.name} inherits process.env`);
    assert.equal(staticGates({ root: repoRoot, scratch, skipNpm: true }).some((s) => s.name === "npm-verify"), false);
    // Every case variant of the inherited temporary-directory variables is replaced, not duplicated.
    const env = npmVerifyEnv(scratch, { Temp: "elsewhere", tmp: "elsewhere", TMPDIR: "elsewhere", KEEP: "1" });
    assert.deepEqual(Object.keys(env).sort(), ["KEEP", "TEMP", "TMP", "TMPDIR"]);
    // A child started with that environment gets its temporary directory inside the scratch root.
    mkdirSync(npmStep.env.TEMP, { recursive: true });
    const r = await runStep([process.execPath, "-e", "process.stdout.write(require('os').tmpdir())"], { cwd: scratch, env: npmStep.env, timeoutSec: 60 });
    assert.equal(r.code, 0, r.output);
    assert.ok(within(r.output.trim(), scratch), `child tmpdir ${r.output.trim()} inside the scratch root`);
    assert.deepEqual(readdirSync(scratch), ["npm-verify"]);
  } finally {
    cleanup(scratch);
  }
});
