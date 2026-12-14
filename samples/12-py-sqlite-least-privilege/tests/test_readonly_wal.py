# @provenance sanitised-adaptation
# @origin python-data-engine
# @changes M-12-22, M-12-23, M-12-29

"""Verified read-only connections on a WAL database, and the erasure path's WAL hygiene.

A reader opens the file ``mode=ro`` with ``query_only`` read back, in four writer states:
no writer at all, a writer connected and idle, a writer holding a read transaction, and a
writer holding a write transaction with uncommitted rows. Each layer that refuses a
reader's write is then shown to refuse it on its own."""

import sqlite3 as S
import unittest

from sqlguard import authorizer as A
from sqlguard import connection as C
from tests import support as T

INSERT_LOAN = "INSERT INTO loans (item_id, member_id, lent_on, due_on) VALUES (?, 1, '2026-06-02', '2026-06-16')"


class TestReadOnlyReaders(unittest.TestCase):
    def setUp(self):
        self.run_dir = T.run_dir(self)
        self.path, self.digest = T.create_library(self.run_dir)

    def writer(self, policy=None, **kw):
        return C.open_writer(self.path, policy or A.ClerkPolicy(T.CLERK_TABLES), self.digest, actor="clerk-03", **kw)

    def read_state(self, label, expected_loans):
        reader = C.open_reader(self.path)
        try:
            self.assertEqual(reader.execute("PRAGMA query_only").fetchone()[0], 1)
            reader.execute("BEGIN")
            loans = reader.execute("SELECT count(*) FROM loans").fetchone()[0]
            journal = reader.execute("PRAGMA journal_mode").fetchone()[0]
            reader.execute("COMMIT")
            self.assertEqual((loans, journal), (expected_loans, "wal"), label)
            write = T.outcome(reader, INSERT_LOAN.replace("?", "4"))
            self.assertTrue(T.matches(write, "denied"), (label, write))
        finally:
            reader.close()

    def test_four_writer_states(self):
        # A: no writer connection (the seeding writer has closed).
        self.read_state("no writer", 2)
        w = self.writer()
        try:
            self.read_state("writer idle", 2)                  # B
            w.execute("BEGIN")
            w.execute("SELECT count(*) FROM loans").fetchone()
            self.read_state("writer read transaction", 2)      # C
            w.execute("COMMIT")
            w.execute("BEGIN IMMEDIATE")
            w.execute(INSERT_LOAN, (3,))
            self.read_state("writer write transaction", 2)     # D: uncommitted rows are invisible
            w.execute("ROLLBACK")
        finally:
            w.close()

    def test_one_read_transaction_sees_one_snapshot(self):
        w = self.writer()
        reader = C.open_reader(self.path)
        try:
            reader.execute("BEGIN")
            first = reader.execute("SELECT count(*) FROM loans").fetchone()[0]
            w.execute(INSERT_LOAN, (3,))                         # commits (autocommit)
            inside = reader.execute("SELECT count(*) FROM loans").fetchone()[0]
            reader.execute("COMMIT")
            after = reader.execute("SELECT count(*) FROM loans").fetchone()[0]
            self.assertEqual((first, inside, after), (2, 2, 3))
        finally:
            reader.close()
            w.close()

    def test_a_read_only_open_without_a_writer_leaves_wal_side_files(self):
        """With no other connection, a read-only WAL open creates the -shm index (and -wal) and leaves
        them behind: the directory must stay writable for readers."""
        shm, wal = self.path.with_name(self.path.name + "-shm"), self.path.with_name(self.path.name + "-wal")
        self.assertFalse(shm.exists() or wal.exists(), "the last writer's close removed them")
        reader = C.open_reader(self.path)
        try:
            self.assertEqual(reader.execute("SELECT count(*) FROM items").fetchone()[0], 4)
        finally:
            reader.close()
        self.assertTrue(shm.exists())
        self.assertTrue(wal.exists())
        self.assertEqual(wal.stat().st_size, 0)

    def test_open_reader_refuses_a_missing_file_and_creates_nothing(self):
        missing = self.run_dir / "missing.sqlite"
        with self.assertRaises(C.OpeningRefused):
            C.open_reader(missing)
        self.assertFalse(missing.exists())

    def test_each_read_only_layer_refuses_a_write_on_its_own(self):
        insert = INSERT_LOAN.replace("?", "4")
        # 1. The authorizer alone, on a read-write connection with query_only off.
        con = C.connect(self.path)
        try:
            con.execute("PRAGMA trusted_schema = ON")
            con.create_function("lib_gate", 0, lambda: 1)
            con.create_function("lib_actor", 0, lambda: "x")
            con.set_authorizer(A.ReaderPolicy())
            self.assertTrue(T.matches(T.outcome(con, insert), "denied"))
        finally:
            con.close()
        # 2. query_only alone, on a read-write connection without an authorizer.
        con = C.connect(self.path)
        try:
            con.execute("PRAGMA trusted_schema = ON")
            con.create_function("lib_gate", 0, lambda: 1)
            con.create_function("lib_actor", 0, lambda: "x")
            con.execute("PRAGMA query_only = ON")
            self.assertTrue(T.matches(T.outcome(con, insert), "refused:attempt to write a readonly database"))
        finally:
            con.close()
        # 3. mode=ro alone, with query_only off and no authorizer.
        con = C.connect(self.path.resolve().as_uri() + "?mode=ro", uri=True)
        try:
            con.execute("PRAGMA trusted_schema = ON")
            con.create_function("lib_gate", 0, lambda: 1)
            con.create_function("lib_actor", 0, lambda: "x")
            self.assertEqual(con.execute("PRAGMA query_only").fetchone()[0], 0)
            self.assertTrue(T.matches(T.outcome(con, insert), "refused:attempt to write a readonly database"))
        finally:
            con.close()
        # And the full reader: every layer at once, the authorizer answering first. With the authorizer
        # removed through the base class, the guard triggers refuse the row write (the reader has no
        # lib_gate(); given one, trusted_schema OFF refuses its use inside the schema), and the
        # read-only handle refuses a write that fires no trigger.
        reader = C.open_reader(self.path)
        try:
            self.assertTrue(T.matches(T.outcome(reader, insert), "denied"))
            S.Connection.set_authorizer(reader, None)
            self.assertTrue(T.matches(T.outcome(reader, insert), "refused:no such function: lib_gate"))
            reader.create_function("lib_gate", 0, lambda: 1)
            reader.create_function("lib_actor", 0, lambda: "x")
            self.assertTrue(T.matches(T.outcome(reader, insert), "refused:unsafe use of lib_gate()"))
            self.assertTrue(T.matches(T.outcome(reader, "CREATE TABLE scratch (a TEXT)"),
                                      "refused:attempt to write a readonly database"))
        finally:
            reader.close()


class TestErasureWalHygiene(unittest.TestCase):
    def setUp(self):
        self.run_dir = T.run_dir(self)
        self.path, self.digest = T.create_library(self.run_dir)
        self.canary = T.ERASURE_CANARY.encode("utf-8")

    def files_containing_canary(self):
        names = []
        for p in sorted(self.run_dir.iterdir()):
            if p.name.startswith(self.path.name) and self.canary in p.read_bytes():
                names.append(p.name[len(self.path.name):] or "db")
        return names

    def erasure(self):
        target = {"id": 3}
        policy = A.ErasurePolicy(T.CLERK_TABLES)
        # A short busy timeout: TRUNCATE waits this long for a reader, then gives up.
        con = C.open_writer(self.path, policy, self.digest, actor="erasure",
                            functions={"lib_erasure_target": lambda: target["id"]}, timeout=0.2)
        con.execute("BEGIN IMMEDIATE")
        con.execute("UPDATE members SET display_name = NULL, status = 'anonymised' WHERE member_id = 3")
        con.execute("COMMIT")
        return con, policy

    def test_checkpoint_refuses_while_a_reader_holds_a_snapshot(self):
        con, policy = self.erasure()
        reader = C.open_reader(self.path)
        try:
            reader.execute("BEGIN")
            reader.execute("SELECT count(*) FROM members").fetchone()
            with self.assertRaises(C.CheckpointBusy):
                C.finish_erasure(con, policy)
            self.assertEqual(policy.phase, "post_commit")
            # The busy checkpoint may copy frames up to the reader's snapshot, but cannot reset the log.
            wal = self.path.with_name(self.path.name + "-wal")
            self.assertGreater(wal.stat().st_size, 0, "the busy TRUNCATE checkpoint did not truncate the WAL")
            reader.execute("COMMIT")
            reader.close()
            reader = None
            # The documented recovery: retry finish_erasure itself once the reader has gone.
            C.finish_erasure(con, policy)
            self.assertEqual(policy.phase, "post_commit")
            self.assertEqual(wal.stat().st_size, 0)
            self.assertEqual(self.files_containing_canary(), [])
            self.assertEqual(C.wal_checkpoint_truncate(con), (0, 0, 0))
            self.assertEqual(con.execute("PRAGMA integrity_check").fetchone(), ("ok",))
        finally:
            if reader is not None:
                reader.close()
            con.close()

    def test_finish_erasure_removes_the_erased_value_from_the_database_files(self):
        """The database file, its -wal and its -shm, read through the file system. Not covered:
        disk blocks the file system freed when the WAL was truncated or the file shrank, copies
        made before the erasure (backups, file copies, snapshots), temporary files and memory."""
        self.assertEqual(self.files_containing_canary(), ["db"])  # the seeding writer's close checkpointed
        con, policy = self.erasure()
        try:
            # Control: the erasure is committed, yet the old value is still recoverable from the files.
            self.assertNotEqual(self.files_containing_canary(), [])
            C.finish_erasure(con, policy)
            self.assertEqual(self.files_containing_canary(), [])
            self.assertEqual(con.execute("SELECT display_name FROM members WHERE member_id = 3").fetchone(), (None,))
            self.assertEqual(con.execute("PRAGMA integrity_check").fetchone(), ("ok",))
        finally:
            con.close()
        self.assertEqual(self.files_containing_canary(), [])


if __name__ == "__main__":
    unittest.main()
