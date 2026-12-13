// @provenance new
//
// Verifies each package's provenance.json against the files on disk.
//
// It iterates catalog.json (scripts/lib/catalog.mjs): every directory under
// packages/ and samples/ must be catalogued, and every isolated sample must carry
// a valid sample.json. For every sample this checks that:
//   - every source, test and config file is listed, and every listed file exists;
//   - classifications are valid, and origins are defined in
//     scripts/provenance-origins.json;
//   - each header (@provenance / @origin / @changes / @basis) agrees with the
//     manifest, using the comment syntax of the file type (scripts/lib/headers.mjs);
//     only file types without comment syntax are exempt ("header": "manifest-only"
//     is accepted only for those types, never to drop a header a type can carry);
//   - no symbolic link or junction exists inside a sample;
//   - cache directories (build, .venv, __pycache__, .pytest_cache, TestResults, bin,
//     obj) are skipped only in a git work tree and only when nothing beneath them
//     is tracked;
//   - modification ids resolve, and each sanitised-adaptation lists at least one;
//   - each defect names a defined origin and existing files, and its
//     regression_test exists.
//
// Production-derived files name a neutral origin rather than a repository,
// commit or path. The owner retains the full source references privately and
// verifies them against the source repositories before each release.
//
// Usage: node scripts/verify-provenance.mjs [--json <out>] [--root <dir>]

import { readFileSync, readdirSync, lstatSync, existsSync, writeFileSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptsHeader, splitHeader, parseHeader } from "./lib/headers.mjs";
import { loadCatalog, validateCatalog, validateSampleManifest } from "./lib/catalog.mjs";

const args = process.argv.slice(2);
const argValue = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const root = argValue("--root") ?? join(fileURLToPath(new URL(".", import.meta.url)), "..");
const originsDoc = JSON.parse(readFileSync(join(root, "scripts", "provenance-origins.json"), "utf8"));
const ORIGINS = new Set(Object.keys(originsDoc.origins));
const DEFECT_ORIGINS = new Set([...ORIGINS, ...Object.keys(originsDoc.defectOrigins)]);
const jsonOut = argValue("--json");

const CLASSES = new Set(["extracted-verbatim", "sanitised-adaptation", "new"]);
const BASE_SKIP = ["node_modules", ".next", "coverage", "dist", "out"];
const NOT_REQUIRED = new Set(["provenance.json", "README.md", "THIRD_PARTY_NOTICES.md", "next-env.d.ts", "sample.json"]);
const CACHE_DIRS = new Set(["build", ".venv", "__pycache__", ".pytest_cache", "TestResults", "bin", "obj"]);

/** Repository-relative tracked paths when root is the top of a git work tree; null otherwise. */
function trackedPaths(dir) {
  try {
    const opts = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 };
    const top = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], opts).trim();
    if (realpathSync.native(top).toLowerCase() !== realpathSync.native(dir).toLowerCase()) return null;
    return new Set(execFileSync("git", ["-C", dir, "ls-files", "-z"], opts).split("\0").filter(Boolean));
  } catch {
    return null;
  }
}
const tracked = trackedPaths(root);

function* walk(dir, skip, base, errors) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(base, full).replaceAll("\\", "/");
    if (skip.has(name)) continue;
    const st = lstatSync(full);
    if (st.isDirectory() && CACHE_DIRS.has(name) && tracked) {
      const repoRel = relative(root, full).replaceAll("\\", "/") + "/";
      if (![...tracked].some((t) => t.startsWith(repoRel))) continue; // untracked cache output
    }
    if (st.isSymbolicLink()) {
      errors.push(`${rel}: symbolic link or junction inside a sample`);
      continue;
    }
    if (st.isDirectory()) yield* walk(full, skip, base, errors);
    else if (st.isFile() && !name.endsWith(".tsbuildinfo")) yield full;
  }
}

const errors = [];
const warnings = [];
const report = [];
let catalog = [];
try {
  catalog = loadCatalog(root);
  errors.push(...validateCatalog(root, catalog));
} catch (e) {
  errors.push(e.message);
}
{
  for (const entry of [...catalog].sort((a, b) => a.number - b.number)) {
    const pkg = entry.id;
    const dir = join(root, entry.path);
    const skip = new Set(BASE_SKIP);
    if (entry.kind === "isolated") {
      let sm = null;
      try {
        sm = JSON.parse(readFileSync(join(dir, "sample.json"), "utf8"));
      } catch (e) {
        errors.push(`${pkg}: sample.json unreadable: ${e.message}`);
      }
      if (sm) errors.push(...validateSampleManifest(sm, entry));
    }
    const manifestPath = join(dir, "provenance.json");
    if (!existsSync(manifestPath)) {
      errors.push(`${pkg}: provenance.json missing`);
      continue;
    }
    const m = JSON.parse(readFileSync(manifestPath, "utf8"));
    const listed = new Map(m.files.map((f) => [f.path.replaceAll("\\", "/"), f]));
    const modIds = new Set((m.modifications ?? []).map((x) => x.id));
    const counts = { "extracted-verbatim": 0, "sanitised-adaptation": 0, new: 0 };

    for (const full of walk(dir, skip, dir, errors)) {
      const rel = relative(dir, full).replaceAll("\\", "/");
      if (!listed.has(rel) && !NOT_REQUIRED.has(rel)) errors.push(`${pkg}/${rel}: not listed in provenance.json`);
    }

    for (const [rel, f] of listed) {
      const at = `${pkg}/${rel}`;
      const full = join(dir, rel);
      if (!existsSync(full)) {
        errors.push(`${at}: listed but missing`);
        continue;
      }
      if (!CLASSES.has(f.classification)) {
        errors.push(`${at}: invalid classification ${f.classification}`);
        continue;
      }
      counts[f.classification]++;
      for (const id of f.modifications ?? []) if (!modIds.has(id)) errors.push(`${at}: modification ${id} not defined`);
      if (f.sources) errors.push(`${at}: repository-level sources must not appear in the public manifest`);
      if (f.classification !== "new" && !(f.origins?.length > 0)) errors.push(`${at}: ${f.classification} without origins`);
      if (f.classification === "new" && f.origins?.length) errors.push(`${at}: 'new' file lists origins`);
      if (f.basis !== undefined && (f.classification !== "new" || !Array.isArray(f.basis) || !f.basis.length))
        errors.push(`${at}: basis is allowed only on 'new' files, as a non-empty list of citations`);
      for (const o of f.origins ?? []) if (!ORIGINS.has(o)) errors.push(`${at}: undefined origin ${o}`);
      if (f.classification === "sanitised-adaptation" && !(f.modifications?.length > 0))
        errors.push(`${at}: sanitised-adaptation without modifications`);

      const text = readFileSync(full, "utf8");
      const { header, style } = splitHeader(text, rel);
      if (f.header !== undefined && f.header !== "manifest-only") errors.push(`${at}: header field must be "manifest-only" when present`);
      if (f.header === "manifest-only" && header.length) errors.push(`${at}: marked manifest-only but carries a header`);
      if (f.header === "manifest-only" && acceptsHeader(rel))
        errors.push(`${at}: "manifest-only" is not allowed for a file type that carries a header`);
      if (acceptsHeader(rel)) {
        const h = parseHeader(header, style);
        const wantBasis = [...(f.basis ?? [])].sort().join("|");
        const haveBasis = [...h.basis].sort().join("|");
        if (wantBasis !== haveBasis) errors.push(`${at}: header @basis [${haveBasis}] != manifest basis [${wantBasis}]`);
        if (h.provenance !== f.classification)
          errors.push(`${at}: header @provenance '${h.provenance}' != manifest '${f.classification}'`);
        if (h.source) errors.push(`${at}: header carries an @source line`);
        const wantOrigins = [...new Set(f.origins ?? [])].sort().join(",");
        const haveOrigins = [...new Set(h.origins)].sort().join(",");
        if (wantOrigins !== haveOrigins) errors.push(`${at}: header @origin [${haveOrigins}] != manifest origins [${wantOrigins}]`);
        const wantChanges = [...new Set(f.modifications ?? [])].sort().join(",");
        const haveChanges = [...new Set(h.changes)].sort().join(",");
        if (wantChanges !== haveChanges)
          errors.push(`${at}: header @changes [${haveChanges}] != manifest modifications [${wantChanges}]`);
      }

      const row = { file: at, classification: f.classification, origins: f.origins ?? [] };
      report.push(row);
    }

    for (const d of m.defects ?? []) {
      if (!DEFECT_ORIGINS.has(d.origin)) errors.push(`${pkg}: defect ${d.id} has undefined origin ${d.origin}`);
      if (d.source) errors.push(`${pkg}: defect ${d.id} carries a source location`);
      for (const f of d.files ?? []) if (!existsSync(join(dir, f))) errors.push(`${pkg}: defect ${d.id} file ${f} missing`);
      if (!(d.files?.length > 0)) errors.push(`${pkg}: defect ${d.id} names no files`);
      if (d.regression_test && !existsSync(join(dir, d.regression_test.split(/[:#\s]/)[0])))
        errors.push(`${pkg}: defect ${d.id} regression_test ${d.regression_test} missing`);
    }
    for (const e of m.excluded ?? []) {
      if (e.path || e.repo) errors.push(`${pkg}: exclusion entry carries a repository path`);
      if (!ORIGINS.has(e.origin)) errors.push(`${pkg}: exclusion with undefined origin ${e.origin}`);
    }
    console.log(
      `${pkg}: ${listed.size} files (verbatim ${counts["extracted-verbatim"]}, adapted ${counts["sanitised-adaptation"]}, new ${counts.new}); ` +
        `${modIds.size} modifications; ${(m.defects ?? []).length} defects; ${(m.excluded ?? []).reduce((n, e) => n + (e.count ?? 0), 0)} excluded source files in ${(m.excluded ?? []).length} categories`,
    );
  }
}

if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ report, errors, warnings }, null, 2));
for (const w of warnings) console.log(`  WARN  ${w}`);
for (const e of errors) console.log(`  ERROR ${e}`);
console.log(`verify-provenance: ${errors.length} error(s), ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);
