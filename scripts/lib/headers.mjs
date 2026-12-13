// @provenance new
//
// Provenance header syntax by file type. Used by scripts/verify-provenance.mjs and
// by the owner's private verifier, so both read headers the same way.
//
// The header is the first lines of every file that can carry a comment there
// (Evaluation Licence v1.0, clause 2(d): "at the top of a file"). Formats with no
// comment syntax (non-JSONC .json, .md, lockfiles, data) are "manifest-only": their
// provenance is recorded in provenance.json alone.

import { basename, extname } from "node:path";

/** Comment style per extension. Each style has a line prefix regex and, for block styles, a suffix. */
const STYLES = {
  slash: { prefix: String.raw`(?:\/\/|\/\*)`, suffix: String.raw`\s*\*\/\s*$` },
  hash: { prefix: "#", suffix: null },
  dash: { prefix: "--", suffix: null },
  xml: { prefix: "<!--", suffix: String.raw`\s*-->\s*$` },
  rem: { prefix: "(?:@?[Rr][Ee][Mm]\\b|::)", suffix: null },
};
/** Characters that some tools treat as line breaks; none may appear before or inside a header. */
const ODD_BREAKS = /[\r\f\v\u0085\u2028\u2029]/;

const BY_EXT = new Map([
  ...[".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".c", ".h", ".cpp", ".hpp", ".cc", ".cu", ".cuh", ".java", ".kt", ".gradle", ".cs", ".cypher", ".cql"].map(
    (e) => [e, "slash"],
  ),
  ...[".py", ".pyi", ".ps1", ".psm1", ".psd1", ".toml", ".cmake", ".yml", ".yaml", ".sh", ".properties", ".ini", ".cfg"].map((e) => [e, "hash"]),
  [".sql", "dash"],
  ...[".bat", ".cmd"].map((e) => [e, "rem"]),
  ...[".xml", ".csproj", ".props", ".html", ".svg", ".ps1xml"].map((e) => [e, "xml"]),
]);

/** Returns the comment style name for a repository-relative path, or null when the file is manifest-only. */
export function commentStyle(rel) {
  const name = basename(rel);
  if (/^tsconfig[^/]*\.json$/.test(name)) return "slash"; // JSONC
  if (name === "CMakeLists.txt") return "hash";
  return BY_EXT.get(extname(name).toLowerCase()) ?? null;
}

/** True when the file type carries a provenance header in its first lines. */
export const acceptsHeader = (rel) => commentStyle(rel) !== null;

const toLf = (s) => s.replace(/\r\n/g, "\n");

function lineRegex(style) {
  return new RegExp(String.raw`^[ \t]*${STYLES[style].prefix}[ \t]*@[a-z]+`);
}

/**
 * Splits text into its leading header lines and the body after them (one blank
 * separator line is consumed). For a manifest-only type the header is empty.
 */
export function splitHeader(text, rel) {
  const style = commentStyle(rel);
  const lines = toLf(text).split("\n");
  if (!style) return { header: [], body: lines.join("\n"), style };
  const re = lineRegex(style);
  const header = [];
  // XML requires its declaration first; the header then starts on the second line and the declaration stays in the body.
  const decl = style === "xml" && /^<\?xml\s[^\n]*\?>\s*$/.test(lines[0] ?? "") ? 1 : 0;
  let i = decl;
  while (i < lines.length && !ODD_BREAKS.test(lines[i]) && re.test(lines[i])) header.push(lines[i++]);
  if (header.length && lines[i] === "") i++;
  return { header, body: [...lines.slice(0, decl), ...lines.slice(i)].join("\n"), style };
}

/** Parses header lines into { provenance, origins, changes, basis, source }. */
export function parseHeader(header, style) {
  const out = { provenance: null, origins: [], changes: [], basis: [], source: false };
  if (!style) return out;
  const pre = new RegExp(String.raw`^\s*${STYLES[style].prefix}\s*`);
  const suf = STYLES[style].suffix ? new RegExp(STYLES[style].suffix) : null;
  for (const raw of header) {
    let l = raw.replace(pre, "");
    if (suf) l = l.replace(suf, "");
    const m = /^@(\w+)\s*(.*)$/.exec(l);
    if (!m) continue;
    const v = m[2].trim();
    if (m[1] === "provenance") out.provenance = v;
    else if (m[1] === "origin") out.origins.push(v);
    else if (m[1] === "changes") out.changes.push(...v.split(/[,\s]+/).filter(Boolean));
    else if (m[1] === "basis") out.basis.push(v);
    else if (m[1] === "source") out.source = true;
  }
  return out;
}

/** The body of a file with its header removed (the text compared with a source blob). */
export const bodyOf = (text, rel) => splitHeader(text, rel).body;
