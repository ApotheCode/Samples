// @provenance new
//
// expect: reject semicolon
// A semicolon inside a string literal.

MATCH (n) WHERE n.note = 'a; b' RETURN count(n) AS c
