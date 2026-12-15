# seat-scout

Finds the 3 best AMC seats for a movie, across showtimes and theaters.

## How seats are scored

Seat position (the same for every movie):
- **Never too close.** The front 30% of rows is never suggested.
- **Best: dead center, about half-way back.** Moving toward the screen loses
  points fast; moving toward the back or the sides loses them slowly.
- **Accessibility seats are never suggested** (wheelchair, companion, accessible).

Per outing (set on each run):
| Dimension | Option | Effect |
|---|---|---|
| Dolby | `--dolby required\|preferred\|no` | required: only Dolby showtimes; preferred: a bonus |
| Time you have | `--after`, `--before`, `--done-by` + `--runtime` | showtimes outside the window are skipped (counts ~20 min of previews) |
| Who you're meeting | `--with jeff-kyle` | bonus for theaters close to them (AMC Lincoln Square 13) |
| Theaters | `--theater <slug>` | default: every Manhattan AMC except Harlem and the Upper East Side (see `config.json`) |
| Recliners | always on | bonus when the auditorium has recliners |

Weights and the people you meet live in `config.json`.

## Example

```
node src/cli.js --movie "Wicked" --date 2026-12-20 --after 18:00 --dolby preferred --with jeff-kyle
```

```
1. Row G, seat G10 — 7:00pm at AMC Lincoln Square 13 · Dolby
   55% of the way back, near center, Dolby, recliners, close to Jeff & Kyle  (score 1.52)
   https://www.amctheatres.com/showtimes/1001/seats
...
```

Try it on sample data (no AMC needed): `node src/cli.js --fixture fixtures/sample-showtimes.json --after 18:00`

## Where it runs

AMC's bot protection blocks cloud servers, so this runs on your own computer
with a real browser (your installed Google Chrome if there is one). First-time
setup on the Mac:

```
cd seat-scout
npm install
npx playwright install chromium   # only needed if Google Chrome isn't installed
node src/cli.js --movie "<title>" --debug debug --headed
```

The AMC reader has not yet been run against the live site (it couldn't be
reached from the cloud). The first `--debug` run saves what AMC's pages
returned into `debug/`, which is what's needed to tune the reader if it
misses anything.

## Tests

`npm test`
