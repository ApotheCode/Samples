// @provenance new
//
// expect: reject CALL without an allowlisted procedure
// A comment between CALL and the name makes the CALL unreadable to the allowlist check,
// so it is refused rather than guessed at.

CALL /* x */ db.createLabel('Probe')
