# @provenance new

"""Settings are set and read back before a policy is installed, and each one does its job.

A setting that does not read back refuses the connection; the tests below produce such a
mismatch naturally (WAL cannot be set on an in-memory database) and check what each switch
actually prevents once it is in force."""

import sqlite3 as S
import unittest

from sqlguard import authorizer as A
from sqlguard import connection as C
from sqlguard import migrations as M
from tests import support as T


class TestSettingsReadBack(unittest.TestCase):
    def setUp(self):
        self.run_dir = T.run_dir(self)

    def test_configure_reads_back_every_writer_setting(self):
        con = C.connect(self.run_dir / "settings.sqlite")
        try:
            C.configure(con, C.WRITER_PRAGMAS)
            for op, value in C.SWITCHES.items():
                self.assertIs(con.getconfig(op), value)
            got = {name: con.execute(f"PRAGMA {name}").fetchone()[0] for name, _, _ in C.WRITER_PRAGMAS}
            self.assertEqual(got, {name: expected for name, _, expected in C.WRITER_PRAGMAS})
            self.assertEqual(con.getlimit(S.SQLITE_LIMIT_ATTACHED), 0)
        finally:
            con.close()

    def test_a_setting_that_does_not_read_back_refuses_the_connection(self):
        con = C.connect(":memory:")
        try:
            with self.assertRaisesRegex(C.OpeningRefused, "journal_mode did not read back as 'wal'"):
                C.configure(con, C.WRITER_PRAGMAS)  # an in-memory database stays in journal_mode 'memory'
        finally:
            con.close()
        con = C.connect(":memory:")
        try:
            with self.assertRaisesRegex(C.OpeningRefused, "temp_store did not read back"):
                C.configure(con, (("temp_store", "MEMORY", 1),))  # a wrong expectation is refused, not ignored
        finally:
            con.close()

    def test_open_writer_refuses_a_schema_that_differs_from_the_expected_hash(self):
        path, digest = T.create_library(self.run_dir)
        raw = S.connect(path, autocommit=True)
        try:
            raw.execute("CREATE TRIGGER sneaky AFTER INSERT ON loans BEGIN SELECT 1; END")
        finally:
            raw.close()
        with self.assertRaisesRegex(C.OpeningRefused, "schema hash"):
            C.open_writer(path, A.ClerkPolicy(T.CLERK_TABLES), digest)
        with self.assertRaisesRegex(C.OpeningRefused, "clerk, migrator or erasure"):
            C.open_writer(path, A.ReaderPolicy(), digest)

    def test_initialisation_refuses_a_file_that_already_has_objects(self):
        """The first migration expects an empty schema. A file already at the path, with a
        table, a trigger and a view, is refused by the hash check, and its schema is unchanged.

        This test does not show that a planted trigger cannot fire: nothing the opener runs
        could fire it or read the view. Before the check the opener runs only
        SELECT sqlite_version(), pragmas and the sqlite_schema read; that is established by
        reading open_writer, not by this test.

        The last assertions record the current side effects of a refused opening, not desired
        behaviour: the settings step runs before the hash check, so the refused file is left
        in WAL mode, and a refused open of a path that did not exist leaves an empty database
        file there. Removing these side effects would change the documented opening order and
        is an open owner decision; a change that removes them must update these assertions."""
        path = self.run_dir / "library.sqlite"
        raw = S.connect(path, autocommit=True)
        try:
            raw.executescript("""
CREATE TABLE fired (what TEXT);
CREATE TABLE members (member_id INTEGER PRIMARY KEY, display_name TEXT);
CREATE TRIGGER planted AFTER INSERT ON members BEGIN INSERT INTO fired VALUES (lib_actor()); END;
CREATE VIEW planted_view AS SELECT lib_actor() AS actor;
""")
            before = C.schema_sha256(raw)
        finally:
            raw.close()
        schema = M.read_sql("schema.sql")
        with self.assertRaisesRegex(C.OpeningRefused, "schema hash"):
            C.open_writer(path, M.migrator_policy(schema, first=True), C.EMPTY_SCHEMA_SHA256, actor="migrator")
        raw = S.connect(path, autocommit=True)
        try:
            self.assertEqual(C.schema_sha256(raw), before)  # nothing was created or dropped
            # Current side effect, not desired behaviour: the settings step ran before the refusal.
            self.assertEqual(raw.execute("PRAGMA journal_mode").fetchone(), ("wal",))
        finally:
            raw.close()
        missing = self.run_dir / "no-such-library.sqlite"
        with self.assertRaisesRegex(C.OpeningRefused, "schema hash"):
            C.open_writer(missing, A.ClerkPolicy(T.CLERK_TABLES), before)
        self.assertTrue(missing.is_file())  # current side effect, not desired behaviour
        self.assertEqual(M.file_schema_sha256(missing), C.EMPTY_SCHEMA_SHA256)

    def test_writers_trust_the_schema_only_after_the_hash_check(self):
        """trusted_schema is OFF until the hash matches: the guard triggers call application
        functions, which SQLite refuses inside the schema while trusted_schema is OFF."""
        path, digest = T.create_library(self.run_dir)
        con = C.connect(path)
        try:
            con.create_function("lib_gate", 0, lambda: 1, deterministic=True)
            con.create_function("lib_actor", 0, lambda: "x", deterministic=True)
            C.configure(con, C.WRITER_PRAGMAS)
            result = T.outcome(con, "INSERT INTO items (barcode, title, kind, added_on) "
                                    "VALUES ('900000000011', 'Untrusted', 'book', '2026-06-01')")
            self.assertTrue(T.matches(result, "refused:unsafe use of lib_gate()"), result)
        finally:
            con.close()
        con = C.open_writer(path, A.ClerkPolicy(T.CLERK_TABLES), digest)
        try:
            self.assertEqual(con.execute("PRAGMA trusted_schema").fetchone()[0], 1)
            con.execute("INSERT INTO items (barcode, title, kind, added_on) "
                        "VALUES ('900000000011', 'Trusted', 'book', '2026-06-01')")
        finally:
            con.close()

    def test_what_each_switch_prevents(self):
        path, _ = T.create_library(self.run_dir)
        con = C.connect(path)
        try:
            C.configure(con, C.WRITER_PRAGMAS)
            # DEFENSIVE: even with writable_schema ON (no authorizer installed here), sqlite_schema is read-only.
            con.execute("PRAGMA writable_schema = ON")
            result = T.outcome(con, "UPDATE sqlite_schema SET sql = 'x' WHERE name = 'items'")
            self.assertTrue(T.matches(result, "refused:may not be modified"), result)
            con.execute("PRAGMA writable_schema = OFF")
            # DQS off: a double-quoted unknown identifier is an error, not a string literal.
            self.assertTrue(T.matches(T.outcome(con, 'SELECT "no_such_column" FROM items'), "refused:no such column"))
            # Extension loading off: SQLite itself refuses the SQL function (no authorizer is installed).
            self.assertEqual(T.outcome(con, "SELECT load_extension('no_such_extension')"), ("error", "not authorized"))
            # Attached-database limit 0: ATTACH fails without an authorizer.
            attach = f"ATTACH DATABASE '{(self.run_dir / 'limit-attached.sqlite').as_posix()}' AS o"
            self.assertTrue(T.matches(T.outcome(con, attach), "refused:too many attached databases - max 0"))
            self.assertEqual(T.stray_files(self.run_dir), [])
        finally:
            con.close()

    def test_the_erasure_connection_needs_one_attached_database_for_vacuum(self):
        path, digest = T.create_library(self.run_dir)
        con = C.connect(path)
        try:
            C.configure(con, C.WRITER_PRAGMAS)  # attached limit 0, as for every other role
            self.assertTrue(T.matches(T.outcome(con, "VACUUM"), "refused:too many attached databases - max 0"))
        finally:
            con.close()
        policy = A.ErasurePolicy(T.CLERK_TABLES)
        con = C.open_writer(path, policy, digest, functions={"lib_erasure_target": lambda: None})
        try:
            self.assertEqual(con.getlimit(S.SQLITE_LIMIT_ATTACHED), 1)
            C.finish_erasure(con, policy)  # checkpoint, VACUUM, checkpoint: succeeds at limit 1
        finally:
            con.close()

    def test_the_library_floor(self):
        self.assertGreaterEqual(tuple(map(int, S.sqlite_version.split("."))), C.MIN_SQLITE)
        old_floor = C.MIN_SQLITE
        try:
            C.MIN_SQLITE = (99, 0, 0)
            with self.assertRaisesRegex(C.OpeningRefused, "older than 99.0.0"):
                C.open_writer(self.run_dir / "floor.sqlite", A.ClerkPolicy(), C.EMPTY_SCHEMA_SHA256)
        finally:
            C.MIN_SQLITE = old_floor


if __name__ == "__main__":
    unittest.main()
