// @provenance new
//
// expect: reject namespaced function 'apoc.cypher.runfirstcolumnsingle'
// Whitespace and comments around the dots are removed before the allowlist lookup (P10-D02).

RETURN apoc /* x */ . cypher . runFirstColumnSingle ('RETURN 1', {}) AS x
