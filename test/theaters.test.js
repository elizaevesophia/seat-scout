'use strict';
// Lincoln Square is on every search unless the user ruled it out (seat-scout.js, dayTheaters).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const block = src.slice(src.indexOf('const ALWAYS_CHECK = '), src.indexOf('// [format, pattern matched'));
const { dayTheaters } = new Function(`${block}\nreturn { dayTheaters };`)();
const LS = 'amc-lincoln-square-13';

test('a downtown-only plan still checks Lincoln Square, last', () => {
  const day = { theaters: ['amc-village-7', 'amc-19th-st-east-6', 'amc-kips-bay-15', 'amc-empire-25', 'amc-34th-street-14'] };
  assert.deepStrictEqual(dayTheaters({ theatersOut: [] }, day), [...day.theaters, LS]);
});

test('the plan’s own place for it is kept, without a repeat', () => {
  const day = { theaters: [LS, 'amc-empire-25'] };
  assert.deepStrictEqual(dayTheaters({ theatersOut: [] }, day), day.theaters);
});

test('ruled out by the user: stays out', () => {
  assert.deepStrictEqual(dayTheaters({ theatersOut: [LS] }, { theaters: ['amc-kips-bay-15'] }), ['amc-kips-bay-15']);
});

test('a plan saved before theatersOut existed still works', () => {
  assert.deepStrictEqual(dayTheaters({}, { theaters: ['amc-village-7'] }), ['amc-village-7', LS]);
});
