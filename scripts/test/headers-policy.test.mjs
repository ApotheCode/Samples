// @provenance new
//
// Tests for scripts/lib/headers.mjs (provenance header syntax per language) and
// scripts/lib/policy.mjs (file-type and binary policy, fail closed).

import { test } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { commentStyle, acceptsHeader, splitHeader, parseHeader, bodyOf } from "../lib/headers.mjs";
import { classify, isArtefact } from "../lib/policy.mjs";

const cases = [
  ["src/a.ts", "slash", "// @provenance new\n// @origin x-origin\n\nexport const a = 1;\n"],
  ["src/a.cpp", "slash", "// @provenance new\n\nint main() { return 0; }\n"],
  ["src/a.cu", "slash", "// @provenance new\n\n__global__ void k() {}\n"],
  ["src/A.java", "slash", "// @provenance new\n\nclass A {}\n"],
  ["src/A.cs", "slash", "// @provenance new\n\nclass A {}\n"],
  ["q/read.cypher", "slash", "// @provenance new\n\nMATCH (n) RETURN n;\n"],
  ["styles/a.css", "slash", "/* @provenance new */\n\nbody {}\n"],
  ["tsconfig.json", "slash", "// @provenance new\n\n{}\n"],
  ["pkg/mod.py", "hash", "# @provenance new\n\nX = 1\n"],
  ["Guard.psm1", "hash", "# @provenance new\n\n#Requires -Version 7.6\nfunction F {}\n"],
  ["Guard.psd1", "hash", "# @provenance new\n\n@{}\n"],
  ["CMakeLists.txt", "hash", "# @provenance new\n\ncmake_minimum_required(VERSION 3.25)\n"],
  ["cmake/x.cmake", "hash", "# @provenance new\n\nset(X 1)\n"],
  ["pyproject.toml", "hash", "# @provenance new\n\n[project]\n"],
  ["db/q.sql", "dash", "-- @provenance new\n\nSELECT 1;\n"],
  ["a.csproj", "xml", "<!-- @provenance new -->\n\n<Project />\n"],
];

test("each language maps to its comment syntax and its header is parsed", () => {
  for (const [rel, style, text] of cases) {
    assert.equal(commentStyle(rel), style, rel);
    assert.ok(acceptsHeader(rel), rel);
    const { header, body } = splitHeader(text, rel);
    assert.equal(parseHeader(header, style).provenance, "new", rel);
    assert.ok(!body.startsWith("\n") && !/@provenance/.test(body), `${rel}: body keeps no header`);
  }
});

test("manifest-only types carry no header", () => {
  for (const rel of ["package.json", "README.md", "uv.lock", "data/x.csv"]) {
    assert.equal(acceptsHeader(rel), false, rel);
    assert.deepEqual(splitHeader("// @provenance new\nx\n", rel).header, []);
  }
});

test("origins, changes and basis are read; the header must start on the first line", () => {
  const t = "# @provenance sanitised-adaptation\n# @origin ops-tooling\n# @changes M-05-01, M-05-02\n# @basis Doe 2001\n\nX = 1\n";
  const h = parseHeader(splitHeader(t, "a.py").header, "hash");
  assert.deepEqual([h.provenance, h.origins, h.changes, h.basis], ["sanitised-adaptation", ["ops-tooling"], ["M-05-01", "M-05-02"], ["Doe 2001"]]);
  const late = "#!/usr/bin/env python\n# @provenance new\n\nX = 1\n";
  assert.equal(parseHeader(splitHeader(late, "a.py").header, "hash").provenance, null, "a shebang before the header hides it");
});

test("CRLF line endings yield the same body as Unix line endings", () => {
  assert.equal(bodyOf("// @provenance new\r\n\r\nconst a = 1;\r\n", "a.ts"), bodyOf("// @provenance new\n\nconst a = 1;\n", "a.ts"));
});

test("policy: known text types pass; binary, denied and unclassified types fail closed", () => {
  const txt = Buffer.from("x = 1\n");
  for (const rel of ["a.py", "a.ps1", "a.cpp", "a.cu", "a.cs", "a.java", "a.sql", "a.cypher", "LICENSE", ".gitignore", "packages/x/.env.example"])
    assert.equal(classify(rel, txt).kind, "text", rel);
  assert.equal(classify("uv.lock", txt).kind, "lockfile");
  assert.match(classify("a.py", Buffer.from([0x61, 0x00, 0x62])).reason, /NUL/);
  assert.match(classify("tool.exe", txt).reason, /denied-file-type/);
  assert.match(classify("release.jks", txt).reason, /denied-file-type/);
  assert.match(classify("notes.xyz", txt).reason, /unclassified-file-type/);
  assert.match(classify("app/google-services.json", Buffer.from("{}")).reason, /mobile-client-config/);
  assert.match(classify("svc/.env", txt).reason, /environment-file/);
  assert.match(classify("big.bin.txt", Buffer.from("version https://git-lfs.github.com/spec/v1\noid sha256:00\n")).reason, /lfs/);
  const png = Buffer.from([0x89, 0x50, 0x00, 0x4e]);
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  assert.equal(classify("public/logo.png", png, new Map([["public/logo.png", sha(png)]])).kind, "allowed-binary");
  // Review finding 10: an allowlist entry needs a matching hash, real binary content, and never covers .env.
  assert.match(classify("public/logo.png", png, new Map([["public/logo.png", "0".repeat(64)]])).reason, /hash-mismatch/);
  const textPng = Buffer.from("not binary");
  assert.match(classify("docs/diagram.png.txt", textPng, new Map([["docs/diagram.png.txt", sha(textPng)]])).reason, /not-binary/);
  const env = Buffer.from("DB=1\0");
  assert.match(classify(".env", env, new Map([[".env", sha(env)]])).reason, /not-binary/);
});

test("policy: build and cache artefacts are recognised", () => {
  for (const rel of ["samples/05-x/build/a.txt", "samples/06-x/__pycache__/m.cpython-314.pyc", "samples/06-x/.venv/x.py", "a/obj/Debug/x.txt", "x.pdb"])
    assert.ok(isArtefact(rel), rel);
  assert.ok(!isArtefact("samples/05-x/src/Guard.psm1"));
});
