// Seat Scout proxy (Cloudflare Worker).
// Holds your Anthropic API key so friends don't need one. Each friend uses an
// invite code with a monthly dollar cap. Only Seat Scout's own requests are
// passed on, and request contents (friends' calendars) are never stored:
// only running totals per code.
//
// Needs, in the Worker's settings:
//   - a secret named ANTHROPIC_API_KEY
//   - a KV namespace bound as SEATSCOUT
// Add a friend: make a random code (on a Mac: openssl rand -hex 8), then in the
// KV namespace add key  code:<that code>  with value
//   {"name":"Sam","capUsd":5}        (add "fast":true for fast mode, "active":false to turn off)
// Codes shorter than MIN_CODE_LENGTH are refused, so names can't be guessed.
// See usage: keys named  usage:<code>:<YYYY-MM>  hold {"calls":..,"usd":..}.
//
// Also set a monthly spend limit in the Anthropic console: it is the backstop
// if anything here is ever got around.
//
// Shared movie lists (1.57+): one copy for every phone instead of each phone
// doing its own work.
//   - AMC's Now Playing and Coming Soon lists can only be read on a phone (AMC
//     blocks servers), so the owner's phone sends them here after reading AMC.
//     Only a request carrying the secret OWNER_CODE may send them.
//   - Genres, Rotten Tomatoes scores and upcoming films are looked up here once
//     a day by a Cron Trigger (one Claude web search, about 10-25 cents a day,
//     on the key above; totals in  usage:shared:<YYYY-MM>).
//   - Every phone reads both with  GET /shared  (no code needed: it is public
//     movie information, nothing personal).
// Needs: a secret named OWNER_CODE (the owner's phone asks for it once), and a
// Cron Trigger (Settings > Triggers > Cron Triggers), e.g.  17 10 * * *  (daily).

const MODEL = 'claude-opus-5-5';
const PRICES = { standard: [4, 20], fast: [8, 40] }; // $ per million tokens, in / out
const DEFAULT_CAP_USD = 5;
const MIN_CODE_LENGTH = 12;
const MAX_BODY_BYTES = 250000;      // a real search sends well under this
const MAX_OUTPUT_TOKENS = 16000;
const CALLS_PER_HOUR = 40;          // per code; a search makes 2-3 calls
const BAD_CODES_PER_HOUR = 10;      // per internet address, then locked out for the hour
const EFFORTS = ['low', 'medium', 'high'];
// The answer formats Seat Scout asks for (the top-level fields of each schema).
const SCHEMAS = [
  'aliases,askUser,calendar,days,depth,dolby,format,frontRows,frontRowsOut,groupSize,movie,priority,readBack,runtimeMinutes,summary,weekdayTimes,weekendTimes',
  'title,why',
  'alternatives,checked,headline,note,options',
  'intent,movies,reply', // reading a message: search, or a to-watch list change (1.53+)
];
// How each kind of Seat Scout request begins.
const SYSTEM_PREFIXES = ['You plan movie outings', 'You read messages typed into Seat Scout'];
// The daily genres & Rotten Tomatoes lookup runs here (runInfo), not through
// the proxy: phones can't send web-search requests, so an invite code can't
// be used to run open-ended searches on the server's key.
const INFO_PREFIX = 'You look up movie facts for Seat Scout';
const SEARCH_USD = 0.01; // $10 per 1,000 searches

// Shared lists.
const SHARED_MAX_TITLES = 150;
const INFO_FRESH_MS = 20 * 3600000;  // the daily run is skipped if one ran this recently
const INFO_RETRY_MS = 6 * 3600000;   // and waits this long after a failed one
const INFO_SEARCHES = 6;
const SCORE_SEARCHES = 8;     // second pass, for scores the first one left blank
const FILL_SEARCHES = 5;      // third pass, per call: synopses of coming films and genres the first left blank
const FILL_BATCH = 5;         // films per call: with more, Claude answers from memory and leaves new films blank
const FILL_BATCHES = 8;       // calls at most, run together
// Each film is looked for at most 3 times: now, 3 days later, then 10 days
// after that (more gets published as it nears opening). Then never again, so
// an obscure film can't run up a bill.
const FILL_WAITS_D = [0, 3, 10];
const INFO_VERSION = 3;      // 2: each film's language; 3: details of coming films. An older copy is looked up again
// Since 1.84 a film's genre, language and pitch are looked up once, when it
// first appears; its score when it starts playing and then weekly; and the
// list of coming films weekly. (6 hours short of 7 days, so a daily run that
// starts a little early still counts.)
const WEEK_MS = 7 * 86400000 - 6 * 3600000;
const SCORES_AT_ONCE = 25;
const INFO_KEEP_MS = 60 * 86400000;  // forget a film's facts after 60 days

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const err = (status, type, message) => json({ type: 'error', error: { type, message } }, status);
const hourKey = () => new Date().toISOString().slice(0, 13);
const round = (n) => Math.round(n * 10000) / 10000;

// Wrong codes are counted in memory, not in KV: KV allows only so many writes
// a day, and counting there would let anyone with many internet addresses
// (an IPv6 connection has billions) use them up and stop Seat Scout for
// everyone. Codes are long and random, so this lockout only slows guessing.
const badTries = new Map();
const addrOf = (request) => {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip; // IPv6: per /64
};
const badKeyOf = (request) => `${addrOf(request)}|${hourKey()}`;
const tooManyBad = (request) => (badTries.get(badKeyOf(request)) || 0) >= BAD_CODES_PER_HOUR;
function noteBad(request) {
  if (badTries.size > 10000) badTries.clear();
  const k = badKeyOf(request);
  badTries.set(k, (badTries.get(k) || 0) + 1);
}

// Only Seat Scout's own requests, rebuilt field by field so nothing else gets through.
function sanitize(body, allowFast) {
  if (!body || body.model !== MODEL || typeof body.system !== 'string') return null;
  const msgs = body.messages;
  if (!Array.isArray(msgs) || !msgs.length || msgs[0].role !== 'user' || typeof msgs[0].content !== 'string') return null;
  const oc = body.output_config || {};
  const out = {
    model: MODEL,
    max_tokens: Math.min(Number(body.max_tokens) || MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS),
    system: body.system,
    output_config: {},
  };
  if (EFFORTS.includes(oc.effort)) out.output_config.effort = oc.effort;
  if (body.fallbacks === 'default') out.fallbacks = 'default';
  if (!SYSTEM_PREFIXES.some((p) => body.system.startsWith(p)) || msgs.length !== 1 || body.tools) return null;
  const schema = oc.format && oc.format.type === 'json_schema' && oc.format.schema;
  if (!schema || schema.type !== 'object' || !schema.properties) return null;
  if (!SCHEMAS.includes(Object.keys(schema.properties).sort().join(','))) return null;
  out.messages = [{ role: 'user', content: msgs[0].content }];
  out.output_config.format = { type: 'json_schema', schema };
  if (allowFast && body.speed === 'fast') out.speed = 'fast';
  return out;
}

// An uploaded AMC list, rebuilt field by field: titles and a few short facts only.
function cleanCatalog(body) {
  const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n) : '');
  const list = (a) => (Array.isArray(a) ? a : []).slice(0, SHARED_MAX_TITLES).map((x) => {
    const title = str(x && x.title, 150);
    if (!title) return null;
    const out = { title };
    const runtime = str(x.runtime, 40), releaseText = str(x.releaseText, 60), lang = str(x.lang, 30);
    if (lang) out.lang = lang;
    if (runtime) out.runtime = runtime;
    if (releaseText) out.releaseText = releaseText;
    if (typeof x.release === 'string' && /^\d{4}-\d\d-\d\d$/.test(x.release)) out.release = x.release;
    if (x.onSale === true) out.onSale = true;
    return out;
  }).filter(Boolean);
  if (!body || typeof body !== 'object') return null;
  const now = list(body.now), soon = list(body.soon);
  return now.length ? { now, soon } : null;
}

const ymdUTC = (d) => d.toISOString().slice(0, 10);
// What a coming film's row says: Claude's judgment of what's worth knowing,
// written once, not a set of fields.
const PITCH = `"pitch": one short line (at most 12 words) telling someone deciding whether to see it what the title doesn't: what it's really about, or whatever genuinely sets it apart (the director, a star, the studio, the source, strong reviews or festival buzz), whichever is most useful for this film. If the title already says it (a sequel, a re-release, a famous story), give the hook instead, or leave it empty when there's nothing worth adding. When naming people, pick the ones most moviegoers would recognize (stars over newcomers, a famous director or author over a lesser-known one). Say each thing once, plainly, no hype. Empty rather than a guess.`;
const PITCH_V = 3; // pitches written to an older brief are rewritten once (no search)
function infoPrompt(titles, today) {
  return `Today is ${today}.\n\nFilms (from AMC's lists):\n${titles.map((t) => `- ${t}`).join('\n') || '(none yet)'}\n\nFor each film: its main genres (one or two, e.g. "Sci-fi, action"), its original language (e.g. "English", "Hindi", "Telugu"), and its Rotten Tomatoes Tomatometer score as a whole number (null only if it has no score yet or you can't find it: never estimate).\n\nAlso list up to 25 films opening in US theaters over the next 12 weeks (wide releases first, then notable limited releases): exact title, opening date, genres, and original language.\n\nFor every film that hasn't opened yet (in either list), also give its ${PITCH}\n\nUse your searches (you have ${INFO_SEARCHES}) on Rotten Tomatoes' current-releases pages, a box-office roundup, and an upcoming release calendar.\n\nReply with only this JSON, no other text:\n{"movies":[{"title":"","genre":"","lang":"","rt":null,"pitch":""}],"comingSoon":[{"title":"","opens":"YYYY-MM-DD","genre":"","lang":"","pitch":""}]}\n(Leave "pitch" empty for films already playing.)`;
}
// Second pass: the Tomatometer of each film playing now that the first pass left blank.
function scoresPrompt(titles, today) {
  return `Today is ${today}.\n\nFind the current Rotten Tomatoes Tomatometer score of each of these films, playing in US theaters now. Search Rotten Tomatoes for each one (several films can share a search). Use null only if Rotten Tomatoes really has no Tomatometer for it yet (too few reviews, or a re-release/event without its own page): never estimate.\n\n${titles.map((t) => `- ${t}`).join('\n')}\n\nReply with only this JSON, no other text:\n{"movies":[{"title":"","rt":null}]}`;
}
function fillPrompt(soon, now, today) {
  return `Today is ${today}.\n\nFill in what's missing about these films. They are new or very recent, so your own knowledge is likely missing or out of date: search the web for each one (one search can cover two films), then answer from what you found.${soon.length ? `\n\nNot yet open (or just opening) in US theaters. For each, its ${PITCH}\n${soon.map((t) => `- ${t}`).join('\n')}` : ''}${now.length ? `\n\nPlaying now: for each, its main genres (one or two, e.g. "Drama, thriller"), original language, and its ${PITCH}\n${now.map((t) => `- ${t}`).join('\n')}` : ''}\n\nNever guess: leave a field empty if you can't find it.\n\nReply with only this JSON, no other text:\n{"movies":[{"title":"","genre":"","lang":"","pitch":""}]}`;
}
// Films already researched (facts kept from earlier lookups) only need the
// pitch written: no web search, so it costs about a cent.
function composePrompt(films) {
  return `For each of these films in or coming to US theaters, write its ${PITCH} Leave it empty for a film you don't actually know.\n\nWhat earlier research found (use it with what you know; "earlierPitch" was written to a looser brief: tighten it, don't copy it; leave the pitch empty if there's nothing useful beyond the title):\n${films.map((f) => JSON.stringify(f)).join('\n')}\n\nReply with only this JSON, no other text:\n{"movies":[{"title":"","pitch":""}]}`;
}
const FACT_KEYS = ['premise', 'studio', 'director', 'stars', 'basis', 'buzz'];
async function runCompose(env, info, cat, now) {
  const nowT = new Set((cat.now || []).map((x) => x.title));
  const soonT = new Set([...(cat.soon || []).map((x) => x.title), ...(info.soon || []).map((x) => x.title)].filter((t) => !nowT.has(t)));
  // Coming films with research, and playing films (well-known ones Claude can
  // pitch from what it knows; it leaves the rest empty for the search pass).
  const todo = Object.entries(info.movies || {}).filter(([t, m]) => m.pitchV !== PITCH_V && m.composed !== PITCH_V
    && ((soonT.has(t) && (m.pitch || FACT_KEYS.some((k) => m[k] && m[k].length))) || nowT.has(t))).slice(0, 60);
  if (!todo.length) return false;
  todo.forEach(([t]) => { info.movies[t] = { ...info.movies[t], composed: PITCH_V }; }); // once per film and brief
  const facts = todo.map(([t, m]) => ({ title: t, ...(nowT.has(t) ? { playing: true, genre: m.genre || undefined } : {}),
    ...Object.fromEntries(FACT_KEYS.filter((k) => m[k] && m[k].length).map((k) => [k, m[k]])), ...(m.pitch ? { earlierPitch: m.pitch } : {}) }));
  const meta = {};
  try {
    // The written pitch replaces the old one; an empty one means nothing beyond the title is worth saying.
    const j = extractJson(await askSearch(env, composePrompt(facts), 0, meta));
    info.composeFound = 0;
    (j.movies || []).forEach((r) => {
      const t = r && typeof r.title === 'string' && todo.map(([k]) => k).find((k) => sameTitle(k, r.title));
      if (!t) return;
      const pitch = details({ pitch: r.pitch }).pitch || '';
      info.movies[t] = { ...info.movies[t], pitch, pitchV: PITCH_V, at: now };
      info.composeFound++;
    });
    delete info.composeError;
  } catch (e) { info.composeError = String(e.message || e).slice(0, 120); }
  info.composeRun = { asked: todo.length, ...meta };
  return true;
}
// "Behemoth!" and "Behemoth" are the same film: punctuation and case don't count.
const sameTitle = (a, b) => { const n = (x) => String(x).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ''); return !!n(a) && n(a) === n(b); };
// Merges a gap-filling reply: fills blanks, never overwrites what's known.
function mergeFill(info, text, now) {
  const j = extractJson(text);
  let found = 0;
  (j.movies || []).forEach((m) => {
    if (!m || typeof m.title !== 'string') return;
    const t = Object.keys(info.movies).find((k) => sameTitle(k, m.title));
    if (!t) return; // only films asked about
    const old = info.movies[t], d = details(m);
    const add = { genre: line(m.genre, 40), lang: line(m.lang, 30), ...d };
    const gained = Object.keys(add).filter((k) => add[k] && add[k].length && !(old[k] && old[k].length));
    if (!gained.length) return;
    info.movies[t] = { ...old, ...Object.fromEntries(gained.map((k) => [k, add[k]])), ...(gained.includes('pitch') ? { pitchV: PITCH_V } : {}), at: now };
    found++;
  });
  return found;
}
// Titles with gaps: coming films without a synopsis, playing films without a genre.
function gaps(info, cat, now = Date.now()) {
  const has = (t, k) => { const m = (info.movies || {})[t]; return !!(m && m[k]); };
  const due = (t) => {
    const m = (info.movies || {})[t] || {}, n = m.fillTries || 0;
    return n < FILL_WAITS_D.length && now - (m.fillAt || 0) >= FILL_WAITS_D[n] * 86400000;
  };
  const nowT = [...new Set((cat.now || []).map((x) => x.title))];
  const soonT = [...new Set([...(cat.soon || []).map((x) => x.title), ...(info.soon || []).map((x) => x.title)])].filter((t) => !nowT.includes(t));
  const known = (t) => FACT_KEYS.some((k) => has(t, k)); // researched before: the pitch is written without a search
  const pitched = (t) => has(t, 'pitch') || ((info.movies || {})[t] || {}).pitchV === PITCH_V;
  const composed = (t) => ((info.movies || {})[t] || {}).composed === PITCH_V;
  return { soon: soonT.filter((t) => !pitched(t) && !known(t) && due(t)).slice(0, 30),
    now: nowT.filter((t) => (!has(t, 'genre') || (!pitched(t) && composed(t))) && due(t)).slice(0, 14) };
}
async function runFill(env, info, cat, now) {
  const g = gaps(info, cat, now);
  if (!g.soon.length && !g.now.length) return false;
  // Counted before asking, so a failed call counts as a try too.
  g.soon.concat(g.now).forEach((t) => {
    const m = info.movies[t] || { genre: '', lang: '', rt: null, at: now };
    info.movies[t] = { ...m, fillTries: (m.fillTries || 0) + 1, fillAt: now };
  });
  info.fillTry = now;
  // Coming films and playing ones in separate small calls, all at once.
  const batches = [];
  for (let i = 0; i < g.soon.length; i += FILL_BATCH) batches.push({ soon: g.soon.slice(i, i + FILL_BATCH), now: [] });
  for (let i = 0; i < g.now.length; i += FILL_BATCH + 2) batches.push({ soon: [], now: g.now.slice(i, i + FILL_BATCH + 2) });
  batches.splice(FILL_BATCHES);
  const today = ymdUTC(new Date(now));
  const metas = batches.map(() => ({}));
  const replies = await Promise.allSettled(batches.map((b, i) => askSearch(env, fillPrompt(b.soon, b.now, today), FILL_SEARCHES, metas[i])));
  info.fillFound = 0;
  const errors = [];
  replies.forEach((r, i) => {
    if (r.status !== 'fulfilled') { errors.push(String(r.reason && r.reason.message || r.reason).slice(0, 80)); return; }
    metas[i].sample = line(r.value.slice(0, 400), 400);
    try { const n = mergeFill(info, r.value, now); info.fillFound += n; metas[i].filled = n; } catch (e) { errors.push(String(e.message || e).slice(0, 80)); metas[i].sample = line(r.value.slice(-300), 300); }
  });
  info.fillRuns = metas.map((m, i) => ({ asked: batches[i].soon.length + batches[i].now.length, ...m }));
  info.fillAsked = g.soon.length + g.now.length;
  if (errors.length) info.fillError = errors.join('; ').slice(0, 160); else delete info.fillError;
  return true;
}
// What makes a coming film worth a look: kept only when Claude gave it.
function details(m) {
  const str = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
  const d = { pitch: str(m.pitch, 220), premise: str(m.premise, 140), studio: str(m.studio, 40), director: str(m.director, 50), basis: str(m.basis, 70), buzz: str(m.buzz, 70),
    stars: (Array.isArray(m.stars) ? m.stars : []).map((x) => str(x, 40)).filter(Boolean).slice(0, 2) };
  Object.keys(d).forEach((k) => { if (!d[k] || (Array.isArray(d[k]) && !d[k].length)) delete d[k]; });
  return d;
}
// Text found on the web reaches every phone and the planner's prompt: one short line, no control characters.
const line = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const extractJson = (text) => JSON.parse((/\{[\s\S]*\}/.exec(String(text).replace(/```json|```/g, '')) || ['{}'])[0]);
// Claude's reply, merged into what was known before. A blank never erases a
// value found earlier.
function parseInfo(text, prev, now) {
  const j = extractJson(text);
  const movies = {};
  Object.entries((prev && prev.movies) || {}).forEach(([t, m]) => { if (m && now - (m.at || 0) < INFO_KEEP_MS) movies[t] = m; });
  const put = (m) => {
    if (!m || typeof m.title !== 'string' || !m.title.trim()) return;
    const t = line(m.title, 150), old = movies[t] || {};
    movies[t] = { genre: line(m.genre || old.genre, 40), lang: line(m.lang || old.lang, 30),
      rt: Number.isFinite(m.rt) ? m.rt : (Number.isFinite(old.rt) ? old.rt : null), at: now, ...details(old), ...details(m),
      ...(old.fillTries ? { fillTries: old.fillTries, fillAt: old.fillAt } : {}), ...(old.composed ? { composed: old.composed } : {}), ...(old.rtAt ? { rtAt: old.rtAt } : {}),
      ...(details(m).pitch ? { pitchV: PITCH_V } : old.pitchV ? { pitchV: old.pitchV } : {}) }; // the daily lookup keeps the try counts
  };
  (j.movies || []).forEach(put);
  (j.comingSoon || []).forEach(put);
  const soon = (j.comingSoon || []).filter((m) => m && typeof m.title === 'string' && /^\d{4}-\d\d-\d\d$/.test(m.opens || ''))
    .map((m) => ({ title: line(m.title, 150), release: m.opens })).sort((a, b) => a.release.localeCompare(b.release));
  if (!(j.movies || []).length && !soon.length) throw new Error('no movie facts in the reply');
  return { v: INFO_VERSION, at: now, movies, soon };
}
function mergeScores(info, text, now) {
  const j = extractJson(text);
  let found = 0;
  (j.movies || []).forEach((m) => {
    if (!m || typeof m.title !== 'string' || !Number.isFinite(m.rt) || m.rt < 0 || m.rt > 100) return;
    const t = Object.keys(info.movies).find((k) => k.toLowerCase() === line(m.title, 150).toLowerCase()) || line(m.title, 150);
    info.movies[t] = { ...(info.movies[t] || { genre: '', lang: '' }), rt: m.rt, at: now };
    found++;
  });
  return found;
}

// One Claude call with web search, sent again if it pauses. Costs go to usage:shared:<month>.
async function askSearch(env, content, maxUses, meta = {}) {
  const messages = [{ role: 'user', content }];
  let container = null, res = null, cost = 0, searches = 0, turns = 0;
  for (let turn = 0; turn < 4; turn++) {
    turns++;
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 8000, fallbacks: 'default', output_config: { effort: 'low' },
        system: `${INFO_PREFIX}, an app that finds AMC seats in New York. Be accurate: leave a field empty rather than guess.`,
        ...(maxUses ? { tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: maxUses }] } : {}), messages, ...(container ? { container } : {}) }),
    });
    res = await r.json();
    if (res.usage) {
      const [pin, pout] = PRICES.standard;
      cost += (res.usage.input_tokens * pin + res.usage.output_tokens * pout) / 1e6
        + ((res.usage.server_tool_use && res.usage.server_tool_use.web_search_requests) || 0) * SEARCH_USD;
      searches += (res.usage.server_tool_use && res.usage.server_tool_use.web_search_requests) || 0;
    }
    if (res.type === 'error' || res.stop_reason !== 'pause_turn') break;
    if (res.container && res.container.id) container = res.container.id;
    messages.push({ role: 'assistant', content: res.content });
  }
  const usageKey = `usage:shared:${new Date().toISOString().slice(0, 7)}`;
  const u = (await env.SEATSCOUT.get(usageKey, 'json')) || { calls: 0, usd: 0 };
  await env.SEATSCOUT.put(usageKey, JSON.stringify({ calls: u.calls + 1, usd: round(u.usd + cost) }));
  if (!res || res.type === 'error') throw new Error(`Claude: ${(res && res.error && res.error.message) || 'no reply'}`);
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  Object.assign(meta, { stop: res.stop_reason, turns, searches, usd: round(cost), chars: text.length });
  return text;
}

// Films playing now whose score hasn't been looked up in the past week, longest wait first.
function scoresDue(info, cat, now) {
  const at = (t) => ((info.movies || {})[t] || {}).rtAt || 0;
  return [...new Set((cat.now || []).map((x) => x.title))].filter((t) => now - at(t) >= WEEK_MS).sort((x, y) => at(x) - at(y)).slice(0, SCORES_AT_ONCE);
}

// The daily run. Most days it only looks up what's new or due (often nothing),
// and marks the copy as checked today, which is what phones go by.
async function runInfo(env, force = false, refill = false) {
  const prev = (await env.SEATSCOUT.get('shared:info', 'json')) || null;
  const now = Date.now();
  const cat = (await env.SEATSCOUT.get('shared:catalog', 'json')) || { now: [], soon: [] };
  const titles = [...new Set([...(cat.now || []), ...(cat.soon || [])].map((x) => x.title))].slice(0, 70);
  // Films sent since the last run (a longer list later in the day) are looked up then too.
  const missing = prev ? titles.filter((t) => !(prev.movies || {})[t]) : titles;
  const sameKind = prev && prev.v === INFO_VERSION;
  const fresh = sameKind && now - (prev.at || 0) < INFO_FRESH_MS && !missing.length;
  if (!force && prev && (fresh || now - (prev.lastTry || 0) < INFO_RETRY_MS)) {
    // Between daily runs: fill gaps (synopses, genres) at most every 6 hours.
    if (sameKind && (refill || now - (prev.fillTry || 0) >= INFO_RETRY_MS)) {
      const info = { ...prev, movies: { ...prev.movies } };
      const filled = await runFill(env, info, cat, now);
      const composed = await runCompose(env, info, cat, now);
      if (filled || composed) { if (info.fillFound || info.composeFound) info.rev = now; await env.SEATSCOUT.put('shared:info', JSON.stringify(info)); return info; }
    }
    return prev;
  }
  await env.SEATSCOUT.put('shared:info', JSON.stringify({ ...(prev || { at: 0, movies: {}, soon: [] }), lastTry: now }));
  const today = ymdUTC(new Date());
  const all = force || !sameKind;
  const base = { ...(prev || {}), movies: { ...((prev && prev.movies) || {}) } };
  // A copy from before 1.84 looked everything up on its last run.
  if (!all && !base.fullAt) {
    base.fullAt = base.at || 0;
    (cat.now || []).forEach(({ title: t }) => { if (base.movies[t] && !base.movies[t].rtAt) base.movies[t] = { ...base.movies[t], rtAt: base.at || 0 }; });
  }
  // Films still listed are kept, however long ago they were looked up.
  [...titles, ...(base.soon || []).map((x) => x.title)].forEach((t) => { if (base.movies[t]) base.movies[t] = { ...base.movies[t], at: now }; });
  let got;
  if (all || now - base.fullAt >= WEEK_MS) {
    const ask = all ? titles : titles.filter((t) => !(base.movies[t] && base.movies[t].genre));
    got = { ...parseInfo(await askSearch(env, infoPrompt(ask, today), INFO_SEARCHES), base, now), fullAt: now };
    if (all) (cat.now || []).forEach(({ title: t }) => { const m = got.movies[t]; if (m && Number.isFinite(m.rt)) got.movies[t] = { ...m, rtAt: now }; });
  } else {
    got = { ...base, at: now };
  }
  got.lastTry = now;
  delete got.scoresError;
  const due = scoresDue(got, cat, now);
  if (due.length) {
    try {
      got.scoresFound = mergeScores(got, await askSearch(env, scoresPrompt(due, today), Math.min(SCORE_SEARCHES, 2 + Math.ceil(due.length / 3))), now);
      due.forEach((t) => { got.movies[t] = { ...(got.movies[t] || { genre: '', lang: '', rt: null, at: now }), rtAt: now }; });
    } catch (e) { got.scoresError = String(e.message || e).slice(0, 120); } // still due: tried again on the next run
  }
  await runFill(env, got, cat, now);
  await runCompose(env, got, cat, now);
  got.fillTry = now; // the next gap search waits its 6 hours from here
  got.rev = now;
  await env.SEATSCOUT.put('shared:info', JSON.stringify(got));
  return got;
}

// Is this the owner's phone? (Constant-time compare.)
function isOwner(request, env) {
  const given = (request.headers.get('x-seat-scout-owner') || '').trim();
  const want = String(env.OWNER_CODE || '');
  if (want.length >= MIN_CODE_LENGTH && given.length === want.length) {
    let diff = 0;
    for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
    if (!diff) return true;
  }
  return false;
}

async function shared(request, env, path) {
  if (request.method === 'GET' && path === '/shared') {
    const [catalog, info] = await Promise.all([env.SEATSCOUT.get('shared:catalog', 'json'), env.SEATSCOUT.get('shared:info', 'json')]);
    return json({ catalog: catalog || null, info: info || null });
  }
  if (request.method !== 'POST' || !['/shared/catalog', '/shared/info', '/shared/check'].includes(path)) return err(404, 'not_found_error', 'Seat Scout proxy');
  // The right code always gets through, so someone guessing from the same
  // address (a shared carrier or Wi-Fi address) can't lock the owner out.
  if (!isOwner(request, env)) {
    if (tooManyBad(request)) return err(429, 'rate_limit_error', 'Too many wrong codes. Try again in an hour.');
    noteBad(request);
    return err(401, 'authentication_error', 'Only the owner’s phone can update the shared lists.');
  }
  if (path === '/shared/check') return json({ ok: true });
  if (path === '/shared/catalog') {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return err(400, 'invalid_request_error', 'Request too large.');
    let c = null;
    try { c = cleanCatalog(JSON.parse(raw)); } catch (e) { c = null; }
    if (!c) return err(400, 'invalid_request_error', 'Expected {now:[{title}], soon:[{title}]}.');
    // A read that came back with far fewer films than today's copy is most
    // likely a page that didn't finish loading: keep the fuller one.
    const old = await env.SEATSCOUT.get('shared:catalog', 'json');
    if (old && Date.now() - old.at < 20 * 3600000 && c.now.length * 2 < (old.now || []).length && request.headers.get('x-seat-scout-replace') !== 'yes') {
      return err(409, 'invalid_request_error', `Kept today’s list (${old.now.length} films): this read found only ${c.now.length}.`);
    }
    const saved = { at: Date.now(), ...c };
    await env.SEATSCOUT.put('shared:catalog', JSON.stringify(saved));
    return json({ ok: true, at: saved.at, now: c.now.length, soon: c.soon.length });
  }
  // The owner's phone asks for the daily lookup when the Cron Trigger hasn't run.
  try { return json({ info: await runInfo(env, false, request.headers.get('x-seat-scout-refill') === 'yes') }); } catch (e) { return err(502, 'api_error', String(e.message || e).slice(0, 200)); }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runInfo(env).catch((e) => console.error('daily movie lookup failed:', String(e.message || e))));
  },

  async fetch(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (path.startsWith('/shared')) return shared(request, env, path);
    if (request.method !== 'POST') return err(404, 'not_found_error', 'Seat Scout proxy');

    // Guessing codes: each address gets a few wrong tries an hour. A valid code
    // always gets through, so someone whose phone kept sending an old code
    // isn't locked out once they enter the new one.
    const code = (request.headers.get('x-seat-scout-code') || '').trim().toLowerCase();
    const friend = code.length >= MIN_CODE_LENGTH && /^[a-z0-9_-]+$/.test(code)
      ? await env.SEATSCOUT.get(`code:${code}`, 'json') : null;
    if (!friend || friend.active === false) {
      if (tooManyBad(request)) return err(429, 'rate_limit_error', 'Too many wrong invite codes. Try again in an hour.');
      noteBad(request);
      return err(401, 'authentication_error', 'This invite code isn’t valid. Ask for a new one.');
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return err(400, 'invalid_request_error', 'Request too large.');
    let body;
    try { body = sanitize(JSON.parse(raw), !!friend.fast); } catch (e) { body = null; }
    if (!body) return err(400, 'invalid_request_error', 'Only Seat Scout requests are allowed.');

    // Hold the most this call could cost before making it, so calls made at
    // the same time can't all slip under the cap. Settled to the real cost after.
    const month = new Date().toISOString().slice(0, 7);
    const usageKey = `usage:${code}:${month}`;
    const cap = friend.capUsd ?? DEFAULT_CAP_USD;
    const [hin, hout] = PRICES[body.speed === 'fast' ? 'fast' : 'standard'];
    const hold = round((raw.length / 3) * hin / 1e6 + body.max_tokens * hout / 1e6);
    const before = (await env.SEATSCOUT.get(usageKey, 'json')) || { calls: 0, usd: 0 };
    if (before.usd + hold > cap) return err(429, 'rate_limit_error', `This month’s Seat Scout limit ($${cap}) is used up. It resets on the 1st.`);
    // Too many calls in an hour: a stuck loop or a leaked code. Counted in the
    // same record as the money, so each call costs two KV writes, not three.
    const hour = hourKey();
    const hourCalls = before.hour === hour ? before.hourCalls || 0 : 0;
    if (hourCalls >= CALLS_PER_HOUR) return err(429, 'rate_limit_error', 'Seat Scout is busy for this code. Try again in an hour.');
    await env.SEATSCOUT.put(usageKey, JSON.stringify({ ...before, usd: round(before.usd + hold), hour, hourCalls: hourCalls + 1 }));

    let out = null, status = 502;
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'server-side-fallback-2026-07-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      status = res.status;
      out = await res.json();
    } catch (e) {
      out = null; // Claude unreachable, or not JSON: answered below
    } finally {
      // Swap the hold for what the call really cost (nothing, if it failed).
      let cost = 0;
      if (out && out.usage) {
        const [pin, pout] = PRICES[out.usage.speed === 'fast' ? 'fast' : 'standard'];
        cost = (out.usage.input_tokens * pin + out.usage.output_tokens * pout) / 1e6
          + ((out.usage.server_tool_use && out.usage.server_tool_use.web_search_requests) || 0) * SEARCH_USD;
      }
      try {
        const now = (await env.SEATSCOUT.get(usageKey, 'json')) || { calls: 0, usd: hold };
        await env.SEATSCOUT.put(usageKey, JSON.stringify({ ...now, calls: (now.calls || 0) + (cost ? 1 : 0), usd: round(Math.max(0, now.usd - hold + cost)) }));
      } catch (e) { /* the hold stays counted: errs toward the cap */ }
    }
    if (!out) return err(502, 'api_error', 'Couldn’t reach Claude. Try again.');

    // The server's own key failing must not look like a bad invite code
    // (Seat Scout forgets the code on authentication errors).
    if (out.type === 'error' && out.error && out.error.type === 'authentication_error') {
      return err(502, 'api_error', 'The Seat Scout server’s Claude key isn’t working. Tell whoever runs it.');
    }
    return json(out, status);
  },
};
