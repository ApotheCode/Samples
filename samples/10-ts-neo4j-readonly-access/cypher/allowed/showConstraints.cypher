// @provenance new
//
// Registry entry 'showConstraints' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. SHOW takes no parameters, so the LIMIT is a literal.

SHOW CONSTRAINTS YIELD name, type, entityType, labelsOrTypes, properties
RETURN name, type, entityType, labelsOrTypes, properties
ORDER BY name
LIMIT 500
