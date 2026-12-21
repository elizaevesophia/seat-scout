'use strict';
// Ignoring the calendar frees the hour but keeps its natural weight (seat-scout.js, showCost).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const block = src.slice(src.indexOf('const FIT_COST = '), src.indexOf('// A Poor seat never outranks'));
const mins = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
const { showCost } = new Function('mins', `${block}\nreturn { showCost };`)(mins);

const flexible = [{ from: '12:00', to: '21:30', fit: 'ideal' }, { from: '10:30', to: '12:00', fit: 'fine' }, { from: '09:00', to: '10:30', fit: 'stretch' }];
const evenings = [{ from: '18:00', to: '21:00', fit: 'ideal' }];
const day = { date: '2026-12-22', fit: 'good', clashes: [] };

test('calendar ignored: 10am is in play but costs a little more than noon', () => {
  const plan = { calendar: 'ignore', priority: 'seats', weekdayTimes: flexible, weekendTimes: flexible };
  const am = showCost(plan, day, { start: '10:00' }), noon = showCost(plan, day, { start: '12:00' });
  assert.strictEqual(am.fit, 'stretch');
  assert.ok(am.cost > noon.cost);
  assert.ok(am.cost - noon.cost < 0.1, 'a small cost: a clearly better seat still wins');
});

test('calendar ignored: an hour outside the bands is a stretch, not hidden', () => {
  const plan = { calendar: 'ignore', priority: 'balanced', weekdayTimes: evenings, weekendTimes: evenings };
  assert.strictEqual(showCost(plan, day, { start: '11:00' }).fit, 'stretch');
  assert.strictEqual(showCost(plan, day, { start: '04:00' }).fit, 'never');
});

test('calendar used: hours outside the bands stay out', () => {
  const plan = { calendar: 'hard', priority: 'balanced', weekdayTimes: evenings, weekendTimes: evenings };
  assert.strictEqual(showCost(plan, day, { start: '10:00' }).fit, 'never');
});

test('cost parts are reported for the trade-off check', () => {
  const plan = { calendar: 'hard', priority: 'balanced', weekdayTimes: evenings, weekendTimes: evenings };
  assert.deepStrictEqual(showCost(plan, day, { start: '19:00' }, 2).parts, { time: 0, day: 0.03, place: 0.04 });
});
