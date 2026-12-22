'use strict';
// The to-watch list (seat-scout.js, "watch begin/end").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const block = src.slice(src.indexOf('// ---- watch begin'), src.indexOf('// ---- watch end'));
const W = new Function(`${block}\nreturn { watchCommand, sameMovie, watchAdd, watchRemove, watchNoteListings, watchLine, parseRelease, releaseLabel, splitTitles };`)();

test('typed adds and removes are recognised; searches are not', () => {
  assert.deepStrictEqual(W.watchCommand('add Dune to my list'), { action: 'add', title: 'Dune' });
  assert.deepStrictEqual(W.watchCommand('Save Wicked: For Good to my watchlist'), { action: 'add', title: 'Wicked: For Good' });
  assert.deepStrictEqual(W.watchCommand('add "Nosferatu" to my to-watch list'), { action: 'add', title: 'Nosferatu' });
  assert.deepStrictEqual(W.watchCommand('save Marty Supreme for later'), { action: 'add', title: 'Marty Supreme' });
  assert.deepStrictEqual(W.watchCommand('to watch: Sinners'), { action: 'add', title: 'Sinners' });
  assert.deepStrictEqual(W.watchCommand('remove Dune from my list'), { action: 'remove', title: 'Dune' });
  assert.strictEqual(W.watchCommand('Wicked with 2 friends Saturday night'), null);
  assert.strictEqual(W.watchCommand('Dune in 70mm, best seats, I’m flexible'), null);
  assert.strictEqual(W.watchCommand('add 2 more friends to the group'), null);
});

test('titles match on whole words either way round', () => {
  assert.ok(W.sameMovie('dune', 'Dune: Part Three'));
  assert.ok(W.sameMovie('Dune: Part Three', 'DUNE PART THREE'));
  assert.ok(!W.sameMovie('Dune', 'Dunes of Mars'));
  assert.ok(!W.sameMovie('It', 'Wicked'));
});

test('adding keeps one entry and learns the official title', () => {
  let l = W.watchAdd([], 'dune', 1);
  l = W.watchAdd(l, 'Dune: Part Three', 2);
  assert.strictEqual(l.length, 1);
  assert.strictEqual(l[0].title, 'Dune: Part Three');
  assert.strictEqual(l[0].added, 1);
  assert.strictEqual(W.watchRemove(l, 'dune').length, 0);
});

test('listings mark saved movies as playing, soonest day kept', () => {
  const now = new Date(2026, 11, 20, 12).getTime();
  let l = [{ title: 'dune', added: 1 }, { title: 'Sinners', added: 1 }];
  l = W.watchNoteListings(l, ['Dune: Part Three', 'Wicked'], '2026-12-23', 'AMC Empire 25', now);
  assert.strictEqual(l[0].title, 'Dune: Part Three');
  assert.deepStrictEqual(l[0].playing, { day: '2026-12-23', theater: 'AMC Empire 25', at: now });
  assert.strictEqual(l[1].playing, undefined);
  const later = W.watchNoteListings(l, ['Dune: Part Three'], '2026-12-27', 'AMC Village 7', now);
  assert.strictEqual(later, l, 'a later day does not replace a sooner one');
  const sooner = W.watchNoteListings(l, ['Dune: Part Three'], '2026-12-21', 'AMC Village 7', now);
  assert.strictEqual(sooner[0].playing.day, '2026-12-21');
  // Where AMC lists it, never worded as if you'd watched it.
  assert.strictEqual(W.watchLine(sooner[0], now), 'Showing from 12/21 · e.g. Village 7');
  assert.strictEqual(W.watchLine(sooner[0], now + 86400000), 'In theaters · e.g. Village 7', 'from that day on');
  assert.strictEqual(W.watchLine({ title: 'x' }, now), 'Tap to find seats');
  assert.strictEqual(W.watchLine({ title: 'x', booked: '12/26' }, now), 'On your calendar 12/26');
});

test('release dates: next occurrence, explicit years kept', () => {
  const now = new Date(2026, 11, 20, 12).getTime();
  assert.strictEqual(W.parseRelease('Releases Friday, December 25', now), '2026-12-25');
  assert.strictEqual(W.parseRelease('Opens Jan 9', now), '2027-01-09');
  assert.strictEqual(W.parseRelease('Nov 20, 2026', now), '2026-11-20');
  assert.strictEqual(W.parseRelease('Coming soon', now), '');
  assert.strictEqual(W.releaseLabel('2027-01-09'), 'opens 1/9');
});

test('offline fallback splits a list of titles', () => {
  assert.deepStrictEqual(W.splitTitles('Hunger Games and Behemoth'), ['Hunger Games', 'Behemoth']);
  assert.deepStrictEqual(W.splitTitles('Dune, Wicked & Sinners'), ['Dune', 'Wicked', 'Sinners']);
  assert.deepStrictEqual(W.splitTitles('marty supreme and pride and prejudice', ['Pride and Prejudice']), ['Pride and Prejudice', 'marty supreme']);
});

test('list lines say what AMC lists say', () => {
  const now = new Date(2026, 11, 20, 12).getTime();
  assert.strictEqual(W.watchLine({ title: 'x' }, now, { now: true }), 'In theaters · tap to find seats');
  assert.strictEqual(W.watchLine({ title: 'x' }, now, { soon: true, release: '2026-12-25' }), 'Coming soon · opens 12/25');
});
