// @provenance new
//
// Registry entry 'topLabels' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. The adapter clamps $limit and sends it as a driver Integer.

MATCH (n)
UNWIND labels(n) AS label
RETURN label, count(*) AS node_count
ORDER BY node_count DESC, label
LIMIT $limit
