# @provenance new

"""The migration name reader: which names a migration file creates, alters and drops.

The migrator policy allows exactly the names these functions return, so a name read wrongly
is either a migration refused under its own policy (a name missed) or a wrong name on the
allowlist (a name invented). Each recognised form is tested here, then one migration that
uses all of them is applied through its own policy on a live connection."""

import sqlite3 as S
import unittest

from sqlguard import connection as C
from sqlguard import migrations as M
from tests import support as T


class TestMigrationParser(unittest.TestCase):
    def test_keywords_in_any_case_and_if_not_exists(self):
        sql = ("create table t1 (a);\nCreate Unique Index i1 on t1 (a);\n"
               "CREATE TABLE IF NOT EXISTS t2 (a);\ncreate trigger if not exists g1 before insert on t1 "
               "begin select 1; end;\ncreate index if not exists i2 on t2 (a);\n")
        self.assertEqual(M.ddl_names(sql), {"t1", "i1", "t2", "g1", "i2"})

    def test_quoted_names_are_unquoted(self):
        sql = ('CREATE TABLE "shelf notes" (a);\nCREATE TABLE [t2] (a);\nCREATE TABLE `t3` (a);\n'
               'CREATE TABLE "say ""hi""" (a);\nCREATE TABLE `tick``tock` (a);\n'
               'CREATE INDEX "i;--x" ON t2 (a);\n')
        self.assertEqual(M.ddl_names(sql), {"shelf notes", "t2", "t3", 'say "hi"', "tick`tock", "i;--x"})

    def test_comments_are_removed_wherever_they_are(self):
        sql = ("-- leading: CREATE TABLE decoy1 (a);\n/* note */ CREATE TABLE t1 (a);\n"
               "/* several\n lines; CREATE TABLE decoy2 (a); */\ncreate /* inside */ table t2 (a); -- trailing\n"
               "CREATE TABLE t3 (a) -- before the semicolon\n;\n")
        self.assertEqual(M.ddl_names(sql), {"t1", "t2", "t3"})
        self.assertEqual(len(M.statements(sql)), 3)

    def test_string_literals_are_text(self):
        """';', '--' and '/*' inside a string literal neither end a statement nor start a comment,
        and a CREATE inside a string is not a CREATE."""
        sql = ("INSERT INTO notes VALUES ('a--b');\nCREATE TABLE t0 (a);\n"
               "INSERT INTO notes VALUES ('x;y'); CREATE TABLE t1 (a TEXT DEFAULT 'p /* q');\n"
               "INSERT INTO notes VALUES ('it''s; CREATE TABLE decoy (a);');\nCREATE TABLE t2 (a);\n")
        self.assertEqual(M.ddl_names(sql), {"t0", "t1", "t2"})
        self.assertEqual(len(M.statements(sql)), 6)

    def test_several_statements_on_one_line(self):
        sql = "CREATE TABLE t1 (a); CREATE TABLE t2 (a);CREATE INDEX i1 ON t1 (a); DROP TRIGGER g1;\n"
        self.assertEqual(M.ddl_names(sql), {"t1", "t2", "i1"})
        self.assertEqual(M.dropped_triggers(sql), {"g1"})

    def test_a_trigger_body_stays_inside_its_statement(self):
        sql = ("CREATE TRIGGER g1 AFTER INSERT ON t1 BEGIN\n  INSERT INTO t2 VALUES (1);\n"
               "  UPDATE t2 SET a = 'end;' WHERE a = 0;\nEND;\nCREATE TABLE t3 (a);\n")
        parts = M.statements(sql)
        self.assertEqual(len(parts), 2)
        self.assertTrue(parts[0].startswith("CREATE TRIGGER g1") and parts[0].endswith("END;"))
        self.assertEqual(M.ddl_names(sql), {"g1", "t3"})

    def test_altered_tables_and_dropped_triggers(self):
        sql = ("alter table items add shelf_mark TEXT;\nALTER TABLE \"loans\" ADD COLUMN note TEXT;\n"
               "ALTER TABLE members RENAME TO people;\nALTER TABLE items DROP COLUMN title;\n"
               "ALTER TABLE items RENAME COLUMN title TO name;\n"
               "drop trigger if exists g1;\nDROP TRIGGER [g 2];\n")
        self.assertEqual(M.altered_tables(sql), {"items", "loans"})  # RENAME and DROP COLUMN are not listed
        self.assertEqual(M.dropped_triggers(sql), {"g1", "g 2"})
        self.assertEqual(M.ddl_names(sql), set())

    def test_schema_qualified_names_are_refused(self):
        cases = [(M.ddl_names, "CREATE TABLE main.t5 (a);"), (M.ddl_names, 'CREATE INDEX "main" . "i" ON t (a);'),
                 (M.ddl_names, "CREATE TRIGGER temp.g BEFORE INSERT ON t BEGIN SELECT 1; END;"),
                 (M.altered_tables, "ALTER TABLE main.items ADD COLUMN z TEXT;"),
                 (M.dropped_triggers, "DROP TRIGGER IF EXISTS main.g1;")]
        for reader, sql in cases:
            with self.subTest(sql=sql):
                with self.assertRaisesRegex(ValueError, "schema-qualified"):
                    reader(sql)

    def test_unrecognised_forms_list_nothing(self):
        sql = ("CREATE TEMP TABLE t1 (a);\nCREATE TEMPORARY TRIGGER g1 BEFORE INSERT ON t BEGIN SELECT 1; END;\n"
               "CREATE VIEW v1 AS SELECT 1;\nCREATE VIRTUAL TABLE f1 USING fts5 (a);\n")
        self.assertEqual(M.ddl_names(sql), set())

    def test_unterminated_input_is_refused(self):
        for sql in ("CREATE TABLE t1 (a)", "CREATE TABLE t1 (a TEXT DEFAULT 'open);\n",
                    "CREATE TABLE t1 (a); /* open comment\n", 'CREATE TABLE "t1 (a);\n',
                    "CREATE TRIGGER g1 AFTER INSERT ON t BEGIN SELECT 1;\n"):
            with self.subTest(sql=sql):
                with self.assertRaises(ValueError):
                    M.ddl_names(sql)

    def test_a_migration_using_every_form_applies_under_its_own_policy(self):
        """The names read from the file are the names SQLite passes the authorizer: quoted, bracketed
        and backticked names, a table-level UNIQUE (its autoindex), lower-case keywords and comments
        holding decoy statements."""
        run = T.run_dir(self)
        path, digest = T.create_library(run)
        sql = ("-- decoy in a comment: CREATE TABLE decoy1 (a);\n"
               "/* and in a block comment; CREATE TABLE decoy2 (a); */\n"
               "create table if not exists \"shelf notes\" (\n"
               "  note_id INTEGER PRIMARY KEY,\n"
               "  body TEXT NOT NULL DEFAULT 'see shelf; row 3 -- left',\n"
               "  UNIQUE (body)) STRICT;\n"
               "create unique index [shelf notes id body] on \"shelf notes\" (note_id, body);\n"
               "CREATE TRIGGER `shelf notes gate` BEFORE INSERT ON \"shelf notes\" BEGIN\n"
               "  SELECT RAISE(ABORT, 'gate: closed; really') WHERE lib_gate() IS NOT 1;\n"
               "END;\n"
               "alter table members add column note TEXT; -- trailing comment\n")
        self.assertEqual(M.ddl_names(sql), {"shelf notes", "shelf notes id body", "shelf notes gate"})
        self.assertEqual(M.altered_tables(sql), {"members"})
        con = C.open_writer(path, M.migrator_policy(sql, first=False), digest, actor="migrator")
        try:
            M.apply_migration(con, sql, 2, first=False)
            names = {r[0] for r in con.execute("SELECT name FROM sqlite_schema")}
            self.assertLessEqual({"shelf notes", "shelf notes id body", "shelf notes gate",
                                  "sqlite_autoindex_shelf notes_1"}, names)
            self.assertFalse({"decoy1", "decoy2"} & names)
            self.assertEqual(con.execute("PRAGMA user_version").fetchone()[0], 2)
            self.assertIn("note", [r[1] for r in con.execute("PRAGMA table_info(members)")])
        finally:
            con.close()
        # Control: the same file with one name read wrongly is refused under its own policy.
        path2, digest2 = T.create_library(run, name="library-control.sqlite")
        policy = M.migrator_policy(sql, first=False)
        policy.ddl_names = policy.ddl_names - {"shelf notes id body"}
        con = C.open_writer(path2, policy, digest2, actor="migrator")
        try:
            with self.assertRaisesRegex(S.DatabaseError, "not authorized"):
                M.apply_migration(con, sql, 2, first=False)
            self.assertEqual(con.execute("PRAGMA user_version").fetchone()[0], 1)
        finally:
            con.close()


if __name__ == "__main__":
    unittest.main()
