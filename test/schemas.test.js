'use strict';
// Every answer format the app asks for is one the invite-code server accepts:
// it refuses unknown top-level fields, which would stop friends' searches.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const src = read('seat-scout.js');
const { SCHEMAS } = new Function(`${read('proxy-worker.js').replace(/export default/, 'const worker =')}\nreturn { SCHEMAS };`)();

test('the server accepts every schema in the app', () => {
  const found = [...src.matchAll(/^const (\w+_SCHEMA) = \{\s*type: 'object', additionalProperties: false,\s*required: \[([^\]]*)\]/gm)];
  assert.deepStrictEqual(found.map((m) => m[1]).sort(), ['ANSWER_SCHEMA', 'PLAN_SCHEMA', 'ROUTE_SCHEMA', 'TITLE_SCHEMA']);
  for (const [, name, req] of found) {
    const fields = req.replace(/['\s]/g, '').split(',').filter(Boolean).sort().join(',');
    assert.ok(SCHEMAS.includes(fields), `${name}: ${fields}`);
  }
});
