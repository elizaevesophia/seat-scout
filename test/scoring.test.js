'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { scoreSeats } = require('../src/scorer');
const { rankOptions, rejectShowtime } = require('../src/outing');
const { findSeatArray, seatMapFromJson, rowToIndex, kindFrom, to24h } = require('../src/amc');
const config = require('../config.json');
const fixture = require('../fixtures/sample-showtimes.json');

function grid(rows, cols, extra = () => ({})) {
  const seats = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      seats.push({ id: `${r}-${c}`, rowLabel: String(r), row: r, col: c, available: true, kind: 'standard', ...extra(r, c) });
  return { seats };
}

test('best seat is dead center, about half-way back', () => {
  const [best] = scoreSeats(grid(11, 11));
  assert.strictEqual(best.row, 5);
  assert.strictEqual(best.col, 5);
});

test('never suggests seats close to the screen', () => {
  const ranked = scoreSeats(grid(10, 10));
  assert.ok(ranked.every((s) => s.depth >= 0.3));
});

test('back and edge seats beat seats that are too close', () => {
  // Only the front rows and the back-corner are open.
  const map = grid(10, 10, (r, c) => ({ available: r <= 2 || (r === 9 && c === 0) }));
  const [best] = scoreSeats(map);
  assert.strictEqual(best.row, 9);
  assert.strictEqual(best.col, 0);
});

test('a seat further back beats one the same distance closer', () => {
  const map = grid(11, 11, (r, c) => ({ available: c === 5 && (r === 3 || r === 7) }));
  assert.strictEqual(scoreSeats(map)[0].row, 7);
});

test('accessibility and companion seats are never suggested', () => {
  const map = grid(11, 11, (r, c) => (r === 5 && c === 5 ? { kind: 'wheelchair' } : r === 5 && c === 4 ? { kind: 'companion' } : {}));
  const ranked = scoreSeats(map);
  assert.ok(ranked.every((s) => s.kind !== 'wheelchair' && s.kind !== 'companion'));
});

test('taken seats are skipped', () => {
  const map = grid(11, 11, (r, c) => ({ available: !(r === 5 && c === 5) }));
  assert.notStrictEqual(scoreSeats(map)[0].id, '5-5');
});

test('Dolby required filters out other formats', () => {
  const st = { formats: ['Digital'], startsAt: '2026-12-20T19:00', theatre: { slug: 'x' } };
  assert.strictEqual(rejectShowtime(st, { dolby: 'required' }), 'not Dolby');
  assert.strictEqual(rejectShowtime({ ...st, formats: ['Dolby Cinema'] }, { dolby: 'required' }), null);
});

test('time window and done-by (with ~20 min of previews)', () => {
  const st = { formats: [], startsAt: '2026-12-20T21:00', theatre: { slug: 'x' } };
  assert.match(rejectShowtime(st, { before: '20:30' }), /starts after/);
  assert.match(rejectShowtime(st, { doneBy: '23:30', runtimeMin: 140 }), /ends after/);
  assert.strictEqual(rejectShowtime(st, { doneBy: '23:30', runtimeMin: 120 }), null);
});

test('meeting Jeff & Kyle lifts Lincoln Square', () => {
  const without = rankOptions(fixture, {}, config);
  const withThem = rankOptions(fixture, { with: 'jeff-kyle' }, config);
  const ls = (r) => r.options.filter((o) => o.showtime.theatre.slug === 'amc-lincoln-square-13').length;
  assert.ok(ls(withThem) >= ls(without));
  assert.strictEqual(withThem.options[0].showtime.theatre.slug, 'amc-lincoln-square-13');
});

test('returns top 3, one per showtime when possible', () => {
  const { options } = rankOptions(fixture, {}, config);
  assert.strictEqual(options.length, 3);
  assert.strictEqual(new Set(options.map((o) => o.showtime.id)).size, 3);
});

test('fills from one showtime when it is the only one', () => {
  const { options } = rankOptions(fixture.slice(0, 1), {}, config);
  assert.strictEqual(options.length, 3);
});

test('AMC reader: finds seat arrays in unknown JSON shapes', () => {
  const seats = [];
  for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++)
    seats.push({ name: `${'ABCD'[r]}${c + 1}`, row: 'ABCD'[r], column: c, status: c === 2 ? 'Sold' : 'Available', type: r === 0 && c === 0 ? 'Wheelchair' : 'Recliner' });
  const payload = { data: { showtime: { auditorium: { layout: { seats } } } } };
  const map = seatMapFromJson(findSeatArray(payload));
  assert.strictEqual(map.seats.length, 20);
  assert.strictEqual(map.seats.find((s) => s.id === 'A1').kind, 'wheelchair');
  assert.strictEqual(map.seats.find((s) => s.id === 'B3').available, false);
  assert.strictEqual(map.seats.find((s) => s.id === 'D5').row, 3);
});

test('AMC reader helpers', () => {
  assert.strictEqual(rowToIndex('A'), 0);
  assert.strictEqual(rowToIndex('AA'), 26);
  assert.strictEqual(kindFrom('Companion Seat'), 'companion');
  assert.strictEqual(to24h('7:30pm'), '19:30');
  assert.strictEqual(to24h('12:05 AM'), '00:05');
});

const { LATE, EARLY } = require('../src/outing');
const show = (startsAt, extra = {}) => ({
  id: startsAt, formats: [], startsAt, theatre: { slug: 'x', name: 'X' },
  url: '', seatMap: grid(10, 10), ...extra,
});

test('never ends after 11:30pm when anything earlier qualifies', () => {
  // Sunday. 9:30pm + 20 min previews + 150 min estimate ends 12:20am.
  assert.strictEqual(rejectShowtime(show('2026-12-20T21:30'), {}, config), LATE);
  assert.strictEqual(rejectShowtime(show('2026-12-20T20:30'), {}, config), null); // ends 11:20
  const { options, rejected } = rankOptions([show('2026-12-20T19:00'), show('2026-12-20T22:30')], {}, config);
  assert.ok(options.every((o) => o.showtime.startsAt.endsWith('19:00')));
  assert.match(rejected[0].reason, /ends after 11:30pm/);
});

test('a late show is offered only when nothing earlier qualifies, and says so', () => {
  const { options } = rankOptions([show('2026-12-20T22:30')], {}, config);
  assert.ok(options.length > 0);
  assert.ok(options[0].reasons.some((r) => /nothing earlier qualified/.test(r)));
});

test('a known runtime is used for the end time', () => {
  assert.strictEqual(rejectShowtime(show('2026-12-20T21:30'), { runtimeMin: 95 }, config), null); // ends 11:25
});

test('after-midnight shows count as late', () => {
  assert.strictEqual(rejectShowtime(show('2026-12-20T00:15'), {}, config), LATE);
});

test('skips workday showtimes unless asked', () => {
  // 2026-12-16 is a Wednesday.
  assert.strictEqual(rejectShowtime(show('2026-12-16T14:00'), {}, config), 'during your workday');
  assert.strictEqual(rejectShowtime(show('2026-12-16T16:30'), {}, config), null); // 4:30pm is fine
  assert.strictEqual(rejectShowtime(show('2026-12-16T16:10'), {}, config), EARLY); // slightly early
  assert.strictEqual(rejectShowtime(show('2026-12-16T15:30'), {}, config), 'during your workday');
  assert.strictEqual(rejectShowtime(show('2026-12-16T14:00'), { duringWork: true }, config), null);
  // Saturday afternoon is fine.
  assert.strictEqual(rejectShowtime(show('2026-12-19T14:00'), {}, config), null);
});

test('workday shows are never used as a fallback', () => {
  const { options } = rankOptions([show('2026-12-16T13:00')], {}, config);
  assert.strictEqual(options.length, 0);
});

test('grades: great in the middle, good further back or off-center, never too close', () => {
  const ranked = scoreSeats(grid(11, 11));
  const at = (r, c) => ranked.find((s) => s.row === r && s.col === c);
  assert.strictEqual(at(5, 5).grade, 'great');
  assert.strictEqual(at(10, 5).grade, 'good');
  assert.strictEqual(at(5, 0).grade, 'not good'); // far edge
  assert.strictEqual(at(2, 5), undefined); // too close: never offered
});

test('party of 3: seats together, best block wins', () => {
  const [best] = scoreSeats(grid(11, 11), { groupSize: 3 });
  assert.deepStrictEqual(best.seats, ['5-4', '5-5', '5-6']);
});

test('party of 3: a taken seat or an aisle breaks a block', () => {
  // Row 5: only 4,5 and 7,8 free (6 taken) -> no block of 3 in row 5.
  const map = grid(11, 11, (r, c) => ({ available: r !== 5 || [4, 5, 7, 8].includes(c) }));
  assert.ok(scoreSeats(map, { groupSize: 3 }).every((b) => b.row !== 5));
  // Aisle: cols jump from 3 to 5.
  const aisle = { seats: [0, 1, 2, 3, 5, 6, 7].flatMap((c) => [0, 1, 2, 3, 4, 5].map((r) => ({ id: `${r}-${c}`, row: r, col: c, available: true, kind: 'standard' }))) };
  assert.ok(scoreSeats(aisle, { groupSize: 3 }).every((b) => !(b.seats.includes(`${b.row}-3`) && b.seats.includes(`${b.row}-5`))));
});

test('meeting Jeff & Kyle defaults to 3 seats together', () => {
  const map = grid(10, 10, (r, c) => ({ available: c % 2 === 0 })); // no two adjacent seats free
  const { options, rejected } = rankOptions([show('2026-12-19T19:00', { seatMap: map })], { with: 'jeff-kyle', groupSize: 3 }, config);
  assert.strictEqual(options.length, 0);
  assert.match(rejected[0].reason, /3 good seats together/);
});

test('a slightly early weekday show is offered only when nothing later qualifies', () => {
  const { options, rejected } = rankOptions([show('2026-12-16T16:10'), show('2026-12-16T19:00')], {}, config);
  assert.ok(options.every((o) => o.showtime.startsAt.endsWith('19:00')));
  assert.match(rejected[0].reason, /starts before 4:30pm on a weekday/);
  const alone = rankOptions([show('2026-12-16T16:10')], {}, config);
  assert.ok(alone.options[0].reasons.some((r) => /nothing later qualified/.test(r)));
});

test('bends the 4:30pm start before the 11:30pm end', () => {
  // Wed: 4:10pm (slightly early) vs 10:00pm (ends ~12:55am): take the early one.
  const { options } = rankOptions([show('2026-12-16T16:10'), show('2026-12-16T22:00')], {}, config);
  assert.ok(options.every((o) => o.showtime.startsAt.endsWith('16:10')));
});

test('skipping trailers: the film starts 25 min after the listed time', () => {
  // 9:00pm listed + 25 + 120 = 11:25pm: fine. 9:10pm: 11:35pm, late.
  assert.strictEqual(rejectShowtime(show('2026-12-19T21:00'), { runtimeMin: 120 }, config), null);
  assert.strictEqual(rejectShowtime(show('2026-12-19T21:10'), { runtimeMin: 120 }, config), LATE);
});
