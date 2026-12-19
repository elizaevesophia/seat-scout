// Seat Scout proxy (Cloudflare Worker).
// Holds your Anthropic API key so friends don't need one. Each friend uses an
// invite code with a monthly dollar cap. Only Seat Scout's own requests are
// passed on, and request contents (friends' calendars) are never stored:
// only a running total per code and month.
//
// Needs, in the Worker's settings:
//   - a secret named ANTHROPIC_API_KEY
//   - a KV namespace bound as SEATSCOUT
// Add a friend: in the KV namespace, add key  code:<their code>  with value
//   {"name":"Sam","capUsd":5}        (add "fast":true for fast mode, "active":false to turn off)
// See usage: keys named  usage:<code>:<YYYY-MM>  hold {"calls":..,"usd":..}.

const MODEL = 'claude-opus-5-5';
const PRICES = { standard: [4, 20], fast: [8, 40] }; // $ per million tokens, in / out
const DEFAULT_CAP_USD = 5;

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const err = (status, type, message) => json({ type: 'error', error: { type, message } }, status);

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return err(404, 'not_found_error', 'Seat Scout proxy');

    const code = (request.headers.get('x-seat-scout-code') || '').trim().toLowerCase();
    const friend = code ? await env.SEATSCOUT.get(`code:${code}`, 'json') : null;
    if (!friend || friend.active === false) return err(401, 'authentication_error', 'This invite code isn’t valid. Ask for a new one.');

    const month = new Date().toISOString().slice(0, 7);
    const usageKey = `usage:${code}:${month}`;
    const usage = (await env.SEATSCOUT.get(usageKey, 'json')) || { calls: 0, usd: 0 };
    const cap = friend.capUsd ?? DEFAULT_CAP_USD;
    if (usage.usd >= cap) return err(429, 'rate_limit_error', `This month’s Seat Scout limit ($${cap}) is used up. It resets on the 1st.`);

    let body;
    try { body = await request.json(); } catch (e) { return err(400, 'invalid_request_error', 'Bad request.'); }

    // Only Seat Scout's own requests: its model, its prompt, a structured answer, no tools.
    const ok = body && body.model === MODEL
      && Array.isArray(body.messages) && body.messages.length === 1
      && typeof body.system === 'string' && body.system.startsWith('You plan movie outings')
      && body.output_config && body.output_config.format && body.output_config.format.type === 'json_schema'
      && !body.tools && Number(body.max_tokens || 0) <= 16000;
    if (!ok) return err(400, 'invalid_request_error', 'Only Seat Scout requests are allowed.');
    if (!friend.fast) delete body.speed;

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
    const out = await res.json();

    if (out.usage) {
      const [pin, pout] = PRICES[out.usage.speed === 'fast' ? 'fast' : 'standard'];
      usage.calls += 1;
      usage.usd = Math.round((usage.usd + (out.usage.input_tokens * pin + out.usage.output_tokens * pout) / 1e6) * 10000) / 10000;
      await env.SEATSCOUT.put(usageKey, JSON.stringify(usage));
    }
    // The server's own key failing must not look like a bad invite code
    // (Seat Scout forgets the code on authentication errors).
    if (out.type === 'error' && out.error && out.error.type === 'authentication_error') {
      return err(502, 'api_error', 'The Seat Scout server’s Claude key isn’t working. Tell whoever runs it.');
    }
    return json(out, res.status);
  },
};
