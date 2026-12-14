-- @provenance sanitised-adaptation
-- @origin python-data-engine
-- @changes M-12-15

-- Migration 0001: the lending-library schema (an invented example domain).
--
-- Applied by the migrator role, which may create exactly the names this file
-- creates (sqlguard.migrations.ddl_names). Day-to-day writes then go through the
-- clerk role, whose authorizer allows INSERT into these tables and UPDATE of
-- loans.returned_on only. The triggers below are the second line of defence:
-- they hold even for a connection whose authorizer has been bypassed.
--
--   *_gate               refuse any INSERT from a connection that has not
--                        registered lib_gate() (only governed writers do);
--   *_no_delete          refuse DELETE; with recursive_triggers ON they also
--                        refuse the hidden delete of INSERT OR REPLACE, which the
--                        authorizer sees only as an INSERT;
--   *_no_update          refuse UPDATE of append-only tables;
--   loans_return_only    the one permitted loan update: setting returned_on once;
--   members_anonymise_only  the one permitted member update: anonymising the
--                        member the erasure connection was opened for;
--   *_audit_*            write the audit trail from inside the same statement;
--   items_restrict_periodicals  a temporary restriction that migration 0002 drops.

CREATE TABLE members (
  member_id    INTEGER PRIMARY KEY,
  member_code  TEXT NOT NULL UNIQUE CHECK (member_code GLOB 'M[0-9][0-9][0-9][0-9]'),
  display_name TEXT CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 80),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'anonymised')),
  joined_on    TEXT NOT NULL CHECK (date(joined_on) IS joined_on),
  CHECK ((status = 'anonymised') = (display_name IS NULL))
) STRICT;

CREATE TABLE items (
  item_id  INTEGER PRIMARY KEY,
  barcode  TEXT NOT NULL UNIQUE CHECK (length(barcode) = 12 AND barcode NOT GLOB '*[^0-9]*'),
  title    TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  kind     TEXT NOT NULL CHECK (kind IN ('book', 'disc', 'periodical')),
  added_on TEXT NOT NULL CHECK (date(added_on) IS added_on)
) STRICT;

CREATE TABLE loans (
  loan_id     INTEGER PRIMARY KEY,
  item_id     INTEGER NOT NULL REFERENCES items (item_id),
  member_id   INTEGER NOT NULL REFERENCES members (member_id),
  lent_on     TEXT NOT NULL CHECK (date(lent_on) IS lent_on),
  due_on      TEXT NOT NULL CHECK (date(due_on) IS due_on),
  returned_on TEXT CHECK (returned_on IS NULL OR date(returned_on) IS returned_on),
  CHECK (due_on > lent_on),
  CHECK (returned_on IS NULL OR returned_on >= lent_on)
) STRICT;

-- At most one open loan per item; closed loans are history.
CREATE UNIQUE INDEX loans_one_open_per_item ON loans (item_id) WHERE returned_on IS NULL;
CREATE INDEX loans_member ON loans (member_id, returned_on);

CREATE TABLE audit_log (
  audit_id   INTEGER PRIMARY KEY,
  actor      TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 40),
  action     TEXT NOT NULL CHECK (action IN ('loan_opened', 'loan_closed', 'member_anonymised')),
  subject_id INTEGER NOT NULL
) STRICT;
CREATE INDEX audit_log_subject ON audit_log (action, subject_id);

-- Gates: only a governed writer registers lib_gate().
CREATE TRIGGER members_gate BEFORE INSERT ON members BEGIN
  SELECT RAISE(ABORT, 'gate: closed') WHERE lib_gate() IS NOT 1;
END;
CREATE TRIGGER items_gate BEFORE INSERT ON items BEGIN
  SELECT RAISE(ABORT, 'gate: closed') WHERE lib_gate() IS NOT 1;
END;
CREATE TRIGGER loans_gate BEFORE INSERT ON loans BEGIN
  SELECT RAISE(ABORT, 'gate: closed') WHERE lib_gate() IS NOT 1;
  SELECT RAISE(ABORT, 'gate: foreign_keys off') WHERE (SELECT foreign_keys FROM pragma_foreign_keys) IS NOT 1;
END;
CREATE TRIGGER audit_log_gate BEFORE INSERT ON audit_log BEGIN
  SELECT RAISE(ABORT, 'gate: closed') WHERE lib_gate() IS NOT 1;
END;

-- Append-only guards.
CREATE TRIGGER members_no_delete BEFORE DELETE ON members BEGIN SELECT RAISE(ABORT, 'append-only: delete'); END;
CREATE TRIGGER items_no_delete BEFORE DELETE ON items BEGIN SELECT RAISE(ABORT, 'append-only: delete'); END;
CREATE TRIGGER loans_no_delete BEFORE DELETE ON loans BEGIN SELECT RAISE(ABORT, 'append-only: delete'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'append-only: delete'); END;
CREATE TRIGGER items_no_update BEFORE UPDATE ON items BEGIN SELECT RAISE(ABORT, 'append-only: update'); END;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'append-only: update'); END;

CREATE TRIGGER loans_return_only BEFORE UPDATE ON loans BEGIN
  SELECT RAISE(ABORT, 'loans: only a return may update a loan') WHERE NOT (
    OLD.returned_on IS NULL AND NEW.returned_on IS NOT NULL
    AND NEW.loan_id = OLD.loan_id AND NEW.item_id = OLD.item_id AND NEW.member_id = OLD.member_id
    AND NEW.lent_on = OLD.lent_on AND NEW.due_on = OLD.due_on
    AND lib_gate() IS 1);
END;

CREATE TRIGGER members_anonymise_only BEFORE UPDATE ON members BEGIN
  SELECT RAISE(ABORT, 'erasure: only the target member may be anonymised') WHERE NOT (
    OLD.status = 'active' AND NEW.status = 'anonymised' AND NEW.display_name IS NULL
    AND NEW.member_id = OLD.member_id AND NEW.member_code = OLD.member_code AND NEW.joined_on = OLD.joined_on
    AND lib_gate() IS 1 AND lib_erasure_target() IS OLD.member_id);
END;

-- The audit trail, written inside the statement that changes the row.
CREATE TRIGGER loans_audit_open AFTER INSERT ON loans BEGIN
  INSERT INTO audit_log (actor, action, subject_id) VALUES (lib_actor(), 'loan_opened', NEW.loan_id);
END;
CREATE TRIGGER loans_audit_close AFTER UPDATE OF returned_on ON loans BEGIN
  INSERT INTO audit_log (actor, action, subject_id) VALUES (lib_actor(), 'loan_closed', NEW.loan_id);
END;
CREATE TRIGGER members_audit_anonymise AFTER UPDATE OF status ON members WHEN NEW.status = 'anonymised' BEGIN
  INSERT INTO audit_log (actor, action, subject_id) VALUES (lib_actor(), 'member_anonymised', NEW.member_id);
END;

-- Removed by migration 0002.
CREATE TRIGGER items_restrict_periodicals BEFORE INSERT ON items WHEN NEW.kind = 'periodical' BEGIN
  SELECT RAISE(ABORT, 'restricted: periodicals are not catalogued yet');
END;
