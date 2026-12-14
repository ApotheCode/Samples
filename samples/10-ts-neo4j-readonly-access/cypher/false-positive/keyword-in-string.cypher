// @provenance new
//
// expect: reject keyword 'DELETE'
// String literals are not stripped.

MATCH (n) WHERE n.action = 'delete' RETURN count(n) AS c
