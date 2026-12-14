// @provenance new
//
// Registry entry 'relationshipTypes' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. Procedure on the CALL allowlist.

CALL db.relationshipTypes() YIELD relationshipType
RETURN relationshipType
ORDER BY relationshipType
LIMIT 1000
