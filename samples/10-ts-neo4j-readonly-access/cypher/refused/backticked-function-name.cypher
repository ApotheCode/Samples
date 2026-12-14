// @provenance new
//
// expect: reject namespaced function 'apoc.cypher.runfirstcolumnsingle'
// Backtick-quoted name segments are unquoted before the allowlist lookup (P10-D02).

RETURN `apoc`.`cypher`.runFirstColumnSingle('MATCH (n) RETURN n', {}) AS x
