'use strict';

// Combines seat scores with the per-outing dimensions: format (Dolby or not),
// how much time there is, who you're meeting (which theater), recliners.

const { scoreSeats, hasRecliners } = require('./scorer');

const TRAILERS_MIN = 20; // AMC's listed start time is usually ~20 min of previews

function isDolby(showtime) {
  return (showtime.formats || []).some((f) => /dolby/i.test(f));
}

function minutesOfDay(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function startMinutes(showtime) {
  // startsAt is theater-local ("2026-12-20T19:30"); read the clock fields as-is.
  const m = /T(\d{2}):(\d{2})/.exec(showtime.startsAt);
  if (!m) throw new Error(`Unrecognised showtime start: ${showtime.startsAt}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Hard filters. Returns null if the showtime passes, otherwise the reason.
 */
function rejectShowtime(st, outing) {
  if (outing.dolby === 'required' && !isDolby(st)) return 'not Dolby';
  const start = startMinutes(st);
  if (outing.after && start < minutesOfDay(outing.after)) return `starts before ${outing.after}`;
  if (outing.before && start > minutesOfDay(outing.before)) return `starts after ${outing.before}`;
  if (outing.doneBy && outing.runtimeMin) {
    const end = start + TRAILERS_MIN + outing.runtimeMin;
    if (end > minutesOfDay(outing.doneBy)) return `ends after ${outing.doneBy}`;
  }
  if (outing.theaters && outing.theaters.length && !outing.theaters.includes(st.theatre.slug)) {
    return 'theater not selected';
  }
  return null;
}

/** Soft bonuses on top of the seat score (seat score is 0..1). */
function showtimeBonus(st, outing, config) {
  const w = config.weights;
  const reasons = [];
  let bonus = 0;
  if (outing.dolby === 'preferred' && isDolby(st)) {
    bonus += w.dolbyPreferred;
    reasons.push('Dolby');
  }
  if (hasRecliners(st.seatMap)) {
    bonus += w.recliners;
    reasons.push('recliners');
  }
  const company = outing.with && config.company[outing.with];
  if (company) {
    const b = (company.theaterBonus || {})[st.theatre.slug];
    if (b) {
      bonus += b;
      reasons.push(`close to ${company.label || outing.with}`);
    }
  }
  return { bonus, reasons };
}

/**
 * Rank options across showtimes. Returns the top `count` options, preferring
 * one option per showtime and filling with runner-up seats if there are fewer
 * showtimes than `count`.
 */
function rankOptions(showtimes, outing, config, count = 3) {
  const rejected = [];
  const perShowtime = [];
  for (const st of showtimes) {
    const why = rejectShowtime(st, outing);
    if (why) {
      rejected.push({ showtime: st, reason: why });
      continue;
    }
    if (!st.seatMap) {
      rejected.push({ showtime: st, reason: 'seat map unavailable' });
      continue;
    }
    const seats = scoreSeats(st.seatMap, config.seatPrefs);
    if (seats.length === 0) {
      rejected.push({ showtime: st, reason: 'no good seats left' });
      continue;
    }
    const { bonus, reasons } = showtimeBonus(st, outing, config);
    perShowtime.push(
      seats.map((seat) => ({
        showtime: st,
        seat,
        score: seat.score + bonus,
        reasons: [...seat.reasons, ...reasons],
      })),
    );
  }

  const firsts = perShowtime.map((opts) => opts[0]).sort((a, b) => b.score - a.score);
  const picked = firsts.slice(0, count);
  if (picked.length < count) {
    const rest = perShowtime.flatMap((opts) => opts.slice(1)).sort((a, b) => b.score - a.score);
    picked.push(...rest.slice(0, count - picked.length));
    picked.sort((a, b) => b.score - a.score);
  }
  return { options: picked, rejected };
}

module.exports = { rankOptions, rejectShowtime, isDolby, TRAILERS_MIN };
