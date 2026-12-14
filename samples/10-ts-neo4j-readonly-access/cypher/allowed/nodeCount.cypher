// @provenance new
//
// Registry entry 'nodeCount' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. Single row.

MATCH (n)
RETURN count(n) AS node_count
