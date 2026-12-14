# @provenance sanitised-adaptation
# @origin python-data-engine
# @changes M-12-20, M-12-21

"""Each policy installed on a real connection, driven by the statement matrix in
sql/role_queries.sql: what each role may run, what the authorizer refuses at prepare
time, and what it allows but a trigger or constraint refuses."""

import sqlite3 as S
import unittest

from sqlguard import authorizer as A
from sqlguard import connection as C
from sqlguard import migrations as M
from tests import support as T


class TestRolesOnLiveConnections(unittest.TestCase):
    def setUp(self):
        self.run_dir = T.run_dir(self)
        self.matrix = T.load_matrix(self.run_dir)
        self.path, self.digest = T.create_library(self.run_dir)

    def tearDown(self):
        self.assertEqual(T.stray_files(self.run_dir), [], "an ATTACH or VACUUM INTO created a file")

    def clerk(self, policy=None, actor="clerk-02"):
        return C.open_writer(self.path, policy or A.ClerkPolicy(T.CLERK_TABLES), self.digest, actor=actor,
                             functions={"lib_unlisted": lambda: 1})

    def test_matrix_file_is_well_formed(self):
        self.assertEqual(sorted(self.matrix), sorted([
            "reads", "common_denied", "reader_writes", "clerk", "migrator_0001", "migrator_0002",
            "erasure_transaction", "erasure_post_commit", "erasure_vacuum_window", "report_writer"]))
        total = sum(len(rows) for rows in self.matrix.values())
        self.assertGreaterEqual(total, 120)
        for section, rows in self.matrix.items():
            for name, sql, expect in rows:
                with self.subTest(section=section, case=name):
                    self.assertTrue(S.complete_statement(sql + ";"))
                    self.assertNotIn("{run}", sql)

    def test_reader(self):
        con = C.open_reader(self.path)
        try:
            con.create_function("lib_gate", 0, lambda: 1)  # registered, so the FUNCTION rule is what refuses it
            T.run_cases(self, con, [("begin", "BEGIN", "allowed")], "reader")
            T.run_cases(self, con, self.matrix["reads"], "reader")
            T.run_cases(self, con, [("commit", "COMMIT", "allowed")], "reader")
            # Outside the read transaction, so that VACUUM reaches the authorizer.
            T.run_cases(self, con, self.matrix["common_denied"] + self.matrix["reader_writes"], "reader")
        finally:
            con.close()

    def test_clerk(self):
        con = self.clerk()
        try:
            T.run_cases(self, con, self.matrix["reads"], "clerk")
            T.run_cases(self, con, self.matrix["clerk"], "clerk")
            T.run_cases(self, con, self.matrix["common_denied"], "clerk")
            audit = con.execute("SELECT actor, action, subject_id FROM audit_log ORDER BY audit_id").fetchall()
            self.assertEqual(audit, [("clerk-01", "loan_opened", 1), ("clerk-01", "loan_opened", 2),
                                     ("clerk-02", "loan_closed", 1), ("clerk-02", "loan_opened", 3)])
            self.assertEqual(con.execute("SELECT title FROM items WHERE item_id = 1").fetchone(),
                             ("Introduction to Tide Tables",))
        finally:
            con.close()

    def test_replace_is_authorized_as_an_insert_and_refused_by_the_guard_trigger(self):
        policy = A.ClerkPolicy(T.CLERK_TABLES)
        con = self.clerk(policy)
        try:
            policy.log.clear()
            result = T.outcome(con, "REPLACE INTO items (item_id, barcode, title, kind, added_on) "
                                    "VALUES (1, '900000000003', 'Rewritten Title', 'book', '2026-06-02')")
            self.assertTrue(T.matches(result, "refused:append-only: delete"), result)
            seen = sorted({entry[0] for entry in policy.log if entry[1] == "items" and entry[4] is None})
            self.assertEqual(seen, ["INSERT"], "the authorizer saw only an INSERT on items")
        finally:
            con.close()

    def test_without_recursive_triggers_replace_silently_rewrites_a_row(self):
        """The control for the test above: the hidden delete of REPLACE fires delete triggers only
        with recursive_triggers ON, which is why every writer sets it and reads it back."""
        raw = S.connect(self.path, autocommit=True)
        try:
            raw.execute("PRAGMA trusted_schema = ON")
            raw.create_function("lib_gate", 0, lambda: 1)
            raw.execute("PRAGMA recursive_triggers = OFF")
            raw.execute("REPLACE INTO items (item_id, barcode, title, kind, added_on) "
                        "VALUES (4, '900000000003', 'Rewritten Title', 'book', '2026-06-02')")
            self.assertEqual(raw.execute("SELECT title FROM items WHERE item_id = 4").fetchone(), ("Rewritten Title",))
        finally:
            raw.close()

    def test_a_raw_connection_without_the_gate_function_cannot_insert(self):
        raw = S.connect(self.path, autocommit=True)
        try:
            raw.execute("PRAGMA trusted_schema = ON")
            result = T.outcome(raw, "INSERT INTO items (barcode, title, kind, added_on) "
                                    "VALUES ('900000000009', 'Side Door', 'book', '2026-06-02')")
            self.assertTrue(T.matches(result, "refused:no such function: lib_gate"), result)
            raw.create_function("lib_gate", 0, lambda: 0)
            result = T.outcome(raw, "INSERT INTO items (barcode, title, kind, added_on) "
                                    "VALUES ('900000000009', 'Side Door', 'book', '2026-06-02')")
            self.assertTrue(T.matches(result, "refused:gate: closed"), result)
        finally:
            raw.close()

    def test_migrator(self):
        """Migration 0001 was applied by create_library through its own policy; the cases here run on a
        migrator connection for 0001 (a second open), then 0002 is applied and its cases run."""
        schema = M.read_sql("schema.sql")
        con = C.open_writer(self.path, M.migrator_policy(schema, first=True), self.digest, actor="migrator")
        try:
            T.run_cases(self, con, self.matrix["reads"], "migrator 0001")
            T.run_cases(self, con, self.matrix["migrator_0001"], "migrator 0001")
            # REINDEX with no argument is authorized per index; every index here is in the migration.
            T.run_cases(self, con, T.without(self.matrix["common_denied"], "reindex"), "migrator 0001")
        finally:
            con.close()
        sql = M.read_sql("migrations/0002_reservations.sql")
        self.assertEqual(M.ddl_names(sql), {"reservations", "reservations_member", "reservations_gate"})
        self.assertEqual(M.altered_tables(sql), {"items"})
        self.assertEqual(M.dropped_triggers(sql), {"items_restrict_periodicals"})
        digest2 = T.apply_0002(self.path, self.digest)
        con = C.open_writer(self.path, M.migrator_policy(sql, first=False), digest2, actor="migrator")
        try:
            self.assertEqual(con.execute("PRAGMA user_version").fetchone()[0], 2)
            self.assertEqual(con.execute("PRAGMA application_id").fetchone()[0], M.APPLICATION_ID)
            T.run_cases(self, con, self.matrix["migrator_0002"], "migrator 0002")
            T.run_cases(self, con, self.matrix["common_denied"], "migrator 0002")
            columns = [r[1] for r in con.execute("PRAGMA table_info(items)")]
            self.assertEqual(columns[-2:], ["shelf_mark", "extra"])
        finally:
            con.close()

    def test_a_failed_migration_leaves_nothing_behind(self):
        bad = M.read_sql("migrations/0002_reservations.sql") + "\nCREATE INDEX smuggled ON loans (due_on);\n"
        policy = M.migrator_policy(M.read_sql("migrations/0002_reservations.sql"), first=False)
        con = C.open_writer(self.path, policy, self.digest, actor="migrator")
        try:
            with self.assertRaisesRegex(S.DatabaseError, "not authorized"):
                M.apply_migration(con, bad, 2, first=False)
            self.assertFalse(con.in_transaction)
            self.assertEqual(con.execute("PRAGMA user_version").fetchone()[0], 1)
            self.assertEqual(C.schema_sha256(con), self.digest)
        finally:
            con.close()

    def test_erasure(self):
        target = {"id": None}
        policy = A.ErasurePolicy(T.CLERK_TABLES)
        con = C.open_writer(self.path, policy, self.digest, actor="erasure",
                            functions={"lib_erasure_target": lambda: target["id"]})
        try:
            self.assertEqual(con.getlimit(S.SQLITE_LIMIT_ATTACHED), 1)
            T.run_cases(self, con, self.matrix["common_denied"], "erasure (outside)")
            con.execute("BEGIN IMMEDIATE")
            target["id"] = 3
            T.run_cases(self, con, self.matrix["erasure_transaction"], "erasure (transaction)")
            self.assertFalse(con.in_transaction)
            C.advance(con, policy, "post_commit")
            T.run_cases(self, con, self.matrix["erasure_post_commit"] + self.matrix["common_denied"],
                        "erasure (post_commit)")
            with policy.vacuum_window():
                T.run_cases(self, con, self.matrix["erasure_vacuum_window"], "erasure (vacuum window)")
            # Closed again: the same plain VACUUM is denied.
            T.run_cases(self, con, [("vacuum_after_window", "VACUUM", "denied")], "erasure (post_commit)")
            self.assertEqual(con.execute("SELECT status, display_name FROM members WHERE member_id = 3").fetchone(),
                             ("anonymised", None))
            self.assertEqual(con.execute("SELECT actor, action, subject_id FROM audit_log "
                                         "WHERE action = 'member_anonymised'").fetchall(), [("erasure", "member_anonymised", 3)])
        finally:
            con.close()

    def test_report_writer(self):
        report = T.create_report_db(self.run_dir)
        con = S.connect(report.as_uri(), uri=True, factory=C.GuardedConnection)
        try:
            self.assertEqual(con.getlimit(S.SQLITE_LIMIT_ATTACHED), 0)
            T.run_cases(self, con, self.matrix["report_writer"], "report_writer")
            self.assertEqual(con.execute("SELECT loan_id, days_over FROM report_overdue").fetchall(), [(2, 14)])
            with self.assertRaises(PermissionError):
                con.setlimit(S.SQLITE_LIMIT_ATTACHED, 1)
            with self.assertRaises(PermissionError):
                con.set_authorizer(None)
            self.assertEqual(con.setlimit(S.SQLITE_LIMIT_LENGTH, 1_000_000) > 0, True)  # other limits stay settable
            # With the authorizer removed through the base class (deliberate circumvention),
            # the attached-database limit alone still refuses the SQL-level file opens.
            S.Connection.set_authorizer(con, None)
            for sql in (f"ATTACH DATABASE '{(self.run_dir / 'limit-attached.sqlite').as_posix()}' AS o",
                        f"VACUUM INTO '{(self.run_dir / 'limit-copy.sqlite').as_posix()}'"):
                with self.subTest(sql=sql.split()[0]):
                    self.assertTrue(T.matches(T.outcome(con, sql), "refused:too many attached databases - max 0"))
        finally:
            con.close()

    def test_report_writer_reads_a_verified_input_immutably(self):
        inp = C.GuardedConnection(self.path.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)
        try:
            T.run_cases(self, inp, [
                ("select", "SELECT count(*) FROM loans WHERE returned_on IS NULL", "allowed"),
                ("insert", "INSERT INTO items (barcode, title, kind, added_on) "
                           "VALUES ('900000000010', 'x', 'book', '2026-06-01')", "denied"),
            ], "report_writer input")
        finally:
            inp.close()

    def test_the_schema_reload_window_on_a_live_writer(self):
        policy = A.ClerkPolicy(T.CLERK_TABLES)
        con = self.clerk(policy)
        try:
            con.execute("BEGIN IMMEDIATE")
            self.assertTrue(T.matches(T.outcome(con, "PRAGMA writable_schema = RESET"), "denied"))
            with policy.reload_window():
                con.execute("PRAGMA writable_schema = RESET").fetchall()
                self.assertEqual(con.execute("PRAGMA writable_schema").fetchone()[0], 0)
                self.assertTrue(T.matches(T.outcome(con, "PRAGMA writable_schema = ON"), "denied"))
            self.assertEqual(C.schema_sha256(con), self.digest)  # the first statement after the reload parses
            con.execute("COMMIT")
        finally:
            con.close()


if __name__ == "__main__":
    unittest.main()
