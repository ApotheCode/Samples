// @provenance new
//
// Tests for scripts/npm-workspaces.mjs (the root typecheck, lint, test and
// build scripts run only the workspaces whose platform declaration covers the
// host) and an end-to-end run of verify-all's main block against a fixture
// repository with a workspace that excludes the host: the excluded workspace's
// script must not run, the run must be INCOMPLETE with that workspace SKIPPED,
// and npm-verify must run with TEMP, TMP and TMPDIR inside the scratch root.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, copyFileSync, mkdirSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { spawnSync } from "node:child_process";
import { hostPlatforms } from "../lib/catalog.mjs";
import { fixture, cleanup, repoRoot } from "./helpers.mjs";

const HOST = hostPlatforms({ platform: process.platform, arch: process.arch });
// Neither windows-x64 nor linux-x64 alone covers every host, so the excluded workspace names the other one.
const OTHER = HOST.has("windows-x64") ? "linux-x64" : "windows-x64";
const IDS = ["01-alpha", "02-beta", "03-gamma"];
const within = (child, parent) => {
  const r = relative(parent, child);
  return r !== "" && !r.startsWith("..") && !isAbsolute(r);
};

/** The environment for a child: no inherited GIT_*, npm_* or NODE_TEST_CONTEXT (the nested node --test would refuse to run), plus the given ones. */
function cleanEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|npm_)/i.test(k) && k !== "NODE_TEST_CONTEXT"));
  return { ...env, ...extra };
}

/**
 * Fixture files: npm workspaces 01-03 (decl maps a workspace number to its "apothecode" value) whose
 * scripts append { id, script, tmp } to ran.log at the fixture root through record.cjs.
 */
function layout(decl = {}, extraRootScripts = {}) {
  const files = {
    "catalog.json": JSON.stringify({ schema: "apothecode.catalog/1", samples: IDS.map((id, i) => ({ number: i + 1, id, path: `packages/${id}`, kind: "npm", languages: ["TypeScript"] })) }),
    "package.json": JSON.stringify({ name: "fixture", private: true, workspaces: IDS.map((id) => `packages/${id}`), scripts: extraRootScripts }),
    "record.cjs": [
      "const { appendFileSync } = require('node:fs');",
      "const { join } = require('node:path');",
      "const { tmpdir } = require('node:os');",
      "appendFileSync(join(__dirname, 'ran.log'), JSON.stringify({ id: process.argv[2], script: process.argv[3], tmp: tmpdir() }) + '\\n');",
      "process.exit(Number(process.argv[4] ?? 0));",
    ].join("\n"),
  };
  IDS.forEach((id, i) => {
    // The excluded workspace's scripts would fail if they ran, so running them can never pass unnoticed.
    const code = decl[i + 1]?.platforms?.includes(OTHER) ? 1 : 0;
    const pkg = { name: `@fixture/${id}`, version: "1.0.0", private: true, scripts: { test: `node ../../record.cjs ${id} test ${code}` } };
    if (decl[i + 1] !== undefined) pkg.apothecode = decl[i + 1];
    files[`packages/${id}/package.json`] = JSON.stringify(pkg);
  });
  return files;
}
const ranLog = (dir) => (existsSync(join(dir, "ran.log")) ? readFileSync(join(dir, "ran.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// ---- scripts/npm-workspaces.mjs with a recording stand-in for npm (npm_execpath) ----

const WRAPPER = join(repoRoot, "scripts", "npm-workspaces.mjs");
const FAKE_NPM = [
  "const { appendFileSync } = require('node:fs');",
  "appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');",
  "process.exit(Number(process.env.FAKE_NPM_EXIT ?? 0));",
].join("\n");

function wrap(root, args, extraEnv = {}) {
  const tools = fixture({ "fake-npm.cjs": FAKE_NPM });
  try {
    const log = join(tools, "npm.log");
    const r = spawnSync(process.execPath, [WRAPPER, ...args, ...(root ? ["--root", root] : [])], {
      encoding: "utf8",
      env: cleanEnv({ npm_execpath: join(tools, "fake-npm.cjs"), FAKE_NPM_LOG: log, ...extraEnv }),
    });
    const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
    return { ...r, calls };
  } finally {
    cleanup(tools);
  }
}

test("npm-workspaces: runs the script only in workspaces whose declaration covers the host, and names the skipped one", () => {
  const dir = fixture(layout({ 2: { platforms: [OTHER] }, 3: { platforms: ["any"] } }));
  try {
    const r = wrap(dir, ["test"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.calls.length, 1);
    assert.deepEqual(r.calls[0].args, ["run", "test", "--if-present", "--workspace=packages/01-alpha", "--workspace=packages/03-gamma"]);
    assert.equal(r.calls[0].cwd.toLowerCase(), dir.toLowerCase(), "npm runs at the repository root");
    assert.equal(r.stdout.trim(), `npm-workspaces: test: SKIPPED packages/02-beta (platform not available (needs ${OTHER}))`);
    // npm's exit code is passed through.
    assert.equal(wrap(dir, ["test"], { FAKE_NPM_EXIT: "3" }).status, 3);
  } finally {
    cleanup(dir);
  }
});

test("npm-workspaces: when every workspace is excluded npm is not started and the exit code is 0", () => {
  const dir = fixture(layout({ 1: { platforms: [OTHER] }, 2: { platforms: [OTHER] }, 3: { platforms: [OTHER] } }));
  try {
    const r = wrap(dir, ["build"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.calls, []);
    assert.equal(r.stdout.match(/SKIPPED/g).length, 3);
    assert.match(r.stdout, /npm-workspaces: build: no workspace runs on this platform/);
  } finally {
    cleanup(dir);
  }
});

test("npm-workspaces: an invalid declaration or a glob workspace fails before npm starts; usage errors exit 2", () => {
  const bad = fixture(layout({ 2: { platforms: [] } }));
  try {
    const r = wrap(bad, ["test"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /packages\/02-beta\/package\.json: "apothecode\.platforms" must be a non-empty list/);
    assert.deepEqual(r.calls, []);
  } finally {
    cleanup(bad);
  }
  const glob = fixture({ "package.json": JSON.stringify({ workspaces: ["packages/*"] }) });
  try {
    const r = wrap(glob, ["test"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /explicit relative paths/);
    assert.deepEqual(r.calls, []);
  } finally {
    cleanup(glob);
  }
  for (const args of [[], ["test", "lint"], ["--root"], ["test", "--extra"], ["test;echo"]]) {
    const r = wrap(null, args);
    assert.equal(r.status, 2, `${JSON.stringify(args)}: ${r.stderr}`);
    assert.deepEqual(r.calls, [], `${JSON.stringify(args)}: npm not started`);
  }
});

test("npm-workspaces: in this repository every workspace runs, in the root workspaces order (packages 01-04 unchanged)", () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  for (const s of ["typecheck", "lint", "test", "build"]) assert.equal(pkg.scripts[s], `node scripts/npm-workspaces.mjs ${s}`);
  const r = wrap(repoRoot, ["typecheck"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, "", "no workspace is skipped");
  assert.deepEqual(r.calls.map((c) => c.args), [["run", "typecheck", "--if-present", ...pkg.workspaces.map((w) => `--workspace=${w}`)]]);
});

// ---- verify-all's main block, end to end, against a fixture repository with real npm ----

/** Copies the given repository scripts into the fixture at the same relative paths. */
function copyScripts(dir, rels) {
  for (const rel of rels) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    copyFileSync(join(repoRoot, rel), join(dir, rel));
  }
}

test("verify-all main block: an npm workspace excluding the host does not run in npm-verify, is SKIPPED and the run INCOMPLETE; npm-verify TEMP is in the scratch root", () => {
  const repo = fixture({
    ...layout({ 2: { platforms: [OTHER] }, 3: { platforms: ["any"] } }, { test: "node scripts/npm-workspaces.mjs test", verify: "npm run test && node scripts/verify-provenance.mjs" }),
    // Stand-ins for the static gates, each printing its completion marker.
    "scripts/verify-provenance.mjs": 'console.log("verify-provenance: 0 error(s)");\n',
    "scripts/build-registers.mjs": 'console.log("registers up to date");\n',
    "scripts/scan-secrets.mjs": 'console.log("scan-secrets: clean");\n',
    "scripts/test/ok.test.mjs": 'import { test } from "node:test";\ntest("ok", () => {});\n',
    // Everything is ignored, so the working tree reads as clean.
    ".gitignore": "*\n",
  });
  const out = fixture();
  try {
    copyScripts(repo, ["scripts/verify-all.mjs", "scripts/npm-workspaces.mjs", "scripts/lib/catalog.mjs"]);
    const env = cleanEnv({ npm_config_cache: join(out, "npm-cache"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" });
    assert.equal(spawnSync("git", ["init", "-q", repo], { env }).status, 0, "git init");
    const scratch = join(out, "scratch");
    const receipt = join(out, "receipt.json");
    const r = spawnSync(process.execPath, [join(repo, "scripts", "verify-all.mjs"), "--receipt", receipt, "--scratch", scratch, "--min-pipeline-tests", "1"], { cwd: out, env, encoding: "utf8", timeout: 300000 });
    const log = r.stdout + r.stderr;
    assert.equal(r.status, 2, log);
    assert.match(r.stdout, new RegExp(`SKIPPED 02-beta \\(npm workspace: platform not available \\(needs ${OTHER}\\)\\)`));
    assert.match(r.stdout, /VERIFY-ALL: INCOMPLETE/);

    const rec = JSON.parse(readFileSync(receipt, "utf8"));
    assert.equal(rec.verdict, "INCOMPLETE");
    assert.equal(rec.workingTreeClean, true, "the only incompleteness is the skipped workspace");
    assert.deepEqual(rec.incomplete, ["02-beta skipped"]);
    assert.deepEqual(rec.results.samples, [{ id: "02-beta", kind: "npm", verdict: "SKIPPED", skipped: `platform not available (needs ${OTHER})` }]);
    assert.deepEqual(rec.results.static.map((s) => [s.step, s.verdict]), [
      ["verify-provenance", "PASS"], ["registers-check", "PASS"], ["scan-secrets", "PASS"], ["pipeline-tests", "PASS"], ["npm-verify", "PASS"],
    ]);

    // npm-verify ran the covered workspaces only, each with its temporary directory inside the scratch root.
    const ran = ranLog(repo);
    assert.deepEqual(ran.map((x) => x.id), ["01-alpha", "03-gamma"], log);
    const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
    for (const x of ran) {
      assert.ok(within(x.tmp, out), `${x.id} tmpdir ${x.tmp} inside the run's scratch root`);
      assert.equal(fold(x.tmp), fold(join(scratch, "npm-verify", "tmp")), `${x.id} tmpdir is the npm-verify scratch directory`);
    }
  } finally {
    cleanup(repo);
    cleanup(out);
  }
});
