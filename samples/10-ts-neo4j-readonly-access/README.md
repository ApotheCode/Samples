# 10: Read-only Neo4j access layer

A dependency-free TypeScript layer through which an application reads a Neo4j graph. What must stop it writing is the server: the application is meant to connect as a database user granted only read privileges. The deployer configures that user; this sample does not create it or check it. The layer adds defence in depth in front of that:
- **a Cypher allowlist registry**: callers name a reviewed query; arbitrary Cypher never reaches the driver;
- **a mutation guard**: a lexical scan that refuses mutating and administrative text before any driver, session or transaction exists;
- **managed read transactions only**: every query runs through `session.executeRead` in a session opened with READ access mode, with bounded timeouts, bounded retries and bounded rows;
- **configuration validation and secret hygiene**: settings come from an explicit environment map, invalid values are reported by key name only, and every error message passes one redaction choke-point.

A corpus of `.cypher` files drives the guard's tests: the registry queries, mutations and bypass attempts, near misses that must pass, and harmless queries the guard refuses by design.

- **Languages:** TypeScript, using only erasable syntax (Node runs the sources directly with its built-in type stripping; nothing is compiled or emitted), and Cypher.
- **Platform:** Windows x64, Node 24.18. Other platforms are not verified.
- **Dependencies:** none at run time. The driver is injected; the tests use a fake. The type check uses the repository's pinned TypeScript 6.0.3.

## Engineering problem

Tools that only need to *read* a graph (health checks, schema reports, analytics) are often given a driver connection that can also write. One mistaken query, or one query string assembled from user input, can then modify or destroy data. Three properties are wanted:

1. **Only reviewed queries run.** No caller can pass Cypher text.
2. **Nothing can write, even by mistake.** The database user must have read privileges only, so that the server refuses writes whatever the client sends. In front of that, mutating text is refused before a connection exists, and every transaction is declared a read.
3. **Every read is bounded and repeatable.** Timeouts, a retry window, server-side `LIMIT`s and client-side truncation bound the work; `ORDER BY` makes multi-row results deterministic; driver-managed retries cannot duplicate rows.

**The authorisation boundary is the server's privilege system.** Only a database user whose roles grant read privileges alone makes writes impossible; configuring that user is the deployer's job, and this sample does not do it or check it. The READ access mode, the registry and the guard are defence in depth, routing and mistake prevention. The access mode routes reads to a reader in a cluster and asks the server to refuse writes inside the transaction, but the client chooses it, so it binds only this adapter, not other code holding the same credentials. The registry and the guard catch mistakes early, fail closed, and keep write attempts out of server logs. None of these is a substitute for a read-only user.

## Implementation approach

| Module | Purpose |
| --- | --- |
| `src/registry.ts` | `READ_QUERY_REGISTRY`: twelve named queries (schema introspection, counts, and one parameterised query for each parameter type), each with a scope (`server` or `database`) and declared parameter types |
| `src/guard.ts` | `assertReadOnlyCypher`: length bound, `;` refusal, whole-word keyword blocklist, CALL allowlist, namespaced-function allowlist; `GraphGuardError` with a machine-readable `reason` |
| `src/adapter.ts` | `createNeo4jReadAdapter`: the gates in order, parameter validation and marshalling, the managed read transaction, row normalisation, per-URI driver cache |
| `src/config.ts` | `loadGraphConfig`, `readBoundedInt`, `sanitizeUriForReport`, `redactText`, `toDiagnostic` |
| `src/probe.ts` | `probeGraph`: per-server database discovery (cluster rows merged by name), offline and missing databases short-circuited, failure classification, schema listings with partial degradation; every error reduced to a redacted diagnostic |
| `src/index.ts` | Public exports |
| `cypher/allowed/` | One reviewed `.cypher` copy of each registry query |
| `cypher/refused/` | 26 mutations and bypass attempts, each with the reason the guard must give |
| `cypher/accepted/` | 7 queries that must pass: keywords inside longer identifiers, and two documented limits of a lexical guard |
| `cypher/false-positive/` | 8 harmless queries the guard refuses by design |

Tests:

| File | What it covers |
| --- | --- |
| `test/scenarios/*.ts` | 51 scenarios in five groups (guard, corpus, adapter, config, probe). Each takes the library as a parameter |
| `test/scenarios.test.ts` | Runs every scenario against `src/` |
| `test/mutation.test.ts` | 25 mutants of `src/`, each killed by the scenarios that guard the decision it removes |
| `test/standalone.test.ts` | `src/` imports only its own modules, with a negative control |
| `test/helpers/fake-driver.ts` | The fake driver: call log, simulated retries, traps on every forbidden entry point |
| `test/helpers/corpus.ts` | The corpus loader; a malformed corpus file fails the tests |

### Mapping onto the official driver

The adapter depends only on a structural view of the driver (`GraphModuleLike` and the interfaces beside it in `src/adapter.ts`). Each member corresponds to the JavaScript driver's public API:

| Interface member | Official driver |
| --- | --- |
| `GraphModuleLike.driver(uri, auth, config)` | `neo4j.driver(uri, authToken, config)`; the adapter passes `connectionTimeout`, `connectionAcquisitionTimeout` and `maxTransactionRetryTime` |
| `GraphModuleLike.auth.basic(user, password)` | `neo4j.auth.basic(user, password)` |
| `GraphModuleLike.int(n)` | `neo4j.int(n)`: a driver Integer, so a `LIMIT $x` parameter is sent as an integer and not as a float |
| `GraphModuleLike.session.READ` | `neo4j.session.READ`, the access-mode constant |
| `GraphDriverLike.session({ database, defaultAccessMode })` | `driver.session({ database, defaultAccessMode })` |
| `GraphSessionLike.executeRead(work, { timeout })` | `session.executeRead(work, transactionConfig)`: a managed read transaction that the driver retries on transient errors |
| `GraphTxLike.run(cypher, params)` | `tx.run(query, parameters)`; awaiting it yields `records` (with `keys` and `get`) and `summary.server.agent` |

An application wires it up with a loader such as `moduleLoader: async () => (await import('neo4j-driver')).default`. The loader runs only after a query has passed every gate, parameter validation included. A successful load is reused for the life of the adapter, and concurrent first queries share one pending load. The loader's result is adopted through `Promise.resolve`, so a loader that returns any thenable works, not only one that returns a native Promise. A load that rejects is not kept: the next query that passes the gates calls the loader again. A driver creation that throws is treated the same way, per URI.

## Design decisions and trade-offs

- **The gates run before any I/O, in a fixed order.** Unknown name, guard over the registry text, profile configured, parameters validated, driver module loaded, integer parameters marshalled through the driver's `int()`, driver, session, transaction. Every refusal, including a malformed or unknown parameter, happens before the driver module loads or a session opens. The tests assert this from the fake's call log on fresh adapters, and a mutant that validates parameters after loading the module is killed.
- **Raw-text scan, deliberately.** Comments and string literals are not stripped before the keyword scan. A stripper that misjudges where a comment or literal ends hides real code: in `WHERE n.x = '/*' CREATE (m) RETURN '*/'`, a naive comment stripper removes the `CREATE`. The cost is false positives. A harmless query with a blocked word in a comment, a string, a property name (`n.start`) or a parameter name (`$set`) is refused. `cypher/false-positive/` records eight such cases, and the tests assert that they stay refused. Registry authors keep those words out of their queries.
- **Whole words, any case.** `CREATE` is refused, but `created_at`, `STARTS WITH`, `offset` and `reset_count` pass. Every blocked keyword is tested in both directions.
- **CALL is allowlisted, not blocklisted.** Only `db.labels` and `db.relationshipTypes` may be called. The guard counts every `CALL` word and every `CALL <name>`. A mismatch means a `CALL { ... }` subquery, or a name it cannot read (quoted, or after a comment), and is refused. A decoy `CALL db.labels` inside a string therefore cannot pay for a real subquery.
- **Namespaced functions are allowlisted too.** Some plugin functions evaluate a Cypher string. Given `'CRE' + 'ATE ...'`, no keyword appears whole, so no keyword scan can see it. Every `a.b(...)` invocation must be on `ALLOWED_FUNCTIONS`, which is empty. Backtick-quoted segments, and whitespace or comments around the dots, are normalised before the lookup. Built-in namespaced functions such as `point.distance` must be added explicitly.
- **The scan's cost is bounded.** Query text over 10,000 characters is refused. The comment sub-patterns are written so that a stretch of text can be matched in only one way: a block comment ends at its first `*/`, and a line comment runs to the end of its line. This matters: an earlier draft of this sample used a lazy comment pattern inside a repeated group, and the adversarial scan-cost test hung on a run of comments (exponential backtracking). That draft was never committed. On the development machine each adversarial input at the length limit now takes at most about 150 ms; the test allows 2 s.
- **The registry is fixed text.** There is no string interpolation. Labels and values are passed as parameters and compared as values. A test checks that each entry's declared parameters are exactly the ones its text uses, and that a `LIMIT` parameter is declared `int`.
- **The adapter owns the bounds.** `int` parameters are clamped to `[1, maxRows]`, defaulting to `maxRows`, and sent through the driver's `int()`. `string[]` parameters are capped at `maxRows` entries. Rows beyond `maxRows` are dropped, and `truncated` is set.
- **Own properties only.** Query names and parameter names are looked up with `Object.hasOwn`. `toString`, `constructor` and `__proto__` are not registry entries or declared parameters.
- **Every result key is kept, whatever its name.** Property keys, map keys and column aliases come from the database, and any string is legal, `__proto__` included. Plain assignment of `__proto__` on an ordinary object calls the inherited setter: it replaces the prototype or is ignored, and the key is lost. The normaliser and the row builder therefore create each key with `Object.defineProperty` as an own enumerable data property. Results stay ordinary objects rather than null-prototype objects, so their types, deep-equality checks and `JSON.stringify` behave as for any plain object. An own key such as `toString` does shadow the inherited method, so read results as data (`Object.keys`, `Object.hasOwn`, JSON), not through inherited methods.
- **Failures are not cached.** The module promise and the per-URI driver promises are shared while pending, so concurrent callers make one load. A promise that rejects is removed from its cache, so a transient failure on the first call does not make every later call fail.
- **Retry-safe work callback.** The callback is `tx => tx.run(cypher, params)` and keeps nothing outside itself. When the driver re-invokes it after a transient failure, the second attempt's result replaces the first. The fake fails the first commit *after* the callback has returned its rows, so a callback that accumulated rows outside itself would return them twice; a mutant shows that the test catches this.
- **No connection-level calls.** The server agent string comes from the read transaction's result summary, not from `getServerInfo` or `verifyConnectivity`. Auto-commit `session.run`, write transactions and explicit transactions are never used; the fake traps all of them.
- **Fail-open on boot, fail-closed on action.** Loading the configuration never throws for missing or invalid settings. An unconfigured profile is reported by `health()`, and `runNamed` refuses it. Invalid numbers fall back to their defaults and are reported by key name, never by value, because a secret pasted into the wrong variable would otherwise appear in the warning.
- **One redaction choke-point.** `toDiagnostic` keeps only an identifier-shaped code and a redacted message. Stack, cause and nested payloads are dropped. Secret values are scrubbed *before* URIs are rewritten: a password containing a space or `)` would otherwise be cut in two by the URI pattern, and its tail would survive. The stock user name `neo4j` is not scrubbed, so that legitimate mentions of the default database stay readable. `toDiagnostic` never throws, whatever was thrown.
- **The probe short-circuits.** `SHOW DATABASES` runs once per server. A profile whose database is offline or missing is reported without querying it, instead of spending the transaction retry window on a query that cannot succeed. In a cluster the command returns one row per hosting server, so rows are merged by name: a database is online if any member reports it online, and offline only if none does. A separator-insensitive comparison suggests a near match (`sales_eu` for `sales-eu`). An authentication failure is reported as `auth_failed`, not as unreachable.

## Correctness and reliability mechanisms

**Scenarios (51).** Each scenario asserts properties that follow from the design, not values produced by the implementation:
- **guard (12):** the source's mutation list; every blocked keyword refused in three letter cases and accepted inside longer identifiers; the added keywords; comment and literal smuggling; the CALL allowlist and the decoy-CALL case; namespaced functions in plain, quoted and commented forms; multi-statement, empty and administration text; the length bound and scan cost on six adversarial inputs; the error type and message; the registry invariants.
- **corpus (4):** every registry entry equals its `cypher/allowed/` copy token for token, and every file there has an entry; every accepted query passes; every refused and false-positive query is refused, with the reason recorded in the file.
- **adapter (20):** READ mode, executeRead and the timeout; server-scope queries go to the `system` database; a poisoned registry entry is refused before the driver module loads; unknown and inherited names; clamping and integer marshalling; array caps and malformed or unknown parameters; parameter refusals before the driver module loads; truncation, including exactly `maxRows` rows; driver bounds; retry without duplication; the session closed on error; eight concurrent reads with no cross-talk; unconfigured profiles; the agent from the summary; value normalisation; special property names (`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf`) kept as own data properties in maps, nested lists, node- and relationship-shaped values, JSON input and row columns; lazy, single module loading; a failed module load, shared by concurrent callers, retried on the next call; a failed driver creation retried; a loader that returns a plain thenable, rejected and then retried.
- **config (9):** profiles from an environment map; numeric validation with warnings by key; invalid profile lists; URI sanitisation; redaction of secrets and URI userinfo; the scrub-before-split order; truncation; diagnostic shape; `toDiagnostic` on hostile thrown values.
- **probe (6):** a healthy profile with the deep listings; offline and missing databases with no query against them; cluster rows merged by database name; failure classification with redacted diagnostics; partial degradation when the index listing is denied; unconfigured profiles.

**Mutation controls (25).** `test/mutation.test.ts` copies `src/` into `build/mutants/<id>-<random>/`, applies one defect and runs the scenarios that guard that decision against the copy. At least one must fail. Every edit must match exactly once, so a mutant cannot silently become a no-op, and an unmodified copy must pass every scenario. The test prints the killing assertion as a TAP diagnostic, so a reader can check that each mutant failed for the intended reason. The mutants are:
- **guard:** the added keywords removed; namespaced functions unchecked; the CALL count check removed; case-sensitive keywords; keywords matched as substrings;
- **adapter:** the guard skipped; auto-commit `session.run` instead of executeRead; no READ access mode; integers sent as floats; no clamping; the session not closed; a retry-accumulating callback; prototype-chain lookups; parameters validated after the module loads; no truncation; map keys and row columns copied by plain assignment (two mutants); a rejected module load or driver creation kept in its cache (two mutants); the loader's result used without `Promise.resolve`;
- **config:** URIs rewritten before secrets are scrubbed; a `toDiagnostic` that can throw; numeric settings not validated;
- **probe:** offline databases not detected; cluster rows classified one by one.

Nine of them revert the fixes of the seven source defects listed under Provenance (`P10-D06` and `P10-D07` have two mutants each), and one reverts the `M-10-37` fix of `P10-D08`, a defect in the first version of the `P10-D07` fix. All 25 are killed.

**Static.** The type check runs with `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `erasableSyntaxOnly`. `test/standalone.test.ts` checks that `src/` imports nothing but its own modules (not even `node:` built-ins, because the environment and the driver are both injected), and that the sample declares no npm package.

**Not included.** According to the source records, the source project's static check, that the graph modules contain no auto-commit or write-transaction calls, lives in a test file that was excluded with its domain modules. This sample does not reimplement it. The adapter's transaction discipline is instead shown at run time, by the fake driver's traps and by the auto-commit and access-mode mutants.

**Results** (development machine, Windows 11, Node 24.18.0, TypeScript 6.0.3):
- `node --test` reports 81 tests, 81 passed, none skipped, in about 3 s: the uniqueness check, 51 scenarios, 27 mutation tests (the control, the list check and 25 mutants) and 2 standalone tests;
- the type check reports 0 errors.

## Known limitations

- **A lexical guard is not a parser.** The keyword list is not proved complete against every server version, and new Cypher or GQL syntax can add new ways to write. The database user's server-enforced privileges remain the boundary.
- **The guard is not a scope or cost control.** `USE system SHOW USERS ...` and a cartesian product both pass it (`cypher/accepted/limit-*.cypher`). Only registry review keeps such text out, and the transaction timeout bounds its cost.
- **False positives are accepted.** A blocked word in a comment, string, property name or parameter name is refused, and so is any namespaced function not on the allowlist.
- **No live server in the tests.** Everything runs against a fake driver. Server-side refusal of writes under READ access mode, refusal by a read-only user's privileges, real `LIMIT` behaviour and real retry timing are not exercised here. The interface mapping above was written from the driver's public API; no installed driver was used to check it. In particular, the adapter keeps a key named `__proto__` that reaches it, but whether the official driver's own decoding of records and maps keeps such a key was not checked.
- **Discovery reads a bounded number of rows.** `SHOW DATABASES` is limited to 500 rows in the registry, and client truncation at `maxRows` (default 200) can cap it further. In a cluster each database contributes one row per hosting server, so the cap counts rows, not databases. On a deployment with more rows than the cap, a database beyond it is reported as not found; the probe does not act on the `truncated` flag.
- **Driver cache.** A successful module load is cached for the life of the adapter; `close()` does not reset it. Each created driver is cached until `close()`. A failure is not cached: callers already waiting on a failed load or creation receive its error, and the next call retries. There is no backoff, so a caller that retries in a tight loop retries the load as often.
- **Windows x64 only.** The code is portable, but only Windows was verified.
- **Test output is left in place.** Mutant copies are written under the git-ignored `build/` folder and never deleted; a run adds 26 copies of about 50 KB each, about 1.3 MB in all. Removing `build/` reclaims the space.

## Provenance and authorship

- **Classification:**
  - Eight files are `sanitised-adaptation`: the five modules `src/guard.ts`, `src/registry.ts`, `src/config.ts`, `src/adapter.ts` and `src/probe.ts`, and the test files `test/helpers/fake-driver.ts`, `test/scenarios/guard.ts` and `test/scenarios/adapter.ts`.
  - The remaining files are `new`, including the whole `.cypher` corpus.
  - None is `extracted-verbatim`.

  See [`provenance.json`](provenance.json).
- **Origin.** The adapted files come from the read-only graph module of a private ApotheCode TypeScript project (`ai-content-engine`). In adapting them:
  - domain-specific registry queries, profile tables, content-detection rules and limits were replaced by generic equivalents or removed;
  - the project's environment loader and the driver package import were replaced by injected parameters;
  - product wording and internal attribution comments were removed;
  - the project's test harness was replaced with `node:test` scenarios.
- **Defects found in the source:** seven, recorded in the manifest as `P10-D01` to `P10-D07`. All seven are fixed here, each with a regression test and at least one mutant that reverts the fix. `P10-D01` and `P10-D02` are gaps in the lexical layer only: the READ access mode still applied behind them, and the privileges of a correctly deployed read-only user remain the boundary. `P10-D03` and `P10-D04` are robustness defects that failed closed but gave misleading results or threw from a catch block. `P10-D05` is a probe defect: in a cluster, a database with one member still starting was reported offline while it was serving reads. `P10-D06` and `P10-D07` were found by an independent review of this sample and confirmed against the source record: a result key named `__proto__` was lost and an object or null value replaced the result's prototype (fixed by `M-10-32`), and a rejected module load (for the life of the adapter) or driver creation (until `close()`) was cached, so every later call failed (fixed by `M-10-33`).
- **Defect introduced during adaptation, corrected before release:** `P10-D08`. The `M-10-33` fix assumed that the loader returns a native Promise, so a loader that returned another thenable failed with a `TypeError`. It was introduced in this repository by `M-10-33` and corrected before release by `M-10-37`. It was reproduced on the previous code and has a regression scenario and a mutant.
- **AI assistance.** This code was developed with AI assistance, and it is not presented as hand-written.
  - **Source code.** The files were extracted as single blobs from one pinned commit, without their commit history. Whether every commit that touched them carries an AI co-author trailer is therefore not verified for this sample, and the per-file proportion of AI-generated code is not stated.
  - **Adaptation work.** The adaptation and every modification recorded in the manifest were made with Claude Code at the owner's direction.
  - **Files classified `new`.** They were written for this repository by Claude Code at the owner's direction.
  - **Reviews.** The disclosure, licence and code reviews were carried out by Claude Code agents. Publication follows the owner's review and approval of the exact release.

## Build and test

Pinned toolchain:
- Node 24.18 (built-in type stripping; no loader, no build step);
- TypeScript 6.0.3 from the repository root `devDependencies`, used for the type check only.

From this directory:

```sh
node --test --test-concurrency=1 "test/*.test.ts"
node ../../node_modules/typescript/bin/tsc -p tsconfig.json
```

The first command needs nothing installed. The second needs the repository's root `npm ci`.

Expected results:
- the TAP summary `# tests 81`, `# pass 81`, `# fail 0`, with nothing skipped;
- a type check with no output and exit code 0.

`node scripts/verify-all.mjs --only 10-ts-neo4j-readonly-access --receipt ../verify-all-receipt.json` (the receipt must be outside the repository) from the repository root runs the declared steps in [`sample.json`](sample.json):
- the test step, which is TAP-gated: at least 81 tests, all passing, none skipped;
- the type check.

## Third-party notices and legal limitations

- No third-party code is included, and nothing is installed. The tests use only `node:test` and `node:assert`. Neo4j and its JavaScript driver are named only to describe the interface this layer targets; the driver is not a dependency of this sample.
- The adapted files derive from a private ApotheCode project whose own licensing is separate and is not affected by this sample. This sample releases only the generic read-only access techniques, under the evaluation licence, with product-specific code removed. It does not grant rights in, or describe, any other product.
- The licence is the ApotheCode Evaluation Licence v1.0 (see the repository `LICENSE`). It has not been professionally reviewed.
- Copyright may not subsist in AI-generated portions of the code.
