'use strict';
// Shared movie lists on the server (proxy-worker.js, 1.57+): only the owner's
// phone can send AMC's lists, anyone can read them, and the daily lookup runs
// once and is kept.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'proxy-worker.js'), 'utf8').replace('export default', 'const worker =');
// Pitch-writing calls (no web search) get an empty answer unless a test asks
// to see them, so the other tests count only the lookups they're about.
const load = (fetchImpl, { compose = false } = {}) => new Function('fetch', `${src}\nreturn { worker, cleanCatalog, parseInfo };`)(
  compose || !fetchImpl ? fetchImpl : async (url, init) => (/^For each of these films/.test(String((JSON.parse(init.body).messages || [{}])[0].content)) ? claudeReply('{"movies":[]}')() : fetchImpl(url, init)));

const OWNER = 'owner-secret-123456';
function env() {
  const kv = new Map();
  return { OWNER_CODE: OWNER, ANTHROPIC_API_KEY: 'k', kv,
    SEATSCOUT: {
      get: async (k, t) => (kv.has(k) ? (t === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => { kv.set(k, v); },
    } };
}
const req = (p, { method = 'GET', owner, body } = {}) => new Request(`https://w.example${p}`, {
  method, body: body && JSON.stringify(body), headers: { ...(owner ? { 'x-seat-scout-owner': owner } : {}), 'cf-connecting-ip': '1.2.3.4' } });
const claudeReply = (text) => async () => new Response(JSON.stringify({ type: 'message', stop_reason: 'end_turn',
  content: [{ type: 'text', text }], usage: { input_tokens: 1000, output_tokens: 500, server_tool_use: { web_search_requests: 3 } } }));

test('cleanCatalog keeps titles and short facts only', () => {
  const { cleanCatalog } = load();
  const c = cleanCatalog({ now: [{ title: ' Behemoth ', runtime: '2 hr 10 min', evil: '<script>' }, { title: '' }, null],
    soon: [{ title: 'Dune', releaseText: 'Opens Mar 4', release: '2027-03-04', onSale: true }, { title: 'X', release: 'soon', onSale: 'yes' }] });
  assert.deepStrictEqual(c.now, [{ title: 'Behemoth', runtime: '2 hr 10 min' }]);
  assert.deepStrictEqual(c.soon[0], { title: 'Dune', releaseText: 'Opens Mar 4', release: '2027-03-04', onSale: true });
  assert.strictEqual(c.soon[1].release, undefined);
  assert.strictEqual(c.soon[1].onSale, undefined, 'only a real true is kept');
  assert.strictEqual(cleanCatalog({ now: [], soon: [{ title: 'a' }] }), null);
  assert.strictEqual(cleanCatalog({ now: Array.from({ length: 400 }, (_, i) => ({ title: `M${i}` })) }).now.length, 150);
});

test('parseInfo merges with what was known and drops old entries', () => {
  const { parseInfo } = load();
  const now = Date.now();
  const prev = { movies: { Old: { genre: 'Drama', rt: 50, at: now - 90 * 86400000 }, Kept: { genre: 'Comedy', rt: 70, at: now - 86400000 } } };
  const out = parseInfo('```json\n{"movies":[{"title":"Behemoth","genre":"Horror","rt":88}],"comingSoon":[{"title":"Dune","opens":"2027-03-04","genre":"Sci-fi","rt":null}]}\n```', prev, now);
  assert.deepStrictEqual(Object.keys(out.movies).sort(), ['Behemoth', 'Dune', 'Kept']);
  assert.strictEqual(out.movies.Behemoth.rt, 88);
  assert.deepStrictEqual(out.soon, [{ title: 'Dune', release: '2027-03-04' }]);
  assert.throws(() => parseInfo('sorry, no', prev, now));
});

test('only the owner can send lists; anyone can read them', async () => {
  const { worker } = load();
  const e = env();
  const body = { now: [{ title: 'Behemoth' }], soon: [{ title: 'Dune' }] };
  assert.strictEqual((await worker.fetch(req('/shared/catalog', { method: 'POST', body }), e)).status, 401);
  assert.strictEqual((await worker.fetch(req('/shared/catalog', { method: 'POST', owner: 'owner-secret-123457', body }), e)).status, 401);
  assert.strictEqual((await worker.fetch(req('/shared/check', { method: 'POST', owner: OWNER }), e)).status, 200);
  const ok = await worker.fetch(req('/shared/catalog', { method: 'POST', owner: OWNER, body }), e);
  assert.strictEqual(ok.status, 200);
  const got = await (await worker.fetch(req('/shared'), e)).json();
  assert.deepStrictEqual(got.catalog.now, [{ title: 'Behemoth' }]);
  assert.strictEqual(got.info, null);
});

test('wrong owner codes lock the address out, but never the right code, and write nothing', async () => {
  const { worker } = load();
  const e = env();
  for (let i = 0; i < 10; i++) await worker.fetch(req('/shared/check', { method: 'POST', owner: 'nope-nope-nope-nope' }), e);
  assert.strictEqual((await worker.fetch(req('/shared/check', { method: 'POST', owner: 'nope-nope-nope-nope' }), e)).status, 429);
  assert.strictEqual((await worker.fetch(req('/shared/check', { method: 'POST', owner: OWNER }), e)).status, 200, 'right code still works');
  assert.strictEqual(e.kv.size, 0, 'no KV writes for wrong codes');
});

test('IPv6 addresses in the same /64 share one lockout', async () => {
  const { worker } = load();
  const e = env();
  const from = (n) => new Request('https://w.example/', { method: 'POST', body: '{}', headers: { 'x-seat-scout-code': 'wrong-code-12345', 'cf-connecting-ip': `2001:db8:1:2::${n}` } });
  for (let i = 0; i < 10; i++) await worker.fetch(from(i), e);
  assert.strictEqual((await worker.fetch(from(999), e)).status, 429);
  assert.strictEqual(e.kv.size, 0);
});

test('a much shorter list does not replace today’s fuller one', async () => {
  const { worker } = load();
  const e = env();
  const films = (n) => ({ now: Array.from({ length: n }, (_, i) => ({ title: `Film ${i}` })) });
  assert.strictEqual((await worker.fetch(req('/shared/catalog', { method: 'POST', owner: OWNER, body: films(30) }), e)).status, 200);
  assert.strictEqual((await worker.fetch(req('/shared/catalog', { method: 'POST', owner: OWNER, body: films(8) }), e)).status, 409);
  assert.strictEqual(JSON.parse(e.kv.get('shared:catalog')).now.length, 30);
  assert.strictEqual((await worker.fetch(req('/shared/catalog', { method: 'POST', owner: OWNER, body: films(25) }), e)).status, 200);
});

test('invite-code calls: two KV writes each, hourly limit, and Claude being unreachable is a clean error', async () => {
  let fail = false;
  const { worker } = load(async () => { if (fail) throw new Error('network down'); return claudeReply('{"title":"x","why":"y"}')(); });
  const e = env();
  const CODE = 'friend-code-123456';
  e.kv.set(`code:${CODE}`, JSON.stringify({ name: 'Sam', capUsd: 50 }));
  let writes = 0; const put = e.SEATSCOUT.put; e.SEATSCOUT.put = async (k, v) => { writes++; return put(k, v); };
  const call = () => worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { 'x-seat-scout-code': CODE, 'cf-connecting-ip': '1.2.3.4' },
    body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 100, system: 'You plan movie outings for one person', messages: [{ role: 'user', content: 'x' }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: { type: 'object', properties: { title: {}, why: {} } } } } }) }), e);
  assert.strictEqual((await call()).status, 200);
  assert.strictEqual(writes, 2);
  fail = true;
  const r = await call();
  assert.strictEqual(r.status, 502);
  assert.match((await r.json()).error.message, /Couldn’t reach Claude/);
  const u = JSON.parse(e.kv.get(`usage:${CODE}:${new Date().toISOString().slice(0, 7)}`));
  assert.strictEqual(u.hourCalls, 2);
  assert.ok(u.usd < 0.05, 'the failed call’s hold was released');
  u.hourCalls = 40; e.kv.set(`usage:${CODE}:${new Date().toISOString().slice(0, 7)}`, JSON.stringify(u));
  assert.strictEqual((await call()).status, 429);
});

test('the daily lookup runs once, is kept, and is counted', async () => {
  let calls = 0;
  const fake = async (...a) => { calls++; return claudeReply('{"movies":[{"title":"Behemoth","genre":"Horror","rt":88}],"comingSoon":[]}')(...a); };
  const { worker } = load(fake);
  const e = env();
  await worker.fetch(req('/shared/catalog', { method: 'POST', owner: OWNER, body: { now: [{ title: 'Behemoth' }] } }), e);
  const waits = [];
  await worker.scheduled({}, e, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.strictEqual(calls, 1);
  const got = await (await worker.fetch(req('/shared'), e)).json();
  assert.strictEqual(got.info.movies.Behemoth.genre, 'Horror');
  // A second run the same day does nothing, and the owner's request returns the kept copy.
  const r = await (await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e)).json();
  assert.strictEqual(calls, 1);
  assert.strictEqual(r.info.movies.Behemoth.rt, 88);
  const usage = JSON.parse(e.kv.get(`usage:shared:${new Date().toISOString().slice(0, 7)}`));
  assert.ok(usage.usd > 0.03 && usage.calls === 2, 'the lookup, then writing the pitch (no search)');
});

test('a failed lookup keeps the old facts and waits before retrying', async () => {
  let calls = 0;
  const { worker } = load(async () => { calls++; return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } })); });
  const e = env();
  e.kv.set('shared:info', JSON.stringify({ at: Date.now() - 30 * 3600000, movies: { A: { genre: 'Drama', rt: 1, at: Date.now() } }, soon: [] }));
  const res = await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e);
  assert.strictEqual(res.status, 502);
  assert.strictEqual(JSON.parse(e.kv.get('shared:info')).movies.A.genre, 'Drama');
  await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e);
  assert.strictEqual(calls, 1);
});

test('the Claude proxy still answers POST / as before', async () => {
  const { worker } = load();
  const res = await worker.fetch(new Request('https://w.example/', { method: 'POST', body: '{}', headers: { 'x-seat-scout-code': 'short' } }), env());
  assert.strictEqual(res.status, 401);
});

test('films sent later in the day are looked up, at most every 6 hours', async () => {
  let calls = 0;
  const { worker } = load(async (...a) => { calls++; return claudeReply('{"movies":[{"title":"The Debut","genre":"Drama","rt":80}],"comingSoon":[]}')(...a); });
  const e = env();
  e.kv.set('shared:catalog', JSON.stringify({ at: Date.now(), now: [{ title: 'Behemoth' }, { title: 'The Debut' }], soon: [] }));
  e.kv.set('shared:info', JSON.stringify({ at: Date.now() - 3600000, lastTry: Date.now() - 7 * 3600000, movies: { Behemoth: { genre: 'Horror', rt: 88, at: Date.now() } }, soon: [] }));
  const r = await (await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e)).json();
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(Object.keys(r.info.movies).sort(), ['Behemoth', 'The Debut']);
  // Everything known now: no new lookup.
  await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e);
  assert.strictEqual(calls, 1);
});

test('second pass fills blank scores; a blank never erases a score', async () => {
  const prompts = [];
  const { worker, parseInfo } = load(async (url, init) => {
    const b = JSON.parse(init.body); prompts.push(b.messages[0].content);
    const first = prompts.length === 1;
    return claudeReply(first
      ? '{"movies":[{"title":"Dune: Part Three","genre":"Sci-fi","lang":"English","rt":null},{"title":"Elf","genre":"Comedy","lang":"English","rt":null},{"title":"Pushpa 3","genre":"Action","lang":"Telugu","rt":null}],"comingSoon":[]}'
      : '{"movies":[{"title":"dune: part three","rt":83},{"title":"Pushpa 3","rt":null}]}')();
  });
  const e = env();
  e.kv.set('shared:catalog', JSON.stringify({ at: Date.now(), now: [{ title: 'Dune: Part Three' }, { title: 'Elf' }, { title: 'Pushpa 3' }], soon: [] }));
  e.kv.set('shared:info', JSON.stringify({ at: Date.now() - 2 * 3600000, lastTry: Date.now() - 7 * 3600000, movies: { Elf: { genre: 'Comedy', rt: 85, at: Date.now() } }, soon: [] }));
  const r = await (await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e)).json();
  assert.strictEqual(prompts.length, 2, 'old-format copy is looked up again, then a second pass');
  assert.match(prompts[1], /Dune: Part Three/);
  assert.doesNotMatch(prompts[1], /- Elf/, 'Elf already had a score');
  assert.strictEqual(r.info.movies['Dune: Part Three'].rt, 83);
  assert.strictEqual(r.info.movies.Elf.rt, 85, 'kept');
  assert.strictEqual(r.info.movies['Pushpa 3'].lang, 'Telugu');
  assert.strictEqual(r.info.v, 3);
  assert.ok(parseInfo);
});

test('coming films keep only the details Claude gave, and keep them on later runs', () => {
  const { parseInfo } = load();
  const now = Date.now();
  const a = parseInfo(JSON.stringify({ movies: [], comingSoon: [
    { title: 'Pendulum', opens: '2027-01-01', premise: '  A hypnotist\'s session goes wrong. ', studio: 'A24', director: '', stars: ['Joaquin Phoenix', '', 'X', 'Y'], basis: '', buzz: null },
    { title: 'Drag', opens: '2027-01-29', premise: 'A racer.', studio: '', director: '', stars: [] }] }), null, now);
  assert.deepStrictEqual(a.movies.Pendulum, { genre: '', lang: '', rt: null, at: now, premise: "A hypnotist's session goes wrong.", studio: 'A24', stars: ['Joaquin Phoenix', 'X'] });
  assert.deepStrictEqual(Object.keys(a.movies.Drag).sort(), ['at', 'genre', 'lang', 'premise', 'rt']);
  const b = parseInfo(JSON.stringify({ movies: [{ title: 'Pendulum', genre: 'Horror', rt: null }], comingSoon: [] }), a, now + 1);
  assert.strictEqual(b.movies.Pendulum.premise, "A hypnotist's session goes wrong.");
  assert.strictEqual(b.movies.Pendulum.genre, 'Horror');
});

test('between lookups: unknown films are searched, researched ones just get a pitch written, playing ones a genre', async () => {
  const calls = [];
  const { worker } = load(async (url, init) => {
    const b = JSON.parse(init.body); const p = b.messages[0].content; calls.push({ p, search: !!b.tools });
    const asked = [...p.matchAll(/^- (.+)$/gm)].map((m) => m[1]).concat([...p.matchAll(/"title":"([^"]+)"/g)].map((m) => m[1]));
    return claudeReply(JSON.stringify({ movies: asked.map((t) => (t === 'The Debut' ? { title: 'the debut', genre: 'Drama', lang: 'English' } : { title: t, pitch: `Pitch for ${t}.` })).concat([{ title: 'Not Asked', pitch: 'x' }]) }))();
  }, { compose: true });
  const e = env();
  const now = Date.now();
  e.kv.set('shared:catalog', JSON.stringify({ at: now, now: [{ title: 'Behemoth' }, { title: 'The Debut' }], soon: [{ title: 'Pendulum' }] }));
  e.kv.set('shared:info', JSON.stringify({ v: 3, at: now - 3600000, lastTry: now - 3600000,
    movies: { Behemoth: { genre: 'Horror', rt: 88, at: now }, 'The Debut': { genre: '', lang: '', rt: 91, at: now }, Pendulum: { genre: 'Drama', lang: 'English', rt: null, at: now, premise: 'A husband grows paranoid.', stars: ['Joseph Gordon-Levitt'] } },
    soon: [{ title: 'Lice', release: '2027-02-05' }] }));
  const r = (await (await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e)).json()).info;
  const searched = calls.filter((c) => c.search).map((c) => c.p).join(' '), written = calls.filter((c) => !c.search).map((c) => c.p).join(' ');
  assert.match(searched, /- Lice/, 'nothing known: searched');
  assert.match(searched, /- The Debut/, 'genre: searched');
  assert.doesNotMatch(searched, /Pendulum/, 'researched before: no search');
  assert.match(written, /"title":"Pendulum".*Joseph Gordon-Levitt/, 'its facts go to the writer');
  assert.doesNotMatch(searched, /Behemoth/, 'has a genre: not searched');
  assert.match(written, /"title":"Behemoth","playing":true/, 'playing films get a pitch written from what Claude knows');
  assert.strictEqual(r.movies.Pendulum.pitch, 'Pitch for Pendulum.');
  assert.strictEqual(r.movies.Lice.pitch, 'Pitch for Lice.');
  assert.strictEqual(r.movies['The Debut'].genre, 'Drama');
  assert.strictEqual(r.movies.Behemoth.genre, 'Horror', 'never overwritten');
  assert.strictEqual(r.movies['Not Asked'], undefined, 'only films asked about');
  // Within 6 hours: nothing more.
  const n = calls.length;
  await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e);
  assert.strictEqual(calls.length, n);
});

test('many unknown films are searched in batches of 5; the owner can refill now, no one else', async () => {
  const prompts = [];
  const { worker } = load(async (url, init) => {
    const p = JSON.parse(init.body).messages[0].content; prompts.push(p);
    const asked = [...p.matchAll(/^- (.+)$/gm)].map((m) => m[1]);
    return claudeReply(JSON.stringify({ movies: asked.map((t) => (t === 'Behemoth!' ? { title: 'Behemoth', genre: 'Horror' } : { title: t, pitch: `About ${t}.` })) }))();
  });
  const e = env();
  const now = Date.now();
  const soon = Array.from({ length: 23 }, (_, i) => ({ title: `Film ${i}` }));
  e.kv.set('shared:catalog', JSON.stringify({ at: now, now: [{ title: 'Behemoth!' }], soon }));
  e.kv.set('shared:info', JSON.stringify({ v: 3, at: now - 3600000, lastTry: now - 3600000, fillTry: now - 3600000, movies: { 'Behemoth!': { genre: '', lang: '', rt: 79, at: now } }, soon: [] }));
  await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e);
  assert.strictEqual(prompts.length, 0, 'waits 6 hours between fills');
  const r = (await (await worker.fetch(new Request('https://w.example/shared/info', { method: 'POST', headers: { 'x-seat-scout-owner': OWNER, 'x-seat-scout-refill': 'yes', 'cf-connecting-ip': '1.2.3.4' } }), e)).json()).info;
  assert.strictEqual(prompts.length, 6, '23 coming films in 5 calls, the playing one in its own');
  assert.strictEqual(r.movies['Film 22'].pitch, 'About Film 22.');
  assert.strictEqual(r.movies['Behemoth!'].genre, 'Horror', 'titles match without punctuation');
  const n = prompts.length;
  await worker.fetch(new Request('https://w.example/shared/info', { method: 'POST', headers: { 'x-seat-scout-refill': 'yes', 'cf-connecting-ip': '5.6.7.8' } }), e);
  assert.strictEqual(prompts.length, n);
});

test('each film is looked for at most 3 times, spaced out, then never again', () => {
  const { gaps, parseInfo } = new Function('fetch', `${src}\nreturn { gaps, parseInfo };`)();
  const day = 86400000, t0 = Date.UTC(2026, 11, 22);
  const cat = { now: [], soon: [{ title: 'Obscure' }] };
  const info = (tries, ago) => ({ movies: { Obscure: { genre: '', rt: null, at: t0, ...(tries ? { fillTries: tries, fillAt: t0 - ago * day } : {}) } }, soon: [] });
  assert.deepStrictEqual(gaps(info(0, 0), cat, t0).soon, ['Obscure'], 'first try at once');
  assert.deepStrictEqual(gaps(info(1, 2), cat, t0).soon, [], 'second waits 3 days');
  assert.deepStrictEqual(gaps(info(1, 3), cat, t0).soon, ['Obscure']);
  assert.deepStrictEqual(gaps(info(2, 9), cat, t0).soon, [], 'third waits 10 more');
  assert.deepStrictEqual(gaps(info(2, 10), cat, t0).soon, ['Obscure']);
  assert.deepStrictEqual(gaps(info(3, 400), cat, t0).soon, [], 'never a fourth');
  // The daily lookup keeps the count.
  const out = parseInfo('{"movies":[{"title":"Obscure","genre":"Drama","rt":null}],"comingSoon":[]}', info(2, 1), t0);
  assert.strictEqual(out.movies.Obscure.fillTries, 2);
});

test('pitches from the older, longer brief are rewritten once, without a search; an empty one means nothing to add', async () => {
  const calls = [];
  const { worker } = load(async (url, init) => {
    const b = JSON.parse(init.body); calls.push({ p: b.messages[0].content, search: !!b.tools });
    return claudeReply('{"movies":[{"title":"Jumanji: Open World","pitch":""},{"title":"Artificial","pitch":"Guadagnino on OpenAI’s boardroom coup, with Andrew Garfield."}]}')();
  }, { compose: true });
  const e = env();
  const now = Date.now();
  e.kv.set('shared:catalog', JSON.stringify({ at: now, now: [], soon: [{ title: 'Jumanji: Open World' }, { title: 'Artificial' }] }));
  e.kv.set('shared:info', JSON.stringify({ v: 3, at: now - 3600000, lastTry: now - 3600000, composed: 1, movies: {
    'Jumanji: Open World': { genre: 'Adventure', rt: null, at: now, composed: now - 1000, pitch: 'Dwayne Johnson and Kevin Hart return as the game’s avatars and chaos spill into the real world.' },
    Artificial: { genre: 'Drama', rt: null, at: now, composed: now - 1000, pitch: 'Luca Guadagnino dramatizes Sam Altman’s 2023 ouster from and return to OpenAI, with Andrew Garfield.' } }, soon: [] }));
  const r = (await (await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e)).json()).info;
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].search, false);
  assert.match(calls[0].p, /earlierPitch/);
  assert.strictEqual(r.movies.Artificial.pitch, 'Guadagnino on OpenAI’s boardroom coup, with Andrew Garfield.');
  assert.strictEqual(r.movies['Jumanji: Open World'].pitch, '', 'the title says it all');
  // Six hours on: nothing is searched or rewritten again.
  const later = JSON.parse(e.kv.get('shared:info')); later.fillTry = now - 7 * 3600000; e.kv.set('shared:info', JSON.stringify(later));
  await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e);
  assert.strictEqual(calls.length, 1);
});

test('each film is looked up once; scores and coming films weekly; quiet days cost nothing', async () => {
  const calls = [];
  const { worker } = load(async (url, init) => {
    const b = JSON.parse(init.body), p = b.messages[0].content; calls.push({ p, uses: b.tools[0].max_uses });
    if (/Tomatometer score of each/.test(p)) return claudeReply('{"movies":[{"title":"Behemoth","rt":90},{"title":"New One","rt":null}]}')();
    if (/^Today is .*\n\nFill in/.test(p)) return claudeReply('{"movies":[{"title":"New One","genre":"Drama","lang":"English","pitch":"x"}]}')();
    return claudeReply('{"movies":[],"comingSoon":[{"title":"Pendulum","opens":"2027-01-29","genre":"Horror","lang":"English","pitch":"y"}]}')();
  });
  const e = env(), day = 86400000;
  const film = { genre: 'Horror', lang: 'English', rt: 88, pitchV: 3, composed: 3 };
  const lists = (now) => e.kv.set('shared:catalog', JSON.stringify({ at: Date.now(), now: now.map((title) => ({ title })), soon: [] }));
  const ago = (d, more = {}) => { const at = Date.now() - d * day; const i = JSON.parse(e.kv.get('shared:info') || '{}'); e.kv.set('shared:info', JSON.stringify({ ...i, at, lastTry: at, fillTry: at, ...more })); };
  const cron = async () => { const w = []; calls.length = 0; await worker.scheduled({}, e, { waitUntil: (p) => w.push(p) }); await Promise.all(w); return JSON.parse(e.kv.get('shared:info')); };
  lists(['Behemoth']);
  // A copy written before 1.84, a day old.
  ago(1, { v: 3, movies: { Behemoth: { ...film, at: Date.now() - day } }, soon: [] });
  let info = await cron();
  assert.strictEqual(calls.length, 0, 'nothing new: no lookup');
  assert.ok(Date.now() - info.at < 5000, 'still marked as checked today, so phones don’t look things up themselves');
  assert.strictEqual(info.movies.Behemoth.rt, 88);
  // A film that has just appeared: itself and its score only.
  lists(['Behemoth', 'New One']); ago(1);
  info = await cron();
  assert.strictEqual(calls.length, 2);
  assert.ok(calls.every((c) => /- New One/.test(c.p) && !/- Behemoth/.test(c.p)));
  assert.ok(calls.some((c) => c.uses === 3), 'one film: few searches');
  assert.strictEqual(info.movies['New One'].genre, 'Drama');
  // The next day: known, though it has no score yet.
  ago(1); await cron();
  assert.strictEqual(calls.length, 0);
  // A week on: coming films and scores, nothing about films already known.
  const old = JSON.parse(e.kv.get('shared:info'));
  Object.values(old.movies).forEach((m) => { if (m.rtAt) m.rtAt -= 7 * day; m.at -= 70 * day; });
  ago(1, { fullAt: Date.now() - 7 * day, movies: old.movies });
  info = await cron();
  assert.strictEqual(calls.length, 2);
  assert.doesNotMatch(calls[0].p, /- Behemoth/);
  assert.match(calls[1].p, /- Behemoth/);
  assert.strictEqual(info.movies.Behemoth.rt, 90);
  assert.strictEqual(info.movies.Behemoth.genre, 'Horror', 'a film still listed is never forgotten');
  assert.deepStrictEqual(info.soon.map((x) => x.title), ['Pendulum']);
});

test('a failed score lookup is tried again the next day', async () => {
  let calls = 0;
  const { worker } = load(async () => { calls++; return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } })); });
  const e = env(), now = Date.now(), at = now - 86400000;
  e.kv.set('shared:catalog', JSON.stringify({ at: now, now: [{ title: 'Behemoth' }], soon: [] }));
  e.kv.set('shared:info', JSON.stringify({ v: 3, at, lastTry: at, fullAt: at, movies: { Behemoth: { genre: 'Horror', rt: 88, at, pitchV: 3, composed: 3, rtAt: now - 8 * 86400000 } }, soon: [] }));
  const r = (await (await worker.fetch(req('/shared/info', { method: 'POST', owner: OWNER }), e)).json()).info;
  assert.strictEqual(calls, 1);
  assert.match(r.scoresError, /busy/);
  assert.strictEqual(r.movies.Behemoth.rt, 88);
  assert.ok(now - r.movies.Behemoth.rtAt > 7 * 86400000, 'still due');
});
