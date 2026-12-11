// @provenance new
//
// Dependency-free secret and disclosure scanner for this repository.
//
// It checks every text file outside node_modules, .next, .git and coverage for:
//   1. credential patterns (cloud and API keys, tokens, private keys, JWTs,
//      high-entropy secret assignments);
//   2. e-mail addresses outside the RFC 2606 reserved domains;
//   3. URL hosts that are not on an explicit allowlist;
//   4. UUIDs that are not on an explicit allowlist (production identifiers
//      are often UUIDs);
//   5. absolute Windows paths;
//   6. optionally, an EXTERNAL denylist of literal strings or regexes
//      (--denylist <file>). The denylist file is kept outside the repository,
//      because the identifiers it lists are themselves sensitive.
//
// It exits 1 on any finding and 0 when clean. This scanner complements a
// dedicated tool such as gitleaks; it does not replace one.
//
// Usage: node scripts/scan-secrets.mjs [--denylist <file>] [--root <dir>]

import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const root = argValue("--root") ?? join(fileURLToPath(new URL(".", import.meta.url)), "..");
const denylistPath = argValue("--denylist") ?? process.env.PORTFOLIO_SCAN_DENYLIST;

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "coverage", "out", "dist"]);
const TEXT_EXT = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".css", ".txt", ".yml", ".yaml", ".html", ".svg", ".gitignore", ".npmrc", "",
]);
// The lockfile holds registry URLs and integrity hashes only. It is scanned for
// credential patterns but skipped for host, UUID and path checks.
const LOCKFILE = "package-lock.json";

const allow = JSON.parse(readFileSync(join(root, "scripts", "scan-allowlist.json"), "utf8"));
const allowedHosts = allow.hosts.map((h) => h.toLowerCase());
const allowedUuids = new Set(allow.uuids.map((u) => u.toLowerCase()));
const allowedEmailDomains = allow.emailDomains.map((d) => d.toLowerCase());

const CREDENTIAL_PATTERNS = [
  ["aws-access-key", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["anthropic-key", /\bsk-ant-[A-Za-z0-9_-]{8,}/],
  ["openai-key", /\bsk-(proj-)?[A-Za-z0-9]{20,}\b/],
  ["github-token", /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["stripe-live-key", /\b(sk|rk|pk)_live_[0-9A-Za-z]{10,}/],
  ["private-key", /-----BEGIN ([A-Z]+ )?PRIVATE KEY-----/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["basic-auth-url", /\bhttps?:\/\/[^\s/:@'"]+:[^\s/@'"]+@[^\s'"]+/],
];
const SECRET_ASSIGNMENT = /\b(api[_-]?key|secret|token|password|passwd|auth)\b["']?\s*[:=]\s*["']([^"'\s]{16,})["']/gi;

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

function loadDenylist(path) {
  if (!path) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => (l.startsWith("re:") ? new RegExp(l.slice(3), "i") : l.toLowerCase()));
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) continue; // never follow links or junctions
    if (st.isDirectory()) yield* walk(full);
    else if (st.isFile() && (TEXT_EXT.has(extname(name)) || name.startsWith("."))) yield full;
  }
}

const hostAllowed = (host) => allowedHosts.some((a) => host === a || host.endsWith("." + a));

const denylist = loadDenylist(denylistPath);
const findings = [];
let files = 0;

for (const file of walk(root)) {
  files++;
  const rel = relative(root, file).replaceAll("\\", "/");
  const isLock = rel.endsWith(LOCKFILE);
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    const at = `${rel}:${i + 1}`;
    for (const [kind, re] of CREDENTIAL_PATTERNS) if (re.test(line)) findings.push([at, kind]);
    for (const m of line.matchAll(SECRET_ASSIGNMENT)) {
      if (shannonEntropy(m[2]) > 3.5) findings.push([at, `high-entropy-${m[1].toLowerCase()}-assignment`]);
    }
    for (const d of denylist) {
      if (typeof d === "string" ? line.toLowerCase().includes(d) : d.test(line)) {
        findings.push([at, "denylisted-identifier"]);
      }
    }
    if (isLock) return;
    for (const m of line.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g)) {
      const domain = m[1].toLowerCase();
      if (/^\d/.test(m[0]) || /^(types|testing-library|vitejs|tailwindcss|eslint|next|anthropic-ai|portfolio)\b/.test(m[1])) continue; // npm scopes and versions
      if (!allowedEmailDomains.some((a) => domain === a || domain.endsWith("." + a))) findings.push([at, `email:${m[0]}`]);
    }
    for (const m of line.matchAll(/\b(?:https?|wss?|ftp):\/\/([^/\s'"`)<>\]]+)/gi)) {
      // Drop userinfo, then trailing sentence punctuation, then a port.
      const host = m[1]
        .replace(/^[^@]*@/, "")
        .replace(/[.,;:!?]+$/, "")
        .replace(/:\d+$/, "")
        .toLowerCase();
      if (!hostAllowed(host)) findings.push([at, `unlisted-host:${host}`]);
    }
    for (const m of line.matchAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi)) {
      if (!allowedUuids.has(m[0].toLowerCase())) findings.push([at, `unlisted-uuid:${m[0]}`]);
    }
    if (/(^|[\s"'`(=])[A-Za-z]:[\\/][A-Za-z]/.test(line)) findings.push([at, "absolute-windows-path"]);
  });
}

console.log(`scan-secrets: ${files} files scanned; denylist ${denylistPath ? `${denylist.length} entries (external)` : "not supplied"}`);
if (findings.length) {
  for (const [at, kind] of findings) console.log(`  FINDING ${at} ${kind}`);
  console.log(`scan-secrets: ${findings.length} finding(s)`);
  process.exit(1);
}
console.log("scan-secrets: clean");
