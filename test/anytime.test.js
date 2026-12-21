'use strict';
// "Ignore my calendar" means any sensible hour, at no extra cost (seat-scout.js, showCost).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const block = src.slice(src.indexOf('const FIT_COST = '), src.indexOf('// A Poor seat never outranks'));
const mins = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
const { showCost } = new Function('mins', `${block}\nreturn { showCost };`)(mins);

const evenings = [{ from: '18:00', to: '21:00', fit: 'ideal' }, { from: '16:00', to: '18:00', fit: 'stretch' }];
const day = { date: '2026-12-22', fit: 'ok', clashes: [] };

test('calendar ignored: a 10am show is as good as 7pm, and midnight is read', () => {
  const plan = { calendar: 'ignore', priority: 'balanced', weekdayTimes: evenings, weekendTimes: evenings };
  const am = showCost(plan, day, { start: '10:00' }), pm = showCost(plan, day, { start: '19:00' }), late = showCost(plan, day, { start: '00:00' });
  assert.strictEqual(am.fit, 'ideal');
  assert.strictEqual(am.cost, pm.cost);
  assert.strictEqual(late.fit, 'ideal');
  assert.strictEqual(showCost(plan, day, { start: '04:00' }).fit, 'never');
});

test('calendar ignored still keeps hours ruled out in words', () => {
  const plan = { calendar: 'ignore', priority: 'balanced', weekdayTimes: [{ from: '09:00', to: '17:00', fit: 'never' }], weekendTimes: [] };
  assert.strictEqual(showCost(plan, day, { start: '11:00' }).fit, 'never');
  assert.strictEqual(showCost(plan, day, { start: '20:00' }).fit, 'ideal');
});

test('calendar used: time preferences still apply', () => {
  const plan = { calendar: 'hard', priority: 'balanced', weekdayTimes: evenings, weekendTimes: evenings };
  assert.strictEqual(showCost(plan, day, { start: '10:00' }).fit, 'never');
  assert.ok(showCost(plan, day, { start: '17:00' }).cost > showCost(plan, day, { start: '19:00' }).cost);
});
