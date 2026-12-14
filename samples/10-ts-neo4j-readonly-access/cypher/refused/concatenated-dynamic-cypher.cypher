// @provenance new
//
// expect: reject namespaced function 'apoc.cypher.runfirstcolumnsingle'
// A plugin FUNCTION that runs a Cypher string assembled by concatenation: no keyword appears
// whole, so only the namespaced-function allowlist stops it. Regression check for P10-D02.

RETURN apoc.cypher.runFirstColumnSingle('CRE' + 'ATE (n) RETURN n', {}) AS created
