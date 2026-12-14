// @provenance new
//
// expect: accept
// CREATE inside longer identifiers is not the keyword.

MATCH (n) WHERE n.created_at > $since
RETURN n.created_at AS created_at ORDER BY created_at LIMIT 10
