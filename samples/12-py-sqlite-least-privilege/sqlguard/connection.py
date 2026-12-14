# @provenance sanitised-adaptation
# @origin python-data-engine
# @changes M-12-07, M-12-08, M-12-09, M-12-10, M-12-11, M-12-12, M-12-25, M-12-28

"""Connection openers: set every setting, read it back, and only then install the policy.

Every connection opens with ``cached_statements=0`` (each ``execute`` prepares its
statement again, so the policy in force decides it), sets the security-relevant
``sqlite3_db_config`` switches and pragmas and reads each one back (a value that does
not read back refuses the connection), sets the attached-database limit and reads it
back, and only then installs its one authorizer policy.

Writers (clerk, migrator, erasure) set ``trusted_schema`` OFF in the settings step
(SQLite's default is ON, so it is ON for the library check and the first two pragmas,
none of which runs schema code) and keep it OFF until the schema has been hashed and
matched against the expected hash, then set it ON (so that triggers may call the
application functions) and read it back, and only then install the authorizer.
Readers open the file through a ``mode=ro`` URI and set ``query_only``, so a write is
refused three times over: by the authorizer, by ``query_only`` and by the read-only
file handle.
"""

import hashlib
import json
import sqlite3
from pathlib import Path

from . import authorizer as auth

__all__ = [
    "CACHED_STATEMENTS", "SWITCHES", "WRITER_PRAGMAS", "READER_PRAGMAS", "REPORT_PRAGMAS", "MIN_SQLITE",
    "EMPTY_SCHEMA_SHA256", "OpeningRefused", "CheckpointBusy", "configure", "schema_sha256", "connect",
    "open_writer", "open_reader", "advance", "wal_checkpoint_truncate", "finish_erasure", "GuardedConnection",
]

CACHED_STATEMENTS = 0
MIN_SQLITE = (3, 45, 0)
SWITCHES = {sqlite3.SQLITE_DBCONFIG_DEFENSIVE: True, sqlite3.SQLITE_DBCONFIG_DQS_DDL: False,
            sqlite3.SQLITE_DBCONFIG_DQS_DML: False, sqlite3.SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION: False}
# (name, value set, value expected on read-back)
WRITER_PRAGMAS = (("foreign_keys", "ON", 1), ("recursive_triggers", "ON", 1), ("trusted_schema", "OFF", 0),
                  ("journal_mode", "WAL", "wal"), ("synchronous", "FULL", 2), ("secure_delete", "ON", 1))
READER_PRAGMAS = (("foreign_keys", "ON", 1), ("recursive_triggers", "ON", 1), ("trusted_schema", "OFF", 0),
                  ("query_only", "ON", 1))
REPORT_PRAGMAS = (("foreign_keys", "ON", 1), ("recursive_triggers", "ON", 1), ("trusted_schema", "OFF", 0),
                  ("temp_store", "MEMORY", 2))
_SCHEMA_SQL = "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name"


class OpeningRefused(PermissionError):
    """A setting did not read back, the schema is not the expected one, or the library is too old."""


class CheckpointBusy(RuntimeError):
    """``wal_checkpoint(TRUNCATE)`` could not complete because a reader holds an older snapshot."""


def _check_sqlite_library(con: sqlite3.Connection) -> None:
    version = con.execute("SELECT sqlite_version()").fetchone()[0]
    if tuple(int(p) for p in version.split(".")) < MIN_SQLITE:
        raise OpeningRefused(f"SQLite {version} is older than {'.'.join(map(str, MIN_SQLITE))}")


def configure(con: sqlite3.Connection, pragmas, attached_limit=0) -> None:
    """Set the switches and pragmas and read each back; refuse on any mismatch.

    ``attached_limit`` is set with ``setlimit`` and read back; ``None`` leaves the limit alone
    (``GuardedConnection`` sets its own before calling this)."""
    for op, value in SWITCHES.items():
        con.setconfig(op, value)
        if con.getconfig(op) is not value:
            raise OpeningRefused(f"setconfig {op} did not read back")
    for name, value, expected in pragmas:
        con.execute(f"PRAGMA {name}={value}").fetchall()
        got = con.execute(f"PRAGMA {name}").fetchone()[0]
        if got != expected:
            raise OpeningRefused(f"PRAGMA {name} did not read back as {expected!r} (got {got!r})")
    if attached_limit is not None:
        con.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, attached_limit)
        if con.getlimit(sqlite3.SQLITE_LIMIT_ATTACHED) != attached_limit:
            raise OpeningRefused(f"the attached-database limit did not read back as {attached_limit}")


def _sha256_rows(rows) -> str:
    return hashlib.sha256(json.dumps([list(r) for r in rows], ensure_ascii=False).encode("utf-8")).hexdigest()


def schema_sha256(con: sqlite3.Connection) -> str:
    """SHA-256 of the type, name, tbl_name and sql columns of every sqlite_schema row, in a
    fixed order. The rootpage column is not included."""
    return _sha256_rows(con.execute(_SCHEMA_SQL).fetchall())


EMPTY_SCHEMA_SHA256 = _sha256_rows([])


def connect(target, uri=False, timeout=5.0) -> sqlite3.Connection:
    """``timeout`` is SQLite's busy timeout in seconds (no role may write ``PRAGMA busy_timeout``)."""
    return sqlite3.connect(target, uri=uri, timeout=timeout, autocommit=True, cached_statements=CACHED_STATEMENTS)


def _pragma(con, name):
    return con.execute(f"PRAGMA {name}").fetchone()[0]


def open_writer(path, policy: auth.ClerkPolicy, expected_schema_sha256: str, *, actor: str = "system",
                functions=None, timeout=5.0) -> sqlite3.Connection:
    """A clerk, migrator or erasure connection: settings, schema-hash check, trust, authorizer.

    ``lib_gate()`` (always 1 on a governed writer) and ``lib_actor()`` are registered on
    every writer; the schema's guard triggers refuse a write from any connection that does
    not have them. ``functions`` adds more (the erasure target).

    ``expected_schema_sha256`` must come from a trusted record (``EMPTY_SCHEMA_SHA256`` for
    the first migration); a hash read from the file being opened checks nothing. The hash
    covers the ``type``, ``name``, ``tbl_name`` and ``sql`` columns of every ``sqlite_schema``
    row of ``main`` (tables, indexes, views, triggers and their SQL), not ``rootpage``, row
    contents, the header fields (``user_version``, ``application_id``, page size, encoding)
    or whether existing rows satisfy the constraints. No statement before the
    check fires a trigger or reads a view, so nothing in a refused file's schema runs. The
    settings step comes first, though: a file that the hash check refuses has already been
    switched to WAL, and a path that did not exist is left holding an empty database file."""
    if not isinstance(policy, auth.ClerkPolicy):
        raise OpeningRefused("a writer installs a clerk, migrator or erasure policy")
    con = connect(Path(path), timeout=timeout)
    try:
        _check_sqlite_library(con)
        con.create_function("lib_gate", 0, lambda: 1, deterministic=True)
        con.create_function("lib_actor", 0, lambda: actor, deterministic=True)
        for name, fn in (functions or {}).items():
            con.create_function(name, 0, fn)
        configure(con, WRITER_PRAGMAS, attached_limit=policy.attached_limit)
        if schema_sha256(con) != expected_schema_sha256:
            raise OpeningRefused("the schema hash differs from the expected hash")
        configure(con, (("trusted_schema", "ON", 1),), attached_limit=policy.attached_limit)
        con.set_authorizer(policy)
        for name, expected in (("foreign_keys", 1), ("recursive_triggers", 1), ("trusted_schema", 1)):
            if _pragma(con, name) != expected:
                raise OpeningRefused(f"PRAGMA {name} changed after the authorizer was installed")
        return con
    except BaseException:
        con.close()
        raise


def _ro_uri(path, immutable=False) -> str:
    return Path(path).resolve().as_uri() + "?mode=ro" + ("&immutable=1" if immutable else "")


def open_reader(path, policy=None) -> sqlite3.Connection:
    """A reader: ``mode=ro``, ``query_only`` read back, attached limit 0, the reader policy.

    The file must exist (``mode=ro`` never creates one). With the file in WAL mode, the
    directory must be writable: a read-only open creates the ``-shm`` index (and an empty
    ``-wal``) when no other connection has, and leaves them behind."""
    if not Path(path).is_file():
        raise OpeningRefused("a reader opens an existing database file only")
    con = connect(_ro_uri(path), uri=True)
    try:
        _check_sqlite_library(con)
        configure(con, READER_PRAGMAS)
        con.set_authorizer(policy if policy is not None else auth.ReaderPolicy())
        return con
    except BaseException:
        con.close()
        raise


def advance(con: sqlite3.Connection, policy: auth.ErasurePolicy, phase: str) -> None:
    """Move an erasure connection to its next phase and re-install the policy, which expires
    every statement prepared under the earlier phase."""
    if con.in_transaction:
        raise PermissionError("the erasure phase advances only after the commit")
    policy.advance(phase)
    con.set_authorizer(policy)


def wal_checkpoint_truncate(con: sqlite3.Connection) -> tuple:
    """``PRAGMA wal_checkpoint(TRUNCATE)``, checking the busy flag SQLite returns instead of
    raising: a reader holding an older snapshot makes it give up after the busy timeout."""
    busy, log_frames, checkpointed = con.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
    if busy:
        raise CheckpointBusy(f"wal_checkpoint(TRUNCATE) is busy ({log_frames} frames, {checkpointed} copied)")
    return busy, log_frames, checkpointed


def finish_erasure(con: sqlite3.Connection, policy: auth.ErasurePolicy) -> None:
    """After the erasure commit: advance to ``post_commit`` (once), then checkpoint, VACUUM
    and checkpoint again, so that the erased values can no longer be read from the content
    of the database file (the checkpoint copies the rewritten pages into it; ``secure_delete``
    and VACUUM clear freed space and free pages) or of the write-ahead log (the TRUNCATE
    checkpoints empty it). The VACUUM runs inside the policy's vacuum window, which is open
    for that one statement.

    That is the whole scope. Truncating or shrinking a file returns its disk blocks to the
    file system without overwriting them, and nothing here reaches copies made before the
    erasure (backups, file copies, file-system snapshots), temporary files, SSD remapping or
    process memory. The erasure policy may UPDATE only ``members.display_name`` and
    ``members.status`` (its inserts follow the clerk's list, and it may not DELETE); the
    member row, its code and join date, its loans and the audit trail remain.

    Raises :class:`CheckpointBusy` while any reader still holds an older snapshot. The call
    is retryable: a retry on the same connection finds the policy already in ``post_commit``,
    does not advance it again, and runs the whole checkpoint, VACUUM, checkpoint sequence
    from the start (a VACUUM repeated after a busy second checkpoint is harmless)."""
    if con.in_transaction:
        raise PermissionError("the erasure is finished only after the commit")
    if policy.phase != "post_commit":
        advance(con, policy, "post_commit")
    wal_checkpoint_truncate(con)
    with policy.vacuum_window():
        con.execute("VACUUM")
    wal_checkpoint_truncate(con)


class GuardedConnection(sqlite3.Connection):
    """The report writer's only connection type.

    ``__init__`` forces ``cached_statements=0`` and autocommit, fixes the attached-database
    limit at 0, sets and reads back its settings, and only then installs
    :class:`ReportWriterPolicy`. Changing the limit or the authorizer afterwards raises."""

    def __init__(self, database, **kwargs):
        kwargs.update(cached_statements=0, autocommit=True)
        super().__init__(database, **kwargs)
        try:
            super().setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
            if self.getlimit(sqlite3.SQLITE_LIMIT_ATTACHED) != 0:
                raise OpeningRefused("the attached-database limit did not read back as 0")
            configure(self, REPORT_PRAGMAS, attached_limit=None)
            super().set_authorizer(auth.ReportWriterPolicy())
        except BaseException:
            self.close()
            raise

    def setlimit(self, category, limit):
        if category == sqlite3.SQLITE_LIMIT_ATTACHED:
            raise PermissionError("GuardedConnection: the attached-database limit is fixed at 0")
        return super().setlimit(category, limit)

    def set_authorizer(self, authorizer_callback):
        raise PermissionError("GuardedConnection: the authorizer cannot be changed")
