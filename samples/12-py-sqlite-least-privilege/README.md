# 12: Least-privilege SQLite connections

Deny-by-default SQLite authorizer policies, one per connection role, with settings that are read back before a policy is installed, prepared-statement expiry, and verified read-only connections. Python standard library (`sqlite3`) and SQL only.

- **Languages:** Python 3.12+ (library and tests); SQL (schema, migration and the per-role statement matrix).
- **Platform:** Windows x64, verified with CPython 3.14.6 (SQLite 3.50.4) and CPython 3.12.10 (SQLite 3.49.1).
- **Dependencies:** none outside the Python standard library.

## Engineering problem

An application that shares one SQLite file between several kinds of work (day-to-day writes, read-only reporting, schema migrations, data erasure) usually gives every connection full power over the file. A bug or an injected statement in the reporting path can then `ATTACH` another file, `VACUUM INTO` a copy, turn off foreign keys, drop a trigger or rewrite rows.

SQLite has a precise tool for this: the authorizer callback. SQLite calls it for every action a statement needs, while preparing the statement, and again for every action of every trigger the statement fires. The callback can allow or deny each one. Using it well is harder than it looks:
- the action codes and their arguments are low-level and sometimes surprising;
- DDL that should be allowed issues further actions of its own;
- Python's statement cache can run a statement that was authorized under an earlier policy;
- a read-only connection is only read-only if every layer that makes it so is actually in force.

This sample is a small library that gets those details right, and a test suite that proves each one against a real SQLite.

## Design

| Module | Purpose |
| --- | --- |
| `sqlguard/authorizer.py` | The five policies, as deny-by-default callables |
| `sqlguard/connection.py` | Openers that set every setting, read it back, and only then install the policy; `GuardedConnection`; the erasure path |
| `sqlguard/migrations.py` | Reads the names a migration file creates, alters and drops (string- and comment-aware), builds the migrator policy from them and applies the file atomically |
| `sql/schema.sql` | Migration 0001: an invented lending-library schema (members, items, loans, audit_log) with constraints, indexes and guard triggers |
| `sql/migrations/0002_reservations.sql` | Migration 0002: a new table, an `ADD COLUMN`, and the removal of a restriction trigger |
| `sql/role_queries.sql` | The statement matrix: 132 statements in 10 sections, each marked `allowed`, `denied` or `refused:<reason>` |

**Roles.**

| Role | Opened as | May | Notably may not |
| --- | --- | --- | --- |
| `reader` | `mode=ro` URI, `query_only` | read, read pragmas, built-in functions, recursive CTEs, one explicit read transaction | write anything; `SAVEPOINT`; call application functions |
| `clerk` | read-write | `INSERT` into the listed tables; `UPDATE loans.returned_on` only; `SAVEPOINT`; the application functions | `DELETE`; any other column update; DDL; pragma writes; `VACUUM` |
| `migrator` | read-write | the DDL whose names the migration file itself creates, `ADD COLUMN` on the tables it alters, dropping the triggers it drops, `user_version` (and `application_id` in the first migration only) | rename or drop a column; DDL on any other name; update rows |
| `erasure` | read-write | anonymise one member (two listed columns); after the commit, reads, `wal_checkpoint(TRUNCATE)`, and a plain `VACUUM` inside the vacuum window that `finish_erasure` opens around that one statement | any write after the commit; `VACUUM` or `ATTACH ''` outside the window; `VACUUM INTO` |
| `report_writer` | `GuardedConnection` | `INSERT` into `report_*` tables of its own database | `SAVEPOINT`, recursive CTEs, every pragma except reading `application_id` and `user_version` |

Every connection opens with `cached_statements=0` and installs exactly one policy. The only policy that changes phase, `erasure`, moves forward only, and the connection re-installs it on each move. Two policies also have a short-lived window: the clerk family's schema reload window and the erasure policy's vacuum window.

**The order of opening** (`open_writer`):
1. Register the application functions.
2. Set the `sqlite3_db_config` switches (`DEFENSIVE` on, double-quoted string literals off, extension loading off) and the pragmas, and read each one back. Set the attached-database limit and read it back. Any mismatch refuses the connection.
3. Hash the schema and compare it with the expected hash. `trusted_schema` has been set OFF by step 2. SQLite's default is ON, so it is ON for the first few statements (`SELECT sqlite_version()` and the `foreign_keys` and `recursive_triggers` pragmas), none of which runs schema code.
4. Only then set `trusted_schema` ON, which lets the guard triggers call the application functions.
5. Install the authorizer, then read the critical pragmas again.

## Mechanism findings the policies encode

Each finding came from an empirical probe of SQLite and is a test here.

- **Recursive CTEs need `SQLITE_RECURSIVE`, and an explicit read transaction needs `SQLITE_TRANSACTION`.** A reader policy that lists only reads cannot run either.
- **Allowed DDL issues further actions.** `CREATE INDEX` issues a `REINDEX` of the new index. A `UNIQUE` or `PRIMARY KEY` constraint creates `sqlite_autoindex_<table>_N`. Every DDL statement writes `sqlite_master`. `ADD COLUMN` on a `STRICT` table reads `quick_check(<table>)`. The migrator allows exactly these, for listed names only.
- **`ALTER TABLE` can be confined to `ADD COLUMN` without parsing SQL.** Three independent rules refuse the other forms:
  - DROP COLUMN reports the column name in the database slot of the ALTER action;
  - DROP COLUMN and RENAME call internal functions (`sqlite_drop_column`, `sqlite_rename_*`) that are not in the built-in function list;
  - both rewrite `sqlite_temp_master` in `temp`, and only `main`'s `sqlite_master` may be written.

  The mutation controls show that loosening the first rule alone is caught by the policy table but not by the live matrix, and that loosening all three makes the live matrix fail.
- **`VACUUM` versus `VACUUM INTO`.** `VACUUM` attaches a temporary database named `''` and writes a schema named `vacuum_*`. `VACUUM INTO` attaches a named file. Allowing only `''` allows the first and denies the second. But a SQL-level `ATTACH '' AS vacuum_x` reaches the callback with the same arguments as VACUUM's own attach, and could then stage data in that schema and hold the connection's one attached slot. So the erasure policy allows `ATTACH ''` and the `vacuum_*` actions only inside a vacuum window, which `finish_erasure` opens around its `VACUUM` alone. A plain `VACUUM` fails outright at an attached-database limit of 0, so the erasure connection, and only that one, runs with a limit of 1.
- **`REPLACE` is authorized as a plain `INSERT`.** The authorizer never sees the rows it deletes. The append-only delete triggers refuse it, but only because `recursive_triggers` is ON. The control test shows `REPLACE` silently rewriting a row when it is off.
- **Python's statement cache bypasses a changed policy.** With the default cache, a statement prepared while an action was allowed runs again after the policy has changed to deny it. Either `cached_statements=0` or re-installing the authorizer (which expires every prepared statement) closes the gap. Both are tested.
- **Denials come in two forms.** "not authorized" when SQLite asks while preparing; "authorization denied" when `VACUUM` asks while running.
- **Read-only WAL opens.** With no other connection open, a `mode=ro` open of a WAL database creates the `-shm` index and an empty `-wal` file and leaves them behind, so the directory must stay writable. A read transaction sees one snapshot, even while a writer commits. A `wal_checkpoint(TRUNCATE)` gives up when a reader holds an older snapshot, and reports this through a busy flag in its result rather than an error, so `wal_checkpoint_truncate()` checks the flag and raises `CheckpointBusy`.

## Correctness and reliability mechanisms

The suite has 67 tests, plus subtests for every matrix case. `tests/run_tests.py` prints its completion marker only when all 67 ran, none was skipped and all passed.

1. **Policy tables** (`tests/test_policy_tables.py`). For every policy, the exact argument tuples SQLite passes to the callback, with the expected decision: 365 decisions across 8 policy states (the erasure policy before its commit, after it, and inside its vacuum window), including 23 denials common to every role. They also cover unknown action codes, the decision log bound, the schema reload and vacuum windows, and the forward-only erasure phase.
2. **Live matrix** (`tests/test_live_policies.py` with `sql/role_queries.sql`). Each role on a real connection to a real file: 39 statements must run, 83 must be denied by the authorizer, and 10 must be allowed by the authorizer and then refused by a trigger, constraint or SQLite itself. Several sections run under more than one role. Every test checks afterwards that no `ATTACH` or `VACUUM INTO` created a file.
3. **Read-only layers** (`tests/test_readonly_wal.py`). The reader is checked in four writer states. Each layer is then shown to refuse a write on its own:
   - the authorizer;
   - `query_only`;
   - the `mode=ro` handle;
   - `trusted_schema` OFF, which refuses an application function called from a trigger.
4. **Settings read-back** (`tests/test_settings_readback.py`). A setting that does not read back refuses the connection (WAL on an in-memory database, for example). The tests also show what each switch actually prevents, with no authorizer installed:
   - `DEFENSIVE` blocks writes to `sqlite_schema` even with `writable_schema` ON;
   - with double-quoted strings off, an unknown quoted identifier is an error, not a string literal;
   - with extension loading off, SQLite itself refuses `load_extension()`;
   - the attached-database limit refuses `ATTACH`.

   A schema that differs from the expected hash refuses the writer, and a writer refuses to trust the schema before the hash check. A file that already holds a table, a trigger and a view when the first migration opens it is refused, and its schema is unchanged; the test also records the current side effects of that refusal (see [Trust assumptions](#trust-assumptions)).
5. **Erasure hygiene.** After the erasure commits, the erased value can still be recovered from the database file. `finish_erasure` runs checkpoint, `VACUUM` and checkpoint, after which the value is in neither the database file nor the WAL. The test reads the bytes of the database file, its `-wal` and its `-shm` through the file system, with the committed-but-unfinished state as its control. That is all it checks; [Known limitations](#known-limitations) lists what it does not reach. A second test holds a reader's snapshot open: `finish_erasure` raises `CheckpointBusy` and leaves the WAL untruncated, and calling it again after the reader has finished completes the erasure.
6. **Migration name reader** (`tests/test_migration_parser.py`). Keywords in any case, `IF NOT EXISTS`, quoted, bracketed and backticked names, `--` and `/* */` comments, `;` and `--` inside string literals, several statements on one line, trigger bodies, the `ALTER` and `DROP TRIGGER` forms, unrecognised forms (which list nothing) and unterminated input. Schema-qualified names are refused. One migration that uses all of these forms is then applied under its own policy on a live connection, with a control in which one name is missing from the policy.
7. **Mutation controls** (`tests/test_mutation_controls.py`). Fourteen controls, each loosening one rule:
   - a policy rule: any loan column for the clerk, `SAVEPOINT` for the reader, the ALTER guards for the migrator, any `ATTACH` after the erasure commit, VACUUM's actions allowed outside the vacuum window, any pragma read for the report writer;
   - a connection setting: the statement cache left on, `query_only` dropped, `recursive_triggers` off;
   - an erasure step: the WAL checkpoints removed; the phase advanced on every call, which breaks the retry;
   - the migration-name reader: reverted to the source's parser, or to this sample's first, line-based splitter.

   Each control runs the named tests in a nested runner and asserts that the expected test, and where relevant the expected case, fails. It then runs the same tests unpatched and asserts that they pass.

**Defects found in the source:** two.
- `P12-D01`. The helper that listed the names a migration creates split the file on every `;` and recognised only `CREATE TABLE|INDEX|TRIGGER <name>` in upper case. A `CREATE UNIQUE INDEX` (which this schema uses) would have been refused. It is fixed, and its mutation control shows that the source parser makes migration 0001 fail under its own policy.
- `P12-D03`. After the commit, the erasure-style policy allowed any SQL-level `ATTACH ''` and the `vacuum_*` actions, not only VACUUM's own. It is fixed by the vacuum window described above.

**Defects introduced during adaptation and fixed before release:** two. `P12-D02`: `finish_erasure` could not be retried after `CheckpointBusy`. `P12-D04`: the first replacement for the migration-name parser mishandled comments, string literals, same-line statements, bracketed names and schema-qualified names. Each has a regression test and a mutation control.

## Build and test

No build step and nothing to install. From the sample directory:

```sh
py -3.14 -I -B tests/run_tests.py
py -3.12 -I -B tests/run_tests.py
```

The expected final line is `SQLGUARD-TESTS-OK ran=67 python=<version> sqlite=<version>`. Each test writes its databases under `build/runs/<run>/` (git-ignored) and leaves them there for inspection. Each run takes about 2.5 MB.

`node scripts/verify-all.mjs --only 12-py-sqlite-least-privilege --receipt ../verify-all-receipt.json` (the receipt must be outside the repository) from the repository root runs both declared steps in [`sample.json`](sample.json).

## Trust assumptions

- **The SQL files are code.** The migrator policy is built from the migration file itself, so it confines a migration connection to the names that file creates, alters and drops. It does not protect against a hostile migration file. The trigger bodies in these files later run with `trusted_schema` ON on every writer, and call the application functions.
- **The expected schema hash is a trusted record.** `open_writer` compares the schema with a hash it is given: `EMPTY_SCHEMA_SHA256` for the first migration, and afterwards the hash that `file_schema_sha256` computed right after the last migration (the tests do this). A hash read from the file being opened would check nothing.
- **What the hash covers.** The `type`, `name`, `tbl_name` and `sql` columns of every `sqlite_schema` row of `main`: tables, indexes, views and triggers, with their SQL. The contents of a `-wal` file present at opening are read as part of the database, so schema changes in it are included. The hash does not cover the `rootpage` column (which b-tree holds each table or index), row contents, the header fields (`user_version`, `application_id`, page size, text encoding), or whether existing rows satisfy the constraints: no `integrity_check` or `foreign_key_check` runs at opening. For the first migration, any file with an empty schema is accepted, whatever its header.
- **A file that already exists at initialisation.** If the path already holds a database with its own objects, the hash check refuses it. Before the check, the opener's only statements are `SELECT sqlite_version()`, pragmas and the read of `sqlite_schema`, so no trigger fires and no view is read; `trusted_schema` has been set OFF by the time `sqlite_schema` is read. This is established by reading `open_writer`. A test shows that such a file is refused and that its schema is unchanged; it cannot show that a planted trigger does not fire, because nothing the opener runs could fire one. SQLite does parse that schema while it prepares the first statement, so a malformed schema reaches SQLite's parser. The refusal has side effects, because the settings step comes first: the refused file is left in WAL mode, and a refused open of a path that did not exist leaves an empty database file there. Both are recorded by the same test as current behaviour, not desired behaviour; removing them would change the opening order and is an open owner decision.
- **The database file and its directory.** They are assumed to be writable only by the application's own account. The hash is checked at opening only. A process that can write the file or the directory can change the schema afterwards, plant a `-wal` file, or replace the file.
- **Readers do not check the hash.** A reader cannot write, and with `trusted_schema` OFF and the reader policy it cannot call the application functions. It reads whatever schema and data the file holds. The report writer's own database is set up by a plain connection, as an installer would, and is not hash-checked either.

## Known limitations

- Verified on Windows x64 only, with the two SQLite builds above. Authorizer action sequences are SQLite implementation details and can change between versions; the live matrix is the check to rerun after an upgrade.
- An authorizer constrains which statements run, not what values they write. Value rules belong to constraints and triggers, which is why the schema carries both.
- The migrator policy confines `ALTER TABLE` to listed tables, not to listed columns: a migration connection may add any column to a table its file alters. The matrix records this as an allowed case.
- In the erasure test, the TRUNCATE checkpoint is the step that removes the old value: it copies the rewritten page into the database file and empties the WAL. In a probe outside the suite, this fixture gave the same result with `secure_delete` OFF, so the test does not show that `secure_delete` is needed either. `secure_delete` and `VACUUM` are kept for content left in freed space and free pages, which this fixture does not produce; no test here demonstrates a case where either was necessary.
- The erasure's scope is the content of the database file and the WAL, read through the file system. Truncating the WAL or shrinking the file returns disk blocks to the file system without overwriting them. Copies made before the erasure (backups, file copies, file-system snapshots), SQLite's temporary files, SSD remapping and the memory of any process that read the value are out of reach. The erasure policy may `UPDATE` only `members.display_name` and `members.status`; its inserts follow the clerk's list, and it may not `DELETE`. The member row, its code and join date, its loans and the audit trail remain, so the result is a pseudonymised member, not a deleted one.
- An erasure that has committed but whose `finish_erasure` has not completed (because of `CheckpointBusy`, or a crash) can leave the old value in the files. Nothing in this sample records that state; the caller must track it and finish the erasure later.
- `finish_erasure` cannot complete while any reader holds an older snapshot. It raises `CheckpointBusy`; calling it again on the same connection once readers have finished completes the erasure (a retry repeats the whole checkpoint, `VACUUM`, checkpoint sequence). It does not wait or retry by itself.
- The vacuum window is a flag on the policy, not bound to one statement: any SQL run on the erasure connection while it is open receives VACUUM's allowances (still never a named file, `DETACH` or a write to `main`). Only `finish_erasure` opens it, around its single `VACUUM`.
- The migration name reader recognises the forms listed in `sqlguard/migrations.py`, not all of SQLite's grammar. It refuses schema-qualified names. Any other form lists nothing, so the migrator policy refuses that statement when the migration runs.
- The schema hash detects a changed schema at opening. This sample does not re-verify the schema inside each write transaction. The policy's reload window, which such a check uses, is tested on its own.
- A connection's own Python code can still remove its authorizer through the base class (the tests do this deliberately to test the remaining layers). The policies defend against untrusted SQL, not against untrusted Python in the same process.

## Provenance and authorship

- **Classification:**
  - 10 files are `sanitised-adaptation`: the three library modules, the three SQL files and four test files.
  - The remaining files are `new`.
  - None is `extracted-verbatim`.

  See [`provenance.json`](provenance.json).
- **Origin.** The adapted files come from a private ApotheCode Python and SQLite data engine (`python-data-engine`): its authorizer policies, its connection settings read-back, its policy tests and two empirical probes. The source's role taxonomy and table design are proprietary, so they were replaced with an invented schema and five invented roles. The policy mechanism, the opening order, the probe findings and the tests were kept. Policies specific to the source's data model were dropped, as was the code around the connection openers (locking, manifests, pinning). No data from the source project is included.
- **Defects found in the source:** two, recorded as `P12-D01` and `P12-D03` and fixed here with regression controls. Two defects introduced during adaptation (`P12-D02`, `P12-D04`) were also fixed before release.
- **AI assistance.** This code was developed with AI assistance, and it is not presented as hand-written.
  - **Source code.** It was developed with AI coding assistants at the owner's direction. The per-file proportion is not stated here.
  - **Adaptation work.** The adaptation and every modification recorded in the manifest were made with Claude Code at the owner's direction.
  - **Files classified `new`.** They were written for this repository by Claude Code at the owner's direction.
  - **Reviews.** The disclosure, licence and code reviews were carried out by Claude Code agents. Publication follows the owner's review and approval of the exact release.

## Third-party notices and legal limitations

- No third-party code or data is included, and no dependency is installed. The sample uses the Python standard library and the SQLite library that CPython ships with.
- The adapted files derive from a private ApotheCode project whose own licensing is separate and is not affected by this sample. This sample releases only the generic least-privilege connection design under the evaluation licence. It does not grant rights in, or describe, any other product.
- The licence is the ApotheCode Evaluation Licence v1.0 (see the repository `LICENSE`). It has not been professionally reviewed.
- Copyright may not subsist in AI-generated portions of the code.
