// @provenance new
//
// expect: reject CALL without an allowlisted procedure
// A CALL { } subquery can contain anything; it is refused whatever it contains.

CALL { MATCH (n) RETURN n } RETURN 1
