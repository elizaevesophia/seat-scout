'use strict';
// The shared to-watch list: titles under two headings, no synopses (seat-scout.js, watchShareText).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
const watchShareText = new Function('loadWatch', 'catalogInfo', `${cut('function watchLine(', '// "Releases Friday')}\n${cut('function watchShareText(', 'async function shareWatch(')}\nreturn watchShareText;`)();
const now = new Date('2026-12-23T12:00:00').getTime();
const cat = { Dune: { now: true, pitch: 'long' }, Artificial: { release: '2027-02-12' }, Remain: { release: '2027-01-08' }, Ink: { soon: true } };
const text = (list) => watchShareText(list, (t) => cat[t], now);

test('two short groups, coming films by date, no synopsis', () => {
  assert.strictEqual(text([{ title: 'Ink' }, { title: 'Artificial' }, { title: 'Dune' }, { title: 'Remain' }]),
    'In theaters now\n• Dune\n\nComing soon\n• Remain (1/8)\n• Artificial (2/12)\n• Ink');
});
test('a booking on the calendar is not shared', () => {
  assert.strictEqual(text([{ title: 'Dune', booked: 'Fri 12/25' }]), 'In theaters now\n• Dune');
});
test('seen on a theater page; and films AMC has nothing on', () => {
  const at = now - 1000;
  assert.strictEqual(text([{ title: 'A', playing: { day: '2026-12-23', at } }, { title: 'B', playing: { day: '2027-01-01', at } }, { title: 'C' }]),
    'In theaters now\n• A\n\nComing soon\n• B (1/1)\n\nAlso on my list\n• C');
});
