'use strict';
// One movie's page instead of every theater's (seat-scout.js, "one movie, every
// theater"), and background page loads that wait for a search ("pages").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional */ }

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const between = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };
const listing = between('// ---- listing begin', '// ---- listing end');
const checks = between('// ---- movie page begin', '// ---- movie page end');
const pages = between('// ---- pages begin', '// ---- pages end');
const route = between('    // After the first day: the movie', '    // Title matching ignores case');
const L = new Function(`${between('const FORMAT_RULES', 'const LOOKAHEAD_DAYS')}\n${listing}\nreturn { listingScript };`)();
const C = new Function(`${checks}\nreturn { sameShows, checkMoviePage, dayProblem };`)();
const tick = () => new Promise((r) => setImmediate(r));

const LS = 'amc-lincoln-square-13', EM = 'amc-empire-25', KB = 'amc-kips-bay-15';
const ONLY = { slug: 'avengers-doomsday', movie: 'Avengers: Doomsday', slugs: [LS, EM], names: { 'amc lincoln square 13': LS, 'amc empire 25': EM } };
const NAV = '<nav><a href="/movie-theatres/new-york-city/amc-empire-25">AMC Empire 25</a><a href="/movies/dune-part-three-1">Dune: Part Three</a></nav>';
async function read(html, only) {
  const browser = await chromium.launch();
  try { const p = await browser.newPage(); await p.setContent(html); return JSON.parse(await p.evaluate(L.listingScript(only))); } finally { await browser.close(); }
}

test('movie page: showtimes go to the theater above them, formats do not leak between theaters', { skip: !chromium && 'playwright not installed' }, async () => {
  const theater = (name) => `<h2><svg></svg><span>${name}</span></h2>`;
  const r = await read(`${NAV}<button>AMC Orpheum 7</button>
    ${theater('AMC Lincoln Square 13')}<div><img alt="IMAX 70mm"></div><ul><li><a href="/showtimes/11">4:00pm</a></li></ul>
    <h3>LASER AT AMC</h3><p>AMC Club Rockers</p><ul><li><a href="/showtimes/12">1:30pm</a><span>20% OFF</span></li><li><a href="/showtimes/13">5:00pm Almost Full</a></li></ul>
    ${theater('AMC Magic Johnson Harlem 9')}<h3>DOLBY CINEMA AT AMC</h3><a href="/showtimes/21">6:00pm</a>
    <div><a href="/movie-theatres/new-york-city/amc-empire-25">AMC Empire 25</a></div><a href="/showtimes/31">7:00pm</a>`, ONLY);
  assert.deepStrictEqual(r.showtimes.map((x) => [x.id, x.theater, x.formats.join('/')]), [
    ['11', LS, 'IMAX/70mm'], ['12', LS, 'Laser at AMC'], ['13', LS, 'Laser at AMC'], ['21', 'other', 'Dolby Cinema'], ['31', EM, '']]);
  assert.strictEqual(r.showtimes[2].avail, 'Nearly full');
  assert.ok(r.showtimes.every((x) => x.slug === 'avengers-doomsday' && x.movie === 'Avengers: Doomsday'));
});

test('theater page: read as before, plus AMC’s id for each movie', { skip: !chromium && 'playwright not installed' }, async () => {
  const r = await read(`<section><h2><a href="/movies/avengers-doomsday-70533">Avengers: Doomsday</a></h2><p>2 HR 31 MIN</p><h3>Dolby Cinema at AMC</h3><a href="/showtimes/41">7:00pm</a></section>
    <section><h2><a href="/movies/the-debut-9">The Debut</a></h2><p>1 HR 45 MIN</p><a href="/showtimes/42">8:00pm</a></section>`);
  assert.deepStrictEqual(r.showtimes.map((x) => [x.id, x.movie, x.formats.join(), x.theater]), [['41', 'Avengers: Doomsday', 'Dolby Cinema', undefined], ['42', 'The Debut', '', undefined]]);
  assert.deepStrictEqual(r.pages, { 'avengers-doomsday': ['avengers-doomsday-70533'], 'the-debut': ['the-debut-9'] });
  assert.strictEqual(r.runtimes['the-debut'], '1 HR 45 MIN');
  assert.strictEqual((await read('<p>No showtimes available</p>')).notAnnounced, true);
});

const show = (id, theater, formats = []) => ({ id, theater, formats, slug: 'avengers-doomsday', movie: 'Avengers: Doomsday', start: '19:00' });

test('a theater is trusted only when the movie page shows exactly its showtimes', () => {
  const page = [show('1', LS), show('2', EM, ['IMAX'])];
  assert.deepStrictEqual(C.checkMoviePage(page, { [LS]: [show('1')], [EM]: [show('2')], [KB]: [] }), { ok: [LS], bad: [EM] }); // format missing
  assert.deepStrictEqual(C.checkMoviePage([], { [LS]: [show('1')] }), { ok: [], bad: [LS] });
});

test('a later day is refused when empty, for another day, or in disagreement', () => {
  const none = new Set(), page = [show('5', LS), show('6', EM)];
  assert.strictEqual(C.dayProblem(page, LS, [show('5')], none), '');
  assert.match(C.dayProblem([], LS, [], none), /no showtimes/);
  assert.match(C.dayProblem(page, LS, [show('5')], new Set(['6'])), /another day/);
  assert.match(C.dayProblem(page, LS, [show('5'), show('7')], none), /disagrees/);
});

// The search's own routing, with AMC faked.
async function run({ day2Page, day2Anchor = [show('5')], known = { form: 0, covered: [] }, on = true, pageIds = ['avengers-doomsday-70533'] }) {
  const reads = [], d1 = { date: 'd1', theaters: [EM, LS, KB] }, d2 = { date: 'd2', theaters: [EM, LS, KB] };
  const ids = { pages: { 'avengers-doomsday': pageIds }, runtimes: { 'avengers-doomsday': '2 HR 31 MIN' } };
  const own = { [`${LS}|d1`]: [show('1')], [`${EM}|d1`]: [show('2')], [`${KB}|d1`]: [], [`${LS}|d2`]: day2Anchor, [`${EM}|d2`]: [show('6')], [`${KB}|d2`]: [show('8')] };
  const report = { steps: [] };
  const api = new Function('env', `const { THEATERS, ALWAYS_CHECK, plan, report, listingsFor, moviePageOn, loadMoviePage, moviePageShows, proveMoviePage, noteCoverage, isMovie } = env;
    const MOVIE_PAGE_RETRY_H = 24;\n${checks}\n${route}\nreturn { openRoute, listingsForDay, route: () => route };`)({
    THEATERS: [LS, EM, KB].map((slug) => ({ slug })), ALWAYS_CHECK: [LS], plan: { days: [d1, d2] }, report, noteCoverage() {}, isMovie: () => true, moviePageOn: () => on, loadMoviePage: () => known,
    listingsFor: async (d, t) => { reads.push(`${t.slug}|${d.date}`); return { showtimes: own[`${t.slug}|${d.date}`], ...ids }; },
    moviePageShows: async () => { reads.push('movie|d2'); if (day2Page instanceof Error) throw day2Page; return day2Page; },
    proveMoviePage: async (p, d, truth) => { const { ok } = C.checkMoviePage([show('1', LS), show('2', EM)], truth); return { form: 0, covered: ok }; },
  });
  const th = d1.theaters.map((slug) => ({ slug }));
  const first = await api.listingsForDay(d1, th);
  await api.openRoute(d1, th, first);
  reads.length = 0;
  const second = await api.listingsForDay(d2, th);
  return { found: second.map((g) => g.showtimes.map((x) => x.id).join()), reads: reads.sort(), report, route: api.route() };
}
const ALL = [`${EM}|d2`, `${KB}|d2`, `${LS}|d2`];

test('later days: the movie page, one theater to check it, and theaters it can’t vouch for', async () => {
  const { found, reads } = await run({ day2Page: [show('5', LS), show('6', EM)] });
  assert.deepStrictEqual(found, ['6', '5', '8']); // Kips Bay had no showing on day 1: still read itself
  assert.deepStrictEqual(reads, [`${KB}|d2`, `${LS}|d2`, 'movie|d2']);
});

test('any doubt reads every theater, so nothing is missed', async () => {
  for (const day2Page of [[], new Error('bot check'), [show('1', LS)], [show('9', LS), show('6', EM)]]) {
    const { found, reads } = await run({ day2Page });
    assert.deepStrictEqual(found, ['6', '5', '8']);
    assert.ok(ALL.every((x) => reads.includes(x)));
  }
});

test('off, recently failed, or too many listings: theaters only', async () => {
  for (const o of [{ on: false }, { known: { failedAt: Date.now() } }, { pageIds: ['a-1', 'b-2', 'c-3', 'd-4'] }, { known: {} }]) {
    const { found, reads, route: r } = await run({ day2Page: [show('5', LS)], ...o });
    assert.strictEqual(r, null);
    assert.deepStrictEqual(found, ['6', '5', '8']);
    assert.ok(!reads.includes('movie|d2'));
  }
});

test('background page loads wait for a search, then resume', async () => {
  const P = new Function(`const freePages = [1, 2].map((n) => ({ n, loadHTML: async () => {} }));\n${pages}\nreturn { withPage, busy: (n) => { searchLoading = n; }, done: searchPagesDone };`)();
  const log = [], gate = {};
  const job = (name, low) => P.withPage(() => { log.push(name); return new Promise((r) => { gate[name] = r; }); }, low);
  const all = [job('list1', true), job('list2', true), job('list3', true)];
  await tick();
  P.busy(7);
  all.push(job('search1'), job('search2'), job('search3'));
  await tick();
  assert.deepStrictEqual(log, ['list1', 'list2']);
  gate.list1(); gate.list2(); await tick();
  gate.search1(); await tick();
  gate.search2(); gate.search3(); await tick();
  assert.deepStrictEqual(log, ['list1', 'list2', 'search1', 'search2', 'search3']);
  P.done(6); await tick();
  assert.ok(!log.includes('list3'), 'a replaced search does not release it');
  P.done(7); await tick();
  assert.ok(log.includes('list3'));
  gate.list3();
  await Promise.all(all);
});
