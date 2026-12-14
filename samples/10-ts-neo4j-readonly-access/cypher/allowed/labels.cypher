// @provenance new
//
// Registry entry 'labels' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. Procedure on the CALL allowlist.

CALL db.labels() YIELD label
RETURN label
ORDER BY label
LIMIT 1000
