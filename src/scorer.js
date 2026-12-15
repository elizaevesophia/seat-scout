'use strict';

// Seat scoring. Pure functions: no network, no AMC specifics.
//
// A seat map is normalised to:
//   { seats: [{ id, row, col, rowLabel, available, kind }] }
// where row 0 is the row closest to the screen, col is the physical column
// (aisles leave gaps), and kind is one of
//   'standard' | 'recliner' | 'wheelchair' | 'companion' | 'accessible' | 'unknown'.

const EXCLUDED_KINDS = new Set(['wheelchair', 'companion', 'accessible']);

const DEFAULT_SEAT_PREFS = {
  // Depth: 0 = front row, 1 = back row.
  idealDepth: 0.5, // "dead center about half-way up"
  minDepth: 0.3, // never closer than this: "worst seat is close to the screen"
  backPenalty: 0.3, // how much the very back row loses vs. ideal (back is fine)
  // Horizontal: 0 = dead center, 1 = far edge.
  edgePenalty: 0.35, // how much the far edge loses vs. center (edges are fine)
  // Relative importance of the two.
  depthWeight: 0.65,
  centerWeight: 0.35,
};

function seatGeometry(seats) {
  const rows = seats.map((s) => s.row);
  const cols = seats.map((s) => s.col);
  const minRow = Math.min(...rows);
  const maxRow = Math.max(...rows);
  const minCol = Math.min(...cols);
  const maxCol = Math.max(...cols);
  return {
    minRow,
    rowSpan: Math.max(1, maxRow - minRow),
    centerCol: (minCol + maxCol) / 2,
    halfWidth: Math.max(0.5, (maxCol - minCol) / 2),
  };
}

function depthScore(depth, p) {
  if (depth < p.minDepth) return 0;
  if (depth <= p.idealDepth) {
    const span = p.idealDepth - p.minDepth;
    if (span <= 0) return 1;
    const t = (p.idealDepth - depth) / span; // 0 at ideal, 1 at the cutoff
    return 1 - 0.8 * t * t; // falls steeply toward the screen
  }
  const t = (depth - p.idealDepth) / Math.max(1e-9, 1 - p.idealDepth);
  return 1 - p.backPenalty * t; // falls gently toward the back
}

function centerScore(offset, p) {
  return 1 - p.edgePenalty * Math.pow(Math.min(1, offset), 1.5);
}

/**
 * Absolute quality, independent of what else is on offer:
 *   'great'    ~40–65% of the way back, in the central half
 *   'good'     30% back or more, not at the far edge
 *   'not good' everything else that passes the hard limits
 */
function grade(depth, offset) {
  if (depth >= 0.4 && depth <= 0.65 && offset <= 0.5) return 'great';
  if (depth >= 0.3 && offset <= 0.85) return 'good';
  return 'not good';
}

function describe(depth, offset) {
  return [
    `${Math.round(depth * 100)}% of the way back`,
    offset < 0.15 ? 'center' : offset < 0.5 ? 'near center' : 'toward the side',
  ];
}

/**
 * Score every available, non-excluded seat, or with prefs.groupSize = N every
 * block of N adjacent seats in one row (an aisle breaks adjacency). Returns
 * them sorted best first, each with { score, grade, depth, offset, reasons };
 * blocks also carry { seats: [ids] }.
 */
function scoreSeats(seatMap, prefs = {}) {
  const p = { ...DEFAULT_SEAT_PREFS, ...prefs };
  const all = seatMap.seats || [];
  if (all.length === 0) return [];
  const g = seatGeometry(all);
  const eligible = all.filter((s) => {
    if (!s.available || EXCLUDED_KINDS.has(s.kind)) return false;
    return (s.row - g.minRow) / g.rowSpan >= p.minDepth;
  });

  const units = (p.groupSize || 1) > 1 ? blocks(eligible, p.groupSize) : eligible.map((s) => [s]);
  const out = units.map((unit) => {
    const row = unit[0].row;
    const col = unit.reduce((sum, s) => sum + s.col, 0) / unit.length;
    const depth = (row - g.minRow) / g.rowSpan;
    // A block is as central as its least central seat.
    const offset = Math.max(...unit.map((s) => Math.abs(s.col - g.centerCol))) / g.halfWidth;
    const centerOffset = Math.abs(col - g.centerCol) / g.halfWidth;
    const d = depthScore(depth, p);
    const c = centerScore(unit.length > 1 ? (offset + centerOffset) / 2 : offset, p);
    const score = (p.depthWeight * d + p.centerWeight * c) / (p.depthWeight + p.centerWeight);
    const base = unit.length > 1 ? { ...unit[0], id: unit.map((s) => s.id).join('-'), seats: unit.map((s) => s.id) } : { ...unit[0] };
    return { ...base, col, depth, offset, score, grade: grade(depth, offset), reasons: describe(depth, offset) };
  });
  out.sort((a, b) => b.score - a.score);
  return out;
}

/** Runs of n seats in the same row whose columns are next to each other. */
function blocks(seats, n) {
  const byRow = new Map();
  for (const s of seats) byRow.set(s.row, [...(byRow.get(s.row) || []), s]);
  const out = [];
  for (const row of byRow.values()) {
    row.sort((a, b) => a.col - b.col);
    for (let i = 0; i + n <= row.length; i++) {
      const run = row.slice(i, i + n);
      if (run.every((s, k) => k === 0 || s.col - run[k - 1].col <= 1.25)) out.push(run);
    }
  }
  return out;
}

function hasRecliners(seatMap) {
  return (seatMap.seats || []).some((s) => s.kind === 'recliner') || !!seatMap.recliners;
}

module.exports = { scoreSeats, hasRecliners, grade, DEFAULT_SEAT_PREFS, EXCLUDED_KINDS };
