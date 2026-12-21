'use strict';
// Ways to widen a search that came up short (seat-scout.js, broadenChips).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const block = src.slice(src.indexOf('// ---- tradeoffs begin'), src.indexOf('// ---- tradeoffs end'));
const { broadenChips, mergeChips } = new Function('P', 'mins', `${block}\nreturn { broadenChips, mergeChips };`)({}, () => 0);

const plan = { calendar: 'hard', frontRows: 'never', groupSize: 1, dolby: 'preferred', format: '' };
const labels = (xs) => xs.map((x) => x.label);

test('not listed anywhere: widen the dates, not the times or seats', () => {
  const c = broadenChips(plan, { movie: 'Behemoth!', found: 0, theatersChecked: 6, allTheaters: 7, onList: false, opens: '2027-03-20' });
  assert.deepStrictEqual(labels(c), ['From opening day 3/20', 'Look further out', 'Check every theater', '+ Save to To watch']);
  assert.strictEqual(c[3].ask, 'add Behemoth! to my list');
});

test('listed but only at ruled-out times: loosen the times and the calendar', () => {
  const c = labels(broadenChips(plan, { movie: 'X', found: 12, inWindow: 0, fit: 0, good: 0, theatersChecked: 7, allTheaters: 7 }));
  assert.deepStrictEqual(c, ['Any time of day', 'Ignore my calendar', 'More days']);
});

test('fits but no good seats: closer seats, split the group', () => {
  const c = labels(broadenChips({ ...plan, calendar: 'cost', groupSize: 3 }, { movie: 'X', found: 9, inWindow: 6, fit: 6, good: 0, theatersChecked: 3, allTheaters: 7 }));
  assert.deepStrictEqual(c, ['Closer seats OK', 'Seats can split', 'More days', 'Check every theater']);
});

test('Dolby required and none at those times: any format', () => {
  assert.ok(labels(broadenChips({ ...plan, dolby: 'required' }, { found: 5, inWindow: 4, fit: 0, theatersChecked: 7, allTheaters: 7 })).includes('Any format'));
});

test('merged without repeats, ours first', () => {
  const m = mergeChips([{ label: 'More days', ask: 'a' }], [{ label: 'More Days!', ask: 'b' }, { label: 'Try IMAX', ask: 'c' }]);
  assert.deepStrictEqual(labels(m), ['More days', 'Try IMAX']);
});
