// @provenance new
//
// Registry entry 'labelNodeCount' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. Single row; the label is a value parameter, never spliced.

MATCH (n)
WHERE $label IN labels(n)
RETURN count(n) AS node_count
