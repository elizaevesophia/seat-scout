'use strict';
// The proxy passes on only Seat Scout's own requests (proxy-worker.js, sanitize).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'proxy-worker.js'), 'utf8').replace('export default', 'const worker =');
const { sanitize } = new Function(`${src}\nreturn { sanitize };`)();
const M = 'claude-opus-5-5';
const schema = (keys) => ({ type: 'object', properties: Object.fromEntries(keys.map((k) => [k, {}])) });

test('plan, title, answer and message-reading requests pass', () => {
  const route = sanitize({ model: M, system: 'You read messages typed into Seat Scout, an iPhone app', messages: [{ role: 'user', content: 'x' }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: schema(['intent', 'movies', 'reply']) } } }, false);
  assert.ok(route && route.output_config.format);
  const title = sanitize({ model: M, system: 'You plan movie outings for one person', messages: [{ role: 'user', content: 'x' }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: schema(['title', 'why']) } }, speed: 'fast' }, true);
  assert.strictEqual(title.speed, 'fast');
});

test('movie facts: one web search tool, capped, paused turns allowed', () => {
  const base = { model: M, system: 'You look up movie facts for Seat Scout, an app', output_config: { effort: 'low' },
    tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 50 }] };
  const first = sanitize({ ...base, messages: [{ role: 'user', content: 'films' }] }, false);
  assert.strictEqual(first.tools[0].max_uses, 6);
  assert.ok(!first.output_config.format);
  const resumed = sanitize({ ...base, container: 'c_1', messages: [{ role: 'user', content: 'films' }, { role: 'assistant', content: [{ type: 'text', text: '…' }] }] }, false);
  assert.strictEqual(resumed.messages.length, 2);
  assert.strictEqual(resumed.container, 'c_1');
});

test('anything else is refused', () => {
  const msgs = [{ role: 'user', content: 'x' }];
  assert.strictEqual(sanitize({ model: M, system: 'You are a helpful assistant', messages: msgs, output_config: { format: { type: 'json_schema', schema: schema(['title', 'why']) } } }), null);
  assert.strictEqual(sanitize({ model: M, system: 'You plan movie outings', messages: msgs, output_config: { format: { type: 'json_schema', schema: schema(['essay']) } } }), null);
  assert.strictEqual(sanitize({ model: M, system: 'You look up movie facts for Seat Scout', messages: msgs, tools: [{ type: 'web_fetch_20260318', name: 'web_fetch' }] }), null);
  assert.strictEqual(sanitize({ model: M, system: 'You look up movie facts for Seat Scout', messages: [...msgs, { role: 'assistant', content: [] }, { role: 'user', content: [] }],
    tools: [{ type: 'web_search_20260318', name: 'web_search' }] }), null, 'must end on Claude’s own turn');
  assert.strictEqual(sanitize({ model: M, system: 'You plan movie outings', messages: msgs, tools: [{ type: 'web_search_20260318', name: 'web_search' }],
    output_config: { format: { type: 'json_schema', schema: schema(['title', 'why']) } } }), null, 'no tools on other requests');
});
