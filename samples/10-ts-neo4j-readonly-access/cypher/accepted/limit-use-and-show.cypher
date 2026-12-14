// @provenance new
//
// expect: accept
// LIMIT OF THE GUARD: it is not a scope control. USE and SHOW are not mutations, so this
// passes; only the registry keeps such text out of the adapter.

USE system SHOW USERS YIELD user RETURN user ORDER BY user LIMIT 10
