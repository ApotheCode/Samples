// @provenance new
//
// File-type and binary/data policy (docs/BINARY_AND_DATA_POLICY.md). Every file
// in the repository must be classified. A file whose type is unknown fails
// closed rather than being skipped, so a new language or format cannot pass
// unscanned.

import { basename, extname } from "node:path";
import { createHash } from "node:crypto";

/** Text types the secret scanner reads in full. */
export const TEXT_EXT = new Set([
  // web and TypeScript (published packages)
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".css", ".txt", ".yml", ".yaml", ".html", ".svg", ".example",
  // Python
  ".py", ".pyi", ".toml", ".cfg", ".ini",
  // PowerShell
  ".ps1", ".psm1", ".psd1", ".ps1xml",
  // C, C++, CUDA, CMake
  ".c", ".h", ".cpp", ".hpp", ".cc", ".cu", ".cuh", ".cmake",
  // Java, Kotlin, Gradle
  ".java", ".kt", ".gradle", ".xml", ".properties",
  // .NET
  ".cs", ".csproj", ".props", ".sln",
  // Unreal Engine plugin descriptor (JSON)
  ".uplugin",
  // SQL and Cypher
  ".sql", ".cypher", ".cql",
  // shell and misc
  ".sh", ".bat", ".cmd", ".vfl", ".lock",
]);

/** Extension-less or dot-files treated as text. */
const TEXT_NAMES = new Set(["LICENSE", "NOTICE", "CMakeLists.txt", ".gitignore", ".gitattributes", ".npmrc", ".editorconfig", ".nvmrc"]);

/** Lockfiles: scanned for credential patterns only (registry URLs and hashes are expected). */
export const LOCKFILES = new Set(["package-lock.json", "uv.lock", "poetry.lock", "Cargo.lock", "packages.lock.json", "gradle.lockfile"]);

/** Denied by default (section 5.8): binaries, archives, engine assets, media, databases, key stores, notebooks. */
export const DENIED_EXT = new Set([
  ".exe", ".dll", ".so", ".dylib", ".lib", ".a", ".o", ".obj", ".pdb", ".ilk", ".exp", ".pyc", ".pyd", ".class",
  ".jar", ".war", ".apk", ".aab", ".zip", ".7z", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".rar", ".nupkg", ".whl",
  ".uasset", ".umap", ".upk", ".pak", ".fbx", ".blend", ".gltf", ".glb",
  ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff", ".webp", ".ico", ".mp3", ".mp4", ".wav", ".ogg", ".mov", ".avi",
  ".db", ".sqlite", ".sqlite3", ".mdb", ".parquet", ".h5", ".npy", ".npz",
  ".jks", ".keystore", ".p12", ".pfx", ".pem", ".key", ".crt", ".cer", ".der",
  ".ipynb", ".docx", ".xlsx", ".pptx", ".pdf",
]);

/** Build and cache artefacts that must never appear in an export (section 5.4). */
export const ARTEFACT_DIRS = new Set(["build", "out", "__pycache__", ".pytest_cache", ".venv", "bin", "obj", "TestResults", "node_modules", ".next", "coverage", "dist"]);
export const ARTEFACT_EXT = new Set([".obj", ".o", ".pdb", ".ilk", ".exe", ".dll", ".lib", ".exp", ".pyc", ".tsbuildinfo"]);

/** Proposed fixture caps for isolated samples (owner to confirm): per file and per sample. */
export const SAMPLE_FILE_CAP = 256 * 1024;
export const SAMPLE_TOTAL_CAP = 2 * 1024 * 1024;

const MOBILE_CONFIG = /^(google-services\.json|GoogleService-Info\.plist)$/i;
const ENV_FILE = /^\.env($|\.(?!example$))/i;
const isNeverAllowlisted = (name) => MOBILE_CONFIG.test(name) || ENV_FILE.test(name) || /^\.env/i.test(name);
const LFS_POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/v1/;

/**
 * Classifies one file.
 * @param {string} rel  repository-relative path with forward slashes
 * @param {Buffer} bytes file content
 * @param {Map<string,string>} binaryAllow exact path -> SHA-256 of a grandfathered binary file. An entry applies
 *   only when the content hash matches and the file really is binary (NUL byte or denied type); an environment
 *   or mobile-configuration file can never be allowlisted.
 * @returns {{kind: "text"|"lockfile"|"allowed-binary"|"denied", reason?: string}}
 */
export function classify(rel, bytes, binaryAllow = new Map()) {
  const name = basename(rel);
  const ext = extname(name).toLowerCase();
  if (binaryAllow.has(rel)) {
    const digest = createHash("sha256").update(bytes).digest("hex");
    const binary = bytes.includes(0) || DENIED_EXT.has(ext);
    if (digest !== String(binaryAllow.get(rel)).toLowerCase()) return { kind: "denied", reason: "binary-allowlist-hash-mismatch" };
    if (!binary || isNeverAllowlisted(name)) return { kind: "denied", reason: "binary-allowlist-entry-not-binary" };
    return { kind: "allowed-binary" };
  }
  if (bytes.includes(0)) return { kind: "denied", reason: "binary-content (NUL byte)" };
  if (DENIED_EXT.has(ext)) return { kind: "denied", reason: `denied-file-type ${ext}` };
  if (LFS_POINTER.test(bytes.subarray(0, 64).toString("latin1"))) return { kind: "denied", reason: "git-lfs-pointer" };
  if (MOBILE_CONFIG.test(name)) return { kind: "denied", reason: "mobile-client-config-file" };
  if (ENV_FILE.test(name)) return { kind: "denied", reason: "environment-file" };
  if (LOCKFILES.has(name)) return { kind: "lockfile" };
  if (TEXT_NAMES.has(name) || TEXT_EXT.has(ext)) return { kind: "text" };
  return { kind: "denied", reason: `unclassified-file-type ${ext || name}` };
}

/** True when a repository-relative path lies in a build or cache artefact location. */
export function isArtefact(rel) {
  const parts = rel.split("/");
  if (parts.slice(0, -1).some((p) => ARTEFACT_DIRS.has(p))) return true;
  return ARTEFACT_EXT.has(extname(rel).toLowerCase());
}
