// @provenance new
//
// expect: reject keyword 'CREATE'
// Comments are not stripped, so a keyword in a comment is refused.

MATCH (n) /* CREATE */ RETURN count(n) AS c
