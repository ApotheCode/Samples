// @provenance new
//
// expect: accept
// DROP and MERGE inside longer identifiers.

MATCH (n) WHERE n.dropped_at IS NULL AND n.merged = false RETURN count(n) AS live
