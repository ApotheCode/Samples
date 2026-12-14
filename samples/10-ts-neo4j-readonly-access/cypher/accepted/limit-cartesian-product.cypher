// @provenance new
//
// expect: accept
// LIMIT OF THE GUARD: it is not a cost control. A cartesian product is read-only; bounding it
// is the job of the transaction timeout and of registry review.

MATCH (a), (b) RETURN count(*) AS pairs
