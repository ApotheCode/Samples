// @provenance new
//
// Registry entry 'nodesByElementIds' (scope: database). Reviewed copy: test/scenarios/corpus.ts checks that it equals the
// registry text token for token. $ids is capped at maxRows entries by the adapter.

MATCH (n)
WHERE elementId(n) IN $ids
RETURN elementId(n) AS element_id, labels(n) AS node_labels
ORDER BY element_id
LIMIT $limit
