'use strict';
// What the catalog lists: event copies fold into the film; mystery screenings are left out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const pick = (a, b) => src.slice(src.indexOf(a), src.indexOf(b));
const { withoutEventCopies } = new Function('watchNorm',
  `${pick('const EVENT_WORDS', 'function catalogView')}\nreturn { withoutEventCopies };`)((t) => t.toLowerCase().replace(/[^a-z0-9 ]+/g, '').trim());

test('mystery screenings are not listed; real films and their event copies behave as before', () => {
  const got = withoutEventCopies(['AMC Scream Unseen: December 21', 'Mystery Movie Monday', 'Pendulum', 'Pendulum Special Q&A with director', 'The Unseen Hand of God', 'Unseen']
    .map((title) => ({ title }))).map((x) => x.title);
  assert.deepStrictEqual(got, ['Pendulum', 'The Unseen Hand of God', 'Unseen'], 'a real film named Unseen stays');
});
