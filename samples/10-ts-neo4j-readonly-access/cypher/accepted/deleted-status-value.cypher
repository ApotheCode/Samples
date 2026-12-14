// @provenance new
//
// expect: accept
// DELETE inside a longer word, in a string literal.

MATCH (n) WHERE n.status = 'deleted' RETURN count(n) AS deleted_count
