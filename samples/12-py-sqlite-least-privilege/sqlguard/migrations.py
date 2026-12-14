# @provenance sanitised-adaptation
# @origin python-data-engine
# @changes M-12-13, M-12-14, M-12-27

"""Migration files and the policy that applies each one.

A migration is a plain SQL file. The names it may create, the triggers it may drop and
the tables it may ``ALTER TABLE ... ADD COLUMN`` are read from the file itself, and the
migrator policy allows exactly those: a statement the file does not contain cannot be
smuggled into the same connection, because its name is not listed.

The policy is built from the file before anything runs; the file is then applied in one
transaction together with its ``user_version`` (and, for the first migration only, the
``application_id``), so a migration either applies completely or not at all.

What the name reader recognises (each form is a test in ``tests/test_migration_parser.py``):

* statements split at a ``;`` outside string literals, quoted identifiers and comments,
  and only where ``sqlite3.complete_statement`` agrees (so a trigger body stays inside its
  ``CREATE TRIGGER``), including several statements on one line;
* ``--`` and ``/* */`` comments anywhere, removed before matching; ``--``, ``/*`` and ``;``
  inside a string literal or a quoted identifier are text;
* keywords in any case; ``CREATE [UNIQUE] TABLE|INDEX|TRIGGER [IF NOT EXISTS] <name>``,
  ``ALTER TABLE <name> ADD [COLUMN]`` and ``DROP TRIGGER [IF EXISTS] <name>``;
* names bare, or quoted with ``"..."``, ``[...]`` or backticks (doubled quotes unescaped).

A schema-qualified name (``main.t``) is refused with ``ValueError`` rather than read: the
policy compares bare names, and listing the schema name instead would be wrong. Any other
form (``CREATE TEMP TABLE``, ``CREATE VIEW``, ``ALTER TABLE ... RENAME``, and so on) lists
nothing, so the policy refuses it when the migration runs. Unterminated input (a statement
without its final ``;``, an open string or an open ``/*`` comment) is refused.
"""

import re
import sqlite3
from pathlib import Path

from . import authorizer as auth
from . import connection as conn

__all__ = ["APPLICATION_ID", "SQL_DIR", "read_sql", "statements", "ddl_names", "altered_tables",
           "dropped_triggers", "migrator_policy", "apply_migration", "file_schema_sha256"]

APPLICATION_ID = 0x4C454E44  # an arbitrary fixture constant ("LEND")
SQL_DIR = Path(__file__).resolve().parent.parent / "sql"
# An identifier: "double-quoted" ("" escapes), [bracketed], `backticked` (`` escapes) or bare.
_IDENT = r'(?:"(?:[^"]|"")*"|\[[^\]]*\]|`(?:[^`]|``)*`|[\w$]+)'
_QUALIFIED = r"(\s*\.)?"
_CREATE = re.compile(
    rf"CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?({_IDENT}){_QUALIFIED}", re.I)
_ALTER = re.compile(rf"ALTER\s+TABLE\s+({_IDENT}){_QUALIFIED}\s*(ADD\b)?", re.I)
_DROP_TRIGGER = re.compile(rf"DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?({_IDENT}){_QUALIFIED}", re.I)
_CLOSING = {"'": "'", '"': '"', "`": "`", "[": "]"}


def read_sql(relative: str) -> str:
    return (SQL_DIR / relative).read_text(encoding="utf-8")


def statements(sql: str) -> list:
    """The top-level statements of a SQL file, comments replaced by a space, trailing ``;`` kept.

    A ``;`` ends a statement only outside string literals, quoted identifiers and comments,
    and only where ``sqlite3.complete_statement`` says the text so far is complete (a trigger
    body's inner ``;`` does not end its ``CREATE TRIGGER``)."""
    out, buf, i, n = [], [], 0, len(sql)
    while i < n:
        c = sql[i]
        if sql.startswith("--", i):
            end = sql.find("\n", i)
            i = n if end < 0 else end
            buf.append(" ")
            continue
        if sql.startswith("/*", i):
            end = sql.find("*/", i + 2)
            if end < 0:
                raise ValueError("the migration file ends inside a /* comment")
            i = end + 2
            buf.append(" ")
            continue
        if c in _CLOSING:
            close, j = _CLOSING[c], i + 1
            while True:
                k = sql.find(close, j)
                if k < 0:
                    raise ValueError("the migration file ends inside quoted text")
                if close != "]" and sql.startswith(close * 2, k):
                    j = k + 2  # a doubled quote is an escaped quote
                    continue
                break
            buf.append(sql[i:k + 1])
            i = k + 1
            continue
        buf.append(c)
        i += 1
        if c == ";":
            text = "".join(buf)
            if sqlite3.complete_statement(text):
                if text.strip(" \t\r\n;"):
                    out.append(text.strip())
                buf = []
    if "".join(buf).strip():
        raise ValueError("the migration file ends inside an unterminated statement")
    return out


def _unquote(token: str) -> str:
    if token[0] == '"':
        return token[1:-1].replace('""', '"')
    if token[0] == "`":
        return token[1:-1].replace("``", "`")
    if token[0] == "[":
        return token[1:-1]
    return token


def _names(sql: str, pattern, group: int, keep=lambda m: True) -> set:
    names = set()
    for statement in statements(sql):
        m = pattern.match(statement)
        if not m:
            continue
        if m.group(group + 1):
            raise ValueError(f"schema-qualified names are not supported: {statement[:m.end() + 20]!r}")
        if keep(m):
            names.add(_unquote(m.group(group)))
    return names


def ddl_names(sql: str) -> set:
    """The tables, indexes and triggers a migration file creates."""
    return _names(sql, _CREATE, 2)


def altered_tables(sql: str) -> set:
    """The tables a migration file alters with ADD COLUMN (no other ALTER form is listed)."""
    return _names(sql, _ALTER, 1, keep=lambda m: m.group(3) is not None)


def dropped_triggers(sql: str) -> set:
    """The triggers a migration file drops."""
    return _names(sql, _DROP_TRIGGER, 1)


def migrator_policy(sql: str, first: bool) -> auth.MigratorPolicy:
    return auth.MigratorPolicy(ddl_names(sql), dropped_triggers(sql), altered_tables(sql), first=first)


def apply_migration(con: sqlite3.Connection, sql: str, user_version: int, first: bool) -> None:
    """Apply one migration file atomically, with its user_version (and application_id if first)."""
    script = ["BEGIN IMMEDIATE;", sql, f"PRAGMA user_version = {int(user_version)};"]
    if first:
        script.append(f"PRAGMA application_id = {APPLICATION_ID};")
    script.append("COMMIT;")
    try:
        con.executescript("\n".join(script))
    except BaseException:
        if con.in_transaction:
            con.execute("ROLLBACK")
        raise


def file_schema_sha256(path) -> str:
    """The schema hash of a closed database file, as an expected-hash manifest records it."""
    con = sqlite3.connect(Path(path))
    try:
        return conn.schema_sha256(con)
    finally:
        con.close()
