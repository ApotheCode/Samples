// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-10-06, M-10-07

/**
 * Fixed read-only query registry: the ONLY Cypher the adapter can execute.
 *
 * Invariants (tested):
 *  - every entry passes assertReadOnlyCypher;
 *  - every entry equals, token for token, its reviewed copy in cypher/allowed/<name>.cypher, and every file there has
 *    an entry;
 *  - every entry that can return more than one row carries an explicit literal or parameterised LIMIT (a server-side
 *    row bound; client truncation is the second layer). SHOW commands cannot take parameters, so their LIMITs are fixed
 *    literals. The registry contains NO runtime string interpolation;
 *  - every multi-row entry has a deterministic ORDER BY;
 *  - integer params are declared 'int' so the adapter marshals them through the driver's int(). A plain JavaScript
 *    number is sent as a float, and the server rejects a float in `LIMIT $x`.
 *
 * `scope: 'server'` entries run once per server against the `system` database (metadata, readable inside a managed
 * read transaction); `scope: 'database'` entries run against the profile's database.
 *
 * Labels, relationship types and property values are database-controlled text: they are passed as parameters and
 * compared as values, never spliced into the Cypher.
 */

export type ParamType = 'string' | 'int' | 'string[]';

export interface RegistryEntry {
  cypher: string;
  scope: 'server' | 'database';
  params: Record<string, ParamType>;
}

export const READ_QUERY_REGISTRY: Readonly<Record<string, RegistryEntry>> = Object.freeze({
  ping: {
    cypher: 'RETURN 1 AS ok',
    scope: 'database',
    params: {},
  },
  showDatabases: {
    cypher:
      'SHOW DATABASES YIELD name, currentStatus, default ' +
      'RETURN name, currentStatus, default ORDER BY name LIMIT 500',
    scope: 'server',
    params: {},
  },
  labels: {
    cypher: 'CALL db.labels() YIELD label RETURN label ORDER BY label LIMIT 1000',
    scope: 'database',
    params: {},
  },
  relationshipTypes: {
    cypher:
      'CALL db.relationshipTypes() YIELD relationshipType ' +
      'RETURN relationshipType ORDER BY relationshipType LIMIT 1000',
    scope: 'database',
    params: {},
  },
  nodeCount: {
    cypher: 'MATCH (n) RETURN count(n) AS node_count',
    scope: 'database',
    params: {},
  },
  relCount: {
    cypher: 'MATCH ()-[r]->() RETURN count(r) AS rel_count',
    scope: 'database',
    params: {},
  },
  labelCounts: {
    // Single bounded pass; no per-label string interpolation.
    cypher:
      'MATCH (n) UNWIND labels(n) AS label ' +
      'RETURN label, count(*) AS node_count ORDER BY label LIMIT 500',
    scope: 'database',
    params: {},
  },
  showIndexes: {
    cypher:
      'SHOW INDEXES YIELD name, type, entityType, labelsOrTypes, properties ' +
      'RETURN name, type, entityType, labelsOrTypes, properties ORDER BY name LIMIT 500',
    scope: 'database',
    params: {},
  },
  showConstraints: {
    cypher:
      'SHOW CONSTRAINTS YIELD name, type, entityType, labelsOrTypes, properties ' +
      'RETURN name, type, entityType, labelsOrTypes, properties ORDER BY name LIMIT 500',
    scope: 'database',
    params: {},
  },
  // Parameterised entries: one of each parameter type.
  labelNodeCount: {
    cypher: 'MATCH (n) WHERE $label IN labels(n) RETURN count(n) AS node_count',
    scope: 'database',
    params: { label: 'string' },
  },
  topLabels: {
    cypher:
      'MATCH (n) UNWIND labels(n) AS label ' +
      'RETURN label, count(*) AS node_count ORDER BY node_count DESC, label LIMIT $limit',
    scope: 'database',
    params: { limit: 'int' },
  },
  nodesByElementIds: {
    cypher:
      'MATCH (n) WHERE elementId(n) IN $ids ' +
      'RETURN elementId(n) AS element_id, labels(n) AS node_labels ' +
      'ORDER BY element_id LIMIT $limit',
    scope: 'database',
    params: { ids: 'string[]', limit: 'int' },
  },
});

export type RegistryQueryName = keyof typeof READ_QUERY_REGISTRY;
