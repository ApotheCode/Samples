// @provenance new
//
// expect: reject namespaced function 'point.distance'
// Built-in namespaced functions need an explicit ALLOWED_FUNCTIONS entry.

MATCH (n) RETURN point.distance(n.location, $origin) AS d ORDER BY d LIMIT 10
