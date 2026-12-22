'use strict';
// Coming-film details say each fact once (seat-scout.js, basisAddsSomething).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const f = new Function(`${src.slice(src.indexOf('const SKIP_WORDS'), src.indexOf('function soonDetails'))}\nreturn basisAddsSomething;`)();

test('a basis the title or premise already says is dropped', () => {
  assert.strictEqual(f('Sequel to Jumanji: The Next Level', 'Jumanji: Open World', 'The Jumanji game breaks loose.'), false);
  assert.strictEqual(f('Third Angry Birds movie', 'The Angry Birds Movie 3', ''), false);
  assert.strictEqual(f('Based on true events', 'Artificial', 'Drama about OpenAI’s 2023 boardroom ouster.'), false);
});

test('a basis that adds something is kept', () => {
  assert.strictEqual(f('Based on the C.S. Lewis novel', "Narnia: The Magician's Nephew", 'Two children travel between worlds.'), true);
  assert.strictEqual(f('Remake of the 1968 film', 'The Thomas Crown Affair', 'A thrill-seeker pulls off an art heist.'), true);
  assert.strictEqual(f('Based on a true story', 'Mr. Irrelevant', ''), true, 'no premise to say it');
});
