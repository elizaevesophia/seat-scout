'use strict';
// The phone app's per-search tradeoffs (seat-scout.js, between the
// "tradeoffs begin/end" markers): the same showtimes rank differently
// depending on what the plan says this search is about.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const line = (re) => src.match(re)[0];
const block = src.slice(src.indexOf('// ---- tradeoffs begin'), src.indexOf('// ---- tradeoffs end'));
const T = new Function(`${line(/const P = \{[\s\S]*?\};/)}\n${line(/const mins = .*;/)}\n${block}\nreturn { analyze, timeFit, showCost, valueOf, seatView };`)();

// Plans as the planning step is told to write them (PLANNING in seat-scout.js).
const ORDINARY = {
  priority: 'balanced', frontRows: 'never',
  weekdayTimes: [{ from: '16:00', to: '16:30', fit: 'stretch' }, { from: '16:30', to: '18:00', fit: 'fine' }, { from: '18:00', to: '20:30', fit: 'ideal' }, { from: '20:30', to: '21:15', fit: 'fine' }],
  weekendTimes: [{ from: '12:00', to: '13:00', fit: 'fine' }, { from: '13:00', to: '20:00', fit: 'ideal' }, { from: '20:00', to: '21:00', fit: 'fine' }, { from: '21:00', to: '22:00', fit: 'stretch' }],
};
const AFTER_WORK = { ...ORDINARY, priority: 'time' };
const VACATION_BANDS = [{ from: '00:00', to: '01:00', fit: 'onlyIfMuchBetter' }, { from: '08:30', to: '09:30', fit: 'stretch' }, { from: '09:30', to: '11:00', fit: 'fine' }, { from: '11:00', to: '21:00', fit: 'ideal' }, { from: '21:00', to: '22:30', fit: 'fine' }, { from: '22:30', to: '24:00', fit: 'stretch' }];
const VACATION = { priority: 'balanced', frontRows: 'never', weekdayTimes: VACATION_BANDS, weekendTimes: VACATION_BANDS };
const BROAD_70MM = {
  priority: 'seats', frontRows: 'stretch',
  weekdayTimes: [{ from: '00:00', to: '01:00', fit: 'onlyIfMuchBetter' }, { from: '09:00', to: '16:00', fit: 'stretch' }, { from: '16:00', to: '22:00', fit: 'ideal' }, { from: '22:00', to: '23:30', fit: 'fine' }, { from: '23:30', to: '24:00', fit: 'stretch' }],
  weekendTimes: [{ from: '00:00', to: '01:00', fit: 'onlyIfMuchBetter' }, { from: '09:00', to: '10:00', fit: 'fine' }, { from: '10:00', to: '22:00', fit: 'ideal' }, { from: '22:00', to: '23:30', fit: 'fine' }, { from: '23:30', to: '24:00', fit: 'stretch' }],
};

const WED = '2027-01-06', SAT = '2027-01-09';
const day = (date, fit = 'good', clashes = []) => ({ date, fit, clashes });

// The same five showtimes for every plan: seat score as read from the map.
const SHOWS = [
  { id: 'wed-0250', date: WED, start: '02:50', seat: 0.98 },
  { id: 'wed-0600', date: WED, start: '06:00', seat: 0.97 },
  { id: 'wed-1100', date: WED, start: '11:00', seat: 0.96 },
  { id: 'wed-1900', date: WED, start: '19:00', seat: 0.78 },
  { id: 'sat-0900', date: SAT, start: '09:00', seat: 0.95 },
  { id: 'sat-2300', date: SAT, start: '23:00', seat: 0.93 },
];
function ranking(plan) {
  return SHOWS.map((s) => {
    const { fit, cost } = T.showCost(plan, day(s.date), { start: s.start, formats: ['70mm'] });
    return { id: s.id, fit, value: T.valueOf(s.seat, cost) };
  }).filter((x) => x.fit !== 'never').sort((a, b) => b.value - a.value);
}

test('middle-of-the-night shows are never read, in any of these searches', () => {
  for (const plan of [ORDINARY, AFTER_WORK, VACATION, BROAD_70MM]) {
    const ids = ranking(plan).map((x) => x.id);
    assert.ok(!ids.includes('wed-0250') && !ids.includes('wed-0600'), JSON.stringify(ids));
  }
});

test('after work: weekday daytime is out, and the evening show wins', () => {
  const r = ranking(AFTER_WORK);
  assert.ok(!r.some((x) => x.id === 'wed-1100'));
  assert.strictEqual(r[0].id, 'wed-1900');
});

test('on vacation: the same weekday 11am show is in, and its better seats win', () => {
  const r = ranking(VACATION);
  assert.strictEqual(r.find((x) => x.id === 'wed-1100').fit, 'ideal');
  assert.strictEqual(r[0].id, 'wed-1100');
});

test('broad 70mm search: great seats at 9am or 11pm beat OK seats at 7pm', () => {
  const r = ranking(BROAD_70MM).map((x) => x.id);
  assert.ok(r.indexOf('sat-0900') < r.indexOf('wed-1900'), r.join());
  assert.ok(r.indexOf('sat-2300') < r.indexOf('wed-1900'), r.join());
});

test('time priority: a great seat at a stretch hour loses to a good seat at an ideal one', () => {
  const plan = { ...AFTER_WORK };
  const late = T.valueOf(0.95, T.showCost(plan, day(SAT), { start: '21:30' }).cost);
  const prime = T.valueOf(0.8, T.showCost(plan, day(SAT), { start: '19:00' }).cost);
  assert.ok(prime > late, `${prime} vs ${late}`);
  const seats = { ...plan, priority: 'seats' };
  const late2 = T.valueOf(0.95, T.showCost(seats, day(SAT), { start: '21:30' }).cost);
  const prime2 = T.valueOf(0.8, T.showCost(seats, day(SAT), { start: '19:00' }).cost);
  assert.ok(late2 > prime2, `${late2} vs ${prime2}`);
});

test('a firm calendar clash is a hard limit; a tight day costs more', () => {
  const dinner = day(WED, 'good', [{ from: '17:30', to: '20:00', what: 'Dinner at 8', tentative: false }]);
  assert.strictEqual(T.showCost(ORDINARY, dinner, { start: '19:00' }).fit, 'never');
  const easy = T.showCost(ORDINARY, day(WED, 'great'), { start: '19:00' }).cost;
  const tight = T.showCost(ORDINARY, day(WED, 'tight'), { start: '19:00' }).cost;
  assert.ok(tight > easy);
});

test('asked to check every showtime: a clash is read, named and ranked lower, not hidden', () => {
  const dinner = day(WED, 'good', [{ from: '17:30', to: '20:00', what: 'Dinner at 8', tentative: false }]);
  for (const plan of [{ ...ORDINARY, calendar: 'cost' }, { ...ORDINARY, depth: 'all' }]) {
    const clashing = T.showCost(plan, dinner, { start: '19:00' });
    assert.strictEqual(clashing.fit, 'ideal');
    assert.strictEqual(clashing.clash, 'Dinner at 8');
    assert.ok(clashing.cost > T.showCost(plan, day(WED), { start: '19:00' }).cost);
  }
});

test('a tentative event is only ever a cost', () => {
  const maybe = day(WED, 'good', [{ from: '17:30', to: '20:00', what: 'Dinner? at 8', tentative: true }]);
  const c = T.showCost(ORDINARY, maybe, { start: '19:00' });
  assert.strictEqual(c.fit, 'ideal');
  assert.strictEqual(c.clash, 'Dinner? at 8');
});

// Seat maps: 10 rows x 10 seats, rows 0 (front) to 9.
function map(openRows) {
  const seats = [];
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++)
    seats.push({ r, c, n: `${String.fromCharCode(65 + r)}${c + 1}`, a: openRows.includes(r), k: 'standard' });
  return seats;
}

test('front rows: never excluded, stretch allowed but ranked low, fine graded closer', () => {
  const frontOnly = map([1, 2]);
  assert.match(T.analyze(frontOnly, 2, { policy: 'never' }).grade, /^no 2 together/);
  const stretch = T.analyze(frontOnly, 2, { policy: 'stretch' });
  assert.strictEqual(stretch.best[0].grade, 'Poor');
  assert.ok(stretch.best[0].front);
  const fine = T.analyze(map([2]), 2, { policy: 'fine' });
  assert.notStrictEqual(fine.best[0].grade, 'Poor'); // 22% back counts as Good when closer is fine
});

test('stretch: a seat further back still beats a front-row one', () => {
  const a = T.analyze(map([1, 8]), 2, { policy: 'stretch' });
  assert.ok(!a.best[0].front, JSON.stringify(a.best[0]));
});

test('rows ruled out in words stay out under every policy', () => {
  const a = T.analyze(map([0, 1, 2]), 1, { policy: 'fine', rowsOut: 2 });
  assert.ok(a.best.every((b) => b.ids[0].startsWith('C')));
});

test('seats first is flexible by definition: a sensible hour the plan left out is a stretch, not hidden', () => {
  const thin = { priority: 'seats', frontRows: 'stretch', weekdayTimes: [{ from: '18:00', to: '21:00', fit: 'ideal' }], weekendTimes: [] };
  assert.strictEqual(T.timeFit(thin, day(WED), '09:00'), 'stretch');
  assert.strictEqual(T.timeFit(thin, day(SAT), '23:00'), 'stretch');
  assert.strictEqual(T.timeFit(thin, day(WED), '02:50'), 'never');
  assert.strictEqual(T.timeFit(thin, day(WED), '06:00'), 'never');
  // ...but not in a time-first search
  assert.strictEqual(T.timeFit({ ...thin, priority: 'time' }, day(WED), '09:00'), 'never');
});

test('a time the user ruled out stays out, even in a seats-first search', () => {
  const plan = { priority: 'seats', weekdayTimes: [{ from: '09:00', to: '10:00', fit: 'never' }], weekendTimes: [] };
  assert.strictEqual(T.timeFit(plan, day(WED), '09:30'), 'never');
});

test('seats first: a calendar clash is named and ranked lower, never hidden', () => {
  const dinner = day(WED, 'good', [{ from: '17:30', to: '20:00', what: 'Dinner at 8', tentative: false }]);
  const c = T.showCost({ ...BROAD_70MM, calendar: 'hard' }, dinner, { start: '19:00' });
  assert.strictEqual(c.fit, 'ideal');
  assert.strictEqual(c.clash, 'Dinner at 8');
});

test('calendar "ignore": a clash never hides a showtime', () => {
  const dinner = day(WED, 'good', [{ from: '17:30', to: '20:00', what: 'Dinner at 8', tentative: false }]);
  assert.strictEqual(T.showCost({ ...ORDINARY, calendar: 'ignore' }, dinner, { start: '19:00' }).fit, 'ideal');
});

test('no seats: says sold out, or "no open seat" for one person, never "together"', () => {
  assert.strictEqual(T.analyze(map([]), 1, { policy: 'never' }).grade, 'sold out (no open seats)');
  assert.strictEqual(T.analyze(map([0, 1]), 1, { policy: 'never' }).grade, 'no open seat outside the front 30%');
  assert.strictEqual(T.analyze(map([0, 1]), 2, { policy: 'never' }).grade, 'no 2 together outside the front 30%');
});

test('a Poor seat does not outrank a Good one with similar geometry', () => {
  assert.ok(T.valueOf(0.86, 0.05, 'Good') > T.valueOf(0.87, 0.05, 'Poor'));
});

// Seat grading by viewing angles (research: THX ~36° from the farthest seat,
// ~2/3 back where sound is calibrated, 45° off-axis as the distortion limit).
const grade1 = (rows, cols, r, c, immersive = false) => {
  const seats = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++)
    seats.push({ r: y, c: x, n: `${String.fromCharCode(65 + y)}${x + 1}`, a: y === r && x === c, k: 'standard' });
  return T.analyze(seats, 1, { policy: 'stretch', immersive }).best[0];
};

test('an edge seat half-way back is Good, not Poor', () => {
  assert.strictEqual(grade1(21, 25, 10, 0).grade, 'Good');
});

test('the same edge seat near the front is Poor: the off-axis angle is what matters', () => {
  assert.strictEqual(grade1(21, 25, 2, 0).grade, 'Poor');
});

test('dead center about two-thirds back is Great', () => {
  assert.strictEqual(grade1(21, 25, 14, 12).grade, 'Great');
});

test('IMAX/70mm: closer center seats grade higher than in a standard room', () => {
  const std = grade1(21, 25, 6, 12), imax = grade1(21, 25, 6, 12, true);
  assert.ok(imax.score > std.score, `${imax.score} vs ${std.score}`);
  assert.strictEqual(imax.grade, 'Great');
});

test('the far back row center is Good: a smaller picture, but straight on', () => {
  assert.strictEqual(grade1(21, 25, 20, 12).grade, 'Good');
});

const { whyThese, beatenBy } = new Function('P', 'mins', `${block}\nreturn { whyThese, beatenBy };`)({}, () => 0);
const pick = (grade) => ({ view: { grade } });

test('beaten: worse or equal on every count loses; a real trade-off survives', () => {
  const s = (id, seat, time, place = 0) => ({ id, seat, time, day: 0, place, format: 0 });
  const r = beatenBy([s('10am great', 0.9, 0.15), s('noon good', 0.8, 0), s('noon poor', 0.5, 0), s('10am good far', 0.8, 0.15, 0.1)]);
  assert.deepStrictEqual(r, [null, null, 'noon good', '10am great']);
});

test('why these: counts what lost on every count and what was skipped', () => {
  const notRead = Array.from({ length: 4 }, (_, i) => `Tue ${i} (not read: already had 3 Great seats, the top grade)`);
  const t = whyThese({ read: 9, beaten: 6, notReadList: notRead, notChecked: [], picks: [pick('Great'), pick('Good'), pick('Great')] });
  assert.strictEqual(t, 'Read the seats for 9 showtimes; 6 lost to another on every count (seat, time, day, theater). Each pick is best at something different. Not read: 4 skipped: their odds were lower and Great seats at good times were already found.');
});

test('why these: one pick, nothing skipped', () => {
  const t = whyThese({ read: 3, beaten: 2, notReadList: [], notChecked: ['2026-12-30'], picks: [pick('Good')] });
  assert.strictEqual(t, 'Read the seats for 3 showtimes; 2 lost to another on every count (seat, time, day, theater). 1 day not checked.');
});
