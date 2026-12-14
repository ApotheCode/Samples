// @provenance new
//
// expect: reject keyword 'LOAD'
// LOAD CSV reads files and is usually followed by writes.

LOAD CSV FROM 'file:///rows.csv' AS row RETURN row
