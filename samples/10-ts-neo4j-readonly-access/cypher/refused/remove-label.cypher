// @provenance new
//
// expect: reject keyword 'REMOVE'
// Label removal.

MATCH (n:Probe) REMOVE n:Probe RETURN n
