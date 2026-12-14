-- @provenance sanitised-adaptation
-- @origin python-data-engine
-- @changes M-12-16

-- Migration 0002: reservations, a shelf mark on items, and the end of the
-- periodicals restriction.
--
-- The migrator policy built from this file allows exactly: creating the table,
-- index and trigger named here (and the table's own sqlite_autoindex_*),
-- ADD COLUMN on items, and dropping items_restrict_periodicals. Renaming or
-- dropping a column, dropping any other trigger, and DDL on any other name stay
-- denied on the same connection.

CREATE TABLE reservations (
  reservation_id INTEGER PRIMARY KEY,
  item_id        INTEGER NOT NULL REFERENCES items (item_id),
  member_id      INTEGER NOT NULL REFERENCES members (member_id),
  placed_on      TEXT NOT NULL CHECK (date(placed_on) IS placed_on),
  UNIQUE (item_id, member_id)
) STRICT;
CREATE INDEX reservations_member ON reservations (member_id);
CREATE TRIGGER reservations_gate BEFORE INSERT ON reservations BEGIN
  SELECT RAISE(ABORT, 'gate: closed') WHERE lib_gate() IS NOT 1;
END;

ALTER TABLE items ADD COLUMN shelf_mark TEXT CHECK (shelf_mark IS NULL OR length(shelf_mark) <= 16);

DROP TRIGGER items_restrict_periodicals;
