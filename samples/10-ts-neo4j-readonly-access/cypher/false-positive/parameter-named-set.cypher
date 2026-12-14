// @provenance new
//
// expect: reject keyword 'SET'
// A parameter whose whole name is a blocked keyword.

MATCH (n) WHERE n.group IN $set RETURN count(n) AS c
