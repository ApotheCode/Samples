// @provenance new
//
// expect: reject keyword 'SET'
// Property update.

MATCH (n) SET n.flag = true RETURN n
