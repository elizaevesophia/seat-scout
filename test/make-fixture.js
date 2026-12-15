'use strict';
// Builds fixtures/sample-showtimes.json: made-up showtimes and seat maps for
// testing the scoring without visiting AMC. Not real AMC data.
const fs = require('fs');
const path = require('path');

function auditorium({ rows, cols, aisleAfter = [], recliner = false, taken = [] }) {
  const seats = [];
  for (let r = 0; r < rows; r++) {
    const rowLabel = String.fromCharCode(65 + r);
    let col = 0;
    for (let n = 1; n <= cols; n++) {
      const kind = r === 0 && (n <= 2 || n > cols - 2) ? 'wheelchair'
        : r === 0 && (n === 3 || n === cols - 2) ? 'companion'
        : recliner ? 'recliner' : 'standard';
      const id = `${rowLabel}${n}`;
      seats.push({ id, rowLabel, row: r, col, available: !taken.includes(id), kind });
      col += aisleAfter.includes(n) ? 2 : 1;
    }
  }
  return { seats };
}

const lsTaken = ['F7', 'F8', 'F9', 'F10', 'G7', 'G8', 'G9', 'E8', 'E9'];
const showtimes = [
  { id: '1001', title: 'Sample Movie', formats: ['Dolby Cinema'], startsAt: '2026-12-20T19:00',
    theatre: { slug: 'amc-lincoln-square-13', name: 'AMC Lincoln Square 13' },
    url: 'https://www.amctheatres.com/showtimes/1001/seats',
    seatMap: auditorium({ rows: 12, cols: 16, aisleAfter: [4, 12], recliner: true, taken: lsTaken }) },
  { id: '1002', title: 'Sample Movie', formats: ['Digital'], startsAt: '2026-12-20T21:45',
    theatre: { slug: 'amc-lincoln-square-13', name: 'AMC Lincoln Square 13' },
    url: 'https://www.amctheatres.com/showtimes/1002/seats',
    seatMap: auditorium({ rows: 10, cols: 14, recliner: true }) },
  { id: '2001', title: 'Sample Movie', formats: ['Digital'], startsAt: '2026-12-20T19:15',
    theatre: { slug: 'sample-other-theater', name: 'Sample Other Theater' },
    url: 'https://www.amctheatres.com/showtimes/2001/seats',
    seatMap: auditorium({ rows: 14, cols: 18, aisleAfter: [9] }) },
  { id: '2002', title: 'Sample Movie', formats: ['Digital'], startsAt: '2026-12-20T16:00',
    theatre: { slug: 'sample-other-theater', name: 'Sample Other Theater' },
    url: 'https://www.amctheatres.com/showtimes/2002/seats',
    seatMap: auditorium({ rows: 14, cols: 18 }) },
];
fs.writeFileSync(path.join(__dirname, '..', 'fixtures', 'sample-showtimes.json'), JSON.stringify(showtimes));
