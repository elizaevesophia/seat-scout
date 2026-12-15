'use strict';
// Checks the fallback reader (seat buttons on the page) against a mock seat
// page. Needs Playwright; skipped if it isn't installed.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  /* optional */
}

test('reads seats, aisles and taken seats from the page', { skip: !chromium && 'playwright not installed' }, async () => {
  const amc = require('../src/amc');
  const { scoreSeats } = require('../src/scorer');
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    const url = 'file://' + path.join(__dirname, '..', 'fixtures', 'mock-seat-page.html');
    const map = await amc.getSeatMap(ctx, { id: 'mock', url });
    assert.strictEqual(map.source, 'dom');
    assert.strictEqual(map.seats.length, 96);
    assert.strictEqual(new Set(map.seats.map((s) => s.row)).size, 8);
    const seat = (id) => map.seats.find((s) => s.id === id);
    assert.strictEqual(seat('A1').kind, 'wheelchair');
    assert.strictEqual(seat('E6').available, false);
    assert.strictEqual(seat('A2').col - seat('A1').col, 1);
    assert.ok(seat('A7').col - seat('A6').col > 1.5, 'aisle gap kept');
    const best = scoreSeats(map)[0];
    assert.ok(['E', 'D'].includes(best.id[0]) && best.available);
  } finally {
    await browser.close();
  }
});
