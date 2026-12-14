// @provenance new
//
// The root catalog.json is the single machine index of samples. Scripts iterate
// it instead of listing directories. Each entry is either an npm workspace under
// packages/ (kind "npm") or a self-contained sample under samples/ (kind
// "isolated", with a sample.json manifest). This module loads the catalogue and
// validates catalogue entries and sample.json manifests. An npm workspace may
// declare its platforms in its own package.json ("apothecode": { "platforms" });
// see npmPackagePlatforms.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

/** The 22 capabilities of the portfolio capability matrix, as a closed vocabulary. */
export const CAPABILITIES = new Set([
  "software-architecture", "systems-engineering", "object-oriented-programming", "algorithm-design", "data-structures",
  "concurrency-and-parallelism", "gpu-computing", "numerical-methods", "scientific-computing", "simulation-and-modelling",
  "database-architecture", "graph-processing", "api-development-and-integration", "defensive-programming", "debugging",
  "observability", "reliability-engineering", "automated-testing", "determinism-and-reproducibility",
  "performance-optimisation", "infrastructure-automation", "game-development",
]);
export const MARKS = new Set(["S", "M", "W"]);
export const LANG_CODES = new Set(["ts", "py", "cpp", "cuda", "pwsh", "java", "cs", "sql", "cypher", "ue5"]);
export const KINDS = new Set(["npm", "isolated"]);
export const PLATFORMS = new Set(["windows-x64", "linux-x64", "any"]);
export const NETWORK = new Set(["none", "install-only", "declared"]);
// The language code may contain digits after its first letter (for example "ue5").
const ID = /^(\d{2})-([a-z][a-z0-9]*)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LEGACY_NPM_ID = /^(\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function loadCatalog(root) {
  const p = join(root, "catalog.json");
  if (!existsSync(p)) throw new Error("catalog.json missing");
  const doc = JSON.parse(readFileSync(p, "utf8"));
  if (doc.schema !== "apothecode.catalog/1") throw new Error(`catalog.json: unknown schema ${doc.schema}`);
  return doc.samples;
}

/** Validates the catalogue against the directories on disk and the root workspace list. */
export function validateCatalog(root, samples) {
  const errors = [];
  const seenNum = new Set();
  const seenId = new Set();
  const workspaces = new Set(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).workspaces ?? []);
  for (const s of samples) {
    const at = `catalog.json ${s.id}`;
    if (!KINDS.has(s.kind)) errors.push(`${at}: invalid kind ${s.kind}`);
    if (!Number.isInteger(s.number) || s.number < 1 || s.number > 99) errors.push(`${at}: number must be an integer 1-99`);
    if (seenNum.has(s.number)) errors.push(`${at}: duplicate number ${s.number}`);
    if (seenId.has(s.id)) errors.push(`${at}: duplicate id`);
    seenNum.add(s.number);
    seenId.add(s.id);
    const m = (s.kind === "npm" ? LEGACY_NPM_ID : ID).exec(s.id ?? "");
    if (!m) errors.push(`${at}: id must be NN-<lang>-<slug> (kebab-case)`);
    else if (Number(m[1]) !== s.number) errors.push(`${at}: id number does not match number ${s.number}`);
    if (s.kind === "isolated" && m && !LANG_CODES.has(m[2])) errors.push(`${at}: unknown language code ${m[2]}`);
    const want = `${s.kind === "npm" ? "packages" : "samples"}/${s.id}`;
    if (s.path !== want) errors.push(`${at}: path must be ${want}`);
    if (!existsSync(join(root, s.path))) errors.push(`${at}: directory ${s.path} missing`);
    if (s.kind === "npm" && !workspaces.has(s.path)) errors.push(`${at}: npm sample is not in the root workspaces list`);
    if (s.kind === "isolated" && workspaces.has(s.path)) errors.push(`${at}: isolated sample must not be an npm workspace`);
    if (s.kind === "isolated" && !existsSync(join(root, s.path, "sample.json"))) errors.push(`${at}: sample.json missing`);
    if (!Array.isArray(s.languages) || !s.languages.length) errors.push(`${at}: languages must be a non-empty list`);
    if (s.kind === "npm" && existsSync(join(root, s.path, "package.json"))) errors.push(...npmPackagePlatforms(root, s).errors);
  }
  for (const w of workspaces) if (!samples.some((s) => s.path === w)) errors.push(`package.json workspace ${w} is not in catalog.json`);
  for (const top of ["packages", "samples"]) {
    const dir = join(root, top);
    if (!existsSync(dir)) continue;
    for (const d of readdirSync(dir)) if (!samples.some((s) => s.path === `${top}/${d}`)) errors.push(`${top}/${d}: directory not in catalog.json`);
  }
  return errors;
}

const isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string" && x.length);

/**
 * Platform declaration of an npm workspace. A workspace declares the platforms
 * it runs on in its own package.json, under the "apothecode" key:
 *   "apothecode": { "platforms": ["windows-x64"] }
 * using the same vocabulary as sample.json (windows-x64, linux-x64, any). npm
 * ignores the key and does not record it in package-lock.json. Without the key
 * the workspace runs on any platform. Returns { platforms, errors }.
 */
export function npmPackagePlatforms(root, entry) {
  const at = `${entry.path}/package.json`;
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(root, entry.path, "package.json"), "utf8"));
  } catch (e) {
    return { platforms: ["any"], errors: [`${at}: unreadable (${e.message})`] };
  }
  const decl = pkg.apothecode;
  if (decl === undefined) return { platforms: ["any"], errors: [] };
  const errors = [];
  if (decl === null || typeof decl !== "object" || Array.isArray(decl)) errors.push(`${at}: "apothecode" must be an object`);
  else {
    for (const k of Object.keys(decl)) if (k !== "platforms") errors.push(`${at}: unknown "apothecode" key ${k}`);
    const p = decl.platforms;
    if (!isStrList(p) || !p.length || p.some((x) => !PLATFORMS.has(x))) errors.push(`${at}: "apothecode.platforms" must be a non-empty list of ${[...PLATFORMS].join(", ")}`);
    else return { platforms: p, errors };
  }
  return { platforms: ["any"], errors };
}

/** The platform tags of a host ({ platform, arch } as node:os reports them). */
export function hostPlatforms({ platform, arch }) {
  const tags = new Set();
  if (platform === "win32" && arch === "x64") tags.add("windows-x64");
  if (platform === "linux" && arch === "x64") tags.add("linux-x64");
  return tags;
}

/** The reason a declaration excludes a host, or null when the host is covered. */
export function platformSkipReason(platforms, hostTags) {
  if (platforms.includes("any") || platforms.some((p) => hostTags.has(p))) return null;
  return `platform not available (needs ${platforms.join(", ")})`;
}

/**
 * npm workspaces in the catalogue whose platform declaration excludes this host:
 * [{ id, verdict: "SKIPPED", skipped: reason, kind: "npm" }]. Invalid declarations
 * are reported by validateCatalog, not here.
 */
export function npmPlatformSkips(root, samples, hostTags) {
  const out = [];
  for (const e of samples) {
    if (e.kind !== "npm") continue;
    const reason = platformSkipReason(npmPackagePlatforms(root, e).platforms, hostTags);
    if (reason) out.push({ id: e.id, kind: "npm", verdict: "SKIPPED", skipped: reason });
  }
  return out;
}

/**
 * Validates a sample.json manifest (schema apothecode.sample/1, plan section 4.3).
 * @param {object} m manifest
 * @param {object} entry its catalogue entry
 * @param {Set<string>} [legalIds] known legal-limitation ids (LL-nn); format-checked when absent
 */
export function validateSampleManifest(m, entry, legalIds) {
  const errors = [];
  const at = `${entry.path}/sample.json`;
  if (m.schema !== "apothecode.sample/1") errors.push(`${at}: schema must be apothecode.sample/1`);
  if (m.id !== entry.id || m.number !== entry.number) errors.push(`${at}: id/number differ from catalog.json`);
  if (m.kind !== "isolated") errors.push(`${at}: kind must be isolated`);
  if (!isStrList(m.languages) || !m.languages.length) errors.push(`${at}: languages must be a non-empty list`);
  if (!isStrList(m.platforms) || !m.platforms.length || m.platforms.some((p) => !PLATFORMS.has(p))) errors.push(`${at}: platforms invalid`);
  if (!NETWORK.has(m.network)) errors.push(`${at}: network must be none, install-only or declared`);
  if (!isStrList(m.requires ?? [])) errors.push(`${at}: requires must be a list of capability names`);
  for (const [k, v] of Object.entries(m.capabilities ?? {})) {
    if (!CAPABILITIES.has(k)) errors.push(`${at}: unknown capability ${k}`);
    if (!MARKS.has(v)) errors.push(`${at}: capability ${k} mark must be S, M or W`);
  }
  if (!m.capabilities || !Object.keys(m.capabilities).length) errors.push(`${at}: capabilities missing`);
  const tools = new Map();
  for (const t of m.toolchain ?? []) {
    if (!t.tool || !t.version) errors.push(`${at}: toolchain entry needs tool and version`);
    const probes = Array.isArray(t.probe?.[0]) ? t.probe : t.probe ? [t.probe] : [];
    if (!probes.length && !t.recordFrom) errors.push(`${at}: toolchain ${t.tool} needs a probe or recordFrom`);
    for (const p of probes) if (!isStrList(p)) errors.push(`${at}: toolchain ${t.tool} probe must be an argv list`);
    tools.set(t.tool, { multiVersion: /\|\||\bx\b|\.x\b/.test(t.version) && probes.length > 1 });
  }
  if (!Array.isArray(m.steps) || !m.steps.length) errors.push(`${at}: steps missing`);
  const names = new Set();
  for (const s of m.steps ?? []) {
    const sa = `${at} step ${s.name}`;
    if (!s.name || names.has(s.name)) errors.push(`${sa}: name missing or duplicate`);
    names.add(s.name);
    if (!isStrList(s.run) || !s.run.length) errors.push(`${sa}: run must be an argv list (no shell)`);
    if (!Number.isInteger(s.timeoutSec) || s.timeoutSec < 1 || s.timeoutSec > 3600) errors.push(`${sa}: timeoutSec must be 1-3600`);
    if (!s.marker && !(isStrList(s.expects) && s.expects.length)) errors.push(`${sa}: needs a marker, an expects list or both`);
    if (s.marker && isStrList(s.run) && s.run.some((a) => a.includes(s.marker))) errors.push(`${sa}: marker must not match the command line`);
    if (s.forbid !== undefined && !isStrList(s.forbid)) errors.push(`${sa}: forbid must be a list of strings`);
    const run = s.run ?? [];
    if (run[0] === "ctest") {
      if (!run.includes("--no-tests=error")) errors.push(`${sa}: ctest step needs --no-tests=error`);
      if (!(isStrList(s.forbid) && s.forbid.length)) errors.push(`${sa}: ctest step needs a forbid list`);
      if (!Number.isInteger(s.expectedTests) || s.expectedTests < 1) errors.push(`${sa}: ctest step needs an integer expectedTests`);
      if (run.includes("-R") && s.expectedTests !== 1) errors.push(`${sa}: a ctest -R step selects one test (expectedTests 1)`);
      if (/asan|ubsan|sanitiz/i.test(s.name) && !run.includes("-V")) errors.push(`${sa}: sanitizer ctest step must run with -V`);
    }
    for (const a of run) {
      const tok = /^@([a-z0-9-]+)$/.exec(a);
      if (tok && !tools.has(tok[1])) errors.push(`${sa}: token @${tok[1]} has no toolchain entry`);
    }
    for (const [tool, info] of tools) {
      if (info.multiVersion && run.some((a, i) => (a === tool || a === "py") && /^-\d/.test(run[i + 1] ?? "")))
        errors.push(`${sa}: hard-coded version selector for ${tool}; use @${tool}`);
    }
  }
  if (m.ignore !== undefined) errors.push(`${at}: "ignore" is not supported; build and cache output must stay untracked (cache directories are skipped only when nothing beneath them is tracked)`);
  const lic = m.licence ?? {};
  if (lic.id !== "LicenseRef-ApotheCode-Evaluation-1.0") errors.push(`${at}: licence.id must be LicenseRef-ApotheCode-Evaluation-1.0`);
  for (const ll of lic.legalLimitations ?? []) {
    if (!/^LL-\d{2}$/.test(ll) || (legalIds && !legalIds.has(ll))) errors.push(`${at}: unknown legal limitation ${ll}`);
  }
  return errors;
}
