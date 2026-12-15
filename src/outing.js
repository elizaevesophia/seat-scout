'use strict';

// Combines seat scores with the per-outing dimensions: format (Dolby or not),
// how much time there is, who you're meeting (which theater), recliners.

const { scoreSeats, hasRecliners } = require('./scorer');

// The film starts ~25 min after AMC's listed time (previews). The user skips
// them: arriving up to 25 min after the listed start is on time.
const TRAILERS_MIN = 25;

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

/** Day of week of the show date: 0 = Sunday ... 6 = Saturday. */
function weekday(st) {
  const [y, mo, d] = st.startsAt.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/** Estimated end, in minutes after midnight of the show date (can pass 24:00). */
function endMinutes(st, outing, config = {}) {
  const runtime = outing.runtimeMin || config.defaultRuntimeMin || 150;
  return startOfShow(st) + TRAILERS_MIN + runtime;
}

/** Start in minutes after midnight; after-midnight shows (12:15am) count as late evening. */
function startOfShow(st) {
  const start = startMinutes(st);
  return start < 4 * 60 ? start + 24 * 60 : start;
}

/**
 * Hard filters. Returns null if the showtime passes, otherwise the reason.
 * The standing "never end after 11:30pm" rule (config.latestEnd) is reported
 * as LATE so rankOptions can relax it when nothing else qualifies.
 */
const LATE = 'late';
const EARLY = 'early';

function rejectShowtime(st, outing, config = {}) {
  if (outing.dolby === 'required' && !isDolby(st)) return 'not Dolby';
  const start = startMinutes(st);
  if (outing.after && start < minutesOfDay(outing.after)) return `starts before ${outing.after}`;
  if (outing.before && start > minutesOfDay(outing.before)) return `starts after ${outing.before}`;
  if (outing.doneBy && endMinutes(st, outing, config) > minutesOfDay(outing.doneBy)) {
    return `ends after ${outing.doneBy}`;
  }
  const work = config.workday;
  if (work && !outing.duringWork && work.days.includes(weekday(st))) {
    // Weekdays: start at notBefore (4:30pm) or later; a little earlier
    // (flexMin) only when nothing else qualifies.
    const floor = minutesOfDay(work.notBefore) - (outing.allowEarly ? work.flexMin || 0 : 0);
    if (startOfShow(st) < floor) {
      return startOfShow(st) >= minutesOfDay(work.notBefore) - (work.flexMin || 0) ? EARLY : 'during your workday';
    }
  }
  if (!outing.doneBy && config.latestEnd && !outing.allowLate) {
    if (endMinutes(st, outing, config) > minutesOfDay(config.latestEnd)) return LATE;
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
  const result = rankWithin(showtimes, outing, config, count);
  if (result.options.length) return finishReasons(result, config);
  const blockedBy = (r) => result.rejected.some((x) => x.reason === r);
  // Nothing qualifies. Bend the softer preference first: a slightly earlier
  // weekday start ("slightly flexible") before ending after 11:30pm
  // ("unless absolutely necessary").
  if (blockedBy(EARLY)) {
    const early = rankWithin(showtimes, { ...outing, allowEarly: true }, config, count);
    if (early.options.length) {
      const floor = clock12(config.workday.notBefore);
      for (const o of early.options) {
        if (startOfShow(o.showtime) < minutesOfDay(config.workday.notBefore)) {
          o.reasons.push(`starts before ${floor} — nothing later qualified`);
        }
      }
      return finishReasons(early, config);
    }
  }
  if (blockedBy(LATE) || blockedBy(EARLY)) {
    const late = rankWithin(showtimes, { ...outing, allowEarly: true, allowLate: true }, config, count);
    for (const o of late.options) {
      if (endMinutes(o.showtime, outing, config) > minutesOfDay(config.latestEnd)) {
        o.reasons.push(`ends after ${clock12(config.latestEnd)} — nothing earlier qualified`);
      }
    }
    return finishReasons(late, config);
  }
  return finishReasons(result, config);
}

function clock12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`;
}

function finishReasons(result, config) {
  for (const r of result.rejected) {
    if (r.reason === LATE) r.reason = `ends after ${clock12(config.latestEnd)}`;
    if (r.reason === EARLY) r.reason = `starts before ${clock12(config.workday.notBefore)} on a weekday`;
  }
  return result;
}

function rankWithin(showtimes, outing, config, count) {
  const rejected = [];
  const perShowtime = [];
  for (const st of showtimes) {
    const why = rejectShowtime(st, outing, config);
    if (why) {
      rejected.push({ showtime: st, reason: why });
      continue;
    }
    if (!st.seatMap) {
      rejected.push({ showtime: st, reason: 'seat map unavailable' });
      continue;
    }
    const seats = scoreSeats(st.seatMap, { ...config.seatPrefs, groupSize: outing.groupSize });
    if (seats.length === 0) {
      rejected.push({ showtime: st, reason: outing.groupSize > 1 ? `no ${outing.groupSize} good seats together` : 'no good seats left' });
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

module.exports = { rankOptions, rejectShowtime, isDolby, endMinutes, TRAILERS_MIN, LATE, EARLY };
