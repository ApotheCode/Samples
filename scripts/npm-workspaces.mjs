// @provenance new
//
// Runs one npm script in every npm workspace whose platform declaration covers
// this host, and in no other:
//
//   node scripts/npm-workspaces.mjs test
//     = npm run test --if-present --workspace=<w1> --workspace=<w2> ...
//
// The workspaces are the root package.json "workspaces" list (explicit paths;
// a glob is refused). A workspace declares its platforms in its own
// package.json under "apothecode": { "platforms": [...] } (see
// scripts/lib/catalog.mjs and docs/VERIFICATION.md); without the key it runs on
// every platform. A workspace whose declaration excludes the host is named on a
// SKIPPED line and its script does not run. When no workspace remains, npm is
// not started and the exit code is 0. scripts/verify-summary.mjs reports the
// skip at the end of `npm run verify`, and verify-all records it as SKIPPED
// (verdict INCOMPLETE). An invalid declaration fails (exit 1) before any
// script runs; a usage error exits 2.
//
// npm is started as `node <npm_execpath>` when npm itself launched this script
// (npm run sets npm_execpath), otherwise as `npm` from PATH.
//
// Usage: node scripts/npm-workspaces.mjs <script> [--root <dir>]

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { platform, arch } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { npmPackagePlatforms, hostPlatforms, platformSkipReason } from "./lib/catalog.mjs";

const usage = "usage: node scripts/npm-workspaces.mjs <script> [--root <dir>]";
const fail = (code, msg) => {
  console.error(`npm-workspaces: ${msg}`);
  process.exit(code);
};

const args = process.argv.slice(2);
let script;
let rootArg;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--root" && rootArg === undefined && args[i + 1] && !args[i + 1].startsWith("--")) rootArg = args[++i];
  else if (!a.startsWith("-") && script === undefined && /^[a-z0-9:_-]+$/i.test(a)) script = a;
  else fail(2, `unexpected argument ${a} (${usage})`);
}
if (!script) fail(2, usage);

const root = rootArg ? resolve(rootArg) : join(fileURLToPath(new URL(".", import.meta.url)), "..");
let workspaces;
try {
  workspaces = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).workspaces;
} catch (e) {
  fail(1, `package.json unreadable (${e.message})`);
}
if (!Array.isArray(workspaces) || workspaces.some((w) => typeof w !== "string" || !/^[A-Za-z0-9._/-]+$/.test(w) || w.split("/").includes(".."))) {
  fail(1, 'package.json "workspaces" must be a list of explicit relative paths (no globs)');
}

const host = hostPlatforms({ platform: platform(), arch: arch() });
const errors = [];
const run = [];
for (const w of workspaces) {
  const { platforms, errors: errs } = npmPackagePlatforms(root, { path: w });
  errors.push(...errs);
  const reason = platformSkipReason(platforms, host);
  if (reason) console.log(`npm-workspaces: ${script}: SKIPPED ${w} (${reason})`);
  else run.push(w);
}
if (errors.length) fail(1, errors.join("; "));
if (!run.length) {
  console.log(`npm-workspaces: ${script}: no workspace runs on this platform`);
  process.exit(0);
}

const npmArgs = ["run", script, "--if-present", ...run.map((w) => `--workspace=${w}`)];
const execPath = process.env.npm_execpath;
// npm.cmd needs a shell on Windows; the arguments are the fixed script name and validated paths above.
const r = execPath && /\.c?js$/i.test(execPath)
  ? spawnSync(process.execPath, [execPath, ...npmArgs], { cwd: root, stdio: "inherit" })
  : spawnSync(platform() === "win32" ? "npm.cmd" : "npm", npmArgs, { cwd: root, stdio: "inherit", shell: platform() === "win32" });
if (r.error) fail(1, `could not start npm (${r.error.message})`);
process.exit(r.status ?? 1);
