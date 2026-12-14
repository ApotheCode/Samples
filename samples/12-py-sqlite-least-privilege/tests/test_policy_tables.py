# @provenance sanitised-adaptation
# @origin python-data-engine
# @changes M-12-18, M-12-19

"""Every policy's allow and deny table, with the callback called directly.

These tables state the policies independently of any SQL: each row is the exact
argument tuple SQLite passes to the authorizer, including the shapes the mechanism
findings depend on (DROP COLUMN's column name in the database slot, VACUUM's ''
attachment and vacuum_* schema, the sqlite_autoindex_* of a listed table)."""

import sqlite3 as S
import unittest

from sqlguard import authorizer as A

OK, DENY = True, False
CLERK_TABLES = ("members", "items", "loans", "audit_log")

# Denied by every policy, as callback arguments (action, arg1, arg2, db).
COMMON_DENIALS = [
    (S.SQLITE_ATTACH, "other.sqlite", None, None),
    (S.SQLITE_DETACH, "other", None, None),
    (S.SQLITE_ANALYZE, "items", None, "main"),
    (S.SQLITE_CREATE_VIEW, "v", None, "main"),
    (S.SQLITE_CREATE_TEMP_TABLE, "tt", None, "temp"),
    (S.SQLITE_CREATE_TEMP_TRIGGER, "tt", "items", "temp"),
    (S.SQLITE_CREATE_VTABLE, "vt", "fts5", "main"),
    (S.SQLITE_DROP_TABLE, "items", None, "main"),
    (S.SQLITE_DROP_INDEX, "loans_member", "loans", "main"),
    (S.SQLITE_DROP_VIEW, "v", None, "main"),
    (S.SQLITE_DELETE, "loans", None, "main"),
    (S.SQLITE_FUNCTION, None, "load_extension", None),
    (S.SQLITE_FUNCTION, None, "lib_evil", None),
    (S.SQLITE_PRAGMA, "foreign_keys", "OFF", None),
    (S.SQLITE_PRAGMA, "recursive_triggers", "OFF", None),
    (S.SQLITE_PRAGMA, "trusted_schema", "ON", None),
    (S.SQLITE_PRAGMA, "writable_schema", "ON", None),
    (S.SQLITE_PRAGMA, "writable_schema", "RESET", None),  # outside ClerkPolicy.reload_window
    (S.SQLITE_PRAGMA, "writable_schema", None, None),
    (S.SQLITE_PRAGMA, "journal_mode", "OFF", None),
    (S.SQLITE_PRAGMA, "query_only", "OFF", None),
    (S.SQLITE_PRAGMA, "schema_version", "99", None),
    (S.SQLITE_PRAGMA, "optimize", None, None),
]

READS = [(S.SQLITE_SELECT, None, None, None), (S.SQLITE_READ, "items", "title", "main"),
         (S.SQLITE_FUNCTION, None, "json_extract", None), (S.SQLITE_FUNCTION, None, "coalesce", None)]

CLERK_TABLE = READS + [
    (S.SQLITE_INSERT, "loans", None, "main", OK),
    (S.SQLITE_INSERT, "audit_log", None, "main", OK),
    (S.SQLITE_INSERT, "not_listed", None, "main", DENY),
    (S.SQLITE_INSERT, "sqlite_master", None, "main", DENY),
    (S.SQLITE_INSERT, "loans", None, "temp", DENY),
    (S.SQLITE_UPDATE, "loans", "returned_on", "main", OK),
    (S.SQLITE_UPDATE, "loans", "returned_on", "temp", DENY),
    (S.SQLITE_UPDATE, "loans", "due_on", "main", DENY),
    (S.SQLITE_UPDATE, "members", "display_name", "main", DENY),
    (S.SQLITE_UPDATE, "members", "status", "main", DENY),
    (S.SQLITE_TRANSACTION, "BEGIN", None, None, OK),
    (S.SQLITE_TRANSACTION, "COMMIT", None, None, OK),
    (S.SQLITE_SAVEPOINT, "BEGIN", "s", None, OK),
    (S.SQLITE_RECURSIVE, None, None, None, OK),
    (S.SQLITE_FUNCTION, None, "lib_gate", None, OK),
    (S.SQLITE_FUNCTION, None, "lib_actor", None, OK),
    (S.SQLITE_FUNCTION, None, "lib_erasure_target", None, DENY),
    (S.SQLITE_PRAGMA, "foreign_keys", None, None, OK),
    (S.SQLITE_PRAGMA, "schema_version", None, None, OK),
    (S.SQLITE_PRAGMA, "user_version", None, None, OK),
    (S.SQLITE_PRAGMA, "table_info", "loans", None, OK),
    (S.SQLITE_PRAGMA, "user_version", "2", None, DENY),
    (S.SQLITE_PRAGMA, "application_id", "1", None, DENY),
    (S.SQLITE_PRAGMA, "wal_checkpoint", "TRUNCATE", None, DENY),
    (S.SQLITE_PRAGMA, "wal_checkpoint", None, None, DENY),
    (S.SQLITE_CREATE_TABLE, "t_new", None, "main", DENY),
    (S.SQLITE_CREATE_INDEX, "i_new", "items", "main", DENY),
    (S.SQLITE_CREATE_TRIGGER, "g_new", "items", "main", DENY),
    (S.SQLITE_DROP_TRIGGER, "items_no_update", "items", "main", DENY),
    (S.SQLITE_ALTER_TABLE, "main", "items", None, DENY),
    (S.SQLITE_REINDEX, "loans_member", None, "main", DENY),
]


def _with(expected, rows):
    return [r if len(r) == 5 else r + (expected,) for r in rows]


def migrator_table(first):
    return [
        (S.SQLITE_CREATE_TABLE, "reservations", None, "main", OK),
        (S.SQLITE_CREATE_INDEX, "reservations_member", "reservations", "main", OK),
        (S.SQLITE_CREATE_INDEX, "sqlite_autoindex_reservations_1", "reservations", "main", OK),
        (S.SQLITE_CREATE_TRIGGER, "reservations_gate", "reservations", "main", OK),
        (S.SQLITE_REINDEX, "reservations_member", None, "main", OK),
        (S.SQLITE_INSERT, "sqlite_master", None, "main", OK),
        (S.SQLITE_UPDATE, "sqlite_master", "sql", "main", OK),
        (S.SQLITE_DELETE, "sqlite_master", None, "main", OK),
        (S.SQLITE_INSERT, "reservations", None, "main", OK),
        (S.SQLITE_ALTER_TABLE, "main", "items", None, OK),
        (S.SQLITE_DROP_TRIGGER, "items_restrict_periodicals", "items", "main", OK),
        (S.SQLITE_PRAGMA, "user_version", "2", None, OK),
        (S.SQLITE_PRAGMA, "application_id", "1", None, first),
        (S.SQLITE_PRAGMA, "quick_check", "items", "main", OK),       # issued by ADD COLUMN on a STRICT table
        (S.SQLITE_CREATE_TABLE, "t_unlisted", None, "main", DENY),
        (S.SQLITE_CREATE_INDEX, "i_unlisted", "loans", "main", DENY),
        (S.SQLITE_CREATE_INDEX, "sqlite_autoindex_loans_1", "loans", "main", DENY),
        (S.SQLITE_CREATE_TRIGGER, "g_unlisted", "loans", "main", DENY),
        (S.SQLITE_CREATE_TABLE, "reservations", None, "temp", DENY),
        (S.SQLITE_DROP_TRIGGER, "items_no_update", "items", "main", DENY),
        (S.SQLITE_ALTER_TABLE, "main", "loans", None, DENY),
        (S.SQLITE_ALTER_TABLE, "main", "items", "shelf_mark", DENY),    # DROP COLUMN's shape
        (S.SQLITE_FUNCTION, None, "sqlite_rename_table", None, DENY),   # RENAME's internal function
        (S.SQLITE_FUNCTION, None, "sqlite_rename_column", None, DENY),
        (S.SQLITE_FUNCTION, None, "sqlite_drop_column", None, DENY),
        (S.SQLITE_UPDATE, "loans", "returned_on", "main", DENY),        # no row updates in a migration
        (S.SQLITE_INSERT, "unlisted", None, "main", DENY),
    ]


ERASURE_TRANSACTION = [
    (S.SQLITE_UPDATE, "members", "display_name", "main", OK),
    (S.SQLITE_UPDATE, "members", "status", "main", OK),
    (S.SQLITE_UPDATE, "members", "member_code", "main", DENY),
    (S.SQLITE_UPDATE, "loans", "returned_on", "main", DENY),
    (S.SQLITE_DELETE, "members", None, "main", DENY),
    (S.SQLITE_INSERT, "audit_log", None, "main", OK),
    (S.SQLITE_FUNCTION, None, "lib_erasure_target", None, OK),
    (S.SQLITE_FUNCTION, None, "lib_gate", None, OK),
    (S.SQLITE_PRAGMA, "wal_checkpoint", "TRUNCATE", None, DENY),
    (S.SQLITE_ATTACH, "", None, None, DENY),
]
# After the commit, outside the vacuum window: VACUUM's attach and vacuum_* writes are denied,
# because a SQL-level ATTACH '' AS vacuum_x presents exactly the same arguments.
ERASURE_POST_COMMIT = [
    (S.SQLITE_PRAGMA, "wal_checkpoint", "TRUNCATE", None, OK),
    (S.SQLITE_PRAGMA, "wal_checkpoint", "FULL", None, DENY),
    (S.SQLITE_ATTACH, "", None, None, DENY),                  # ATTACH '' AS vacuum_x, or VACUUM unwindowed
    (S.SQLITE_ATTACH, "copy.sqlite", None, None, DENY),       # VACUUM INTO names a file
    (S.SQLITE_INSERT, "items", None, "vacuum_db", DENY),
    (S.SQLITE_CREATE_TABLE, "t", None, "vacuum_x", DENY),
    (S.SQLITE_UPDATE, "t", "a", "vacuum_x", DENY),
    (S.SQLITE_READ, "sqlite_master", "sql", "vacuum_x", DENY),
    (S.SQLITE_DELETE, "items", None, "vacuum_db", DENY),
    (S.SQLITE_SELECT, None, None, None, OK),
    (S.SQLITE_READ, "members", "display_name", "main", OK),
    (S.SQLITE_INSERT, "items", None, "main", DENY),
    (S.SQLITE_UPDATE, "members", "display_name", "main", DENY),
    (S.SQLITE_DELETE, "items", None, "main", DENY),
    (S.SQLITE_FUNCTION, None, "lib_gate", None, DENY),
    (S.SQLITE_DETACH, "vacuum_db", None, None, DENY),
]
# Inside ErasurePolicy.vacuum_window(): exactly VACUUM's own action set is added.
ERASURE_VACUUM_WINDOW = [
    (S.SQLITE_PRAGMA, "wal_checkpoint", "TRUNCATE", None, OK),
    (S.SQLITE_ATTACH, "", None, None, OK),                    # VACUUM's own temporary database
    (S.SQLITE_ATTACH, "copy.sqlite", None, None, DENY),       # VACUUM INTO names a file, even here
    (S.SQLITE_INSERT, "items", None, "vacuum_db", OK),
    (S.SQLITE_CREATE_TABLE, "items", None, "vacuum_db", OK),
    (S.SQLITE_CREATE_INDEX, "loans_member", "loans", "vacuum_db", OK),
    (S.SQLITE_REINDEX, "loans_member", None, "vacuum_db", OK),
    (S.SQLITE_UPDATE, "sqlite_master", "sql", "vacuum_db", OK),
    (S.SQLITE_READ, "sqlite_master", "sql", "vacuum_db", OK),
    (S.SQLITE_DELETE, "items", None, "vacuum_db", DENY),
    (S.SQLITE_DROP_TABLE, "items", None, "vacuum_db", DENY),
    (S.SQLITE_INSERT, "items", None, "main", DENY),
    (S.SQLITE_UPDATE, "members", "display_name", "main", DENY),
    (S.SQLITE_FUNCTION, None, "lib_gate", None, DENY),
    (S.SQLITE_DETACH, "vacuum_db", None, None, DENY),
]

READER_TABLE = READS + [
    (S.SQLITE_RECURSIVE, None, None, None, OK),
    (S.SQLITE_TRANSACTION, "BEGIN", None, None, OK),
    (S.SQLITE_TRANSACTION, "COMMIT", None, None, OK),
    (S.SQLITE_TRANSACTION, "ROLLBACK", None, None, OK),
    (S.SQLITE_PRAGMA, "integrity_check", None, None, OK),
    (S.SQLITE_PRAGMA, "foreign_key_check", None, None, OK),
    (S.SQLITE_PRAGMA, "table_info", "loans", None, OK),
    (S.SQLITE_PRAGMA, "index_list", "loans", None, OK),
    (S.SQLITE_PRAGMA, "table_list", None, None, OK),
    (S.SQLITE_PRAGMA, "user_version", None, None, OK),
    (S.SQLITE_INSERT, "loans", None, "main", DENY),
    (S.SQLITE_UPDATE, "loans", "returned_on", "main", DENY),
    (S.SQLITE_SAVEPOINT, "BEGIN", "s", None, DENY),
    (S.SQLITE_FUNCTION, None, "lib_gate", None, DENY),
    (S.SQLITE_PRAGMA, "user_version", "2", None, DENY),
    (S.SQLITE_PRAGMA, "wal_checkpoint", None, None, DENY),
    (S.SQLITE_CREATE_TABLE, "t", None, "main", DENY),
    (S.SQLITE_CREATE_INDEX, "i", "loans", "main", DENY),
    (S.SQLITE_CREATE_TRIGGER, "g", "loans", "main", DENY),
    (S.SQLITE_DROP_TRIGGER, "g", "loans", "main", DENY),
    (S.SQLITE_ALTER_TABLE, "main", "loans", None, DENY),
]

REPORT_WRITER_TABLE = READS + [
    (S.SQLITE_INSERT, "report_overdue", None, "main", OK),
    (S.SQLITE_INSERT, "loans", None, "main", DENY),
    (S.SQLITE_INSERT, "report_overdue", None, "temp", DENY),
    (S.SQLITE_UPDATE, "report_overdue", "days_over", "main", DENY),
    (S.SQLITE_TRANSACTION, "BEGIN", None, None, OK),
    (S.SQLITE_TRANSACTION, "COMMIT", None, None, OK),
    (S.SQLITE_TRANSACTION, "ROLLBACK", None, None, OK),
    (S.SQLITE_SAVEPOINT, "BEGIN", "s", None, DENY),
    (S.SQLITE_RECURSIVE, None, None, None, DENY),
    (S.SQLITE_PRAGMA, "application_id", None, None, OK),
    (S.SQLITE_PRAGMA, "user_version", None, None, OK),
    (S.SQLITE_PRAGMA, "foreign_keys", None, None, DENY),
    (S.SQLITE_PRAGMA, "table_info", "report_overdue", None, DENY),
    (S.SQLITE_PRAGMA, "temp_store", "FILE", None, DENY),
    (S.SQLITE_PRAGMA, "user_version", "2", None, DENY),
    (S.SQLITE_FUNCTION, None, "lib_gate", None, DENY),
    (S.SQLITE_CREATE_TABLE, "report_new", None, "main", DENY),
    (S.SQLITE_CREATE_INDEX, "i", "report_overdue", "main", DENY),
    (S.SQLITE_CREATE_TRIGGER, "g", "report_overdue", "main", DENY),
    (S.SQLITE_DROP_TRIGGER, "report_overdue_no_update", "report_overdue", "main", DENY),
    (S.SQLITE_ALTER_TABLE, "main", "report_overdue", None, DENY),
    (S.SQLITE_REINDEX, "i", None, "main", DENY),
]


def policies():
    """Every policy with its allow/deny table: {label: (policy, rows)}."""
    migrator_args = dict(ddl_names=["reservations", "reservations_member", "reservations_gate"],
                         droppable_triggers=["items_restrict_periodicals"], altered_tables=["items"],
                         tables=CLERK_TABLES)
    erasure_post = A.ErasurePolicy(CLERK_TABLES)
    erasure_post.advance("post_commit")
    erasure_window = A.ErasurePolicy(CLERK_TABLES)
    erasure_window.advance("post_commit")
    erasure_window._vacuuming = True  # the state vacuum_window() sets, held open for the table
    return {
        "reader": (A.ReaderPolicy(), _with(OK, READER_TABLE)),
        "clerk": (A.ClerkPolicy(CLERK_TABLES), _with(OK, CLERK_TABLE)),
        "migrator 0001": (A.MigratorPolicy(first=True, **migrator_args), migrator_table(True)),
        "migrator 0002": (A.MigratorPolicy(first=False, **migrator_args), migrator_table(False)),
        "erasure (transaction)": (A.ErasurePolicy(CLERK_TABLES), ERASURE_TRANSACTION),
        "erasure (post_commit)": (erasure_post, ERASURE_POST_COMMIT),
        "erasure (vacuum window)": (erasure_window, ERASURE_VACUUM_WINDOW),
        "report_writer": (A.ReportWriterPolicy(), _with(OK, REPORT_WRITER_TABLE)),
    }


def table_mismatches(policy, rows):
    """The rows (plus the common denials) where the policy's decision differs from the table."""
    out = []
    for action, arg1, arg2, db, expected in rows + [r + (DENY,) for r in COMMON_DENIALS]:
        got = policy(action, arg1, arg2, db, None)
        if got != (S.SQLITE_OK if expected else S.SQLITE_DENY):
            out.append((A.action_name(action), arg1, arg2, db, expected))
    return out


class TestPolicyTables(unittest.TestCase):
    def test_every_policy_is_covered(self):
        covered = {label.split(" ")[0] for label in policies()}
        self.assertEqual(covered, set(A.POLICY_NAMES))

    def test_allow_and_deny_tables(self):
        for label, (policy, rows) in policies().items():
            with self.subTest(policy=label):
                self.assertEqual(table_mismatches(policy, rows), [])

    def test_unknown_actions_are_denied(self):
        for label, (policy, _) in policies().items():
            with self.subTest(policy=label):
                self.assertEqual(policy(9999, None, None, None, None), S.SQLITE_DENY)
                self.assertEqual(policy(-1, "x", "y", "main", "trigger"), S.SQLITE_DENY)

    def test_decisions_are_logged_and_the_log_is_bounded(self):
        policy = A.ReaderPolicy()
        policy(S.SQLITE_READ, "items", "title", "main", None)
        policy(S.SQLITE_INSERT, "items", None, "main", "some_trigger")
        self.assertEqual(policy.log[-2:], [("READ", "items", "title", "main", None, True),
                                           ("INSERT", "items", None, "main", "some_trigger", False)])
        for _ in range(5000):
            policy(S.SQLITE_SELECT, None, None, None, None)
        self.assertLessEqual(len(policy.log), 4097)

    def test_the_builtin_list_excludes_load_extension_and_internal_functions(self):
        self.assertIn("printf", A.BUILTIN_FUNCTIONS)
        self.assertIn("json_extract", A.BUILTIN_FUNCTIONS)
        for name in ("load_extension", "sqlite_rename_table", "sqlite_rename_column", "sqlite_drop_column"):
            self.assertNotIn(name, A.BUILTIN_FUNCTIONS)

    def test_erasure_phase_only_moves_forward(self):
        policy = A.ErasurePolicy()
        policy.advance("post_commit")
        with self.assertRaises(PermissionError):
            policy.advance("transaction")
        with self.assertRaises(PermissionError):
            policy.advance("post_commit")
        with self.assertRaises(ValueError):
            policy.advance("no_such_phase")

    def test_the_schema_reload_window(self):
        """Inside the window, the clerk family allows exactly ``writable_schema = RESET`` (no schema
        prefix) and its read-back; nothing else changes, the window is not re-entrant, and it always
        closes, also on an exception."""
        allowed = [(S.SQLITE_PRAGMA, "writable_schema", "RESET", None),
                   (S.SQLITE_PRAGMA, "writable_schema", None, None)]
        still_denied = [(S.SQLITE_PRAGMA, "writable_schema", "ON", None),
                        (S.SQLITE_PRAGMA, "writable_schema", "OFF", None),
                        (S.SQLITE_PRAGMA, "writable_schema", "1", None),
                        (S.SQLITE_PRAGMA, "writable_schema", "reset", None),
                        (S.SQLITE_PRAGMA, "writable_schema", "RESET", "main"),
                        (S.SQLITE_PRAGMA, "schema_version", "99", None),
                        (S.SQLITE_PRAGMA, "foreign_keys", "OFF", None),
                        (S.SQLITE_PRAGMA, "trusted_schema", "OFF", None)]
        family = {label: policy for label, (policy, _) in policies().items()
                  if isinstance(policy, A.ClerkPolicy) and label not in ("erasure (post_commit)",
                                                                        "erasure (vacuum window)")}
        self.assertEqual(sorted(family), ["clerk", "erasure (transaction)", "migrator 0001", "migrator 0002"])
        for label, policy in family.items():
            with self.subTest(policy=label):
                with policy.reload_window():
                    for call in allowed:
                        self.assertEqual(policy(*call, None), S.SQLITE_OK)
                    for call in still_denied:
                        self.assertEqual(policy(*call, None), S.SQLITE_DENY)
                    with self.assertRaises(PermissionError):
                        with policy.reload_window():
                            pass
                for call in allowed:
                    self.assertEqual(policy(*call, None), S.SQLITE_DENY)
                with self.assertRaises(RuntimeError):
                    with policy.reload_window():
                        raise RuntimeError("closed on an exception too")
                self.assertEqual(policy(*allowed[0], None), S.SQLITE_DENY)
        post = A.ErasurePolicy()
        post.advance("post_commit")
        with post.reload_window():
            self.assertEqual(post(*allowed[0], None), S.SQLITE_DENY)  # no reload after the erasure commit
        for label, (policy, _) in policies().items():
            if not isinstance(policy, A.ClerkPolicy):
                with self.subTest(policy=label):
                    self.assertFalse(hasattr(policy, "reload_window"))
                    self.assertEqual(policy(*allowed[0], None), S.SQLITE_DENY)

    def test_the_vacuum_window(self):
        """VACUUM's attach and vacuum_* writes are allowed only inside the window; the window opens
        only after the commit, is not re-entrant, and always closes, also on an exception."""
        vacuum_calls = [(S.SQLITE_ATTACH, "", None, None), (S.SQLITE_CREATE_TABLE, "t", None, "vacuum_x"),
                        (S.SQLITE_INSERT, "t", None, "vacuum_x")]
        policy = A.ErasurePolicy(CLERK_TABLES)
        with self.assertRaises(PermissionError):
            with policy.vacuum_window():
                pass  # not before the commit
        self.assertEqual([policy(*c, None) for c in vacuum_calls], [S.SQLITE_DENY] * 3)
        policy.advance("post_commit")
        self.assertEqual([policy(*c, None) for c in vacuum_calls], [S.SQLITE_DENY] * 3)
        with policy.vacuum_window():
            self.assertEqual([policy(*c, None) for c in vacuum_calls], [S.SQLITE_OK] * 3)
            with self.assertRaises(PermissionError):
                with policy.vacuum_window():
                    pass
        self.assertEqual([policy(*c, None) for c in vacuum_calls], [S.SQLITE_DENY] * 3)
        with self.assertRaises(RuntimeError):
            with policy.vacuum_window():
                raise RuntimeError("closed on an exception too")
        self.assertEqual([policy(*c, None) for c in vacuum_calls], [S.SQLITE_DENY] * 3)

    def test_only_erasure_raises_the_attached_limit(self):
        limits = {label: policy.attached_limit for label, (policy, _) in policies().items()}
        self.assertEqual({k for k, v in limits.items() if v != 0},
                         {"erasure (transaction)", "erasure (post_commit)", "erasure (vacuum window)"})
        self.assertEqual(A.ErasurePolicy.attached_limit, 1)


if __name__ == "__main__":
    unittest.main()
