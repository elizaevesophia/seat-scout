'use strict';
// The whole search() with a make-believe phone and AMC: what loads while Claude
// plans, how days overlap, and that neither changes which showtimes are checked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const file = process.env.SEAT_SCOUT_SRC || path.join(__dirname, '..', 'seat-scout.js');
const src = fs.readFileSync(file, 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const plus = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Anything in Scriptable the search touches but the test doesn't care about.
const anything = () => new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : anything()), apply: () => anything(), construct: () => anything(), set: () => true });

// One search. Time runs 100x fast: a page takes 4s, so 40ms.
async function run({ text, days, planMs = 160, pageMs = 40, ask = '', failPlan = false, calendar = false }) {
  const loads = [], log = { planDone: 0 };
  const files = new Map(), keys = new Map();
  const g = {
    FileManager: (() => { const fm = { documentsDirectory: () => '/d', libraryDirectory: () => '/l', cacheDirectory: () => '/c', joinPath: (a, b) => `${a}/${b}`, fileExists: (p) => files.has(p), readString: (p) => files.get(p) || '', writeString: (p, s) => files.set(p, s), remove: (p) => files.delete(p), downloadFileFromiCloud: async () => {}, isFileDownloaded: () => true, createDirectory: () => {}, modificationDate: () => new Date() }; return { iCloud: () => fm, local: () => fm }; })(),
    Keychain: { contains: (k) => keys.has(k), get: (k) => keys.get(k), set: (k, v) => keys.set(k, v), remove: (k) => keys.delete(k) },
    Timer: { schedule: (ms, _r, f) => { setTimeout(f, ms / 100); return { invalidate() {} }; } },
    WebView: class { async loadHTML() {} async loadURL() {} async evaluateJavaScript() { return null; } async present() {} },
  };
  for (const k of ['Script', 'Alert', 'Pasteboard', 'Safari', 'Device', 'CalendarEvent', 'Calendar', 'Request', 'Notification', 'ShareSheet', 'args', 'config', 'Location', 'UITable', 'Image', 'Data', 'Color', 'Font']) g[k] = anything();
  const body = src.replace(/const useCalendar = [^\n]*/, `const useCalendar = () => ${calendar};`).replace(/await run\(\);\s*Script\.complete\(\);\s*$/, `
    getShowtimes = async (wv, theater, day) => T.page(theater.slug, day);
    getSeats = async (wv, id) => ({ seats: [] });
    askClaude = async (key, system, user, schema, effort, label) => T.claude(label);
    readCalendar = async () => ''; loadPreferences = async () => '';
    draw = async () => {}; loadCatalog = () => null; soonList = () => [];
    runCtx = { key: 'k' }; convo.push({ user: T.text });
    await search('test');
    return { report, state, cache, busy: POOL_SIZE - freePages.length, searchLoading };`);
  assert.notStrictEqual(body, src);
  let busy = 0, most = 0;
  const T = {
    text,
    page: async (slug, day) => {
      busy++; most = Math.max(most, busy);
      loads.push({ slug, day, afterPlan: !!log.planDone, at: Date.now() });
      await wait(pageMs); busy--;
      return { showtimes: [{ id: `${slug}-${day}`, start: '19:00', movie: 'Dune', slug: 'dune', formats: [] }], runtimes: { dune: '2 hr' }, headings: ['Dune'], pages: { dune: ['dune-1'] } };
    },
    claude: async (label) => {
      if (label === 'plan') {
        await wait(planMs); log.planDone = Date.now();
        if (failPlan) throw new Error('declined');
        const bands = [{ from: '09:00', to: '23:00', fit: 'ideal' }];
        return { askUser: ask, movie: 'Dune', aliases: [], groupSize: 1, runtimeMinutes: 120, dolby: 'neutral', format: '', priority: 'balanced', calendar: 'hard', weekdayTimes: bands, weekendTimes: bands, frontRows: 'never', frontRowsOut: 0, depth: 'enough', readBack: [], summary: '',
          days: days.map((date) => ({ date, fit: 'good', clashes: [], theaters: ['amc-empire-25', 'amc-84th-street-6', 'amc-34th-street-14', 'amc-kips-bay-15', 'amc-19th-st-east-6', 'amc-village-7'], theatersOut: [], why: '' })) };
      }
      return { headline: 'x', note: '', options: [], checked: [], alternatives: [] };
    },
  };
  const began = Date.now();
  const out = await new AsyncFunction(...Object.keys(g), 'T', body)(...Object.values(g), T);
  const checked = out.report.steps.filter((s) => s.theater && s.day).map((s) => `${s.day} ${s.theater} ${s.found}`).sort();
  return { ...out, loads, most, checked, ms: Date.now() - began, ahead: (out.report.steps.find((s) => s.loadedWhilePlanning) || {}).loadedWhilePlanning };
}
module.exports = { run, plus };
if (process.env.SEAT_SCOUT_SRC) return;

test('pages for the likely days load while Claude plans; every planned showtime is still checked, once', async () => {
  const days = [plus(1), plus(2)];
  const r = await run({ text: 'Dune, tomorrow', days });
  assert.strictEqual(r.report.error, undefined);
  assert.deepStrictEqual(r.ahead.days, [plus(1)]);
  assert.deepStrictEqual(r.ahead.usedDays, [plus(1)]);
  assert.ok(r.loads.some((l) => !l.afterPlan), 'started before the plan was in');
  assert.strictEqual(r.checked.length, 14);
  assert.ok(r.checked.every((c) => c.endsWith(' 1')));
  assert.strictEqual(new Set(r.loads.map((l) => l.slug + l.day)).size, r.loads.length, 'no page is loaded twice');
  assert.ok(r.most <= 3, 'never more than 3 pages at once');
});

test('a wrong guess hides nothing, and guessing stops when the plan arrives', async () => {
  const days = [plus(20), plus(21)];
  const wrong = await run({ text: 'Dune, tomorrow', days, planMs: 60 });
  assert.strictEqual(wrong.report.error, undefined);
  assert.deepStrictEqual(wrong.ahead.usedDays, []);
  assert.strictEqual(wrong.checked.length, 14);
  assert.ok(wrong.checked.every((c) => days.some((d) => c.startsWith(d))));
  assert.ok(!wrong.loads.some((l) => l.afterPlan && l.day === plus(1)), 'nothing guessed is loaded after the plan');
});

test('the next day starts loading before the current one is finished', async () => {
  const days = [plus(20), plus(21), plus(22)];
  const r = await run({ text: 'Dune, tomorrow', days, planMs: 5 });
  assert.strictEqual(r.checked.length, 21);
  const last = Math.max(...r.loads.filter((l) => l.day === days[0]).map((l) => l.at));
  assert.ok(r.loads.some((l) => l.day === days[1] && l.at - last < 35), 'shares the browsers with the last page of day 1');
});

test('a question back, or a failed plan, leaves no browser reserved', async () => {
  const q = await run({ text: 'something, tomorrow', days: [], ask: 'Which movie?' });
  assert.strictEqual(q.state.headline, 'Which movie?');
  assert.strictEqual(q.searchLoading, 0);
  const f = await run({ text: 'Dune, tomorrow', days: [], failPlan: true });
  assert.match(f.report.error, /declined/);
  assert.strictEqual(f.searchLoading, 0);
});
