// @provenance new
//
// expect: reject CALL without an allowlisted procedure
// An allowed procedure written with quoted segments is unreadable to the CALL check.

CALL `db`.`labels`() YIELD label RETURN label ORDER BY label LIMIT 10
