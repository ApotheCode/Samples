// @provenance new
//
// Verifies each package's provenance.json against the files on disk.
//
// For every package this checks that:
//   - every source, test and config file is listed, and every listed file exists;
//   - classifications are valid, and origins are defined in
//     scripts/provenance-origins.json;
//   - each header (@provenance / @origin / @changes) agrees with the manifest;
//   - modification ids resolve, and each sanitised-adaptation lists at least one;
//   - each defect names a defined origin and existing files, and its
//     regression_test exists.
//
// Production-derived files name a neutral origin rather than a repository,
// commit or path. The owner retains the full source references privately and
// verifies them against the source repositories before each release.
//
// Usage: node scripts/verify-provenance.mjs [--json <out>]

import { readFileSync, readdirSync, lstatSync, existsSync, writeFileSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const argValue = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const originsDoc = JSON.parse(readFileSync(join(root, "scripts", "provenance-origins.json"), "utf8"));
const ORIGINS = new Set(Object.keys(originsDoc.origins));
const DEFECT_ORIGINS = new Set([...ORIGINS, ...Object.keys(originsDoc.defectOrigins)]);
const jsonOut = argValue("--json");

const CLASSES = new Set(["extracted-verbatim", "sanitised-adaptation", "new"]);
const SKIP_DIRS = new Set(["node_modules", ".next", "coverage", "dist", "out"]);
const NOT_REQUIRED = new Set(["provenance.json", "README.md", "THIRD_PARTY_NOTICES.md", "next-env.d.ts"]);
const COMMENTABLE = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".css"]);

/** Files that accept // comment headers: TS/JS/CSS by extension, plus tsconfig*.json (JSONC). */
const acceptsHeader = (rel) => COMMENTABLE.has(extname(rel)) || /(^|\/)tsconfig[^/]*\.json$/.test(rel);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) yield* walk(full);
    else if (st.isFile() && !name.endsWith(".tsbuildinfo")) yield full;
  }
}

const lf = (s) => s.replace(/\r\n/g, "\n");

/** Splits a file into its leading provenance header lines and the body that follows. */
function splitHeader(text) {
  const lines = lf(text).split("\n");
  const header = [];
  let i = 0;
  while (i < lines.length && /^\s*(\/\/|\/\*)\s*@[a-z]+/.test(lines[i])) header.push(lines[i++]);
  if (header.length && lines[i] === "") i++;
  return { header, body: lines.slice(i).join("\n") };
}

function parseHeader(header) {
  const out = { provenance: null, origins: [], changes: [] };
  for (const raw of header) {
    const l = raw.replace(/^\s*(\/\/|\/\*)\s*/, "").replace(/\s*\*\/\s*$/, "");
    const m = /^@(\w+)\s*(.*)$/.exec(l);
    if (!m) continue;
    if (m[1] === "provenance") out.provenance = m[2].trim();
    if (m[1] === "origin") out.origins.push(m[2].trim());
    if (m[1] === "source") out.source = true;
    if (m[1] === "changes") out.changes.push(...m[2].split(/[,\s]+/).filter(Boolean));
  }
  return out;
}

const errors = [];
const warnings = [];
const report = [];
{
  const pkgRoot = join(root, "packages");
  for (const pkg of readdirSync(pkgRoot).sort()) {
    const dir = join(pkgRoot, pkg);
    const manifestPath = join(dir, "provenance.json");
    if (!existsSync(manifestPath)) {
      errors.push(`${pkg}: provenance.json missing`);
      continue;
    }
    const m = JSON.parse(readFileSync(manifestPath, "utf8"));
    const listed = new Map(m.files.map((f) => [f.path.replaceAll("\\", "/"), f]));
    const modIds = new Set((m.modifications ?? []).map((x) => x.id));
    const counts = { "extracted-verbatim": 0, "sanitised-adaptation": 0, new: 0 };

    for (const full of walk(dir)) {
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
      for (const o of f.origins ?? []) if (!ORIGINS.has(o)) errors.push(`${at}: undefined origin ${o}`);
      if (f.classification === "sanitised-adaptation" && !(f.modifications?.length > 0))
        errors.push(`${at}: sanitised-adaptation without modifications`);

      const text = readFileSync(full, "utf8");
      const { header, body } = splitHeader(text);
      if (acceptsHeader(rel)) {
        const h = parseHeader(header);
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
