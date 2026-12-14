// @provenance new
//
// Registry entry 'labelCounts' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. One bounded pass; no per-label interpolation.

MATCH (n)
UNWIND labels(n) AS label
RETURN label, count(*) AS node_count
ORDER BY label
LIMIT 500
