'use strict';
// The calendar block is 25 minutes of trailers plus the film's own runtime
// (seat-scout.js, "runtime begin/end" and addToCalendar).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const fn = (name) => src.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n}`))[0];
const line = (re) => src.match(re)[0];
const shared = [line(/const PREVIEWS_MIN = .*;/), line(/const pad = .*;/), line(/const mins = .*;/), line(/const hm = .*;/), line(/const watchNorm = .*;/),
  fn('parseRuntime'), fn('prettyTime'), fn('endOf'), src.slice(src.indexOf('// ---- runtime begin'), src.indexOf('// ---- runtime end'))].join('\n');
const R = new Function(`${shared}\nreturn { amcRuntime };`)();

const DUNE = { now: [{ title: 'Dune: Part Three', runtime: '2 HR 30 MIN' }], soon: [] };

test('runtime comes from any listing, then the movie lists, exact titles only', () => {
  assert.strictEqual(R.amcRuntime('X', 'x', [{ runtimes: {} }, { runtimes: { x: '1 HR 45 MIN' } }], [DUNE]), 105);
  assert.strictEqual(R.amcRuntime('DUNE PART THREE', 'dune-part-three', [], [null, DUNE]), 150);
  assert.strictEqual(R.amcRuntime('Dune', 'dune', [], [DUNE]), 0);
  assert.strictEqual(R.amcRuntime('', '', [{}], [{}]), 0);
});

// Runs the app's real addToCalendar with Scriptable's calendar faked.
async function add(pick, { local = null, server = null } = {}) {
  const start = new Date(2026, 11, 27, 13, 15);
  const run = new Function('p', 'local', 'server', `${shared}
    const saved = [], picks = [p], state = { options: [{ out: '~old' }] }, cache = { showtimes: {} };
    class CalendarEvent { save() { saved.push(this); } }
    const Calendar = { defaultForEvents: async () => ({}) };
    const loadCatalog = () => local, fetchShared = async () => server;
    const optText = (o) => 'out ' + o.out, loadWatch = () => [], watchFind = () => -1, saveWatch = () => {}, draw = async () => {};
    ${fn('addToCalendar')}
    return addToCalendar(0).then(() => ({ ev: saved[0], state }));`);
  const { ev, state } = await run({ movie: 'Dune: Part Three', slug: 'dune-part-three', theater: 'AMC', url: 'u', start, ...pick }, local, server);
  assert.ok(ev, state.note);
  return { ev, state, minutes: (ev.endDate - ev.startDate) / 60000 };
}

test('a known runtime: trailers plus that runtime', async () => {
  const { minutes, ev, state } = await add({ runtime: 151, runtimeFrom: 'AMC' });
  assert.strictEqual(minutes, 25 + 151);
  assert.match(ev.notes, /25 min of trailers \+ 2h 31m movie\./);
  assert.strictEqual(state.note, undefined);
});

test('an estimate is replaced by AMC’s runtime when added', async () => {
  for (const from of [{ local: DUNE }, { server: { catalog: DUNE } }]) {
    const { minutes, ev, state } = await add({ runtime: 120, runtimeFrom: 'estimate' }, from);
    assert.strictEqual(minutes, 25 + 150);
    assert.match(ev.notes, /out 4:10pm/);
    assert.strictEqual(state.note, undefined);
  }
});

test('with no AMC runtime anywhere, it says the end is a guess', async () => {
  const { minutes, ev, state } = await add({ runtime: 140, runtimeFrom: 'estimate' });
  assert.strictEqual(minutes, 25 + 140);
  assert.match(ev.notes, /estimated/);
  assert.match(state.note, /guess/);
});
