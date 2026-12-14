// @provenance new
//
// Planted-secret, planted-identifier and unexpected-file negative controls for
// scripts/scan-secrets.mjs (T0-3). Every fixture is synthetic.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { scanTree } from "../scan-secrets.mjs";
import { fixture, cleanup, allowlist, fake, repoRoot } from "./helpers.mjs";

const base = () => ({ "scripts/scan-allowlist.json": allowlist() });
const kinds = (r) => r.findings.map(([, k]) => k);

test("a clean multilingual tree passes", () => {
  const dir = fixture({ ...base(), "a.py": "X = 1\n", "b.ps1": "$x = 1\n", "c.cpp": "int x;\n", "d.sql": "SELECT 1;\n" });
  try {
    assert.deepEqual(scanTree(dir).findings, []);
  } finally {
    cleanup(dir);
  }
});

test("a planted fake secret is reported in every supported language", () => {
  const planted = {
    "a.py": `KEY = "${fake.aws()}"\n`,
    "b.ps1": `$k = '${fake.google()}'\n`,
    "c.cpp": `const char* k = "${fake.stripe()}";\n`,
    "d.cu": `// ${fake.github()}\n`,
    "e.cs": `var t = "${fake.jwt()}";\n`,
    "F.java": `String k = "${fake.pem()}";\n`,
    "g.sql": `-- ${fake.mongoUrl()}\n`,
    "h.cypher": `// ${fake.boltUrl()}\n`,
  };
  const dir = fixture({ ...base(), ...planted });
  try {
    const r = scanTree(dir);
    for (const f of Object.keys(planted)) assert.ok(r.findings.some(([at]) => at.startsWith(`${f}:`)), `${f} not reported`);
  } finally {
    cleanup(dir);
  }
});

test("configuration-format credentials are reported", () => {
  const dir = fixture({
    ...base(),
    "deploy/secret.yaml": "apiVersion: v1\nkind: Secret\nmetadata:\n  name: x\ndata:\n  password: eHl6\n",
    "app.properties": "db.password=hunter2\n",
    "appsettings.Development.json": '{ "Db": { "Pass' + 'word": "hunter2" } }\n',
    "run.ps1": `$p = ${fake.secureString()}\n`,
    ".env.example": `${fake.envPassword()}\n`,
    "conn.cs": `var c = "${fake.connString()}";\n`,
  });
  try {
    const k = kinds(scanTree(dir));
    for (const want of ["kubernetes-secret-manifest", "config-plaintext-secret", "secret-key-literal", "plaintext-secure-string", "secret-env-assignment", "connection-string-password"])
      assert.ok(k.includes(want), `${want} not reported: ${k.join(", ")}`);
  } finally {
    cleanup(dir);
  }
});

test("placeholder values in tests are not reported as secrets", () => {
  const dir = fixture({ ...base(), "t.ts": "process.env.SERVICE_API_KEY = 'env-value-not-a-secret';\nconst saved = process.env.SERVICE_API_KEY;\n" });
  try {
    assert.deepEqual(scanTree(dir).findings, []);
  } finally {
    cleanup(dir);
  }
});

test("NUL-containing, denied and unclassified files fail closed", () => {
  const dir = fixture({ ...base(), "data.py": Buffer.from([0x78, 0x00, 0x79]), "tool.dll": "x", "notes.weird": "x", "keystore.jks": "x" });
  try {
    const k = kinds(scanTree(dir));
    assert.ok(k.some((x) => /NUL/.test(x)));
    assert.ok(k.some((x) => /denied-file-type \.dll/.test(x)));
    assert.ok(k.some((x) => /unclassified-file-type/.test(x)));
    assert.ok(k.some((x) => /denied-file-type \.jks/.test(x)));
  } finally {
    cleanup(dir);
  }
});

test("a junction or symbolic link is a finding and is never followed", () => {
  const dir = fixture({ ...base(), "target/inside.txt": `${fake.aws()}\n` });
  try {
    symlinkSync(join(dir, "target"), join(dir, "link"), "junction");
    const r = scanTree(dir);
    assert.ok(r.findings.some(([at, k]) => at === "link" && /symbolic-link/.test(k)));
    assert.ok(!r.findings.some(([at]) => at.startsWith("link/")), "the link was followed");
  } finally {
    cleanup(dir);
  }
});

test("identity paths are reported: UNC, WSL, home and mount paths", () => {
  const unc = ["\\", "\\", "fileserver", "\\", "share"].join("");
  const wsl = ["\\", "\\", "wsl$", "\\", "Ubuntu"].join("");
  const home = ["cd /", "home", "/someone/x"].join("");
  const mnt = ["cd /", "mnt", "/c/x"].join("");
  const dir = fixture({ ...base(), "a.md": `see ${unc}\n`, "b.md": `see ${wsl}\n`, "c.sh": `${home}\n`, "d.sh": `${mnt}\n` });
  try {
    const k = kinds(scanTree(dir));
    assert.equal(k.filter((x) => x === "unc-path").length, 2);
    assert.equal(k.filter((x) => x === "posix-home-or-mount-path").length, 2);
  } finally {
    cleanup(dir);
  }
});

test("planted identifiers: denylist literals, whole-token acronyms and personal values fail; allow-contexts are honoured", () => {
  const dir = fixture({
    ...base(),
    "a.md": "Derived from the zqx engine.\n",
    "b.md": "Line endings: eol=zqx in attributes.\n",
    "c.md": "Uses zqxtra and prezqx words.\n",
    "d.md": "Author: Pat Example-Person\n",
    "e.md": "Ticket HOLD-FAKE-0001 applies.\n",
  });
  const list = join(dir, "..", `${dir.split(/[\\/]/).pop()}-denylist.txt`);
  writeFileSync(list, ["re:(?<![a-z0-9])zqx(?![a-z0-9])", "allow-context:eol=zqx", "pat example-person", "hold-fake-0001", ""].join("\n"));
  try {
    const hits = scanTree(dir, { denylists: [list] }).findings.filter(([, k]) => k === "denylisted-identifier").map(([at]) => at.split(":")[0]);
    assert.deepEqual([...new Set(hits)].sort(), ["a.md", "d.md", "e.md"]);
  } finally {
    cleanup(dir);
    cleanup(list);
  }
});

test("the CLI exits 1 on a finding and 0 when clean", () => {
  const dir = fixture({ ...base(), "a.py": "X = 1\n" });
  try {
    execFileSync(process.execPath, [join(repoRoot, "scripts", "scan-secrets.mjs"), "--root", dir], { stdio: "pipe" });
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "k.py"), `K = "${fake.aws()}"\n`);
    assert.throws(() => execFileSync(process.execPath, [join(repoRoot, "scripts", "scan-secrets.mjs"), "--root", dir], { stdio: "pipe" }), /status 1|Command failed/);
  } finally {
    cleanup(dir);
  }
});

// Regression tests for the tranche-0 independent review (findings 1-3, 6, 11, 12). Every value is synthetic.
const BS = "\\";
const reviewCases = {
  // 1: identity paths in markup, escaped string literals and file: URLs
  "App.csproj": `<OutputPath>C:${BS}Users${BS}jdoe${BS}out</OutputPath>\n`,
  "pom.xml": "<basedir>/ho" + "me/jdoe/src</basedir>\n",
  "Directory.Build.props": `<Share>${BS}${BS}fileserver01${BS}builds</Share>\n`,
  "P.cs": `var p = "C:${BS}${BS}Users${BS}${BS}jdoe${BS}${BS}data.db";\n`,
  "cfg.json": `{"dataDir": "D:${BS}${BS}Research${BS}${BS}jdoe"}\n`,
  "F.java": `String s = "${BS}${BS}${BS}${BS}fileserver01${BS}${BS}share";\n`,
  "notes.md": ["file:///C:", "Users", "jdoe", "report.txt\n"].join("/"),
  // 2: hosts in non-HTTP connection URLs
  "application.properties": "spring.datasource.url=jdbc:postgresql:/" + "/prod-db.corp.internal:5432/app\n",
  "load.cypher": "// connect with bolt:/" + "/graph-prod.corp.internal:7687\n",
  "db.py": 'URI = "mongodb:/' + '/mongo-prod.corp.internal:27017/app"\n',
  // 3: plaintext credentials in supported configuration formats and languages
  "application.yml": "spring:\n  datasource:\n    pass" + "word: Hunter2!x\n",
  "config.json": '{"db":{"pass' + 'word":"Hunter2!x"}}\n',
  "web.xml": "<pass" + "word>Hunter2!x</pass" + "word>\n",
  ".npmrc": "//registry.npmjs.org/:_auth" + "Token=npm_" + "Q".repeat(36) + "\n",
  "settings.py": 'pass' + 'word = "Hunter2!x"\n',
  "run.ps1": "$pass" + "word = 'Hunter2!x'\n",
  "local.settings.json": '{"Values":{"AzureWebJobsStorage":"DefaultEndpointsProtocol=https;AccountName=x;Account' + 'Key=' + "A".repeat(86) + '=="}}\n',
  "secret.json": '{"kind":"Sec' + 'ret","data":{"p":"eHl6"}}\n',
  "s.yaml": "kind: Sec" + "ret # db creds\ndata:\n  p: eHl6\n",
  ".env.example": "DB_PASS" + "WORD=SummerExample2026x\n",
  // 11: lockfiles keep the path and host checks
  "uv.lock": 'source = { directory = "' + ["C:", "Users", "jdoe", "private-lib"].join("/") + '" }\n',
  "poetry.lock": 'url = "https:/' + '/pypi.corp.internal/simple"\n',
};

test("review regressions: paths, connection hosts and configuration credentials in every supported format are reported", () => {
  const dir = fixture({ ...base(), ...reviewCases });
  try {
    const { findings } = scanTree(dir);
    for (const f of Object.keys(reviewCases)) assert.ok(findings.some(([at]) => at === f || at.startsWith(`${f}:`)), `${f} not reported`);
  } finally {
    cleanup(dir);
  }
});

test("review regression: a tracked file under a cache directory is reported, not skipped (finding 12)", () => {
  const dir = fixture({ ...base(), "docs/build/notes.md": `key ${fake.aws()}\n`, "src/build/cache.txt": "untracked output\n" });
  try {
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "add", "scripts", "docs"]);
    const k = scanTree(dir).findings.map(([at, kind]) => `${at} ${kind}`);
    assert.ok(k.some((x) => x.startsWith("docs/build/notes.md tracked-file-in-skipped-directory")), k.join("\n"));
    assert.ok(k.some((x) => x.startsWith("docs/build/notes.md:1 aws-access-key")), k.join("\n"));
    assert.ok(!k.some((x) => x.startsWith("src/build/")), "untracked cache output must be skipped");
  } finally {
    cleanup(dir);
  }
  // Outside a git work tree, cache directories are reported and scanned.
  const plain = fixture({ ...base(), "docs/build/notes.md": `key ${fake.aws()}\n` });
  try {
    const p = scanTree(plain).findings.map(([at, kind]) => `${at} ${kind}`);
    assert.ok(p.includes("docs/build generated-output-outside-git-work-tree"), p.join("\n"));
    assert.ok(p.some((x) => x.startsWith("docs/build/notes.md:1 ")), p.join("\n"));
  } finally {
    cleanup(plain);
  }
});

test("review regression: placeholder suppression needs a value made of placeholder words only", () => {
  const dir = fixture({ ...base(), "a.env.example": "X\n", "t.ts": "const MARKER_PASS" + "WORD = 'env-key-not-a-secret';\nconst api_key = '" + "Summer" + "Example2026x';\n" });
  try {
    const k = scanTree(dir).findings.map(([at]) => at);
    assert.ok(!k.includes("t.ts:1"), "pure placeholder must pass");
    assert.ok(k.includes("t.ts:2"), "a real-looking value containing 'example' must be reported");
  } finally {
    cleanup(dir);
  }
});

test("review regression: denylist cs: and norm: entries catch CamelCase and separator variants (finding 6)", () => {
  const list = fixture({
    "d.txt": ["re:(?<![a-z0-9])zorblex(?![a-z0-9])", "norm:Zorblex", "norm:Some-Engine", "cs:(?<![A-Za-z0-9])QZK(?:(?![A-Za-z0-9])|(?=[A-Z][a-z]))"].join("\n") + "\n",
  });
  const dir = fixture({
    ...base(),
    "a.ts": "import { x } from './zorblex';\n",
    "b.ts": "export class ZorblexWorldLoader {}\n",
    "c.cs": "class QZKClient {}\n",
    "d.py": "import zorblex2_client\n",
    "e.md": "SomeEngine and some_engine\n",
    "ok.md": "QZKS and qzkx are different tokens\n",
  });
  try {
    const k = scanTree(dir, { denylists: [join(list, "d.txt")] }).findings.map(([at]) => at.split(":")[0]);
    for (const f of ["a.ts", "b.ts", "c.cs", "d.py", "e.md"]) assert.ok(k.includes(f), `${f} not reported`);
    assert.ok(!k.includes("ok.md"), "an acronym inside a longer upper-case token must not match");
  } finally {
    cleanup(dir);
    cleanup(list);
  }
});

// Regression test for FSCAN-1: node_modules, .next, coverage, out and dist were skipped unconditionally,
// so a tracked file there (force-added past .gitignore) was never scanned. Every value is synthetic.
test("review regression: a tracked file under any generated-output directory is reported and scanned (FSCAN-1)", () => {
  const dirs = ["node_modules", ".next", "coverage", "out", "dist", "pkg/dist", "build"];
  const files = { ...base(), ".gitignore": "node_modules/\n.next/\ncoverage/\nout/\ndist/\nbuild/\n*.tsbuildinfo\n" };
  for (const d of dirs) files[`${d}/leak.txt`] = `key ${fake.aws()}\n`;
  files["pkg/tsconfig.tsbuildinfo"] = `{"k":"${fake.aws()}"}\n`;
  files["node_modules/fixturepkg/index.js"] = `// untracked ${fake.aws()}\n`;
  files["web/.next/cache.txt"] = `untracked ${fake.aws()}\n`;
  files["web/app.tsbuildinfo"] = `{"k":"${fake.aws()}"}\n`;
  const dir = fixture(files);
  try {
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "add", "-f", "scripts", ".gitignore", "pkg/tsconfig.tsbuildinfo", ...dirs.map((d) => `${d}/leak.txt`)], { stdio: "pipe" });
    const k = scanTree(dir).findings.map(([at, kind]) => `${at} ${kind}`);
    for (const d of dirs) {
      assert.ok(k.includes(`${d}/leak.txt tracked-file-in-skipped-directory`), `${d}: ${k.join("\n")}`);
      assert.ok(k.includes(`${d}/leak.txt:1 aws-access-key`), `${d} not scanned: ${k.join("\n")}`);
    }
    assert.ok(k.includes("pkg/tsconfig.tsbuildinfo tracked-generated-file"), k.join("\n"));
    assert.ok(k.includes("pkg/tsconfig.tsbuildinfo unclassified-file-type .tsbuildinfo"), k.join("\n")); // classified like any file: fails closed
    assert.ok(!k.some((x) => /^(web\/|node_modules\/fixturepkg\/)/.test(x)), `untracked generated output must stay skipped: ${k.join("\n")}`);
    assert.equal(k.filter((x) => x === "pkg/dist/leak.txt tracked-file-in-skipped-directory").length, 1, "reported once");
  } finally {
    cleanup(dir);
  }
  // Outside a git work tree nothing shows the output to be untracked: each location is a finding and is scanned.
  const plain = fixture({ ...base(), "dist/leak.txt": `key ${fake.aws()}\n`, "pkg/node_modules/fixturepkg/coverage/x.txt": "x\n", "pkg/a.tsbuildinfo": "{}\n", "src/ok.ts": "export const x = 1;\n" });
  try {
    const p = scanTree(plain).findings.map(([at, kind]) => `${at} ${kind}`);
    for (const at of ["dist", "pkg/node_modules", "pkg/a.tsbuildinfo"]) assert.ok(p.includes(`${at} generated-output-outside-git-work-tree`), `${at}: ${p.join("\n")}`);
    assert.ok(p.includes("dist/leak.txt:1 aws-access-key"), p.join("\n"));
    assert.ok(!p.some((x) => x.startsWith("pkg/node_modules/fixturepkg/coverage ")), "a nested location is reported once, at the outermost directory");
    assert.ok(!p.some((x) => x.startsWith("src/")), p.join("\n"));
  } finally {
    cleanup(plain);
  }
});

// Review regression for FSCAN-1: tracked paths were matched to on-disk names case-sensitively, so on a
// case-insensitive file system a directory renamed only in case (tracked Dist/, on disk dist/) hid a tracked
// file from the scan. Every value is synthetic.
test("review regression: a tracked file stays reported and scanned when its generated directory differs in case (FSCAN-1)", () => {
  const dir = fixture({ ...base(), "Dist/leak.txt": `key ${fake.aws()}\n`, "out/Leak2.txt": `key ${fake.aws()}\n` });
  try {
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "add", "-f", "scripts", "Dist/leak.txt", "out/Leak2.txt"], { stdio: "pipe" });
    renameSync(join(dir, "Dist"), join(dir, "dist")); // the index keeps Dist/leak.txt
    renameSync(join(dir, "out", "Leak2.txt"), join(dir, "out", "leak2.txt")); // the index keeps out/Leak2.txt
    const k = scanTree(dir).findings.map(([at, kind]) => `${at} ${kind}`);
    assert.ok(k.includes("Dist/leak.txt tracked-file-in-skipped-directory"), k.join("\n"));
    assert.ok(k.includes("dist/leak.txt:1 aws-access-key"), `renamed directory not scanned: ${k.join("\n")}`);
    assert.ok(k.includes("out/Leak2.txt tracked-file-in-skipped-directory"), k.join("\n"));
    assert.ok(k.includes("out/leak2.txt:1 aws-access-key"), `renamed file not scanned: ${k.join("\n")}`);
  } finally {
    cleanup(dir);
  }
});

// Review regression: when the root holds .git but git does not resolve it as a work tree, the tracked status
// of generated output is unknown. That is one finding naming the cause, not only a flood of outside-git findings.
test("review regression: a .git that git cannot resolve is reported once as git-work-tree-unresolved", () => {
  const dir = fixture({ ...base(), ".git/placeholder.txt": "not a repository\n", "src/ok.ts": "export const x = 1;\n" });
  try {
    const k = scanTree(dir).findings.map(([at, kind]) => `${at} ${kind}`);
    assert.equal(k.filter((x) => x.startsWith(".git git-work-tree-unresolved (")).length, 1, k.join("\n"));
    assert.ok(!k.some((x) => x.startsWith("src/")), k.join("\n"));
  } finally {
    cleanup(dir);
  }
  const plain = fixture({ ...base(), "src/ok.ts": "export const x = 1;\n" });
  try {
    assert.deepEqual(scanTree(plain).findings, [], "a tree without .git (an export) has no such finding");
  } finally {
    cleanup(plain);
  }
});
