// @provenance new
//
// expect: accept
// START is blocked, STARTS WITH is a read operator.

MATCH (n) WHERE n.name STARTS WITH 'a'
RETURN n.name AS name ORDER BY name LIMIT 10
