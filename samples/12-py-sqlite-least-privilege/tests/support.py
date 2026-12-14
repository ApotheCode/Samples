# @provenance new

"""Shared test support: run directories, the statement matrix loader, fixtures and helpers.

Every test writes its databases under ``build/runs/<run>/<nnnn>-<test>/`` inside the sample
(git-ignored) and leaves them there for inspection; nothing is deleted.
"""

import os
import re
import sqlite3
import sys
import itertools
import time
import unittest
from pathlib import Path

from sqlguard import authorizer as A
from sqlguard import connection as C
from sqlguard import migrations as M

SAMPLE_ROOT = Path(__file__).resolve().parent.parent
RUN_ROOT = SAMPLE_ROOT / "build" / "runs" / (
    time.strftime("%Y%m%dT%H%M%S") + f"-py{sys.version_info[0]}{sys.version_info[1]}-{os.getpid()}")
CLERK_TABLES = ("members", "items", "loans", "audit_log")
ERASURE_CANARY = "Erasure Canary Member"
_CASE = re.compile(r"^--\s*case:\s*(\w+)\s*\|\s*(allowed|denied|refused:.+?)\s*$")
_SECTION = re.compile(r"^--\s*section:\s*(\w+)\s*$")
_SEQUENCE = itertools.count(1)


def run_dir(test: unittest.TestCase) -> Path:
    """A fresh directory for one test run (created, never removed). The sequence number keeps the
    nested runs of the mutation controls apart from the outer run of the same test."""
    name = re.sub(r"[^A-Za-z0-9_-]+", "_", test.id().rsplit(".", 1)[-1])[:40]  # short: Windows MAX_PATH
    path = RUN_ROOT / f"{next(_SEQUENCE):04d}-{name}"
    path.mkdir(parents=True, exist_ok=False)
    return path


def load_matrix(run: Path) -> dict:
    """{section: [(case, sql, expect)]} from sql/role_queries.sql, with {run} filled in."""
    sections, current, case, buf = {}, None, None, ""
    for line in M.read_sql("role_queries.sql").splitlines(keepends=True):
        stripped = line.strip()
        if case is None:
            if m := _SECTION.match(stripped):
                current = sections.setdefault(m.group(1), [])
            elif m := _CASE.match(stripped):
                if current is None:
                    raise ValueError(f"case {m.group(1)} outside a section")
                case = (m.group(1), m.group(2))
            elif stripped and not stripped.startswith("--"):
                raise ValueError(f"statement outside a case: {stripped!r}")
            continue
        buf += line
        if sqlite3.complete_statement(buf):
            sql = buf.strip().rstrip(";").replace("{run}", run.as_posix())
            current.append((case[0], sql, case[1]))
            case, buf = None, ""
    if case is not None:
        raise ValueError(f"case {case[0]} has no complete statement")
    names = [(s, c) for s, rows in sections.items() for c, _, _ in rows]
    if len(names) != len(set(names)):
        raise ValueError("duplicate case names within a section")
    return sections


def without(rows, *names):
    """The rows less those named; every name must exist (so a typo cannot silently drop nothing)."""
    present = {r[0] for r in rows}
    missing = set(names) - present
    if missing:
        raise KeyError(f"no such cases: {sorted(missing)}")
    return [r for r in rows if r[0] not in names]


def outcome(con, sql):
    """('ok', rows) or ('error', message)."""
    try:
        return "ok", con.execute(sql).fetchall()
    except (sqlite3.Error, PermissionError) as e:
        return "error", str(e)


def denied_message(message: str) -> bool:
    """An authorizer denial: "not authorized" when SQLite asks while preparing the statement,
    "authorization denied" when it asks while running it (VACUUM authorizes its own steps)."""
    return "not authorized" in message or "authorization denied" in message


def matches(result, expect) -> bool:
    kind, value = result
    if expect == "allowed":
        return kind == "ok"
    if expect == "denied":
        return kind == "error" and denied_message(value)
    needle = expect.split(":", 1)[1]
    return kind == "error" and needle in value and not denied_message(value)


def run_cases(test: unittest.TestCase, con, rows, label):
    """Run every case in order on one connection, one subTest per case."""
    for name, sql, expect in rows:
        with test.subTest(role=label, case=name):
            result = outcome(con, sql)
            test.assertTrue(matches(result, expect), f"{label}.{name}: expected {expect}, got {result}")


def matrix_mismatches(con, rows):
    """The cases whose outcome differs from the expectation: [(case, expect, result)]."""
    return [(name, expect, r) for name, sql, expect in rows if not matches(r := outcome(con, sql), expect)]


# -- fixtures ---------------------------------------------------------------------------------
def create_library(directory: Path, name="library.sqlite"):
    """A new library at migration 0001, seeded through the clerk role. Returns (path, schema hash)."""
    path = directory / name
    schema = M.read_sql("schema.sql")
    con = C.open_writer(path, M.migrator_policy(schema, first=True), C.EMPTY_SCHEMA_SHA256, actor="migrator")
    try:
        M.apply_migration(con, schema, 1, first=True)
    finally:
        con.close()
    digest = M.file_schema_sha256(path)
    seed(path, digest)
    return path, digest


def seed(path: Path, digest: str):
    con = C.open_writer(path, A.ClerkPolicy(CLERK_TABLES), digest, actor="clerk-01")
    try:
        con.execute("BEGIN IMMEDIATE")
        con.executemany("INSERT INTO members (member_code, display_name, joined_on) VALUES (?, ?, ?)", [
            ("M0101", "Member One", "2026-01-05"), ("M0102", "Member Two", "2026-02-11"),
            ("M0103", ERASURE_CANARY, "2026-03-17")])
        con.executemany("INSERT INTO items (barcode, title, kind, added_on) VALUES (?, ?, ?, ?)", [
            ("100000000001", "Introduction to Tide Tables", "book", "2026-01-02"),
            ("100000000002", "Field Recordings of Rain", "disc", "2026-01-02"),
            ("100000000003", "Collected Puzzles, Volume 2", "book", "2026-01-03"),
            ("100000000004", "A Short Atlas of Bridges", "book", "2026-01-03")])
        con.executemany("INSERT INTO loans (item_id, member_id, lent_on, due_on) VALUES (?, ?, ?, ?)", [
            (1, 1, "2026-06-01", "2026-06-15"), (2, 2, "2026-05-01", "2026-05-15")])
        con.execute("COMMIT")
    finally:
        if con.in_transaction:
            con.execute("ROLLBACK")
        con.close()


def apply_0002(path: Path, digest: str) -> str:
    sql = M.read_sql("migrations/0002_reservations.sql")
    con = C.open_writer(path, M.migrator_policy(sql, first=False), digest, actor="migrator")
    try:
        M.apply_migration(con, sql, 2, first=False)
    finally:
        con.close()
    return M.file_schema_sha256(path)


def create_report_db(directory: Path, name="report.sqlite") -> Path:
    """The report writer's own database (set up by a plain connection, as an installer would)."""
    path = directory / name
    setup = sqlite3.connect(path, autocommit=True)
    try:
        setup.executescript("""
CREATE TABLE report_overdue (loan_id INTEGER PRIMARY KEY, days_over INTEGER NOT NULL) STRICT;
CREATE TABLE scratch_notes (note TEXT NOT NULL) STRICT;
CREATE TRIGGER report_overdue_no_update BEFORE UPDATE ON report_overdue
  BEGIN SELECT RAISE(ABORT, 'append-only: update'); END;
CREATE TRIGGER report_overdue_no_delete BEFORE DELETE ON report_overdue
  BEGIN SELECT RAISE(ABORT, 'append-only: delete'); END;
CREATE TRIGGER report_overdue_key BEFORE INSERT ON report_overdue BEGIN
  SELECT RAISE(ABORT, 'append-only: key exists')
   WHERE EXISTS (SELECT 1 FROM report_overdue WHERE loan_id = NEW.loan_id);
END;
PRAGMA user_version = 1;
""")
    finally:
        setup.close()
    return path


def stray_files(run: Path):
    """Files an ATTACH or VACUUM INTO would have created in the run directory."""
    return sorted(p.name for p in run.iterdir() if "attached" in p.name or "copy" in p.name)
