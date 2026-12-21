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
// The once-a-day genres & Rotten Tomatoes lookup (1.56+): plain text answer,
// web search only, at most this many searches, sent again after a pause.
const INFO_PREFIX = 'You look up movie facts for Seat Scout';
const MAX_SEARCHES = 6;
const SEARCH_USD = 0.01; // $10 per 1,000 searches

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const err = (status, type, message) => json({ type: 'error', error: { type, message } }, status);
const hourKey = () => new Date().toISOString().slice(0, 13);
const round = (n) => Math.round(n * 10000) / 10000;

async function bump(env, key, by = 1) {
  const n = Number(await env.SEATSCOUT.get(key)) || 0;
  await env.SEATSCOUT.put(key, String(n + by), { expirationTtl: 7200 });
  return n + by;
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
  if (body.system.startsWith(INFO_PREFIX)) {
    // Movie facts: exactly one web search tool, no answer format. A paused
    // search comes back as user, assistant(, user, assistant...) with the
    // assistant turns being Claude's own earlier output, ending on assistant.
    const t = Array.isArray(body.tools) && body.tools.length === 1 && body.tools[0];
    if (!t || t.type !== 'web_search_20260318' || t.name !== 'web_search') return null;
    if (msgs.length > 7) return null;
    for (let i = 1; i < msgs.length; i++) {
      if (msgs[i].role !== (i % 2 ? 'assistant' : 'user') || !Array.isArray(msgs[i].content)) return null;
    }
    if (msgs.length > 1 && msgs[msgs.length - 1].role !== 'assistant') return null;
    out.tools = [{ type: 'web_search_20260318', name: 'web_search', max_uses: Math.min(Number(t.max_uses) || MAX_SEARCHES, MAX_SEARCHES) }];
    out.messages = msgs.map((m) => ({ role: m.role, content: m.content }));
    if (typeof body.container === 'string' && body.container.length < 200) out.container = body.container;
    if (!Object.keys(out.output_config).length) delete out.output_config;
    return out;
  }
  if (!SYSTEM_PREFIXES.some((p) => body.system.startsWith(p)) || msgs.length !== 1 || body.tools) return null;
  const schema = oc.format && oc.format.type === 'json_schema' && oc.format.schema;
  if (!schema || schema.type !== 'object' || !schema.properties) return null;
  if (!SCHEMAS.includes(Object.keys(schema.properties).sort().join(','))) return null;
  out.messages = [{ role: 'user', content: msgs[0].content }];
  out.output_config.format = { type: 'json_schema', schema };
  if (allowFast && body.speed === 'fast') out.speed = 'fast';
  return out;
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return err(404, 'not_found_error', 'Seat Scout proxy');

    // Guessing codes: each address gets a few wrong tries an hour. A valid code
    // always gets through, so someone whose phone kept sending an old code
    // isn't locked out once they enter the new one.
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    const badKey = `bad:${ip}:${hourKey()}`;
    const code = (request.headers.get('x-seat-scout-code') || '').trim().toLowerCase();
    const friend = code.length >= MIN_CODE_LENGTH && /^[a-z0-9_-]+$/.test(code)
      ? await env.SEATSCOUT.get(`code:${code}`, 'json') : null;
    if (!friend || friend.active === false) {
      if ((Number(await env.SEATSCOUT.get(badKey)) || 0) >= BAD_CODES_PER_HOUR) {
        return err(429, 'rate_limit_error', 'Too many wrong invite codes. Try again in an hour.');
      }
      await bump(env, badKey);
      return err(401, 'authentication_error', 'This invite code isn’t valid. Ask for a new one.');
    }

    // Too many calls in an hour: a stuck loop or a leaked code.
    const rateKey = `rate:${code}:${hourKey()}`;
    if ((Number(await env.SEATSCOUT.get(rateKey)) || 0) >= CALLS_PER_HOUR) {
      return err(429, 'rate_limit_error', 'Seat Scout is busy for this code. Try again in an hour.');
    }
    await bump(env, rateKey);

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
    const hold = round((raw.length / 3) * hin / 1e6 + body.max_tokens * hout / 1e6 + (body.tools ? MAX_SEARCHES * SEARCH_USD : 0));
    const before = (await env.SEATSCOUT.get(usageKey, 'json')) || { calls: 0, usd: 0 };
    if (before.usd + hold > cap) return err(429, 'rate_limit_error', `This month’s Seat Scout limit ($${cap}) is used up. It resets on the 1st.`);
    await env.SEATSCOUT.put(usageKey, JSON.stringify({ ...before, usd: round(before.usd + hold) }));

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
    } finally {
      // Swap the hold for what the call really cost (nothing, if it failed).
      let cost = 0;
      if (out && out.usage) {
        const [pin, pout] = PRICES[out.usage.speed === 'fast' ? 'fast' : 'standard'];
        cost = (out.usage.input_tokens * pin + out.usage.output_tokens * pout) / 1e6
          + ((out.usage.server_tool_use && out.usage.server_tool_use.web_search_requests) || 0) * SEARCH_USD;
      }
      const now = (await env.SEATSCOUT.get(usageKey, 'json')) || { calls: 0, usd: hold };
      await env.SEATSCOUT.put(usageKey, JSON.stringify({ calls: now.calls + (cost ? 1 : 0), usd: round(Math.max(0, now.usd - hold + cost)) }));
    }

    // The server's own key failing must not look like a bad invite code
    // (Seat Scout forgets the code on authentication errors).
    if (out.type === 'error' && out.error && out.error.type === 'authentication_error') {
      return err(502, 'api_error', 'The Seat Scout server’s Claude key isn’t working. Tell whoever runs it.');
    }
    return json(out, status);
  },
};
