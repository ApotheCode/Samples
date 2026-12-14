# @provenance sanitised-adaptation
# @origin python-data-engine
# @changes M-12-01, M-12-02, M-12-03, M-12-04, M-12-05, M-12-06, M-12-26

"""Deny-by-default SQLite authorizer policies, one per connection role.

Every policy is a callable installed with ``sqlite3.Connection.set_authorizer``.
SQLite calls it once for every action a statement needs while the statement is
being prepared (and again for every action of every trigger the statement fires).
Only what a policy names returns ``SQLITE_OK``; everything else, including action
codes this module has never heard of, returns ``SQLITE_DENY``.

A connection installs exactly one policy, after its settings have been set and
read back (``sqlguard.connection.configure``), opens with ``cached_statements=0``
and never switches to a different policy. The one policy that changes state, the
erasure policy, only moves forward through its phases, and the connection
re-installs it on each move: re-installing an authorizer expires every prepared
statement, so nothing prepared under the earlier phase can run under the later one.

The roles (for the lending-library schema in ``sql/schema.sql``):

``reader``         read-only reporting: reads, read pragmas, built-in functions,
                   recursive CTEs and one explicit read transaction.
``clerk``          day-to-day writes: INSERT into the listed tables, UPDATE of the
                   listed columns only, SAVEPOINTs, the application functions.
``migrator``       the clerk's reads plus the DDL that one migration file names.
``erasure``        anonymises one member (UPDATE of two listed columns); after its
                   commit, reads, a TRUNCATE checkpoint and, inside the vacuum window
                   only, a plain VACUUM.
``report_writer``  the policy of ``GuardedConnection``: INSERT into ``report_*``
                   tables only, no SAVEPOINT, no recursive CTE, almost no pragmas.

Mechanism findings that the policies encode (each is a test in ``tests/``):

* Recursive CTEs need ``SQLITE_RECURSIVE``; a reader's explicit read transaction
  needs ``SQLITE_TRANSACTION``.
* Allowed DDL issues further actions of its own: ``CREATE INDEX`` issues a
  ``REINDEX`` of the new index, a table's UNIQUE or PRIMARY KEY constraint creates
  ``sqlite_autoindex_<table>_N``, every DDL statement writes ``sqlite_master``,
  and ``ALTER TABLE ... ADD COLUMN`` on a STRICT table reads ``quick_check(<table>)``.
* ``ALTER TABLE`` is confined to ADD COLUMN on listed tables without parsing SQL:
  DROP COLUMN reports the column name in the database slot of the ALTER action;
  DROP COLUMN and RENAME call internal functions (``sqlite_drop_column``,
  ``sqlite_rename_*``) that are not in the built-in list, so the FUNCTION rule
  denies them; and both rewrite ``sqlite_temp_master`` in ``temp``, while only
  ``main``'s ``sqlite_master`` may be written. Each is refused by more than one rule.
* ``VACUUM`` attaches a temporary database named ``''`` and writes a schema named
  ``vacuum_*``; ``VACUUM INTO`` attaches a named file, so allowing only ``''``
  allows the first and denies the second. A SQL-level ``ATTACH '' AS vacuum_x``
  presents the same arguments as VACUUM's own attach, so the erasure policy allows
  both only inside a window that the erasure path opens around its VACUUM alone.
* ``REPLACE`` is authorized as a plain INSERT: the authorizer never sees the rows
  it deletes. Guard triggers (with ``recursive_triggers`` on) must refuse it.
"""

import sqlite3 as S
from contextlib import contextmanager

__all__ = [
    "BUILTIN_FUNCTIONS", "READ_PRAGMAS", "READ_PRAGMAS_WITH_ARG", "Policy", "ReaderPolicy", "ClerkPolicy",
    "MigratorPolicy", "ErasurePolicy", "ReportWriterPolicy", "POLICY_NAMES", "action_name",
]

_ACTION_NAMES = {getattr(S, n): n[7:] for n in dir(S)
                 if n.startswith("SQLITE_") and n[7:] in {
                     "CREATE_INDEX", "CREATE_TABLE", "CREATE_TEMP_INDEX", "CREATE_TEMP_TABLE",
                     "CREATE_TEMP_TRIGGER", "CREATE_TEMP_VIEW", "CREATE_TRIGGER", "CREATE_VIEW", "DELETE",
                     "DROP_INDEX", "DROP_TABLE", "DROP_TEMP_INDEX", "DROP_TEMP_TABLE", "DROP_TEMP_TRIGGER",
                     "DROP_TEMP_VIEW", "DROP_TRIGGER", "DROP_VIEW", "INSERT", "PRAGMA", "READ", "SELECT",
                     "TRANSACTION", "UPDATE", "ATTACH", "DETACH", "ALTER_TABLE", "REINDEX", "ANALYZE",
                     "CREATE_VTABLE", "DROP_VTABLE", "FUNCTION", "SAVEPOINT", "RECURSIVE"}}


def action_name(action: int) -> str:
    return _ACTION_NAMES.get(action, str(action))


def _builtin_functions() -> frozenset:
    """SQLite's built-in SQL functions, less load_extension. Internal functions
    (sqlite_rename_*, sqlite_drop_column) are not listed, so ALTER TABLE RENAME
    and DROP COLUMN are denied through them."""
    con = S.connect(":memory:")
    try:
        names = {r[0] for r in con.execute("SELECT name FROM pragma_function_list WHERE builtin = 1")}
    finally:
        con.close()
    return frozenset(names - {"load_extension"})


BUILTIN_FUNCTIONS = _builtin_functions()
# Pragma reads, without an argument; and those that take an argument but only read.
READ_PRAGMAS = frozenset({
    "foreign_keys", "recursive_triggers", "trusted_schema", "query_only", "temp_store", "journal_mode",
    "synchronous", "secure_delete", "user_version", "application_id", "schema_version", "integrity_check",
    "quick_check", "foreign_key_check", "table_list", "data_version"})
READ_PRAGMAS_WITH_ARG = frozenset({
    "table_info", "table_xinfo", "index_list", "index_info", "index_xinfo", "foreign_key_list",
    "foreign_key_check", "integrity_check", "quick_check"})
_DDL_ACTIONS = (S.SQLITE_CREATE_TABLE, S.SQLITE_CREATE_INDEX, S.SQLITE_CREATE_TRIGGER, S.SQLITE_REINDEX)


def _read_pragma(name, arg) -> bool:
    return name in (READ_PRAGMAS if arg is None else READ_PRAGMAS_WITH_ARG)


def _main(db) -> bool:
    return db in (None, "main")


class Policy:
    """A deny-by-default authorizer callback; ``log`` keeps the latest decisions (for tests).

    ``attached_limit`` is the SQLITE_LIMIT_ATTACHED value the connection opener sets
    and reads back for this policy: 0 for every role except ``erasure``, whose plain
    VACUUM needs one attached database (VACUUM fails outright at 0)."""
    name = "none"
    app_functions = frozenset()
    attached_limit = 0

    def __init__(self):
        self.log = []

    def __call__(self, action, arg1, arg2, db, source):
        allowed = bool(self.allows(action, arg1, arg2, db))
        if len(self.log) > 4096:
            del self.log[:2048]
        self.log.append((action_name(action), arg1, arg2, db, source, allowed))
        return S.SQLITE_OK if allowed else S.SQLITE_DENY

    def function_ok(self, name) -> bool:
        return name in BUILTIN_FUNCTIONS or name in self.app_functions

    def allows(self, action, arg1, arg2, db) -> bool:
        return False


class ReaderPolicy(Policy):
    """``reader``: READ, SELECT, RECURSIVE, BEGIN/COMMIT/ROLLBACK, read pragmas, built-ins."""
    name = "reader"

    def allows(self, action, arg1, arg2, db):
        if action in (S.SQLITE_READ, S.SQLITE_SELECT, S.SQLITE_RECURSIVE):
            return True
        if action == S.SQLITE_TRANSACTION:
            return arg1 in ("BEGIN", "COMMIT", "ROLLBACK")
        if action == S.SQLITE_FUNCTION:
            return self.function_ok(arg2)
        if action == S.SQLITE_PRAGMA:
            return _read_pragma(arg1, arg2)
        return False


class ClerkPolicy(Policy):
    """``clerk``: READ, SELECT, TRANSACTION, SAVEPOINT, RECURSIVE, read pragmas, built-ins and the
    application functions; INSERT into ``tables`` and UPDATE of ``update_columns`` only.

    ``tables`` names the tables the clerk may insert into; INSERT into any other table is
    denied. Without it, any table of ``main`` whose name does not start with ``sqlite_``.
    No DELETE, no DDL, no pragma writes.

    Inside :meth:`reload_window` only, exactly ``PRAGMA writable_schema = RESET`` (which
    turns schema writing off and drops the connection's parsed schema; it never turns
    writing on) and its read-back ``PRAGMA writable_schema`` are allowed too. A writer
    opens the window under its write lock to make SQLite parse the schema again, so that
    the schema it runs is the one it has just verified. Outside the window, as for every
    other policy, both are denied."""
    name = "clerk"
    app_functions = frozenset({"lib_gate", "lib_actor"})
    UPDATE_COLUMNS = frozenset({("loans", "returned_on")})
    RELOAD_PRAGMAS = frozenset({("writable_schema", "RESET"), ("writable_schema", None)})

    def __init__(self, tables=None, update_columns=None):
        super().__init__()
        self.tables = None if tables is None else frozenset(tables)
        self.update_columns = self.UPDATE_COLUMNS if update_columns is None else frozenset(update_columns)
        self._reloading = False

    @contextmanager
    def reload_window(self):
        """Allow :data:`RELOAD_PRAGMAS` (no schema prefix) for the statements run in this block only."""
        if self._reloading:
            raise PermissionError("the schema reload window is already open")
        self._reloading = True
        try:
            yield
        finally:
            self._reloading = False

    def insert_ok(self, table, db) -> bool:
        if not _main(db) or table is None or table.startswith("sqlite_"):
            return False
        return self.tables is None or table in self.tables

    def allows(self, action, arg1, arg2, db):
        if action in (S.SQLITE_READ, S.SQLITE_SELECT, S.SQLITE_TRANSACTION, S.SQLITE_SAVEPOINT,
                      S.SQLITE_RECURSIVE):
            return True
        if action == S.SQLITE_FUNCTION:
            return self.function_ok(arg2)
        if action == S.SQLITE_PRAGMA:
            if self._reloading and db is None and (arg1, arg2) in self.RELOAD_PRAGMAS:
                return True
            return _read_pragma(arg1, arg2)
        if action == S.SQLITE_INSERT:
            return self.insert_ok(arg1, db)
        if action == S.SQLITE_UPDATE:
            return _main(db) and (arg1, arg2) in self.update_columns
        return False


class MigratorPolicy(ClerkPolicy):
    """``migrator``: the clerk's reads and inserts (no row UPDATE), plus the DDL of the one
    migration being applied.

    ``ddl_names`` are the tables, indexes and triggers the migration creates;
    ``droppable_triggers`` the triggers it may drop; ``altered_tables`` the tables it may
    ADD COLUMN to. ``first`` marks the first migration, the only one that may set
    ``application_id``; every migration may set ``user_version``."""
    name = "migrator"

    def __init__(self, ddl_names=(), droppable_triggers=(), altered_tables=(), first=False, tables=None):
        super().__init__(None if tables is None else set(tables) | set(ddl_names), update_columns=())
        self.ddl_names = frozenset(ddl_names)
        self.droppable = frozenset(droppable_triggers)
        self.altered = frozenset(altered_tables)
        self.first = first

    def allows(self, action, arg1, arg2, db):
        if action in _DDL_ACTIONS:
            listed = arg1 in self.ddl_names or (
                arg1 is not None and arg1.startswith("sqlite_autoindex_") and arg2 in self.ddl_names)
            return _main(db) and listed
        if action == S.SQLITE_ALTER_TABLE:
            # ADD COLUMN only: DROP COLUMN passes a column name in the database slot, and RENAME calls
            # internal functions (sqlite_rename_*) that the FUNCTION rule denies.
            return db is None and arg2 in self.altered
        if action == S.SQLITE_DROP_TRIGGER:
            return _main(db) and arg1 in self.droppable
        if action in (S.SQLITE_INSERT, S.SQLITE_UPDATE, S.SQLITE_DELETE) and arg1 == "sqlite_master":
            return _main(db)  # schema bookkeeping of allowed DDL; direct writes stay refused (DEFENSIVE)
        if action == S.SQLITE_PRAGMA and arg2 is not None and arg1 in ("user_version", "application_id"):
            return arg1 == "user_version" or self.first
        return super().allows(action, arg1, arg2, db)


class ErasurePolicy(ClerkPolicy):
    """``erasure``: the clerk's list, with UPDATE narrowed to the two anonymisation columns;
    after the commit, reads, the TRUNCATE checkpoint and, inside :meth:`vacuum_window`
    only, a plain VACUUM. The phase only moves forward (:meth:`advance`), and the
    connection re-installs the policy on each move.

    The callback cannot tell VACUUM's internal ``ATTACH ''`` (and its writes to the
    ``vacuum_*`` schema) from the same statements written in SQL: both arrive with the
    same arguments and no trigger name. So both are allowed only while the window is
    open, and the erasure path (``sqlguard.connection.finish_erasure``) opens it around
    its one ``VACUUM`` statement. Outside the window, an ``ATTACH ''`` is denied, so it
    can neither stage data in a scratch schema nor take the one attached slot that the
    next VACUUM needs."""
    name = "erasure"
    app_functions = frozenset({"lib_gate", "lib_actor", "lib_erasure_target"})
    attached_limit = 1
    ERASE_COLUMNS = frozenset({("members", "display_name"), ("members", "status")})
    VACUUM_ACTIONS = frozenset({S.SQLITE_INSERT, S.SQLITE_UPDATE, S.SQLITE_CREATE_TABLE,
                                S.SQLITE_CREATE_INDEX, S.SQLITE_REINDEX, S.SQLITE_READ})
    PHASES = ("transaction", "post_commit")

    def __init__(self, tables=None):
        super().__init__(tables, update_columns=self.ERASE_COLUMNS)
        self.phase = "transaction"
        self._vacuuming = False

    def advance(self, phase: str) -> None:
        if self.PHASES.index(phase) <= self.PHASES.index(self.phase):
            raise PermissionError("the erasure phase only moves forward")
        self.phase = phase

    @contextmanager
    def vacuum_window(self):
        """Allow VACUUM's ``ATTACH ''`` and its ``vacuum_*`` writes for this block only;
        after the commit only, not re-entrant, and always closed on exit."""
        if self.phase != "post_commit":
            raise PermissionError("the vacuum window opens only after the erasure commit")
        if self._vacuuming:
            raise PermissionError("the vacuum window is already open")
        self._vacuuming = True
        try:
            yield
        finally:
            self._vacuuming = False

    def allows(self, action, arg1, arg2, db):
        if self.phase == "transaction":
            return super().allows(action, arg1, arg2, db)
        if action == S.SQLITE_PRAGMA:
            return (arg1 == "wal_checkpoint" and arg2 == "TRUNCATE") or _read_pragma(arg1, arg2)
        if action == S.SQLITE_ATTACH:
            return self._vacuuming and arg1 == ""  # VACUUM's own temporary database; VACUUM INTO names a file
        if db is not None and db.startswith("vacuum_"):
            return self._vacuuming and action in self.VACUUM_ACTIONS
        if action in (S.SQLITE_READ, S.SQLITE_SELECT, S.SQLITE_TRANSACTION):
            return True
        if action == S.SQLITE_FUNCTION:
            return arg2 in BUILTIN_FUNCTIONS
        return False


class ReportWriterPolicy(Policy):
    """``report_writer``: READ/SELECT, INSERT into ``report_*`` tables, BEGIN/COMMIT/ROLLBACK,
    built-ins, and reads of ``application_id`` and ``user_version``; no SAVEPOINT, no
    recursive CTE, no other pragma, not even a read."""
    name = "report_writer"

    def allows(self, action, arg1, arg2, db):
        if action in (S.SQLITE_READ, S.SQLITE_SELECT):
            return True
        if action == S.SQLITE_INSERT:
            return _main(db) and arg1 is not None and arg1.startswith("report_")
        if action == S.SQLITE_TRANSACTION:
            return arg1 in ("BEGIN", "COMMIT", "ROLLBACK")
        if action == S.SQLITE_FUNCTION:
            return arg2 in BUILTIN_FUNCTIONS
        if action == S.SQLITE_PRAGMA:
            return arg2 is None and arg1 in ("application_id", "user_version")
        return False


POLICY_NAMES = ("reader", "clerk", "migrator", "erasure", "report_writer")
