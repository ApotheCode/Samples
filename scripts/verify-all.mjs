// @provenance new
//
// Single verification orchestrator for every sample in catalog.json.
//
//   Phase 1, static: catalogue, sample.json and provenance (verify-provenance),
//            registers --check, file-type policy and secret scan (scan-secrets,
//            with optional external denylists), the pipeline's own tests
//            (node --test scripts/test), and the TypeScript gate `npm run verify`.
//            An npm workspace whose package.json "apothecode.platforms"
//            excludes this host is recorded as SKIPPED (verdict INCOMPLETE);
//            its scripts do not run in npm run verify (scripts/npm-workspaces.mjs).
//   Phase 2, toolchain probe: each isolated sample's toolchain entries are probed
//            and their exact versions recorded. Nothing is ever installed.
//   Phase 3, per sample: declared steps run as argv (no shell) in the sample
//            directory, with a wall-clock deadline, an optional progress-based
//            stall rule, and the whole process tree killed on timeout. A step
//            passes only with exit code 0, its own completion marker, every
//            declared artefact (newer than the step start), no forbidden string,
//            and, for CTest, exactly the declared number of tests. A step or
//            sample whose required capability is absent is SKIPPED with a
//            reason, never PASS. The pipeline tests pass only with a TAP summary
//            showing at least --min-pipeline-tests tests (default 30), all
//            passing, none skipped, todo or cancelled.
//   Verdict: PASS (exit 0) only when everything ran on a clean tree; FAIL
//            (exit 1) on any failure; INCOMPLETE (exit 2) when nothing failed
//            but a sample or step was skipped, --only or --skip-npm was used, or
//            the working tree was not clean.
//   Phase 4, receipt: tool versions, outcomes, durations, skip reasons, the
//            committed tree listing SHA-256 and host details, written outside
//            the repository.
//
// Isolation: PowerShell steps get PSModulePath = <--pwsh-modules>;$PSHOME/Modules
// and run under -NoProfile (declared in the step argv). For isolated samples,
// HOME, USERPROFILE, APPDATA, LOCALAPPDATA, TEMP, TMP, XDG_* and NUGET_PACKAGES
// point into a per-run scratch root. The npm-verify step runs with TEMP, TMP and
// TMPDIR pointed into the same root (its npm cache and configuration are not
// redirected). The scratch root is removed afterwards unless --scratch named it.
//
// Usage: node scripts/verify-all.mjs --receipt <file outside the repository>
//          [--scratch <dir>] [--pwsh-modules <dir>] [--denylist <file>]...
//          [--skip-npm] [--only <sample id>] [--min-pipeline-tests <n>]

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdtempSync, realpathSync } from "node:fs";
import { join, resolve, sep, dirname, basename } from "node:path";
import { tmpdir, platform, arch, release } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadCatalog, hostPlatforms, npmPlatformSkips } from "./lib/catalog.mjs";

const DONE = "VERIFY-ALL: PASS";

/** Expands the only supported environment reference, ${ProgramFiles(x86)}. */
const expand = (a) => a.replaceAll("${ProgramFiles(x86)}", process.env["ProgramFiles(x86)"] ?? "${ProgramFiles(x86)} is not set");

/** Kills a process and all its descendants. */
function killTree(child) {
  if (!child.pid) return;
  if (platform() === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/**
 * Runs argv without a shell. Resolves { code, output, timedOut, stalled, ms }.
 * @param {{cwd: string, env: object, timeoutSec: number, stallSec?: number, progress?: string}} o
 */
export function runStep(argv, o) {
  return new Promise((done) => {
    const t0 = Date.now();
    let output = "";
    let timedOut = false;
    let stalled = false;
    let lastProgress = Date.now();
    const progressRe = o.progress ? new RegExp(o.progress) : null;
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd: o.cwd, env: o.env, shell: false, detached: platform() !== "win32", windowsHide: true });
    } catch (e) {
      done({ code: -1, output: String(e), timedOut, stalled, ms: 0 });
      return;
    }
    const onData = (b) => {
      const s = b.toString();
      output += s;
      if (progressRe && progressRe.test(s)) lastProgress = Date.now();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const deadline = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, o.timeoutSec * 1000);
    const stall = o.stallSec
      ? setInterval(() => {
          if (Date.now() - lastProgress > o.stallSec * 1000) {
            stalled = true;
            killTree(child);
          }
        }, 1000)
      : null;
    child.on("error", (e) => {
      output += `\n[spawn error] ${e.message}`;
    });
    child.on("close", (code) => {
      clearTimeout(deadline);
      if (stall) clearInterval(stall);
      done({ code: code ?? -1, output, timedOut, stalled, ms: Date.now() - t0 });
    });
  });
}

/** Judges a finished step against its declaration. Returns { verdict, reasons }. */
export function judge(step, r, cwd, startMs) {
  const reasons = [];
  if (r.timedOut) reasons.push(`timed out after ${step.timeoutSec}s (process tree killed)`);
  if (r.stalled) reasons.push(`stalled: no progress marker for ${step.stallSec}s`);
  if (r.code !== 0) reasons.push(`exit code ${r.code}`);
  if (step.marker && !r.output.includes(step.marker)) reasons.push(`completion marker not found: ${step.marker}`);
  for (const f of step.forbid ?? []) if (r.output.includes(f)) reasons.push(`forbidden output: ${f}`);
  for (const e of step.expects ?? []) {
    const p = join(cwd, e);
    if (!existsSync(p)) reasons.push(`expected artefact missing: ${e}`);
    else if (statSync(p).mtimeMs + 2000 < startMs) reasons.push(`expected artefact not refreshed by this step: ${e}`);
  }
  if (step.tap) {
    // node --test TAP summary: tests must be > 0 (and at least minTests), all passing, none skipped, todo or cancelled.
    const n = (k) => {
      const m = new RegExp(`^# ${k} (\\d+)\\s*$`, "m").exec(r.output);
      return m ? Number(m[1]) : null;
    };
    const [tests, pass, fail, skipped, todo, cancelled] = ["tests", "pass", "fail", "skipped", "todo", "cancelled"].map(n);
    if (tests === null || pass === null) reasons.push("TAP summary not found");
    else {
      if (tests < (step.tap.minTests ?? 1)) reasons.push(`TAP ran ${tests} tests; at least ${step.tap.minTests ?? 1} required`);
      if (pass !== tests) reasons.push(`TAP passed ${pass} of ${tests}`);
      if (fail) reasons.push(`TAP failures: ${fail}`);
      if (skipped) reasons.push(`TAP skipped: ${skipped}`);
      if (todo) reasons.push(`TAP todo: ${todo}`);
      if (cancelled) reasons.push(`TAP cancelled: ${cancelled}`);
    }
  }
  if (step.expectedTests !== undefined) {
    const m = /tests? passed, \d+ tests? failed out of (\d+)/.exec(r.output);
    if (!m) reasons.push("CTest summary line not found");
    else if (Number(m[1]) !== step.expectedTests) reasons.push(`CTest ran ${m[1]} tests; expected ${step.expectedTests}`);
  }
  return { verdict: reasons.length ? "FAIL" : "PASS", reasons };
}

/**
 * Overall verdict. PASS only when nothing failed and everything ran: no skipped or partial sample,
 * no --only filter, no --skip-npm, and a clean working tree before and after.
 */
export function overallVerdict({ failed, samples, skipNpm, only, clean }) {
  const incomplete = [
    ...samples.filter((s) => s.verdict === "SKIPPED" || s.verdict === "PARTIAL").map((s) => `${s.id} ${s.verdict.toLowerCase()}`),
    ...(skipNpm ? ["npm-verify skipped (--skip-npm)"] : []),
    ...(only ? [`filtered run (--only ${only})`] : []),
    ...(clean ? [] : ["working tree not clean"]),
  ];
  return { verdict: failed ? "FAIL" : incomplete.length ? "INCOMPLETE" : "PASS", incomplete };
}

/** Environment for the npm-verify step: TEMP, TMP and TMPDIR inside the run's scratch root. */
export function npmVerifyEnv(scratch, base = process.env) {
  const tmp = join(scratch, "npm-verify", "tmp");
  // Drop every spelling of the temporary-directory variables first (Windows names are case-insensitive).
  const env = Object.fromEntries(Object.entries(base).filter(([k]) => !["TEMP", "TMP", "TMPDIR"].includes(k.toUpperCase())));
  return { ...env, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
}

/**
 * The phase-1 static gates. Each step may carry its own env (the npm-verify step
 * does: see npmVerifyEnv); steps without one inherit process.env.
 */
export function staticGates({ root, node = process.execPath, npm = platform() === "win32" ? "npm.cmd" : "npm", denylists = [], skipNpm = false, minTests = 30, scratch }) {
  const steps = [
    { name: "verify-provenance", run: [node, "scripts/verify-provenance.mjs"], marker: "verify-provenance: 0 error(s)", timeoutSec: 300 },
    { name: "registers-check", run: [node, "scripts/build-registers.mjs", "--check"], marker: "up to date", timeoutSec: 300 },
    { name: "scan-secrets", run: [node, "scripts/scan-secrets.mjs", ...denylists.flatMap((d) => ["--denylist", d])], marker: "scan-secrets: clean", timeoutSec: 600 },
    // The owner's private pipeline tests exist only in the development repository, never in an export.
    { name: "pipeline-tests", run: [node, "--test", "--test-reporter=tap", "scripts/test/*.test.mjs", ...(existsSync(join(root, "private", "scripts", "test")) ? ["private/scripts/test/*.test.mjs"] : [])], marker: "# fail 0", forbid: ["not ok "], tap: { minTests }, timeoutSec: 900 },
  ];
  if (!skipNpm) steps.push({ name: "npm-verify", run: [npm, "run", "verify"], marker: "verify-provenance: 0 error(s)", timeoutSec: 3600, env: npmVerifyEnv(scratch) });
  return steps;
}

/** Host capabilities used by `requires`. */
function hostCapabilities() {
  const ok = (cmd, args) => spawnSync(cmd, args, { stdio: "ignore", timeout: 15000 }).status === 0;
  const caps = hostPlatforms({ platform: platform(), arch: arch() });
  if (ok("nvidia-smi", ["-L"])) caps.add("cuda-gpu");
  if (ok("docker", ["info"])) caps.add("docker");
  // A CUDA toolkit new enough for the current GPU generations (nvcc release 12.8 or later).
  const nv = spawnSync("nvcc", ["--version"], { encoding: "utf8", timeout: 15000, windowsHide: true });
  const rel = /release (\d+)\.(\d+)/.exec(nv.stdout ?? "");
  if (nv.status === 0 && rel && (Number(rel[1]) > 12 || (Number(rel[1]) === 12 && Number(rel[2]) >= 8))) caps.add("cuda-toolkit");
  // An installed Unreal Engine 5 (<ProgramFiles>/Epic Games/UE_5.x with RunUAT.bat).
  const epic = process.env.ProgramFiles ? join(process.env.ProgramFiles, "Epic Games") : null;
  if (epic && existsSync(epic) && readdirSync(epic).some((d) => /^UE_5\.\d+$/.test(d) && existsSync(join(epic, d, "Engine", "Build", "BatchFiles", "RunUAT.bat"))))
    caps.add("unreal-engine");
  return caps;
}

/** Probes a toolchain entry. Returns { tool, ok, version, resolved, output }. */
function probe(t) {
  const probes = Array.isArray(t.probe?.[0]) ? t.probe : t.probe ? [t.probe] : [];
  for (const p of probes) {
    const argv = p.map(expand);
    const r = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", timeout: 60000, shell: false, windowsHide: true });
    if (r.status === 0) {
      const lines = `${r.stdout}${r.stderr}`.trim().split(/\r?\n/);
      return { tool: t.tool, declared: t.version, optional: !!t.optional, ok: true, version: lines[0], resolved: t.resolve ? lines.at(-1).trim() : argv[0], argv };
    }
  }
  return { tool: t.tool, declared: t.version, optional: !!t.optional, ok: probes.length === 0, version: null, resolved: null, note: probes.length ? "no probe succeeded" : "recorded from step output" };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const val = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const root = resolve(join(fileURLToPath(new URL(".", import.meta.url)), ".."));
  const receiptPath = val("--receipt");
  if (!receiptPath) throw new Error("usage: --receipt <file outside the repository>");
  // Real paths, compared case-insensitively on Windows, so that a junction, link or 8.3 name cannot place the receipt inside.
  const realOf = (p) => {
    const parent = dirname(resolve(p));
    if (!existsSync(parent)) throw new Error(`receipt directory does not exist: ${parent}`);
    return join(realpathSync.native(parent), basename(p));
  };
  const fold = (p) => (platform() === "win32" ? p.toLowerCase() : p);
  if ((fold(realOf(receiptPath)) + sep).startsWith(fold(realpathSync.native(root)) + sep)) throw new Error("the receipt must be written outside the repository");
  const denylists = args.flatMap((a, i) => (a === "--denylist" ? [args[i + 1]] : []));
  const pwshModules = val("--pwsh-modules");
  const only = val("--only");
  const skipNpm = args.includes("--skip-npm");
  const results = { static: [], toolchains: {}, samples: [] };
  let failed = 0;
  const gitAt = (...a) => spawnSync("git", ["--no-optional-locks", "-C", root, ...a], { encoding: "utf8" }).stdout;
  const cleanAtStart = gitAt("status", "--porcelain").trim() === "";

  // The scratch root exists before phase 1, because the npm-verify step uses it for TEMP and TMP.
  const scratch = val("--scratch") ?? mkdtempSync(join(tmpdir(), "apothecode-verify-"));
  mkdirSync(scratch, { recursive: true });
  let caps = new Set();
  try {
    const staticSteps = staticGates({ root, denylists, skipNpm, minTests: Number(val("--min-pipeline-tests") ?? 30), scratch });

    console.log("== Phase 1: static gates");
    for (const s of staticSteps) {
      const t0 = Date.now();
      if (s.env?.TEMP) mkdirSync(s.env.TEMP, { recursive: true });
      // npm.cmd needs a shell on Windows; it is the only command run this way, with fixed arguments.
      const r = s.name === "npm-verify" && platform() === "win32"
        ? await new Promise((ok) => {
            const c = spawn("npm run verify", { cwd: root, env: s.env, shell: true, windowsHide: true });
            let out = "";
            let timedOut = false;
            c.stdout.on("data", (b) => (out += b));
            c.stderr.on("data", (b) => (out += b));
            const dl = setTimeout(() => { timedOut = true; killTree(c); }, s.timeoutSec * 1000);
            c.on("close", (code) => { clearTimeout(dl); ok({ code, output: out, timedOut, stalled: false, ms: Date.now() - t0 }); });
          })
        : await runStep(s.run, { cwd: root, env: s.env ?? process.env, timeoutSec: s.timeoutSec });
      const j = judge(s, r, root, t0);
      if (j.verdict === "FAIL") failed++;
      results.static.push({ step: s.name, verdict: j.verdict, reasons: j.reasons, ms: r.ms });
      console.log(`  ${j.verdict.padEnd(7)} ${s.name}${j.reasons.length ? ` (${j.reasons.join("; ")})` : ""}`);
      if (j.verdict === "FAIL") console.log(r.output.split(/\r?\n/).slice(-25).map((l) => `      | ${l}`).join("\n"));
    }

    caps = hostCapabilities();
    const catalog = loadCatalog(root);
    // npm workspaces whose declared platforms exclude this host: SKIPPED, never PASS.
    for (const skip of npmPlatformSkips(root, catalog.filter((e) => !only || e.id === only), caps)) {
      results.samples.push(skip);
      console.log(`  SKIPPED ${skip.id} (npm workspace: ${skip.skipped})`);
    }
    const isolated = catalog.filter((e) => e.kind === "isolated" && (!only || e.id === only));
    if (only && !isolated.length) {
      failed++;
      console.log(`  FAIL    --only ${only}: no isolated sample has that id`);
    }
    for (const entry of isolated) {
      const dir = join(root, entry.path);
      const m = JSON.parse(readFileSync(join(dir, "sample.json"), "utf8"));
      const sample = { id: entry.id, verdict: "PASS", steps: [], skipped: null };
      results.samples.push(sample);
      console.log(`== Phase 2/3: ${entry.id}`);
      const platformOk = m.platforms.includes("any") || m.platforms.some((p) => caps.has(p));
      const missing = (m.requires ?? []).filter((c) => !caps.has(c));
      if (!platformOk || missing.length) {
        sample.verdict = "SKIPPED";
        sample.skipped = !platformOk ? `platform not available (needs ${m.platforms.join(", ")})` : `capability absent: ${missing.join(", ")}`;
        console.log(`  SKIPPED ${sample.skipped}`);
        continue;
      }
      const tools = new Map();
      for (const t of m.toolchain ?? []) {
        const p = probe(t);
        tools.set(t.tool, p);
        (results.toolchains[entry.id] ??= []).push(p);
        if (!p.ok && !t.optional) {
          sample.verdict = "FAIL";
          console.log(`  FAIL    toolchain ${t.tool} (${p.note})`);
        } else console.log(`  probe   ${t.tool}: ${p.version ?? p.note}`);
      }
      if (sample.verdict === "FAIL") {
        failed++;
        continue;
      }
      const home = join(scratch, entry.id);
      mkdirSync(join(home, "tmp"), { recursive: true });
      const env = {
        ...process.env,
        HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
        TEMP: join(home, "tmp"), TMP: join(home, "tmp"), XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"),
        XDG_DATA_HOME: join(home, ".local", "share"), NUGET_PACKAGES: join(home, "nuget"),
      };
      if (tools.has("pwsh")) {
        const psHome = spawnSync(tools.get("pwsh").resolved ?? "pwsh", ["-NoProfile", "-NonInteractive", "-Command", "$PSHOME"], { encoding: "utf8" }).stdout.trim();
        if (!pwshModules) throw new Error(`${entry.id}: PowerShell sample needs --pwsh-modules <isolated module directory>`);
        env.PSModulePath = [resolve(pwshModules), join(psHome, "Modules")].join(platform() === "win32" ? ";" : ":");
      }
      for (const step of m.steps) {
        const stepMissing = (step.requires ?? []).filter((c) => !caps.has(c));
        if (stepMissing.length) {
          sample.steps.push({ step: step.name, verdict: "SKIPPED", reasons: [`capability absent: ${stepMissing.join(", ")}`] });
          sample.verdict = "PARTIAL";
          console.log(`  SKIPPED ${step.name} (capability absent: ${stepMissing.join(", ")})`);
          continue;
        }
        const argv = step.run.map((a) => {
          const tok = /^@([a-z0-9-]+)$/.exec(a);
          return tok ? (tools.get(tok[1])?.resolved ?? a) : expand(a);
        });
        const t0 = Date.now();
        const r = await runStep(argv, { cwd: dir, env, timeoutSec: step.timeoutSec, stallSec: step.stallSec, progress: step.progress });
        const j = judge(step, r, dir, t0);
        sample.steps.push({ step: step.name, verdict: j.verdict, reasons: j.reasons, ms: r.ms, outputSha256: createHash("sha256").update(r.output).digest("hex") });
        console.log(`  ${j.verdict.padEnd(7)} ${step.name}${j.reasons.length ? ` (${j.reasons.join("; ")})` : ""}`);
        if (j.verdict === "FAIL") {
          sample.verdict = "FAIL";
          console.log(r.output.split(/\r?\n/).slice(-40).map((l) => `      | ${l}`).join("\n"));
          break;
        }
      }
      if (sample.verdict === "FAIL") failed++;
    }
  } finally {
    if (!val("--scratch")) rmSync(scratch, { recursive: true, force: true });
  }

  const git = gitAt;
  const listing = git("ls-tree", "-r", "HEAD").trim();
  const cleanAtEnd = git("status", "--porcelain").trim() === "";
  const { verdict, incomplete } = overallVerdict({ failed, samples: results.samples, skipNpm, only, clean: cleanAtStart && cleanAtEnd });
  const receipt = {
    schema: "apothecode.verify-all/1",
    repository: root,
    commit: git("rev-parse", "HEAD").trim(),
    workingTreeClean: cleanAtStart && cleanAtEnd,
    options: { only: only ?? null, skipNpm, pwshModules: pwshModules ?? null },
    treeListingSha256: createHash("sha256").update(listing).digest("hex"),
    host: { platform: platform(), arch: arch(), release: release(), node: process.version, capabilities: [...caps] },
    denylists: denylists.length,
    results,
    incomplete,
    verdict,
  };
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
  if (incomplete.length) console.log(`Not verified in this run: ${incomplete.join("; ")}`);
  if (verdict === "FAIL") console.log(`VERIFY-ALL: FAIL (${failed} failing gate(s) or sample(s)); receipt ${receiptPath}`);
  else if (verdict === "INCOMPLETE") console.log(`VERIFY-ALL: INCOMPLETE (nothing failed, but not everything ran); receipt ${receiptPath}`);
  else console.log(`${DONE}; receipt ${receiptPath}`);
  process.exit(verdict === "PASS" ? 0 : verdict === "FAIL" ? 1 : 2);
}
