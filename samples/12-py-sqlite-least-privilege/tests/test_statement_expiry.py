# @provenance sanitised-adaptation
# @origin python-data-engine
# @changes M-12-24

"""A statement prepared under one authorization must not run under another.

SQLite consults the authorizer while it prepares a statement, not when it runs it. Python's
sqlite3 module keeps a cache of prepared statements per connection, so with the default
cache a policy whose state changes is never asked about a statement that is already cached.
Two remedies, each tested here: ``cached_statements=0`` (every execute prepares again) and
re-installing the authorizer (``sqlite3_set_authorizer`` expires every prepared statement)."""

import sqlite3 as S
import unittest

from sqlguard import authorizer as A
from sqlguard import connection as C
from tests import support as T


def run(cached_statements, reinstall):
    """Insert once, flip the policy's state to deny INSERT, optionally re-install, insert again."""
    con = S.connect(":memory:", autocommit=True, cached_statements=cached_statements)
    try:
        con.execute("CREATE TABLE q (a INTEGER)")
        state = {"insert_allowed": True}

        def policy(action, *rest):
            return S.SQLITE_OK if action != S.SQLITE_INSERT or state["insert_allowed"] else S.SQLITE_DENY

        con.set_authorizer(policy)
        con.execute("INSERT INTO q VALUES (1)")
        state["insert_allowed"] = False
        if reinstall:
            con.set_authorizer(policy)
        return T.outcome(con, "INSERT INTO q VALUES (1)")
    finally:
        con.close()


class TestStatementExpiry(unittest.TestCase):
    def test_a_cached_statement_skips_the_changed_policy(self):
        """The hazard itself: with Python's default statement cache, the second INSERT reuses the
        statement prepared while INSERT was allowed, and runs."""
        self.assertEqual(run(128, False), ("ok", []))

    def test_cached_statements_0_makes_the_changed_policy_decide(self):
        self.assertTrue(T.matches(run(0, False), "denied"))

    def test_reinstalling_the_authorizer_expires_cached_statements(self):
        self.assertTrue(T.matches(run(128, True), "denied"))

    def test_every_opener_disables_the_statement_cache(self):
        self.assertEqual(C.CACHED_STATEMENTS, 0)

    def test_a_policy_change_applies_to_the_next_statement(self):
        policy = A.ClerkPolicy()
        con = C.connect(":memory:")
        try:
            con.execute('CREATE TABLE "loans" ("a" INTEGER) STRICT')
            con.set_authorizer(policy)
            con.execute('INSERT INTO "loans" VALUES (1)')
            policy.tables = frozenset({"other"})
            self.assertTrue(T.matches(T.outcome(con, 'INSERT INTO "loans" VALUES (1)'), "denied"))
        finally:
            con.close()

    def test_advancing_the_erasure_phase_reinstalls_the_policy(self):
        run_dir = T.run_dir(self)
        path, digest = T.create_library(run_dir)
        policy = A.ErasurePolicy(T.CLERK_TABLES)
        con = C.open_writer(path, policy, digest, functions={"lib_erasure_target": lambda: 3})
        installed = []
        try:
            original = S.Connection.set_authorizer
            # Record each re-installation without changing behaviour: a proxy forwards to the connection.
            proxy = type("Proxy", (), {
                "in_transaction": property(lambda self: con.in_transaction),
                "set_authorizer": lambda self, cb: (installed.append(cb), original(con, cb))[1],
            })()
            con.execute("BEGIN IMMEDIATE")
            with self.assertRaises(PermissionError):
                C.advance(proxy, policy, "post_commit")  # not inside the erasure transaction
            self.assertEqual(policy.phase, "transaction")
            con.execute("UPDATE members SET display_name = NULL, status = 'anonymised' WHERE member_id = 3")
            con.execute("COMMIT")
            C.advance(proxy, policy, "post_commit")
            self.assertEqual(installed, [policy])
            self.assertTrue(T.matches(T.outcome(con, "UPDATE members SET display_name = NULL, status = 'anonymised' "
                                                     "WHERE member_id = 1"), "denied"))
            with self.assertRaises(PermissionError):
                C.advance(proxy, policy, "post_commit")
        finally:
            con.close()


if __name__ == "__main__":
    unittest.main()
