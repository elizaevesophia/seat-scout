'use strict';
// Guessing which days to load while Claude plans (seat-scout.js, "guess").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const between = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };
const G = new Function(`const pad = (n) => String(n).padStart(2, '0'), POOL_SIZE = 3;
${between('const ymd = ', 'const hm = ')}${between('const mins = ', 'const wk = ')}${between('function dateAt', '\n\n')}
${between('// ---- guess begin', '// ---- guess end')}
return { guessDays, busyMinutes, opensInText, loadAhead };`)();
const FRI = new Date(2026, 11, 25, 13, 53);
const guess = (t, cal = '', o) => G.guessDays(t, FRI, cal, o);

test('next week: the evenings with room, as the real search on Dec 25 chose', () => {
  const cal = ['Mon 2026-12-28 17:30-18:00: Canceled: call', 'Tue 2026-12-29 12:00-20:00: Block', 'Tue 2026-12-29 19:00-21:00: Dinner',
    'Wed 2026-12-30 19:30-22:30: Play', 'Fri 2027-01-01 15:00-20:00: Party', 'Fri 2027-01-01 21:00-04:00: Show', 'Sun 2027-01-03 19:30-21:30: Spa',
    'Mon 2026-12-28 all day to 2026-12-29: Holiday'].join('\n');
  assert.deepStrictEqual(guess('The Hunger Games: Sunrise on the Reaping, anytime next week', cal).sort(), ['2026-12-28', '2026-12-31', '2027-01-02', '2027-01-03']);
  assert.strictEqual(G.busyMinutes(cal, '2027-01-01'), 240, 'an event past midnight counts to the end of the evening');
});
test('days and dates named in the message', () => {
  assert.deepStrictEqual(guess('Dune tonight'), ['2026-12-25']);
  assert.deepStrictEqual(guess('Dune tomorrow or Sunday'), ['2026-12-26', '2026-12-27']);
  assert.deepStrictEqual(guess('Dune next Friday'), ['2026-12-25', '2027-01-01']);
  assert.deepStrictEqual(guess('Dune on 1/2'), ['2027-01-02']);
  assert.deepStrictEqual(guess('Dune January 2nd'), ['2027-01-02']);
  assert.deepStrictEqual(guess('Dune this weekend').sort(), ['2026-12-25', '2026-12-26', '2026-12-27']);
  assert.deepStrictEqual(guess('Dune 13/45'), guess('Dune'), 'not a date');
});
test('nothing said: two days soon, the last plan’s days for a follow-up, or the opening', () => {
  assert.deepStrictEqual(guess('Dune'), ['2026-12-25', '2026-12-26']);
  assert.deepStrictEqual(G.guessDays('Dune', new Date(2026, 11, 25, 22, 0), ''), ['2026-12-26', '2026-12-27'], 'late: not today');
  assert.deepStrictEqual(guess('closer seats are fine', '', { prior: ['2026-12-20', '2027-01-02', '2026-12-28'] }), ['2027-01-02', '2026-12-28']);
  assert.deepStrictEqual(guess('the new avatar', '', { opens: '2027-02-05' }), ['2027-02-05', '2027-02-06']);
  assert.strictEqual(G.opensInText('Pendulum with Sam', [{ title: 'Pendulum: Reborn', release: '2027-02-05' }]), '2027-02-05');
  assert.strictEqual(G.opensInText('Dune', [{ title: 'It', release: '2027-02-05' }]), '');
});
test('loading ahead stops at the plan, and at a bot check', async () => {
  let n = 0;
  await G.loadAhead([1, 2, 3, 4, 5, 6, 7], () => n >= 4, async () => { n++; });
  assert.ok(n >= 4 && n <= 6);
  n = 0;
  await G.loadAhead([1, 2, 3, 4, 5, 6, 7], () => false, async () => { n++; throw new Error('bot check'); });
  assert.ok(n <= 3);
});
