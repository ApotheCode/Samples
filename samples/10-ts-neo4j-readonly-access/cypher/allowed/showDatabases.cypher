// @provenance new
//
// Registry entry 'showDatabases' (scope: server). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. Run against the system database.

SHOW DATABASES YIELD name, currentStatus, default
RETURN name, currentStatus, default
ORDER BY name
LIMIT 500
