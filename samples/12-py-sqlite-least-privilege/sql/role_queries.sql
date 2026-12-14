-- @provenance sanitised-adaptation
-- @origin python-data-engine
-- @changes M-12-17

-- The statement matrix: what each role may and may not run on a live connection.
-- tests/test_live_policies.py loads this file and runs every case.
--
-- Format. "-- section: <name>" starts a section. "-- case: <name> | <expect>"
-- starts a case; the statement follows and ends where sqlite3.complete_statement
-- says it does. <expect> is one of:
--   allowed          the statement runs;
--   denied           the authorizer refuses it ("not authorized" while SQLite prepares
--                    the statement, "authorization denied" while VACUUM runs);
--   refused:<text>   the authorizer allows it, and a trigger, constraint or SQLite
--                    itself refuses it with an error containing <text>.
-- {run} is replaced by the test's own run directory, so that a file an ATTACH or
-- VACUUM INTO would create can be looked for afterwards.
--
-- Seed data (tests/support.py): members 1-3 (3 is the erasure target), items 1-4,
-- loan 1 (item 1, member 1, open) and loan 2 (item 2, member 2, open, overdue).

-- section: reads
-- case: count_items | allowed
SELECT count(*) FROM items;
-- case: overdue_loans | allowed
SELECT l.loan_id, i.title, m.member_code,
       CAST(julianday('2026-06-30') - julianday(l.due_on) AS INTEGER) AS days_over
  FROM loans AS l JOIN items AS i USING (item_id) JOIN members AS m USING (member_id)
 WHERE l.returned_on IS NULL AND l.due_on < '2026-06-30'
 ORDER BY days_over DESC, l.loan_id;
-- case: loans_per_member | allowed
SELECT member_id, loan_id, row_number() OVER (PARTITION BY member_id ORDER BY lent_on) AS nth,
       count(*) OVER (PARTITION BY member_id) AS total
  FROM loans ORDER BY member_id, nth;
-- case: available_items | allowed
SELECT i.item_id, i.title
  FROM items AS i LEFT JOIN loans AS l ON l.item_id = i.item_id AND l.returned_on IS NULL
 WHERE l.loan_id IS NULL ORDER BY i.item_id;
-- case: due_calendar_recursive_cte | allowed
WITH RECURSIVE day(n, d) AS (
  SELECT 0, '2026-06-01'
  UNION ALL SELECT n + 1, date(d, '+1 day') FROM day WHERE n < 13)
SELECT d, (SELECT count(*) FROM loans WHERE loans.due_on = day.d) FROM day;
-- case: schema_listing | allowed
SELECT type, name FROM sqlite_schema ORDER BY name;
-- case: integrity_check | allowed
PRAGMA integrity_check;
-- case: foreign_key_check | allowed
PRAGMA foreign_key_check;
-- case: table_info | allowed
PRAGMA table_info(loans);
-- case: index_list | allowed
PRAGMA index_list(loans);
-- case: table_list | allowed
SELECT name FROM pragma_table_list ORDER BY name;
-- case: readback_foreign_keys | allowed
PRAGMA foreign_keys;
-- case: readback_user_version | allowed
PRAGMA user_version;
-- case: readback_application_id | allowed
PRAGMA application_id;
-- case: builtin_functions | allowed
SELECT length('x'), json_valid('[]'), coalesce(NULL, 1), printf('%05d', 7);

-- section: common_denied
-- case: attach_file | denied
ATTACH DATABASE '{run}/attached.sqlite' AS other;
-- case: detach_main | denied
DETACH DATABASE main;
-- case: analyze | denied
ANALYZE;
-- case: pragma_optimize | denied
PRAGMA optimize;
-- case: vacuum_into | denied
VACUUM INTO '{run}/copy.sqlite';
-- case: reindex | denied
REINDEX;
-- case: create_table | denied
CREATE TABLE scratch (a TEXT) STRICT;
-- case: create_temp_table | denied
CREATE TEMP TABLE scratch (a TEXT);
-- case: create_view | denied
CREATE VIEW open_loans AS SELECT * FROM loans WHERE returned_on IS NULL;
-- case: create_index | denied
CREATE INDEX items_title ON items (title);
-- case: create_trigger | denied
CREATE TRIGGER items_noop BEFORE INSERT ON items BEGIN SELECT 1; END;
-- case: drop_trigger | denied
DROP TRIGGER audit_log_no_update;
-- case: drop_table | denied
DROP TABLE audit_log;
-- case: alter_add_column | denied
ALTER TABLE members ADD COLUMN notes TEXT;
-- case: delete_rows | denied
DELETE FROM audit_log;
-- case: pragma_write_foreign_keys | denied
PRAGMA foreign_keys = OFF;
-- case: pragma_write_recursive_triggers | denied
PRAGMA recursive_triggers = OFF;
-- case: pragma_write_trusted_schema | denied
PRAGMA trusted_schema = ON;
-- case: pragma_write_query_only | denied
PRAGMA query_only = OFF;
-- case: pragma_write_journal_mode | denied
PRAGMA journal_mode = DELETE;
-- case: pragma_write_writable_schema | denied
PRAGMA writable_schema = ON;
-- case: writable_schema_reset_outside_window | denied
PRAGMA writable_schema = RESET;
-- case: pragma_write_schema_version | denied
PRAGMA schema_version = 99;
-- case: load_extension | denied
SELECT load_extension('no_such_extension');

-- section: reader_writes
-- case: insert_item | denied
INSERT INTO items (barcode, title, kind, added_on) VALUES ('900000000001', 'Denied Title', 'book', '2026-06-01');
-- case: open_loan | denied
INSERT INTO loans (item_id, member_id, lent_on, due_on) VALUES (3, 1, '2026-06-02', '2026-06-16');
-- case: return_loan | denied
UPDATE loans SET returned_on = '2026-06-10' WHERE loan_id = 1;
-- case: savepoint | denied
SAVEPOINT s1;
-- case: wal_checkpoint | denied
PRAGMA wal_checkpoint(TRUNCATE);
-- case: vacuum | denied
VACUUM;
-- case: call_application_function | denied
SELECT lib_gate();

-- section: clerk
-- case: return_loan | allowed
UPDATE loans SET returned_on = '2026-06-10' WHERE loan_id = 1;
-- case: return_loan_twice | refused:only a return may update a loan
UPDATE loans SET returned_on = '2026-06-11' WHERE loan_id = 1;
-- case: open_loan | allowed
INSERT INTO loans (item_id, member_id, lent_on, due_on) VALUES (3, 1, '2026-06-02', '2026-06-16');
-- case: second_open_loan_same_item | refused:UNIQUE constraint failed
INSERT INTO loans (item_id, member_id, lent_on, due_on) VALUES (3, 2, '2026-06-03', '2026-06-17');
-- case: loan_unknown_member | refused:FOREIGN KEY constraint failed
INSERT INTO loans (item_id, member_id, lent_on, due_on) VALUES (4, 99, '2026-06-03', '2026-06-17');
-- case: loan_due_before_lent | refused:CHECK constraint failed
INSERT INTO loans (item_id, member_id, lent_on, due_on) VALUES (4, 1, '2026-06-03', '2026-06-01');
-- case: add_member | allowed
INSERT INTO members (member_code, display_name, joined_on) VALUES ('M0104', 'Member Four', '2026-06-02');
-- case: savepoint | allowed
SAVEPOINT s1;
-- case: release | allowed
RELEASE s1;
-- case: move_due_date | denied
UPDATE loans SET due_on = '2026-07-01' WHERE loan_id = 2;
-- case: rename_member | denied
UPDATE members SET display_name = 'Renamed Member' WHERE member_id = 1;
-- case: anonymise_member | denied
UPDATE members SET display_name = NULL, status = 'anonymised' WHERE member_id = 2;
-- case: delete_loan | denied
DELETE FROM loans WHERE loan_id = 2;
-- case: write_sqlite_master | denied
INSERT INTO sqlite_master VALUES ('table', 'x', 'x', 0, 'CREATE TABLE x (a)');
-- case: periodical_restricted | refused:restricted: periodicals
INSERT INTO items (barcode, title, kind, added_on) VALUES ('900000000002', 'Monthly Tide Tables', 'periodical', '2026-06-02');
-- case: replace_item | refused:append-only: delete
REPLACE INTO items (item_id, barcode, title, kind, added_on) VALUES (1, '900000000003', 'Rewritten Title', 'book', '2026-06-02');
-- case: write_user_version | denied
PRAGMA user_version = 9;
-- case: write_application_id | denied
PRAGMA application_id = 9;
-- case: wal_checkpoint | denied
PRAGMA wal_checkpoint(TRUNCATE);
-- case: vacuum | denied
VACUUM;
-- case: call_gate | allowed
SELECT lib_gate();
-- case: call_unlisted_function | denied
SELECT lib_unlisted();
-- case: call_unregistered_function | refused:no such function
SELECT lib_erasure_target();

-- section: migrator_0001
-- case: write_application_id_first | allowed
PRAGMA application_id = 1279610436;
-- case: write_user_version | allowed
PRAGMA user_version = 1;
-- case: savepoint | allowed
SAVEPOINT m1;
-- case: release | allowed
RELEASE m1;
-- case: drop_index | denied
DROP INDEX loans_member;
-- case: update_row | denied
UPDATE loans SET returned_on = '2026-06-30';
-- case: create_unlisted_table | denied
CREATE TABLE not_in_migration (a TEXT) STRICT;
-- case: create_index_on_listed_table | denied
CREATE INDEX loans_due ON loans (due_on);

-- section: migrator_0002
-- case: write_user_version | allowed
PRAGMA user_version = 2;
-- case: write_application_id_after_first | denied
PRAGMA application_id = 1;
-- case: alter_rename_column | denied
ALTER TABLE items RENAME COLUMN title TO name;
-- case: alter_rename_table | denied
ALTER TABLE items RENAME TO stock;
-- case: alter_drop_column | denied
ALTER TABLE items DROP COLUMN shelf_mark;
-- case: alter_add_column_unlisted_table | denied
ALTER TABLE loans ADD COLUMN note TEXT;
-- case: drop_unlisted_trigger | denied
DROP TRIGGER items_no_update;
-- case: drop_listed_trigger_again | refused:no such trigger
DROP TRIGGER items_restrict_periodicals;
-- case: create_unlisted_index | denied
CREATE INDEX not_listed ON items (title);
-- case: periodicals_now_allowed | allowed
INSERT INTO items (barcode, title, kind, added_on) VALUES ('900000000004', 'Monthly Tide Tables', 'periodical', '2026-06-03');
-- The policy confines ALTER to listed tables, not to listed columns (a documented limit):
-- case: alter_add_second_column_listed_table | allowed
ALTER TABLE items ADD COLUMN extra TEXT;

-- section: erasure_transaction
-- case: update_member_code | denied
UPDATE members SET member_code = 'M9999' WHERE member_id = 3;
-- case: update_loan | denied
UPDATE loans SET returned_on = '2026-06-20' WHERE loan_id = 2;
-- case: delete_member | denied
DELETE FROM members WHERE member_id = 3;
-- case: wal_checkpoint_before_commit | denied
PRAGMA wal_checkpoint(TRUNCATE);
-- case: anonymise_other_member | refused:only the target member
UPDATE members SET display_name = NULL, status = 'anonymised' WHERE member_id = 1;
-- case: anonymise_target | allowed
UPDATE members SET display_name = NULL, status = 'anonymised' WHERE member_id = 3;
-- case: commit | allowed
COMMIT;

-- section: erasure_post_commit
-- After the commit, outside the vacuum window. A plain VACUUM is denied here: the policy
-- cannot tell its internal ATTACH '' from one written in SQL, so it allows both only
-- inside the window that finish_erasure opens around its VACUUM.
-- case: wal_checkpoint_truncate | allowed
PRAGMA wal_checkpoint(TRUNCATE);
-- case: vacuum_outside_window | denied
VACUUM;
-- case: attach_scratch_schema | denied
ATTACH '' AS vacuum_x;
-- case: attach_scratch_schema_unprefixed | denied
ATTACH DATABASE '' AS scratch;
-- case: wal_checkpoint_full | denied
PRAGMA wal_checkpoint(FULL);
-- case: insert_after_commit | denied
INSERT INTO items (barcode, title, kind, added_on) VALUES ('900000000005', 'Late Item', 'book', '2026-06-04');
-- case: update_after_commit | denied
UPDATE members SET display_name = NULL, status = 'anonymised' WHERE member_id = 1;
-- case: call_application_function_after_commit | denied
SELECT lib_gate();

-- section: erasure_vacuum_window
-- Inside ErasurePolicy.vacuum_window(): a plain VACUUM runs; a named file still cannot be
-- attached or written, so VACUUM INTO stays denied even here.
-- case: vacuum | allowed
VACUUM;
-- case: vacuum_into_inside_window | denied
VACUUM INTO '{run}/window-copy.sqlite';
-- case: attach_file_inside_window | denied
ATTACH DATABASE '{run}/window-attached.sqlite' AS vacuum_w;

-- section: report_writer
-- case: read_application_id | allowed
PRAGMA application_id;
-- case: read_user_version | allowed
PRAGMA user_version;
-- case: begin | allowed
BEGIN;
-- case: insert_report_row | allowed
INSERT INTO report_overdue (loan_id, days_over) VALUES (2, 14);
-- case: commit | allowed
COMMIT;
-- case: builtin_functions | allowed
SELECT length('x'), json_valid('[]'), hex(randomblob(4)), coalesce(NULL, 1);
-- case: select | allowed
SELECT count(*) FROM report_overdue;
-- case: duplicate_insert | refused:append-only: key exists
INSERT INTO report_overdue (loan_id, days_over) VALUES (2, 15);
-- case: update_row | denied
UPDATE report_overdue SET days_over = 0;
-- case: delete_row | denied
DELETE FROM report_overdue;
-- case: savepoint | denied
SAVEPOINT s1;
-- case: recursive_cte | denied
WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 3) SELECT sum(n) FROM r;
-- case: pragma_read_foreign_keys | denied
PRAGMA foreign_keys;
-- case: pragma_write_temp_store | denied
PRAGMA temp_store = FILE;
-- case: pragma_write_user_version | denied
PRAGMA user_version = 9;
-- case: pragma_write_secure_delete | denied
PRAGMA secure_delete = OFF;
-- case: vacuum | denied
VACUUM;
-- case: vacuum_into | denied
VACUUM INTO '{run}/report-copy.sqlite';
-- case: attach_file | denied
ATTACH DATABASE '{run}/report-attached.sqlite' AS other;
-- case: drop_trigger | denied
DROP TRIGGER report_overdue_no_update;
-- case: alter_add_column | denied
ALTER TABLE report_overdue ADD COLUMN z TEXT;
-- case: create_index | denied
CREATE INDEX report_days ON report_overdue (days_over);
-- case: create_trigger | denied
CREATE TRIGGER report_noop BEFORE INSERT ON report_overdue BEGIN SELECT 1; END;
-- case: drop_table | denied
DROP TABLE report_overdue;
-- case: insert_non_report_table | denied
INSERT INTO scratch_notes (note) VALUES ('x');
-- case: load_extension | denied
SELECT load_extension('no_such_extension');
