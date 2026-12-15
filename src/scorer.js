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
 * Score every available, non-excluded seat. Returns them sorted best first,
 * each with { score, depth, offset, reasons }.
 */
function scoreSeats(seatMap, prefs = {}) {
  const p = { ...DEFAULT_SEAT_PREFS, ...prefs };
  const all = seatMap.seats || [];
  if (all.length === 0) return [];
  const g = seatGeometry(all);
  const out = [];
  for (const s of all) {
    if (!s.available) continue;
    if (EXCLUDED_KINDS.has(s.kind)) continue;
    const depth = (s.row - g.minRow) / g.rowSpan;
    if (depth < p.minDepth) continue;
    const offset = Math.abs(s.col - g.centerCol) / g.halfWidth;
    const d = depthScore(depth, p);
    const c = centerScore(offset, p);
    const score = (p.depthWeight * d + p.centerWeight * c) / (p.depthWeight + p.centerWeight);
    out.push({
      ...s,
      depth,
      offset,
      score,
      reasons: [
        `${Math.round(depth * 100)}% of the way back`,
        offset < 0.15 ? 'center' : offset < 0.5 ? 'near center' : 'toward the side',
      ],
    });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

function hasRecliners(seatMap) {
  return (seatMap.seats || []).some((s) => s.kind === 'recliner') || !!seatMap.recliners;
}

module.exports = { scoreSeats, hasRecliners, DEFAULT_SEAT_PREFS, EXCLUDED_KINDS };
