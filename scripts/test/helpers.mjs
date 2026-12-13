// @provenance new
//
// Shared helpers for the pipeline's own tests. Fixtures are created in a fresh
// temporary directory per test and removed afterwards. Fake secrets are
// assembled at runtime from fragments, so that no file in this repository holds
// a credential-shaped string (and push-protection scanners are not triggered).

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Creates a temporary directory holding the given files ({ "rel/path": "content" | Buffer }). */
export function fixture(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pipeline-test-"));
  writeFiles(dir, files);
  return dir;
}

export function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
}

export const cleanup = (dir) => rmSync(dir, { recursive: true, force: true });

/** The repository's real scan allowlist, for fixture trees the scanner reads. */
export const allowlist = () => readFileSync(join(repoRoot, "scripts", "scan-allowlist.json"), "utf8");

/** Fake, obviously synthetic secret values built from fragments. */
export const fake = {
  aws: () => ["AK", "IA", "Z".repeat(4), "Q".repeat(12)].join(""),
  google: () => ["AI", "za", "Fake", "x".repeat(31)].join(""),
  stripe: () => ["sk", "_", "test", "_", "FAKEfake", "0".repeat(8)].join(""),
  github: () => ["gh", "p_", "F".repeat(36)].join(""),
  jwt: () => ["ey", "J", "a".repeat(12), ".", "ey", "J", "b".repeat(12), ".", "c".repeat(12)].join(""),
  pem: () => ["-----BEGIN ", "RSA PRIVATE", " KEY-----"].join(""),
  mongoUrl: () => ["mongodb", "+srv://", "fakeuser", ":", "Zq8vLm2pRt", "@", "cluster0.example.test/db"].join(""),
  boltUrl: () => ["bolt", "://", "neo", ":", "Zq8vLm2pRt", "@", "localhost:7687"].join(""),
  secureString: () => ["ConvertTo-", "SecureString", " 'Zq8vLm2pRt' -As", "PlainText -Force"].join(""),
  envPassword: () => ["GRAPH_", "PASS", "WORD", "=", "Zq8vLm2pRt"].join(""),
  connString: () => ["Server=db.example.test;Database=x;User Id=u;", "Pass", "word=Zq8vLm2pRt;"].join(""),
};
