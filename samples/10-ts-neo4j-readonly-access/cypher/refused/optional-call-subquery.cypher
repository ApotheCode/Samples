// @provenance new
//
// expect: reject CALL without an allowlisted procedure
// Scoped OPTIONAL CALL subquery.

MATCH (n) OPTIONAL CALL (n) { RETURN 1 AS one } RETURN n
