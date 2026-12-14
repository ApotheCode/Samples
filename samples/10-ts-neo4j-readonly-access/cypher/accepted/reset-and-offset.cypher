// @provenance new
//
// expect: accept
// SET inside reset_count and offset.

MATCH (n)
RETURN n.reset_count AS reset_count, n.offset AS offset ORDER BY offset LIMIT 10
