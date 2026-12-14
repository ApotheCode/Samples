# @provenance new

"""Negative controls: loosen one rule, and a specific test must fail.

Each control patches exactly one decision (a policy rule, a connection setting or a step of
the erasure path), runs the named tests in a nested runner, and asserts that the expected
test, and the expected case within it, fails. It then runs the same tests unpatched and
asserts that they pass, so the failure is caused by the mutation alone. A test suite that
cannot fail when its subject is broken proves nothing; these controls show that it can."""

import io
import re
import sqlite3 as S
import unittest
from unittest import mock

from sqlguard import authorizer as A
from sqlguard import connection as C
from sqlguard import migrations as M

LIVE = "tests.test_live_policies.TestRolesOnLiveConnections"
TABLES = "tests.test_policy_tables.TestPolicyTables"
WAL = "tests.test_readonly_wal"
EXPIRY = "tests.test_statement_expiry.TestStatementExpiry"
PARSER = "tests.test_migration_parser.TestMigrationParser"


def run_named(*names) -> unittest.TestResult:
    suite = unittest.defaultTestLoader.loadTestsFromNames(names)
    return unittest.TextTestRunner(stream=io.StringIO(), verbosity=0).run(suite)


def failed_ids(result: unittest.TestResult) -> list:
    return sorted(test.id() for test, _ in result.failures + result.errors)


def failure_texts(result: unittest.TestResult) -> list:
    """Each failing test's id followed by its traceback, for matching a specific reason."""
    return [f"{test.id()}\n{trace}" for test, trace in result.failures + result.errors]


def _source_ddl_names(sql):
    """The source helper's parser, kept as the control for P12-D01: it splits on every ';' and
    reads only "CREATE TABLE|INDEX|TRIGGER <name>", so CREATE UNIQUE INDEX is never listed."""
    names = set()
    for statement in sql.split(";"):
        words = statement.split()
        if len(words) >= 3 and words[0] == "CREATE" and words[1] in ("TABLE", "INDEX", "TRIGGER"):
            names.add(words[2])
    return names


_LINE_COMMENT = re.compile(r"--[^\n]*")


def _line_statements(sql):
    """The first portfolio splitter, kept as the control for the string-aware one: it removed
    '--' comments with a regex (also inside string literals), never removed '/* */' comments,
    and split only at line ends, so two statements on one line became one."""
    out, buf = [], ""
    for line in _LINE_COMMENT.sub("", sql).splitlines(keepends=True):
        buf += line
        if S.complete_statement(buf):
            if buf.strip():
                out.append(" ".join(buf.split()))
            buf = ""
    if buf.strip():
        raise ValueError("the migration file ends inside an unterminated statement")
    return out


class TestMutationControls(unittest.TestCase):
    def assertMutationCaught(self, patcher, tests, expected_fragments):
        """With ``patcher`` active, every fragment must occur in some failing test id; without it,
        the same tests must pass."""
        with patcher:
            mutated = run_named(*tests)
        failing = failure_texts(mutated)
        self.assertGreater(mutated.testsRun, 0)
        for fragment in expected_fragments:
            self.assertTrue(any(fragment in f for f in failing),
                            f"no failing test matches {fragment!r}: {failed_ids(mutated)}")
        control = run_named(*tests)
        self.assertEqual(failed_ids(control), [], "the unpatched tests must pass")
        self.assertEqual(control.testsRun, mutated.testsRun)

    def test_clerk_may_update_any_loan_column(self):
        original = A.ClerkPolicy.allows

        def loosened(self, action, arg1, arg2, db):
            if action == S.SQLITE_UPDATE and arg1 == "loans":
                return True
            return original(self, action, arg1, arg2, db)

        self.assertMutationCaught(mock.patch.object(A.ClerkPolicy, "allows", loosened),
                                  [f"{TABLES}.test_allow_and_deny_tables", f"{LIVE}.test_clerk"],
                                  ["policy='clerk'", "case='move_due_date'"])

    def test_reader_may_open_a_savepoint(self):
        original = A.ReaderPolicy.allows

        def loosened(self, action, arg1, arg2, db):
            return action == S.SQLITE_SAVEPOINT or original(self, action, arg1, arg2, db)

        self.assertMutationCaught(mock.patch.object(A.ReaderPolicy, "allows", loosened),
                                  [f"{TABLES}.test_allow_and_deny_tables", f"{LIVE}.test_reader"],
                                  ["policy='reader'", "role='reader', case='savepoint'"])

    def test_migrator_ignores_the_database_slot_of_alter_table(self):
        """On a live connection DROP COLUMN is denied three times: by the database-slot rule, by the
        FUNCTION rule (it calls sqlite_drop_column) and by the bookkeeping rule (it rewrites
        sqlite_temp_master, and only main's sqlite_master may be written). Loosening the first is
        caught by the policy table; the live matrix still passes, because the other two still deny."""
        original = A.MigratorPolicy.allows

        def loosened(self, action, arg1, arg2, db):
            if action == S.SQLITE_ALTER_TABLE:
                return arg2 in self.altered  # DROP COLUMN's column name in the db slot is no longer checked
            return original(self, action, arg1, arg2, db)

        self.assertMutationCaught(mock.patch.object(A.MigratorPolicy, "allows", loosened),
                                  [f"{TABLES}.test_allow_and_deny_tables"], ["policy='migrator 0002'"])
        with mock.patch.object(A.MigratorPolicy, "allows", loosened):
            self.assertEqual(failed_ids(run_named(f"{LIVE}.test_migrator")), [])

    def test_migrator_without_any_alter_guard(self):
        """All three guards loosened (the database slot ignored, SQLite's internal schema functions
        allowed, temp schema bookkeeping allowed): the live migrator matrix now fails, at DROP
        COLUMN and at both RENAME forms."""
        original = A.MigratorPolicy.allows

        def loosened(self, action, arg1, arg2, db):
            if action == S.SQLITE_ALTER_TABLE:
                return arg2 in self.altered
            if action == S.SQLITE_FUNCTION and arg2 is not None and arg2.startswith("sqlite_"):
                return True
            if action == S.SQLITE_UPDATE and arg1 == "sqlite_temp_master":
                return True
            return original(self, action, arg1, arg2, db)

        self.assertMutationCaught(mock.patch.object(A.MigratorPolicy, "allows", loosened),
                                  [f"{LIVE}.test_migrator"],
                                  ["case='alter_drop_column'", "case='alter_rename_column'", "case='alter_rename_table'"])

    def test_erasure_may_attach_any_file_after_the_commit(self):
        original = A.ErasurePolicy.allows

        def loosened(self, action, arg1, arg2, db):
            if self.phase == "post_commit" and action == S.SQLITE_ATTACH:
                return True  # VACUUM INTO's named file is now allowed
            return original(self, action, arg1, arg2, db)

        self.assertMutationCaught(mock.patch.object(A.ErasurePolicy, "allows", loosened),
                                  [f"{TABLES}.test_allow_and_deny_tables", f"{LIVE}.test_erasure"],
                                  ["policy='erasure (post_commit)'", "policy='erasure (vacuum window)'",
                                   "role='erasure (post_commit)', case='attach_scratch_schema'",
                                   "role='erasure (vacuum window)', case='vacuum_into_inside_window'"])

    def test_erasure_allows_vacuums_actions_outside_the_window(self):
        """The rule as first written: after the commit, ATTACH '' and the vacuum_* actions are
        allowed whether or not the vacuum window is open. A SQL-level ATTACH '' AS vacuum_x and an
        unwindowed VACUUM then run."""
        original = A.ErasurePolicy.allows

        def loosened(self, action, arg1, arg2, db):
            if self.phase == "post_commit" and (
                    (action == S.SQLITE_ATTACH and arg1 == "")
                    or (db is not None and db.startswith("vacuum_") and action in self.VACUUM_ACTIONS)):
                return True
            return original(self, action, arg1, arg2, db)

        self.assertMutationCaught(mock.patch.object(A.ErasurePolicy, "allows", loosened),
                                  [f"{TABLES}.test_allow_and_deny_tables", f"{TABLES}.test_the_vacuum_window",
                                   f"{LIVE}.test_erasure"],
                                  ["policy='erasure (post_commit)'", "test_the_vacuum_window",
                                   "role='erasure (post_commit)', case='vacuum_outside_window'",
                                   "role='erasure (post_commit)', case='attach_scratch_schema'"])

    def test_report_writer_may_read_any_pragma(self):
        original = A.ReportWriterPolicy.allows

        def loosened(self, action, arg1, arg2, db):
            if action == S.SQLITE_PRAGMA and arg2 is None:
                return True
            return original(self, action, arg1, arg2, db)

        self.assertMutationCaught(mock.patch.object(A.ReportWriterPolicy, "allows", loosened),
                                  [f"{LIVE}.test_report_writer"], ["case='pragma_read_foreign_keys'"])

    def test_statement_cache_left_on(self):
        self.assertMutationCaught(mock.patch.object(C, "CACHED_STATEMENTS", 128),
                                  [f"{EXPIRY}.test_a_policy_change_applies_to_the_next_statement",
                                   f"{EXPIRY}.test_every_opener_disables_the_statement_cache"],
                                  ["test_a_policy_change_applies_to_the_next_statement",
                                   "test_every_opener_disables_the_statement_cache"])

    def test_reader_without_query_only(self):
        pragmas = tuple(p for p in C.READER_PRAGMAS if p[0] != "query_only")
        self.assertMutationCaught(mock.patch.object(C, "READER_PRAGMAS", pragmas),
                                  [f"{WAL}.TestReadOnlyReaders.test_four_writer_states"],
                                  ["test_four_writer_states"])

    def test_writers_without_recursive_triggers(self):
        """A writer configured without recursive_triggers is refused by open_writer's own re-check
        after the authorizer is installed (the REPLACE consequence is shown by the live control
        test_without_recursive_triggers_replace_silently_rewrites_a_row)."""
        pragmas = tuple(("recursive_triggers", "OFF", 0) if p[0] == "recursive_triggers" else p
                        for p in C.WRITER_PRAGMAS)
        self.assertMutationCaught(mock.patch.object(C, "WRITER_PRAGMAS", pragmas),
                                  [f"{LIVE}.test_clerk"],
                                  ["PRAGMA recursive_triggers changed after the authorizer was installed"])

    def test_erasure_without_the_wal_checkpoints(self):
        def vacuum_only(con, policy):
            if policy.phase != "post_commit":
                C.advance(con, policy, "post_commit")
            with policy.vacuum_window():
                con.execute("VACUUM")

        self.assertMutationCaught(mock.patch.object(C, "finish_erasure", vacuum_only),
                                  [f"{WAL}.TestErasureWalHygiene"],
                                  ["test_finish_erasure_removes_the_erased_value_from_the_database_files",
                                   "test_checkpoint_refuses_while_a_reader_holds_a_snapshot"])

    def test_finish_erasure_that_always_advances(self):
        """finish_erasure as first written advanced the phase unconditionally, so a retry after
        CheckpointBusy raised PermissionError and never reached the VACUUM."""
        def always_advances(con, policy):
            C.advance(con, policy, "post_commit")
            C.wal_checkpoint_truncate(con)
            with policy.vacuum_window():
                con.execute("VACUUM")
            C.wal_checkpoint_truncate(con)

        self.assertMutationCaught(mock.patch.object(C, "finish_erasure", always_advances),
                                  [f"{WAL}.TestErasureWalHygiene.test_checkpoint_refuses_while_a_reader_holds_a_snapshot"],
                                  ["the erasure phase only moves forward"])

    def test_the_line_based_splitter(self):
        """Reverting the statement splitter to the first, line-based one: a '--' inside a string
        literal swallows the rest of the line, a statement after a '/* */' comment or on the same
        line as another is not listed."""
        self.assertMutationCaught(mock.patch.object(M, "statements", _line_statements), [PARSER],
                                  ["test_string_literals_are_text", "test_several_statements_on_one_line",
                                   "test_comments_are_removed_wherever_they_are",
                                   "test_a_migration_using_every_form_applies_under_its_own_policy"])

    def test_the_source_parser_regresses_p12_d01(self):
        """Reverting the migration-name parser to the source helper's makes migration 0001 fail
        under its own policy: CREATE UNIQUE INDEX loans_one_open_per_item is not listed."""
        self.assertNotIn("loans_one_open_per_item", _source_ddl_names(M.read_sql("schema.sql")))
        self.assertIn("loans_one_open_per_item", M.ddl_names(M.read_sql("schema.sql")))
        self.assertMutationCaught(mock.patch.object(M, "ddl_names", _source_ddl_names),
                                  [f"{LIVE}.test_migrator"], ["test_migrator"])


if __name__ == "__main__":
    unittest.main()
