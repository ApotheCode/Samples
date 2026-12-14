// @provenance new
//
// expect: reject keyword 'START'
// A property whose whole name is a blocked keyword.

MATCH (n) RETURN n.start AS start_time ORDER BY start_time LIMIT 10
