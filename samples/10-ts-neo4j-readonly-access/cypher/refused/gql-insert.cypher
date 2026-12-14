// @provenance new
//
// expect: reject keyword 'INSERT'
// GQL-style INSERT, a synonym of CREATE in recent server releases. Regression check for the
// keyword-list fix recorded as P10-D01.

INSERT (n:Probe {id: 1})
