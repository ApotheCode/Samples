// @provenance new
//
// expect: reject procedure 'apoc.cypher.doit'
// A plugin procedure that runs arbitrary Cypher.

CALL apoc.cypher.doIt('RETURN 1', {})
