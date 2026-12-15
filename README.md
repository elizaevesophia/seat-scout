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

## Using it from your phone (seat-picker skill)

AMC's bot protection blocks automated browsers (including Playwright, even on
your own Mac), so the live tool is the **seat-picker skill**
(`skill/seat-picker/SKILL.md`): Claude uses Claude in Chrome on your Mac to
read AMC seat maps and applies the same scoring as `src/scorer.js`.

- Install: copy `skill/seat-picker/` to `~/.claude/skills/seat-picker/` on the Mac.
- Run Claude Code's Remote Control on the Mac with Chrome on, then ask from
  the Claude app on your phone (Code tab), e.g. "seats for Wicked Saturday
  after 6 with Jeff & Kyle, Dolby preferred".

The Node code below is the scoring reference and its tests; its Playwright
reader (`src/amc.js`) is blocked by AMC and kept only for reference.

## Tests

`npm test`
