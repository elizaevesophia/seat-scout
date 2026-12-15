'use strict';

// Reads showtimes and seat maps from amctheatres.com with a real browser,
// the way a visitor's browser would. Meant to run on your own computer:
// AMC's bot protection blocks cloud servers.
//
// AMC has no public seat-map API and its pages change, so this is written
// defensively: it reads seat data from the JSON the seat page loads, falls back
// to the seat buttons drawn on the page, and with --debug saves what it saw.

const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = 'https://www.amctheatres.com';
const PROFILE_DIR = path.join(os.homedir(), '.seat-scout', 'browser-profile');
const KNOWN_FORMATS = ['Dolby Cinema', 'IMAX', 'Laser at AMC', 'PRIME', '3D', 'Digital', 'RealD', '70mm', 'ScreenX', '4DX'];

async function openBrowser({ headed = false } = {}) {
  const { chromium } = require('playwright');
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const opts = { headless: !headed, viewport: { width: 1400, height: 1000 } };
  try {
    // Prefer the installed Google Chrome; fall back to Playwright's Chromium.
    return await chromium.launchPersistentContext(PROFILE_DIR, { ...opts, channel: 'chrome' });
  } catch {
    return chromium.launchPersistentContext(PROFILE_DIR, opts);
  }
}

class BlockedError extends Error {}

async function assertNotBlocked(page) {
  const title = await page.title();
  if (/attention required|just a moment|access denied/i.test(title)) {
    throw new BlockedError(
      `AMC's site blocked this browser ("${title}"). Try again with --headed, and if it shows a check, complete it once; the profile remembers it.`,
    );
  }
}

function debugDump(debugDir, name, data) {
  if (!debugDir) return;
  fs.mkdirSync(debugDir, { recursive: true });
  const file = path.join(debugDir, name);
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
}

// ---------- showtimes ----------

function showtimesUrls(theater, date) {
  return [
    `${BASE}/movie-theatres/${theater.market}/${theater.slug}/showtimes/all/${date}/${theater.slug}/all`,
    `${BASE}/movie-theatres/${theater.market}/${theater.slug}/showtimes?date=${date}`,
  ];
}

async function getShowtimes(ctx, theater, date, movieQuery, { debugDir } = {}) {
  const page = await ctx.newPage();
  try {
    let notFound = 0;
    const urls = showtimesUrls(theater, date);
    for (const url of urls) {
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await assertNotBlocked(page);
      if (res && res.status() === 404) {
        notFound++;
        continue;
      }
      await page.waitForTimeout(3000);
      const found = await page.evaluate(
        ({ movieQuery, KNOWN_FORMATS }) => {
          const q = movieQuery.toLowerCase();
          const out = [];
          for (const a of document.querySelectorAll('a[href*="/showtimes/"]')) {
            const m = /\/showtimes\/(\d+)/.exec(a.getAttribute('href'));
            if (!m) continue;
            // Walk up until a container mentions the movie title.
            let el = a;
            let title = null;
            let formatText = '';
            for (let i = 0; i < 12 && el; i++, el = el.parentElement) {
              const heading = el.querySelector && el.querySelector('h1,h2,h3,h4');
              const text = el.innerText || '';
              if (!formatText) {
                const f = KNOWN_FORMATS.filter((k) => text.includes(k));
                if (f.length && text.length < 2000) formatText = f.join('|');
              }
              if (heading && heading.innerText.toLowerCase().includes(q)) {
                title = heading.innerText.trim();
                break;
              }
            }
            if (!title) continue;
            out.push({
              id: m[1],
              time: (a.innerText || '').trim(),
              label: a.getAttribute('aria-label') || '',
              title,
              formats: formatText ? formatText.split('|') : [],
            });
          }
          return out;
        },
        { movieQuery, KNOWN_FORMATS },
      );
      if (found.length) {
        debugDump(debugDir, `showtimes-${theater.slug}-${date}.json`, found);
        const seen = new Set();
        return found
          .filter((s) => !seen.has(s.id) && seen.add(s.id))
          .map((s) => ({
            id: s.id,
            title: s.title,
            formats: s.formats,
            startsAt: `${date}T${to24h(s.time || s.label)}`,
            theatre: { slug: theater.slug, name: theater.name },
            url: `${BASE}/showtimes/${s.id}/seats`,
          }));
      }
      debugDump(debugDir, `showtimes-page-${theater.slug}-${date}.html`, await page.content());
    }
    if (notFound === urls.length) {
      throw new Error(`AMC has no page for "${theater.slug}" — check that theater's slug in config.json.`);
    }
    return [];
  } finally {
    await page.close();
  }
}

function to24h(text) {
  const m = /(\d{1,2}):(\d{2})\s*([ap])?/i.exec(text || '');
  if (!m) throw new Error(`Could not read a time from "${text}"`);
  let h = Number(m[1]);
  const ap = (m[3] || '').toLowerCase();
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

// ---------- seat maps ----------

function kindFrom(text) {
  const t = String(text || '').toLowerCase();
  if (/wheelchair/.test(t)) return 'wheelchair';
  if (/companion/.test(t)) return 'companion';
  if (/accessib|\bada\b|handicap/.test(t)) return 'accessible';
  if (/recliner/.test(t)) return 'recliner';
  if (t) return 'standard';
  return 'unknown';
}

function rowToIndex(v) {
  if (typeof v === 'number') return v;
  const s = String(v).trim().toUpperCase();
  if (/^\d+$/.test(s)) return Number(s);
  // A=0 ... Z=25, AA=26 ...
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const ROW_KEYS = ['row', 'rowIndex', 'rowNumber', 'rowName', 'rowLabel', 'y'];
const COL_KEYS = ['column', 'col', 'columnIndex', 'columnNumber', 'x'];
const AVAIL_KEYS = ['available', 'isAvailable', 'status', 'state', 'seatStatus', 'availability'];
const TYPE_KEYS = ['type', 'seatType', 'kind', 'category', 'seatTier', 'name'];

function pick(obj, keys) {
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  return undefined;
}

function looksLikeSeat(o) {
  return o && typeof o === 'object' && pick(o, ROW_KEYS) !== undefined && pick(o, COL_KEYS) !== undefined;
}

/** Find the largest array of seat-like objects anywhere in a JSON value. */
function findSeatArray(value, best = null) {
  if (Array.isArray(value)) {
    const seatish = value.filter(looksLikeSeat);
    if (seatish.length >= 10 && (!best || seatish.length > best.length)) best = seatish;
    for (const v of value) best = findSeatArray(v, best);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) best = findSeatArray(v, best);
  }
  return best;
}

function availabilityOf(raw) {
  const v = pick(raw, AVAIL_KEYS);
  if (typeof v === 'boolean') return v;
  return /^(available|open|empty)$/i.test(String(v));
}

function seatMapFromJson(seatArray) {
  return {
    source: 'json',
    seats: seatArray.map((raw, i) => {
      const rowRaw = pick(raw, ROW_KEYS);
      return {
        id: String(raw.name || raw.seatName || raw.id || i),
        rowLabel: String(rowRaw),
        row: rowToIndex(rowRaw),
        col: Number(pick(raw, COL_KEYS)),
        available: availabilityOf(raw),
        kind: kindFrom(pick(raw, TYPE_KEYS) + ' ' + (raw.description || '')),
      };
    }),
  };
}

/** Fallback: read seat buttons from the page and use where they're drawn. */
async function seatMapFromDom(page) {
  const raw = await page.evaluate(() => {
    const els = document.querySelectorAll('[aria-label*="seat" i], [data-seat], [class*="seat" i] button');
    return [...els]
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          label: el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || '',
          cls: String(el.className || ''),
          disabled: el.disabled || el.getAttribute('aria-disabled') === 'true',
          x: r.x + r.width / 2,
          y: r.y + r.height / 2,
          w: r.width,
          h: r.height,
        };
      })
      .filter((s) => s.w > 4 && s.w < 120 && s.h > 4 && s.h < 120);
  });
  if (raw.length < 10) return null;
  const unit = median(raw.map((s) => s.w));
  const minX = Math.min(...raw.map((s) => s.x));
  // Group seats into rows by vertical position (screen is at the top).
  const rowStarts = [];
  for (const y of raw.map((s) => s.y).sort((a, b) => a - b)) {
    if (!rowStarts.length || y - rowStarts[rowStarts.length - 1] > unit / 2) rowStarts.push(y);
  }
  const rowOf = (y) => rowStarts.filter((start) => start <= y + unit / 2).length - 1;
  // Column pitch: typical distance between neighbouring seats in a row.
  const gaps = [];
  const byRow = new Map();
  for (const s of raw) byRow.set(rowOf(s.y), [...(byRow.get(rowOf(s.y)) || []), s.x]);
  for (const xs of byRow.values()) {
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > unit / 2) gaps.push(xs[i] - xs[i - 1]);
  }
  const pitch = gaps.length ? median(gaps) : unit;
  return {
    source: 'dom',
    seats: raw.map((s, i) => {
      const text = `${s.label} ${s.cls}`;
      const taken = s.disabled || /unavailable|reserved|taken|occupied|sold/i.test(text);
      return {
        id: (/\b([A-Z]{1,2}\d{1,3})\b/.exec(s.label) || [])[1] || String(i),
        rowLabel: '',
        row: rowOf(s.y),
        col: Math.round(((s.x - minX) / pitch) * 10) / 10,
        available: !taken,
        kind: kindFrom(text),
      };
    }),
  };
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

async function getSeatMap(ctx, showtime, { debugDir } = {}) {
  const page = await ctx.newPage();
  const payloads = [];
  page.on('response', async (res) => {
    if (!/json/i.test(res.headers()['content-type'] || '')) return;
    try {
      payloads.push({ url: res.url(), body: await res.json() });
    } catch {
      /* not JSON after all */
    }
  });
  try {
    await page.goto(showtime.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await assertNotBlocked(page);
    await page.waitForTimeout(5000);

    // Seat data embedded in the page (Next.js) counts as a payload too.
    const embedded = await page
      .$eval('script#__NEXT_DATA__', (el) => JSON.parse(el.textContent))
      .catch(() => null);
    if (embedded) payloads.push({ url: 'embedded', body: embedded });

    let best = null;
    for (const p of payloads) best = findSeatArray(p.body, best);
    let map = best ? seatMapFromJson(best) : await seatMapFromDom(page);

    if (debugDir) {
      debugDump(debugDir, `seats-${showtime.id}-payloads.json`, payloads);
      await page.screenshot({ path: path.join(debugDir, `seats-${showtime.id}.png`), fullPage: true });
      if (map) debugDump(debugDir, `seats-${showtime.id}-parsed.json`, map);
    }
    if (map) {
      const pageText = await page.innerText('body').catch(() => '');
      map.recliners = /recliner/i.test(pageText);
    }
    return map;
  } finally {
    await page.close();
  }
}

module.exports = {
  openBrowser,
  getShowtimes,
  getSeatMap,
  BlockedError,
  // exported for tests
  findSeatArray,
  seatMapFromJson,
  rowToIndex,
  kindFrom,
  to24h,
};
