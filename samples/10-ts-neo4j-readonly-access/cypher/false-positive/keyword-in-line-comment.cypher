// @provenance new
//
// expect: reject keyword 'REMOVE'
// Comments are not stripped.

MATCH (n)
// remove duplicates later
RETURN count(n) AS c
