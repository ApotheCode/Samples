// @provenance new
//
// Tests for scripts/verify-provenance.mjs, scripts/lib/catalog.mjs (catalogue and
// sample.json validation) and scripts/build-registers.mjs, on synthetic fixture
// repositories.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { symlinkSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { validateSampleManifest } from "../lib/catalog.mjs";
import { fixture, cleanup, repoRoot, writeFiles } from "./helpers.mjs";

const npmEntry = { number: 1, id: "01-demo-npm", path: "packages/01-demo-npm", kind: "npm", languages: ["TypeScript"] };
const psEntry = { number: 5, id: "05-pwsh-demo-guard", path: "samples/05-pwsh-demo-guard", kind: "isolated", languages: ["PowerShell"] };

const sampleJson = (over = {}) => ({
  schema: "apothecode.sample/1",
  number: 5,
  id: "05-pwsh-demo-guard",
  title: "Demo guard",
  kind: "isolated",
  languages: ["PowerShell 7.6"],
  disciplines: ["systems safety"],
  capabilities: { "defensive-programming": "S", "automated-testing": "M" },
  platforms: ["windows-x64"],
  requires: [],
  network: "none",
  toolchain: [{ tool: "pwsh", version: "7.6.x", probe: ["pwsh", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"] }],
  steps: [{ name: "test", run: ["pwsh", "-NoProfile", "-File", "tests/run.ps1"], timeoutSec: 300, marker: "DEMO-TESTS-OK" }],
  licence: { id: "LicenseRef-ApotheCode-Evaluation-1.0", thirdPartyNotices: null, legalLimitations: ["LL-05"] },
  ...over,
});

function repo(extra = {}) {
  return fixture({
    "package.json": JSON.stringify({ name: "x", private: true, workspaces: [npmEntry.path] }),
    "catalog.json": JSON.stringify({ schema: "apothecode.catalog/1", samples: [npmEntry, psEntry] }),
    "scripts/provenance-origins.json": JSON.stringify({ origins: { "demo-origin": "A demo origin." }, defectOrigins: { "portfolio-adaptation": "x" } }),
    [`${npmEntry.path}/provenance.json`]: JSON.stringify({ package: "@demo/npm", files: [{ path: "src/a.ts", classification: "new" }], modifications: [], defects: [], excluded: [] }),
    [`${npmEntry.path}/src/a.ts`]: "// @provenance new\n\nexport const a = 1;\n",
    [`${psEntry.path}/sample.json`]: JSON.stringify(sampleJson()),
    [`${psEntry.path}/provenance.json`]: JSON.stringify({
      package: "05-pwsh-demo-guard",
      files: [
        { path: "src/Guard.psm1", classification: "sanitised-adaptation", origins: ["demo-origin"], modifications: ["M-05-01"] },
        { path: "tests/run.ps1", classification: "new" },
        { path: "src/Spec.psm1", classification: "new", basis: ["Doe, J. (2001). A demo method."] },
      ],
      modifications: [{ id: "M-05-01" }],
      defects: [],
      excluded: [],
    }),
    [`${psEntry.path}/src/Guard.psm1`]: "# @provenance sanitised-adaptation\n# @origin demo-origin\n# @changes M-05-01\n\n#Requires -Version 7.6\nfunction Test-Demo { $true }\n",
    [`${psEntry.path}/src/Spec.psm1`]: "# @provenance new\n# @basis Doe, J. (2001). A demo method.\n\nfunction Get-Spec { 1 }\n",
    [`${psEntry.path}/tests/run.ps1`]: "# @provenance new\n\n'DEMO-TESTS-OK'\n",
    ...extra,
  });
}

const verify = (dir) => spawnSync(process.execPath, [join(repoRoot, "scripts", "verify-provenance.mjs"), "--root", dir], { encoding: "utf8" });

test("a valid mixed npm and isolated fixture passes", () => {
  const dir = repo();
  try {
    const r = verify(dir);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /05-pwsh-demo-guard: 3 files/);
  } finally {
    cleanup(dir);
  }
});

test("an uncatalogued directory, a header mismatch, a basis mismatch and an unlisted file all fail", () => {
  const dir = repo({
    "samples/06-py-stray/a.py": "# @provenance new\n",
    "samples/05-pwsh-demo-guard/src/Guard.psm1": "# @provenance new\n\nfunction Test-Demo { $true }\n",
    "samples/05-pwsh-demo-guard/src/Spec.psm1": "# @provenance new\n\nfunction Get-Spec { 1 }\n",
    "samples/05-pwsh-demo-guard/src/Extra.ps1": "# @provenance new\n",
  });
  try {
    const r = verify(dir);
    assert.equal(r.status, 1);
    for (const want of [/samples\/06-py-stray: directory not in catalog.json/, /Guard.psm1: header @provenance 'new' != manifest 'sanitised-adaptation'/, /Spec.psm1: header @basis/, /Extra.ps1: not listed/])
      assert.match(r.stdout, want);
  } finally {
    cleanup(dir);
  }
});

test("a junction inside a sample is a hard failure", () => {
  const dir = repo();
  try {
    symlinkSync(join(dir, "samples", "05-pwsh-demo-guard", "src"), join(dir, "samples", "05-pwsh-demo-guard", "linked"), "junction");
    const r = verify(dir);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /linked: symbolic link or junction inside a sample/);
  } finally {
    cleanup(dir);
  }
});

test("sample.json validation enforces markers, timeouts, CTest rules, tokens and the capability vocabulary", () => {
  assert.deepEqual(validateSampleManifest(sampleJson(), psEntry), []);
  const bad = sampleJson({
    capabilities: { "not-a-capability": "S", "automated-testing": "X" },
    toolchain: [{ tool: "python", version: "3.14.x || 3.12.x", probe: [["py", "-3.14", "-c", "1"], ["py", "-3.12", "-c", "1"]], resolve: "first" }],
    steps: [
      { name: "no-marker", run: ["x"], timeoutSec: 10 },
      { name: "no-timeout", run: ["x"], marker: "OK" },
      { name: "ctest", run: ["ctest", "--preset", "a"], timeoutSec: 10, marker: "100% tests passed" },
      { name: "ctest-one", run: ["ctest", "--no-tests=error", "-R", "^a$"], timeoutSec: 10, marker: "100% tests passed", forbid: ["Not Run"], expectedTests: 3 },
      { name: "asan", run: ["ctest", "--no-tests=error"], timeoutSec: 10, marker: "100% tests passed", forbid: ["Not Run"], expectedTests: 3 },
      { name: "token", run: ["@cmake", "x"], timeoutSec: 10, marker: "DONE" },
      { name: "pinned-py", run: ["py", "-3.14", "x.py"], timeoutSec: 10, marker: "PYOK" },
      { name: "self-marker", run: ["echo", "SELF-OK"], timeoutSec: 10, marker: "SELF-OK" },
    ],
    licence: { id: "MIT", legalLimitations: ["LL-5"] },
  });
  const errs = validateSampleManifest(bad, psEntry).join("\n");
  for (const want of [
    /unknown capability not-a-capability/, /mark must be S, M or W/, /no-marker: needs a marker/, /no-timeout: timeoutSec/, /ctest: ctest step needs --no-tests=error/,
    /ctest: ctest step needs a forbid list/, /ctest: ctest step needs an integer expectedTests/, /ctest-one: a ctest -R step selects one test/,
    /asan: sanitizer ctest step must run with -V/, /token @cmake has no toolchain entry/, /hard-coded version selector for python/,
    /self-marker: marker must not match the command line/, /licence.id/, /unknown legal limitation LL-5/,
  ])
    assert.match(errs, want);
});

test("build-registers escapes HTML outside code spans, keeps code spans literal and is deterministic", () => {
  const dir = repo();
  try {
    writeFiles(dir, {
      [`${npmEntry.path}/provenance.json`]: JSON.stringify({
        package: "@demo/npm",
        files: [{ path: "src/a.ts", classification: "new" }],
        modifications: [{ id: "M-01-01", file: "src/a.ts", type: "refactor", description: "Replaced <script> handling; kept `a <b> c` | piped" }],
        defects: [],
        excluded: [],
      }),
      "docs/.keep": "",
    });
    const run = (...a) => execFileSync(process.execPath, [join(repoRoot, "scripts", "build-registers.mjs"), "--root", dir, ...a], { encoding: "utf8" });
    run();
    const reg = readFileSync(join(dir, "docs", "SANITISATION_REGISTER.md"), "utf8");
    assert.match(reg, /Replaced &lt;script&gt; handling; kept `a <b> c` \\\| piped/);
    assert.match(run("--check"), /up to date/);
    writeFileSync(join(dir, "docs", "SANITISATION_REGISTER.md"), reg + "drift\n");
    assert.throws(() => run("--check"));
  } finally {
    cleanup(dir);
  }
});

// Regression tests for the tranche-0 independent review (findings 4, 5 and 13).
test("review regression: manifest-only cannot drop the header of a type that carries one (finding 4)", () => {
  const dir = repo();
  try {
    const p = join(dir, npmEntry.path, "provenance.json");
    const m = JSON.parse(readFileSync(p, "utf8"));
    m.files.push({ path: "src/b.ts", classification: "new", header: "manifest-only" });
    writeFileSync(p, JSON.stringify(m));
    writeFiles(dir, { [`${npmEntry.path}/src/b.ts`]: "export const b = 2;\n" });
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /src\/b\.ts: "manifest-only" is not allowed/);
  } finally {
    cleanup(dir);
  }
});

test("review regression: sample.json ignore is refused and cache directories are not skipped outside git (finding 5)", () => {
  const dir = repo({ [`${psEntry.path}/src/main/Copied.java`]: "class Copied {}\n", [`${psEntry.path}/build/gen.txt`]: "x\n" });
  try {
    const p = join(dir, psEntry.path, "sample.json");
    const sm = JSON.parse(readFileSync(p, "utf8"));
    sm.ignore = ["src/main/"];
    writeFileSync(p, JSON.stringify(sm));
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /"ignore" is not supported/);
    assert.match(r.stdout, /src\/main\/Copied\.java: not listed/);
    assert.match(r.stdout, /build\/gen\.txt: not listed/);
  } finally {
    cleanup(dir);
  }
});

test("review regression: newly commentable types need headers, and a header below odd line breaks is rejected (finding 13)", () => {
  const files = {
    "src/Util.kt": "fun x() = 1\n",
    "src/run.sh": "echo x\n",
    "src/index.html": "<p>x</p>\n",
    "src/build.gradle": "apply plugin: 'java'\n",
    "src/ff.ps1": "\f\f# @provenance new\n\n1\n",
    "src/ls.ts": "\u2028\u2028// @provenance new\n\nexport {};\n",
  };
  const dir = repo(Object.fromEntries(Object.entries(files).map(([k, v]) => [`${psEntry.path}/${k}`, v])));
  try {
    const p = join(dir, psEntry.path, "provenance.json");
    const m = JSON.parse(readFileSync(p, "utf8"));
    for (const k of Object.keys(files)) m.files.push({ path: k, classification: "new" });
    writeFileSync(p, JSON.stringify(m));
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    for (const k of Object.keys(files)) assert.match(r.stdout, new RegExp(`${k.replace(".", "\\.")}: header @provenance 'null'`), k);
  } finally {
    cleanup(dir);
  }
});

// Review regression (FSCAN-1c): node_modules, .next, coverage, dist and out were skipped
// unconditionally and *.tsbuildinfo files were dropped, before the tracked-file rule, so a
// tracked file there escaped the "every file is listed" check. The fixtures below are
// synthetic; the generated-output files are deliberately absent from provenance.json.
const generatedOutput = {
  [`${psEntry.path}/dist/bundle.js`]: "export const bundled = 1;\n",
  [`${psEntry.path}/tsconfig.tsbuildinfo`]: "{}\n",
  [`${psEntry.path}/src/out/report.txt`]: "nested output\n",
  [`${npmEntry.path}/node_modules/fixturepkg/index.js`]: "module.exports = 1;\n",
  [`${npmEntry.path}/.next/cache/.tsbuildinfo`]: "{}\n",
};
const gitInit = (dir) => execFileSync("git", ["init", "-q", dir], { stdio: "pipe" });
const gitAdd = (dir, ...paths) => execFileSync("git", ["-C", dir, "add", "-f", "--", ...paths], { stdio: "pipe" });

test("review regression: a tracked file in a generated-output directory, or a tracked .tsbuildinfo, must be listed (FSCAN-1c)", () => {
  const dir = repo(generatedOutput);
  try {
    gitInit(dir);
    gitAdd(dir, ".");
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    for (const at of ["05-pwsh-demo-guard/dist/bundle.js", "05-pwsh-demo-guard/tsconfig.tsbuildinfo", "05-pwsh-demo-guard/src/out/report.txt", "01-demo-npm/node_modules/fixturepkg/index.js", "01-demo-npm/.next/cache/.tsbuildinfo"])
      assert.ok(r.stdout.includes(`${at}: not listed in provenance.json (tracked file in a generated-output location)`), `${at}\n${r.stdout}`);
    assert.match(r.stdout, /verify-provenance: 5 error\(s\)/);
  } finally {
    cleanup(dir);
  }
});

test("review regression: the same generated output untracked in a git work tree is skipped (FSCAN-1c)", () => {
  const dir = repo(generatedOutput);
  try {
    gitInit(dir);
    gitAdd(dir, "package.json", "catalog.json", "scripts", npmEntry.path + "/src", npmEntry.path + "/provenance.json", psEntry.path + "/src/Guard.psm1");
    const r = verify(dir);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /verify-provenance: 0 error\(s\)/);
  } finally {
    cleanup(dir);
  }
});

test("review regression: a tracked path differing only in case from the generated-output directory is still checked (FSCAN-1c)", () => {
  const dir = repo({ [`${psEntry.path}/DIST/held.js`]: "export const held = 1;\n" });
  try {
    gitInit(dir);
    gitAdd(dir, ".");
    renameSync(join(dir, psEntry.path, "DIST"), join(dir, psEntry.path, "dist"));
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.ok(r.stdout.includes("05-pwsh-demo-guard/dist/held.js: not listed in provenance.json (tracked file in a generated-output location)"), r.stdout);
  } finally {
    cleanup(dir);
  }
});

test("review regression: outside a git work tree generated output is walked and checked (FSCAN-1c)", () => {
  const dir = repo(generatedOutput);
  try {
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    for (const at of ["05-pwsh-demo-guard/dist/bundle.js", "05-pwsh-demo-guard/tsconfig.tsbuildinfo", "05-pwsh-demo-guard/src/out/report.txt", "01-demo-npm/node_modules/fixturepkg/index.js", "01-demo-npm/.next/cache/.tsbuildinfo"])
      assert.ok(r.stdout.includes(`${at}: not listed in provenance.json (generated-output location outside a git work tree)`), `${at}\n${r.stdout}`);
    assert.match(r.stdout, /verify-provenance: 5 error\(s\)/);
  } finally {
    cleanup(dir);
  }
});

test("review regression: a .git that git cannot resolve is an error, and the tree is walked as outside git (FSCAN-1c)", () => {
  const dir = repo({ ".git/placeholder.txt": "not a repository\n", [`${psEntry.path}/dist/bundle.js`]: "export const bundled = 1;\n" });
  try {
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /ERROR \.git: git work tree unresolved \(/);
    assert.ok(r.stdout.includes("05-pwsh-demo-guard/dist/bundle.js: not listed in provenance.json (generated-output location outside a git work tree)"), r.stdout);
    assert.match(r.stdout, /verify-provenance: 2 error\(s\)/);
  } finally {
    cleanup(dir);
  }
});

test("review regression: an untracked junction with a generated-output name is still a link inside a sample (FSCAN-1c)", () => {
  const dir = repo();
  try {
    gitInit(dir);
    gitAdd(dir, ".");
    const sample = join(dir, "samples", "05-pwsh-demo-guard");
    symlinkSync(join(sample, "src"), join(sample, "build"), "junction");
    symlinkSync(join(sample, "src"), join(sample, "linked.tsbuildinfo"), "junction");
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /ERROR 05-pwsh-demo-guard\/build: symbolic link or junction inside a sample/);
    assert.match(r.stdout, /ERROR 05-pwsh-demo-guard\/linked\.tsbuildinfo: symbolic link or junction inside a sample/);
    assert.match(r.stdout, /verify-provenance: 2 error\(s\)/);
  } finally {
    cleanup(dir);
  }
});
