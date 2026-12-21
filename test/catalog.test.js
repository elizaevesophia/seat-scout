'use strict';
// AMC's Now Playing / Coming Soon reader (seat-scout.js, "catalog begin/end"),
// run in a real browser against a made-up page. Needs Playwright; skipped without it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional */ }

const src = fs.readFileSync(path.join(__dirname, '..', 'seat-scout.js'), 'utf8');
const block = src.slice(src.indexOf('// ---- catalog begin'), src.indexOf('// ---- catalog end'));
const reader = new Function(`${block}\nreturn CATALOG_READER;`)();

test('reads titles, release dates and runtimes from a movie list page', { skip: !chromium && 'playwright not installed' }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto('file://' + path.join(__dirname, '..', 'fixtures', 'mock-movies-page.html'));
    await page.click('#more'); // what the app does: press "Load more"
    const r = JSON.parse(await page.evaluate(`(${reader.toString()})()`));
    const by = Object.fromEntries(r.movies.map((m) => [m.slug, m]));
    assert.deepStrictEqual(r.movies.map((m) => m.title), [
      'Behemoth!', 'The Hunger Games: Sunrise on the Reaping', 'Pride and Prejudice', 'Marty Supreme']);
    assert.strictEqual(by['behemoth-80001'].releaseText, 'December 25');
    assert.strictEqual(by['behemoth-80001'].runtime, '2 HR 11 MIN');
    assert.strictEqual(by['the-hunger-games-sunrise-on-the-reaping-80002'].releaseText, 'Nov 20, 2026');
    assert.strictEqual(by['pride-and-prejudice-80003'].releaseText, 'Jan 9');
    assert.strictEqual(by['marty-supreme-80004'].releaseText, 'February 6');
    assert.match(r.soonHref, /\/movies\/coming-soon$/, 'finds AMC’s own Coming Soon link');
  } finally { await browser.close(); }
});

test('finds the next page of a list split into pages', { skip: !chromium && 'playwright not installed' }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const html = (n, next) => `<html><body>${[1, 2, 3].map((i) => `<div><a href="/movies/film-${n}${i}-9${n}${i}"><h3>Film ${n}${i}</h3></a></div>`).join('')}
      <nav><a href="/movies?availability=NOW_PLAYING&page=${n - 1}">${n - 1}</a>${next ? `<a href="/movies?availability=NOW_PLAYING&page=${n + 1}">${n + 1}</a>` : ''}</nav></body></html>`;
    await page.route('https://amc.test/**', (r) => { const n = Number(new URL(r.request().url()).searchParams.get('page') || 1); r.fulfill({ contentType: 'text/html', body: html(n, n < 3) }); });
    await page.goto('https://amc.test/movies?availability=NOW_PLAYING&page=1');
    let r = JSON.parse(await page.evaluate(`(${reader.toString()})()`));
    assert.strictEqual(r.movies.length, 3);
    assert.match(r.nextHref, /page=2$/);
    await page.goto(r.nextHref);
    r = JSON.parse(await page.evaluate(`(${reader.toString()})()`));
    assert.match(r.nextHref, /page=3$/, 'skips the link back to page 1');
    await page.goto(r.nextHref);
    r = JSON.parse(await page.evaluate(`(${reader.toString()})()`));
    assert.strictEqual(r.nextHref, '', 'last page');
  } finally { await browser.close(); }
});
