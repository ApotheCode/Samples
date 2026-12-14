# Provenance conventions

Every source, test and configuration file under `packages/` and `samples/`, apart from the manifests themselves (`provenance.json`) and the isolated samples' run declarations (`sample.json`), is classified as exactly one of the following.

| Classification | Meaning |
| --- | --- |
| `extracted-verbatim` | The body is byte-identical (ignoring CRLF/LF) to a file in a private ApotheCode production codebase. Only a provenance header has been added. |
| `sanitised-adaptation` | Derived from one or more production files, with every modification recorded (sanitisation, decoupling, defect fixes, renames). |
| `new` | Written for this repository (tests, demo pages, configuration, tooling). Not present in any source codebase. |

## Origins

Production-derived files name a neutral origin instead of a repository. The descriptors are defined in [`scripts/provenance-origins.json`](../scripts/provenance-origins.json):

| Origin | Description |
| --- | --- |
| `company-website` | ApotheCode's production company website, a Next.js and TypeScript application. |
| `ai-content-engine` | An ApotheCode AI content-generation engine written in TypeScript. |
| `research-ingestion` | An ApotheCode research data-ingestion pipeline written in TypeScript. |
| `native-simulation-codebase` | An ApotheCode C++ and CUDA codebase. |
| `python-application-codebase` | An ApotheCode Python application. |
| `python-platform-codebase` | An earlier ApotheCode Python platform. |
| `unreal-game-project` | An ApotheCode Unreal Engine 5 C++ project. |
| `python-data-engine` | An ApotheCode Python and SQLite data engine. |

The source repositories are private. The owner retains, outside this repository:
- the exact source reference for each derived file: repository, pinned commit, path and git blob id;
- the file-level register of excluded material.

Before each release, a private verifier checks, through git object reads:
- every recorded blob against the source repositories;
- every `extracted-verbatim` body for byte identity with its source;
- that the public manifests are an exact projection of the private record (same files, origins, defects and exclusion counts).

The public files therefore carry no repository names, commit ids, source paths or blob ids.

## File header

A file of a type listed in [`scripts/lib/headers.mjs`](../scripts/lib/headers.mjs) starts with a provenance header in that type's comment syntax:
- `//` or `/* */`: TypeScript and JavaScript (`.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`), `tsconfig*.json`, C, C++ and CUDA (`.c`, `.h`, `.cc`, `.cpp`, `.hpp`, `.cu`, `.cuh`), C#, Java, Kotlin, Gradle and Cypher (`.cypher`, `.cql`). CSS uses `/* */`;
- `#`: Python (`.py`, `.pyi`), PowerShell (`.ps1`, `.psm1`, `.psd1`), CMake (`.cmake` and `CMakeLists.txt`), TOML, YAML, shell, `.properties`, `.ini` and `.cfg`;
- `--`: SQL;
- `REM` or `::`: Windows batch files;
- `<!-- -->`: XML, `.csproj`, `.props`, `.ps1xml`, HTML and SVG, after any XML declaration.

Two TypeScript examples:

```ts
// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-01, M-02-02
```

```ts
// @provenance new
```

Rules for the header:
- It is a contiguous block of comment lines of the form `// @…` (or `# @…`, `-- @…` and so on, by language) at the top of the file.
- A file derived from more than one origin has one `@origin` line for each.
- A `'use client'` or `"use client"` directive, if needed, comes after the header and a blank line. Next.js accepts comments before a directive.
- An `extracted-verbatim` file is the header, one blank line, then the exact source bytes.
- A file of any other type (other JSON files, Markdown, `.gitignore`, `.uplugin`, data files and lockfiles) is not checked for a header. Its provenance is recorded only in the manifest; sample manifests mark such entries `"header": "manifest-only"`. A few of these files, such as `.env.example`, carry a header anyway; it is informative only.

## Machine-readable manifest

Each package and isolated sample has a `provenance.json` with this shape. In a sample manifest, `package` is the sample directory name (for example `07-cpp-spherical-lattice-noise`), and a file entry may add `"header": "manifest-only"` (see the header rules above):

```json
{
  "package": "@portfolio/…",
  "files": [
    {
      "path": "src/x.ts",
      "classification": "extracted-verbatim | sanitised-adaptation | new",
      "origins": ["ai-content-engine"],
      "modifications": ["M-02-01"]
    }
  ],
  "modifications": [
    { "id": "M-02-01", "file": "src/x.ts", "type": "sanitisation | decoupling | defect-fix | api-change | refactor | comment-edit | rename | test-adaptation | portability | build-config", "description": "…", "reason": "…" }
  ],
  "defects": [
    { "id": "P02-D01", "origin": "ai-content-engine | … | portfolio-adaptation", "files": ["src/x.ts"], "description": "…", "status": "fixed-in-portfolio | documented-only", "regression_test": "test/…" }
  ],
  "excluded": [{ "origin": "ai-content-engine", "count": 3, "reason": "…" }]
}
```

`scripts/verify-provenance.mjs` runs in every `npm run verify` and checks that:
1. every source, test and configuration file in a package is listed, and every listed file exists. Generated output (`node_modules`, `.next`, `coverage`, `out`, `dist`, `build`, `.venv`, `__pycache__`, `.pytest_cache`, `TestResults`, `bin`, `obj` and `*.tsbuildinfo`) is skipped only when the root is the top of a git work tree and nothing beneath it is tracked, so a tracked file there must also be listed. A symbolic link or junction inside a package is an error whatever its name, except inside a skipped, untracked generated-output directory, which is not entered;
2. classifications and origins are valid, and only derived files name origins;
3. each file header agrees with the manifest: `@provenance`, every `@origin`, and exactly the modification ids in `@changes`;
4. every modification id resolves, and each `sanitised-adaptation` lists at least one;
5. every defect names a defined origin and existing files, and its regression test exists;
6. no repository-level source reference appears in a manifest or header.

### Defect identifiers

Defects use neutral identifiers of the form `P<package>-D<nn>`. `defects[].origin` is the production origin of the code that contained the defect, or `portfolio-adaptation` for a defect introduced while adapting the code. Such a defect is normally corrected before release; one corrected after a release says so in its description (P11-D05). `defects[].files` names the file or files in this repository where the defect was fixed or documented.

The `defects` list covers only code that this repository includes.

### Prose

Prose (READMEs, modification descriptions and exclusion reasons) describes source material generically. It does not name source files, explain what excluded internal modules do, or cite source line numbers.

### Modification type `refactor`

Use `refactor` for a behaviour-preserving internal rewrite, for example one needed to satisfy a stricter lint rule. Exported signatures and behaviour stay identical to the source. Some entries describe such rewrites as `api-change` because they were written before this type existed; their descriptions say so explicitly.

## Authorship

The git history of the source repositories credits one human author, the owner.
- **`ai-content-engine` and `research-ingestion`.** For the first-release packages, every commit that touched an extracted file also carries a `Co-Authored-By: Claude …` trailer. Samples 08 and 10 were extracted from `ai-content-engine` as single blobs without commit history, so their trailers are not verified. The code taken from these origins is owner-directed, AI-assisted work.
- **`native-simulation-codebase`, `python-application-codebase`, `python-platform-codebase`, `unreal-game-project` and `python-data-engine`.** That code was developed with AI coding assistants at the owner's direction. The per-file proportion is not stated here.
- **`company-website`.** None of the commits that touched an extracted file carries such a trailer. For the original website source, the commit record neither confirms nor rules out AI assistance, and this repository makes no claim either way.
- **Adaptation work.** Every modification recorded in the manifests was made with Claude Code, an AI coding assistant, at the owner's direction. This includes files derived from `company-website`.
- **Files classified `new`.** These were written for this repository by Claude Code at the owner's direction.

Every release is reviewed by Claude Code agents and then approved by the owner before publication.

This repository was published from a fresh git history. None of the source repositories' history is carried into it.
