'use strict';
// The message friends receive when picks are shared (seat-scout.js, "share begin/end").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const block = src.slice(src.indexOf('// ---- share begin'), src.indexOf('// ---- share end'));
const { shareText } = new Function(`${block}\nreturn { shareText };`)();

const pick = (id, seats = ['J7']) => ({ movie: 'Dune: Part Three', url: `https://www.amctheatres.com/showtimes/${id}/seats`, seats });
const opt = (day, grade, seats = 'Row J 7') => ({ day, time: '7:00pm', theater: 'Lincoln Square', format: '70mm', seats, out: '10:00pm', view: { grade } });

test('several picks: numbered, and asks for a preference', () => {
  const t = shareText([{ pick: pick(1), o: opt('Wed 1/13', 'Great') }, { pick: pick(2), o: opt('Thu 1/14', 'Good') }]);
  assert.match(t, /^Want to see Dune: Part Three \(70mm\)\?/);
  assert.match(t, /1\. Wed 1\/13/);
  assert.match(t, /2\. Thu 1\/14/);
  assert.match(t, /\n\nAny preference\?$/);
  assert.ok(!/Reply/.test(t));
});

test('one pick: no question, and the AMC link to book', () => {
  const t = shareText([{ pick: pick(7), o: opt('Wed 1/13', 'Great') }]);
  assert.ok(!/preference/.test(t));
  assert.match(t, /https:\/\/www\.amctheatres\.com\/showtimes\/7$/);
});

test('a friend is never told a seat is "poor"; groups say "seats"', () => {
  const t = shareText([{ pick: pick(1, ['G3', 'G4']), o: opt('Wed 1/13', 'Poor', 'Row G 3–4') }, { pick: pick(2, ['J7', 'J8']), o: opt('Thu 1/14', 'Great', 'Row J 7–8') }]);
  assert.ok(!/poor/i.test(t));
  assert.match(t, /Row J 7–8, great seats/);
});
