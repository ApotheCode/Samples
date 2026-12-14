// @provenance new
//
// expect: reject keyword 'CREATE'
// A line comment ends at the newline; the statement continues after it.

MATCH (n) RETURN n // read only
CREATE (m)
