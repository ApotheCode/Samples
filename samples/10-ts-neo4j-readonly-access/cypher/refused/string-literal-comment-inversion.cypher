// @provenance new
//
// expect: reject keyword 'CREATE'
// A naive comment stripper would remove everything from the '/*' inside the first string to
// the '*/' inside the second, hiding a real CREATE. The raw-text scan sees it.

MATCH (n) WHERE n.x = '/*' CREATE (m) RETURN '*/'
