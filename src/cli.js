#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { rankOptions, isDolby } = require('./outing');

const HELP = `Find the best AMC seats for a movie.

  node src/cli.js --movie "Wicked" --date 2026-12-20 [options]

Options
  --movie TEXT        part of the movie title (required)
  --date YYYY-MM-DD   day to look at (default: today)
  --dolby MODE        required | preferred | no      (default: no)
  --after HH:MM       earliest start time
  --before HH:MM      latest start time
  --done-by HH:MM     must be over by then (default rule: over by 11:30pm
                      unless nothing earlier qualifies)
  --runtime MIN       movie length in minutes (default estimate: 150)
  --during-work       allow weekday showtimes before 4:30pm (skipped otherwise)
  --party N           how many seats together (default 1; 3 with --with jeff-kyle)
  --with NAME         who you're meeting, from config.json "company" (e.g. jeff-kyle)
  --theater SLUG      only this theater (repeatable); default: all in config.json
  --count N           how many options (default 3)
  --headed            show the browser window
  --debug DIR         save what the AMC pages returned, to tune the reader
  --fixture FILE      score a saved showtimes file instead of visiting AMC
`;

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parse(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      movie: { type: 'string' },
      date: { type: 'string', default: today() },
      dolby: { type: 'string', default: 'no' },
      after: { type: 'string' },
      before: { type: 'string' },
      'done-by': { type: 'string' },
      runtime: { type: 'string' },
      with: { type: 'string' },
      party: { type: 'string' },
      'during-work': { type: 'boolean', default: false },
      theater: { type: 'string', multiple: true },
      count: { type: 'string', default: '3' },
      headed: { type: 'boolean', default: false },
      debug: { type: 'string' },
      fixture: { type: 'string' },
      config: { type: 'string', default: path.join(__dirname, '..', 'config.json') },
      help: { type: 'boolean', default: false },
    },
  });
  return values;
}

function formatTime(startsAt) {
  const [h, m] = startsAt.slice(11, 16).split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`;
}

function render(result, outing) {
  const lines = [];
  if (!result.options.length) {
    lines.push('No good seats found.');
  }
  result.options.forEach((o, i) => {
    const st = o.showtime;
    const fmt = isDolby(st) ? ' · Dolby' : '';
    const ids = o.seat.seats ? `seats ${o.seat.seats[0]}–${o.seat.seats[o.seat.seats.length - 1]}` : `seat ${o.seat.id}`;
    const seat = o.seat.rowLabel ? `Row ${o.seat.rowLabel}, ${ids}` : ids[0].toUpperCase() + ids.slice(1);
    lines.push(`${i + 1}. ${seat} — ${formatTime(st.startsAt)} at ${st.theatre.name}${fmt}`);
    lines.push(`   ${o.seat.grade} · ${o.reasons.join(', ')}  (score ${o.score.toFixed(2)})`);
    lines.push(`   ${st.url}`);
  });
  if (result.rejected.length) {
    lines.push('', 'Skipped:');
    for (const r of result.rejected) {
      lines.push(`   ${formatTime(r.showtime.startsAt)} at ${r.showtime.theatre.name}: ${r.reason}`);
    }
  }
  return lines.join('\n');
}

async function loadFromAmc(opts, config) {
  const amc = require('./amc');
  const theaters = opts.theater?.length
    ? config.theaters.filter((t) => opts.theater.includes(t.slug))
    : config.theaters;
  const ctx = await amc.openBrowser({ headed: opts.headed });
  try {
    const showtimes = [];
    for (const theater of theaters) {
      let found;
      try {
        found = await amc.getShowtimes(ctx, theater, opts.date, opts.movie, { debugDir: opts.debug });
      } catch (err) {
        if (err instanceof amc.BlockedError) throw err;
        console.error(`${theater.name}: ${err.message}`);
        continue;
      }
      if (!found.length) console.error(`No "${opts.movie}" showtimes found at ${theater.name} on ${opts.date}.`);
      showtimes.push(...found);
    }
    for (const st of showtimes) {
      st.seatMap = await amc.getSeatMap(ctx, st, { debugDir: opts.debug });
    }
    return showtimes;
  } finally {
    await ctx.close();
  }
}

async function main(argv) {
  const opts = parse(argv);
  if (opts.help || (!opts.movie && !opts.fixture)) {
    console.log(HELP);
    return opts.help ? 0 : 1;
  }
  if (!['required', 'preferred', 'no'].includes(opts.dolby)) {
    throw new Error('--dolby must be required, preferred or no');
  }
  const config = JSON.parse(fs.readFileSync(opts.config, 'utf8'));
  if (opts.with && !config.company[opts.with]) {
    throw new Error(`--with ${opts.with} is not in config.json "company" (have: ${Object.keys(config.company).join(', ')})`);
  }
  const outing = {
    dolby: opts.dolby,
    after: opts.after,
    before: opts.before,
    doneBy: opts['done-by'],
    runtimeMin: opts.runtime ? Number(opts.runtime) : undefined,
    with: opts.with,
    duringWork: opts['during-work'],
    groupSize: Number(opts.party || (opts.with && config.company[opts.with].partySize) || 1),
    theaters: opts.theater,
  };

  const showtimes = opts.fixture
    ? JSON.parse(fs.readFileSync(opts.fixture, 'utf8'))
    : await loadFromAmc(opts, config);
  const result = rankOptions(showtimes, outing, config, Number(opts.count));
  console.log(render(result, outing));
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err.message);
      process.exit(1);
    },
  );
}

module.exports = { main, render };
