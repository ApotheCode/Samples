// @provenance new
//
// Dependency-free secret and disclosure scanner for this repository.
//
// Every file outside node_modules, .git, .next, coverage, out and dist is
// classified by scripts/lib/policy.mjs. The cache directories build, .venv,
// __pycache__, .pytest_cache and TestResults are skipped only in a git work tree
// and only when nothing beneath them is tracked; a tracked file there is a finding.
// A binary, denied or unclassified file is a finding (fail closed), so no language
// or format passes unscanned. Every text file is checked for:
//   1. credential patterns (cloud and API keys, registry tokens, private keys,
//      JWTs, connection strings with credentials, plaintext secure strings,
//      Kubernetes Secrets in YAML or JSON, secret-named keys assigned a literal in
//      any language or configuration format, XML secret elements, high-entropy
//      secret assignments);
//   2. e-mail addresses outside the RFC 2606 reserved domains;
//   3. URL hosts, for every scheme (https, jdbc:postgresql, bolt, mongodb, redis
//      and so on), that are not on an explicit allowlist;
//   4. UUIDs that are not on an explicit allowlist (production identifiers
//      are often UUIDs);
//   5. absolute Windows paths (also with escaped backslashes, after markup or in
//      file: URLs), UNC paths and POSIX home or mount paths;
//   6. optionally, an EXTERNAL denylist (--denylist <file>, repeatable). Denylist
//      files are kept outside the repository, because the identifiers they list
//      are themselves sensitive. Entry forms:
//        <literal>        case-insensitive substring
//        re:<regex>       case-insensitive, on the lower-cased line
//        cs:<regex>       case-sensitive, on the original line (CamelCase-aware acronyms)
//        norm:<literal>   substring after removing "-", "_", "." and spaces from both sides
//        allow-context:<literal>  blanks that exact literal (any case) before matching,
//                         for reviewed collisions such as "eol=lf"
// Lockfiles are checked for credentials, hosts, paths and the denylist (not for
// e-mail or UUIDs). A file listed in pathFixtureFiles of the allowlist, with a
// matching SHA-256, skips only the path checks (reviewed synthetic path fixtures).
// Symbolic links and junctions are findings: they are never
// followed. An allowlisted binary must match its pinned SHA-256 and is still
// searched for credential patterns.
//
// It exits 1 on any finding and 0 when clean. This scanner complements a
// dedicated tool such as gitleaks; it does not replace one.
//
// Usage: node scripts/scan-secrets.mjs [--denylist <file>]... [--root <dir>]

import { readFileSync, readdirSync, lstatSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, relative, extname, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { classify } from "./lib/policy.mjs";

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "coverage", "out", "dist"]);
/** Skipped only in a git work tree, and only when no tracked file lies beneath. */
const CACHE_DIRS = new Set(["build", ".venv", "__pycache__", ".pytest_cache", "TestResults"]);

export const CREDENTIAL_PATTERNS = [
  ["aws-access-key", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["anthropic-key", /\bsk-ant-[A-Za-z0-9_-]{8,}/],
  ["openai-key", /\bsk-(proj-)?[A-Za-z0-9]{20,}\b/],
  ["github-token", /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["stripe-key", /\b(sk|rk|pk)_(live|test)_[0-9A-Za-z]{10,}/],
  ["private-key", /-----BEGIN ([A-Z]+ )?PRIVATE KEY-----/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["url-with-credentials", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`]+:[^\s/@'"`]+@[^\s'"`]+/i],
  ["connection-string-password", /\b(Server|Data Source|Host|Address)\s*=[^;\n]+;.*\b(Password|Pwd)\s*=\s*[^;'"\s]+/i],
  // Built from parts so that this source line does not match itself.
  ["plaintext-secure-string", new RegExp("ConvertTo-" + "SecureString\\b[^\\n]*-As" + "PlainText", "i")],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["registry-auth-token", /\b_auth(?:Token)?\s*=\s*(?!\$\{)[^\s'"]{8,}/i],
  ["azure-storage-account-key", /\bAccountKey=[A-Za-z0-9+/]{20,}/i],
  ["azure-shared-access-signature", /\bSharedAccessSignature=|[?&]sig=[A-Za-z0-9%+/]{30,}/],
];

/** Upper-case secret names assigned a literal: quoted anywhere, unquoted in configuration formats. */
const SECRET_NAME = String.raw`\b[A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|APIKEY|ACCESS_KEY)`;
const SECRET_ENV_QUOTED = new RegExp(SECRET_NAME + String.raw`\s*[:=]\s*["']([^"'\s]{4,})["']`);
const SECRET_ENV_BARE = new RegExp(SECRET_NAME + String.raw`\s*[:=]\s*(?![$<{%(]|process\.env|os\.environ|env\.)([^\s"',;)#]{4,})`);
const BARE_EXT = new Set([".yml", ".yaml", ".properties", ".ini", ".cfg", ".toml", ".conf", ".sh", ".bat", ".cmd", ".example", ".txt", ".npmrc", ""]);

/**
 * A value counts as a placeholder only when it is made entirely of placeholder vocabulary
 * (separated by "-", "_" or "."), optionally followed by digits, or is <...>, xxxx or ****.
 * "SummerExample2026x" is therefore not a placeholder; "test-key-not-a-secret" is.
 */
const PLACEHOLDER_WORDS =
  "not-a-secret|not_a_secret|placeholder|changeme|redacted|dummy|example|fake|test|sample|marker|mock|demo|env|key|token|secret|password|pass|pw|value|your|here";
const PLACEHOLDER = new RegExp("^(?:(?:" + PLACEHOLDER_WORDS + ")(?:[-_.]|$))+\\d*$|^<[^<>]*>$|^x{4,}$|^\\*{3,}$", "i");
/** Values that reference configuration rather than hold a secret. */
const REFERENCE = /^(?:\$|%|<|\{\{|process\.env|os\.environ|env\.|(?:true|false|null|none|~)$)/i;
const isSecretValue = (v) => !!v && !PLACEHOLDER.test(v) && !REFERENCE.test(v);

/** A secret-named key assigned a quoted literal, in any language (JSON, YAML, Python, PowerShell, C#, XML attributes). */
const SECRET_KEY = "(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)";
const KEY_LITERAL = new RegExp("(?<![A-Za-z0-9])[\"']?[\\w.$-]*?" + SECRET_KEY + "[\"']?\\s*(?::=|=>|:|=)\\s*[\"']([^\"'\\s]{4,})[\"']", "gi");
/** The same key with an unquoted value, in configuration formats. */
const CONFIG_BARE = new RegExp("^\\s*[\"']?[\\w.-]*?" + SECRET_KEY + "[\"']?\\s*[=:]\\s*([^\\s\"'#;|>][^\\s#;]*)", "i");
const CONFIG_EXT = new Set([".properties", ".ini", ".cfg", ".toml", ".conf", ".yml", ".yaml", ".example", ".npmrc"]);
/** XML element text: <password>value</password>. */
const XML_ELEMENT = new RegExp("<([\\w:.-]*?" + SECRET_KEY + "[\\w:.-]*)(?:\\s[^>]*)?>([^<]+)</\\1>", "gi");
const SECRET_ASSIGNMENT = /\b(api[_-]?key|secret|token|password|passwd|auth)\b["']?\s*[:=]\s*["']([^"'\s]{16,})["']/gi;

/** Absolute paths, also with escaped backslashes, after markup or separators, or in file: URLs. */
const WINDOWS_PATH = /(?:^|[\s"'`(=>,[:/])[A-Za-z]:(?:\\{1,2}|\/)[A-Za-z]/;
const UNC_PATH = /(?:^|[\s"'`(=>,[])\\{2,4}(?:wsl\$|wsl\.localhost|(?!(?:server|host|example)\\)[A-Za-z0-9][A-Za-z0-9._-]*\\{1,2}[A-Za-z0-9$])/i;
const POSIX_PATH = /(?:^|[\s"'`(=>,[:/])\/(?:(?:home|Users)\/[A-Za-z_][A-Za-z0-9._-]*|mnt\/[a-z]\/)/;
const PATH_CHECKS = [
  [WINDOWS_PATH, "absolute-windows-path"],
  [UNC_PATH, "unc-path"],
  [POSIX_PATH, "posix-home-or-mount-path"],
];
/** Any URL scheme; the host must be on the allowlist. */
const URL_HOST = /\b([a-z][a-z0-9+.-]*):\/\/([^/\s'"`)<>\]]*)/gi;

function shannonEntropy(s) {
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

const normalise = (s) => s.toLowerCase().replace(/[-_.\s]/g, "");
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Parses denylist lines into matchers (see the header comment for the entry forms). */
export function parseDenylistLines(rawLines) {
  const entries = [];
  const contexts = [];
  for (const raw of rawLines) {
    const l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    if (l.startsWith("allow-context:")) contexts.push(l.slice("allow-context:".length));
    else if (l.startsWith("re:")) entries.push({ kind: "re", v: new RegExp(l.slice(3), "i") });
    else if (l.startsWith("cs:")) entries.push({ kind: "cs", v: new RegExp(l.slice(3)) });
    else if (l.startsWith("norm:")) {
      const v = normalise(l.slice(5));
      if (v.length < 4) throw new Error(`denylist norm: entry shorter than 4 characters: ${l}`);
      entries.push({ kind: "norm", v });
    } else entries.push({ kind: "lit", v: l.toLowerCase() });
  }
  return { entries, contexts };
}

/** Loads denylist files. */
export function loadDenylists(paths) {
  return parseDenylistLines(paths.flatMap((p) => readFileSync(p, "utf8").split(/\r?\n/)));
}

/** Number of denylist entries matching one line, after blanking the allow-contexts. */
export function denylistHits(line, { entries, contexts }) {
  let orig = line;
  for (const ctx of contexts) orig = orig.replace(new RegExp(escRe(ctx), "gi"), (m) => " ".repeat(m.length));
  const lower = orig.toLowerCase();
  let norm = null;
  let hits = 0;
  for (const e of entries) {
    const hit =
      e.kind === "lit" ? lower.includes(e.v) : e.kind === "re" ? e.v.test(lower) : e.kind === "cs" ? e.v.test(orig) : (norm ??= normalise(orig)).includes(e.v);
    if (hit) hits++;
  }
  return hits;
}

/** Tracked paths when root is the top of a git work tree; null otherwise. */
function trackedPaths(root) {
  try {
    const opts = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 };
    const top = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], opts).trim();
    if (realpathSync.native(top).toLowerCase() !== realpathSync.native(root).toLowerCase()) return null;
    return new Set(execFileSync("git", ["-C", root, "ls-files", "-z"], opts).split("\0").filter(Boolean));
  } catch {
    return null;
  }
}

function* walk(dir, root, findings, tracked) {
  for (const name of readdirSync(dir).sort()) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = lstatSync(full);
    const rel = relative(root, full).replaceAll("\\", "/");
    if (st.isSymbolicLink()) {
      findings.push([rel, "symbolic-link-or-junction (never followed)"]);
      continue;
    }
    if (st.isDirectory() && CACHE_DIRS.has(name) && tracked) {
      const under = [...tracked].filter((t) => t.startsWith(rel + "/"));
      if (!under.length) continue; // untracked cache output
      for (const t of under) findings.push([t, "tracked-file-in-cache-directory"]);
    }
    if (st.isDirectory()) yield* walk(full, root, findings, tracked);
    // TypeScript incremental-build state is regenerated by every build and git-ignored; the export check refuses it in any tree.
    else if (st.isFile()) {
      if (!name.endsWith(".tsbuildinfo")) yield [full, rel];
    } else findings.push([rel, "special-file"]);
  }
}

/**
 * Scans a directory tree. Returns { files, findings } where findings are [location, kind] pairs.
 * @param {string} root
 * @param {{denylists?: string[]}} [opts]
 */
export function scanTree(root, opts = {}) {
  const allow = JSON.parse(readFileSync(join(root, "scripts", "scan-allowlist.json"), "utf8"));
  const allowedHosts = allow.hosts.map((h) => h.toLowerCase());
  const allowedUuids = new Set(allow.uuids.map((u) => u.toLowerCase()));
  const allowedEmailDomains = allow.emailDomains.map((d) => d.toLowerCase());
  const binaryAllow = new Map((allow.binaryFiles ?? []).map((b) => [b.path, b.sha256]));
  // Files whose synthetic path fixtures were reviewed: path checks are skipped only while the content hash matches.
  const pathFixtures = new Map((allow.pathFixtureFiles ?? []).map((f) => [f.path, String(f.sha256).toLowerCase()]));
  const hostAllowed = (host) => allowedHosts.some((a) => host === a || host.endsWith("." + a));
  const deny = loadDenylists(opts.denylists ?? []);
  const findings = [];
  let files = 0;

  for (const [file, rel] of walk(root, root, findings, trackedPaths(root))) {
    files++;
    const bytes = readFileSync(file);
    const c = classify(rel, bytes, binaryAllow);
    if (c.kind === "denied") {
      findings.push([rel, c.reason]);
      continue;
    }
    if (c.kind === "allowed-binary") {
      const latin = bytes.toString("latin1");
      for (const [kind, re] of CREDENTIAL_PATTERNS) if (re.test(latin)) findings.push([rel, kind]);
      continue;
    }
    const isLock = c.kind === "lockfile";
    const text = bytes.toString("utf8");
    const name = basename(rel);
    const ext = name.startsWith(".") && !extname(name) ? name.toLowerCase() : extname(name).toLowerCase();
    const pathFixture = pathFixtures.has(rel) && createHash("sha256").update(bytes).digest("hex") === pathFixtures.get(rel);
    if (pathFixtures.has(rel) && !pathFixture) findings.push([rel, "path-fixture-allowlist-hash-mismatch"]);
    const yamlSecret = /(^|\n)\s*kind:\s*["']?Secret["']?\s*(#[^\n]*)?(\r?\n|$)/.test(text) && /(^|\n)\s*(data|stringData):/.test(text);
    const jsonSecret = /"kind"\s*:\s*"Secret"/.test(text) && /"(data|stringData)"\s*:/.test(text);
    if (yamlSecret || jsonSecret) findings.push([rel, "kubernetes-secret-manifest"]);
    text.split(/\r?\n/).forEach((line, i) => {
      const at = `${rel}:${i + 1}`;
      for (const [kind, re] of CREDENTIAL_PATTERNS) if (re.test(line)) findings.push([at, kind]);
      for (let n = deny.entries.length ? denylistHits(line, deny) : 0; n > 0; n--) findings.push([at, "denylisted-identifier"]);
      if (!pathFixture) for (const [re, kind] of PATH_CHECKS) if (re.test(line)) findings.push([at, kind]);
      for (const m of line.matchAll(URL_HOST)) {
        if (m[1].toLowerCase() === "file") continue; // file: URLs are covered by the path checks
        // Drop userinfo, then trailing sentence punctuation, then a port.
        const host = m[2]
          .replace(/^[^@]*@/, "")
          .replace(/[.,;:!?]+$/, "")
          .replace(/:\d+$/, "")
          .toLowerCase();
        if (!host || /[${}<%]/.test(host)) continue; // empty authority or a template
        if (!hostAllowed(host)) findings.push([at, `unlisted-host:${host}`]);
      }
      if (isLock) return;
      const env = SECRET_ENV_QUOTED.exec(line) ?? (BARE_EXT.has(ext) ? SECRET_ENV_BARE.exec(line) : null);
      if (env && isSecretValue(env[1])) findings.push([at, "secret-env-assignment"]);
      else if ([...line.matchAll(KEY_LITERAL)].some((m) => isSecretValue(m[1]))) findings.push([at, "secret-key-literal"]);
      if (CONFIG_EXT.has(ext)) {
        const b = CONFIG_BARE.exec(line);
        if (b && isSecretValue(b[1])) findings.push([at, "config-plaintext-secret"]);
      }
      for (const m of line.matchAll(XML_ELEMENT)) if (isSecretValue(m[2].trim())) findings.push([at, "xml-plaintext-secret"]);
      for (const m of line.matchAll(SECRET_ASSIGNMENT)) {
        if (shannonEntropy(m[2]) > 3.5) findings.push([at, `high-entropy-${m[1].toLowerCase()}-assignment`]);
      }
      for (const m of line.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g)) {
        const domain = m[1].toLowerCase();
        if (/^\d/.test(m[0]) || /^(types|testing-library|vitejs|tailwindcss|eslint|next|anthropic-ai|portfolio)\b/.test(m[1])) continue; // npm scopes and versions
        if (!allowedEmailDomains.some((a) => domain === a || domain.endsWith("." + a))) findings.push([at, `email:${m[0]}`]);
      }
      for (const m of line.matchAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi)) {
        if (!allowedUuids.has(m[0].toLowerCase())) findings.push([at, `unlisted-uuid:${m[0]}`]);
      }
    });
  }
  return { files, findings, denylistEntries: deny.entries.length };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const root = args.includes("--root") ? args[args.indexOf("--root") + 1] : join(fileURLToPath(new URL(".", import.meta.url)), "..");
  const denylists = args.flatMap((a, i) => (a === "--denylist" ? [args[i + 1]] : []));
  if (process.env.PORTFOLIO_SCAN_DENYLIST && !denylists.length) denylists.push(process.env.PORTFOLIO_SCAN_DENYLIST);
  const { files, findings, denylistEntries } = scanTree(root, { denylists });
  console.log(`scan-secrets: ${files} files scanned; denylist ${denylists.length ? `${denylistEntries} entries (external)` : "not supplied"}`);
  if (findings.length) {
    for (const [at, kind] of findings) console.log(`  FINDING ${at} ${kind}`);
    console.log(`scan-secrets: ${findings.length} finding(s)`);
    process.exit(1);
  }
  console.log("scan-secrets: clean");
}
