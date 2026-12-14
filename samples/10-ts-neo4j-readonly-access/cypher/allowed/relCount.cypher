// @provenance new
//
// Registry entry 'relCount' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. Single row.

MATCH ()-[r]->()
RETURN count(r) AS rel_count
