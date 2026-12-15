# Seat & showtime preferences

The living profile the seat-picker reasons from. Not a rulebook: each item says
how much it matters and when it gives way. Claude proposes changes in
"Learned"; the user approves them before they move into the profile.

Last reviewed: 2026-12-15

## Givens

- **Skips trailers.** The user can arrive up to 25 min after the listed
  start (the film starts ~25 min after it). Use that for travel: arriving
  by listed start + 25 is on time.
- **AMC A-List.** Price is irrelevant: never weigh it, never mention it.
- **Google Calendar is the source of truth** for when and where the user is.
  Never ask about availability the calendar already answers.

## Hard limits (only the user lifts these, explicitly)

- **Not too close to the screen.** Never the front 30% of rows. Being close
  is the worst outcome; there's no context where it's worth it.
- **No wheelchair, companion or other accessibility seats.**
- **Calendar conflicts.** Never propose a showtime that overlaps a calendar
  commitment, including travel time to and from it (see Calendar reading).
- **Workday.** Work isn't on the calendar. On weekdays, nothing listed
  before ~4:00pm unless the user asks for a daytime showing.
- **Harlem and Upper East Side theaters** (AMC Magic Johnson Harlem 9,
  AMC Orpheum 7) are out.

## Strong preferences (break only when the alternative is worse)

- **Weekdays: listed start 4:30pm or later.** The user is "slightly
  flexible as needed": 4:00–4:30pm is acceptable when nothing later is
  good. Bend this before bending the 11:30pm end.
- **Over by 11:30pm.** End = listed start + ~25 min previews + runtime.
  Ending later is "almost never", acceptable only when nothing earlier is
  good *and* the user would rather go late than wait or pivot. Say so
  plainly; never present a late show as a normal option.
  (This is about movies: the user stays out late for other things.)
- **Seat position.** Dead center, about half-way back is ideal. Further
  back is fine and side seats are fine; closer to the screen drops off fast.
- **Seats together** when going with others: N adjacent seats in one row.
  Splitting a group is a last resort, and only with the user's say-so.

## Nice to have

- **Recliners.** Loved. Worth a somewhat less central seat, not a worse
  distance from the screen.
- **Dolby.** Depends on the movie: when the user asks for it, or for a big
  spectacle film; otherwise neutral. Format doesn't change where they sit.

## Context

- **Jeff & Kyle** live close to AMC Lincoln Square 13. When meeting them,
  Lincoln Square is strongly favoured (and seats for 3 are needed); 84th St
  is a reasonable second.
- **Where the user is coming from / going next** decides which theater is
  convenient: read it from the calendar events either side of the showtime.
  Many events are in Brooklyn (Bushwick, Prospect Heights): from there, the
  downtown/midtown theaters (Village 7, 19th St East, Kips Bay, 34th St,
  Empire) are closer than Lincoln Square.
- **Home:** 26 Cornelia St, West Village. Closest: Village 7 (~15 min),
  19th St East (~15 min), Kips Bay and 34th St (~20–25 min).
- **Work:** Amazon JFK25, near Bryant Park. On weekdays the user is usually
  coming from there: Empire 25 (~5–10 min walk) and 34th St (~10 min) are
  easiest, Lincoln Square ~15–20 min by subway.

## Theaters

AMC Lincoln Square 13 · AMC 84th Street 6 · AMC Empire 25 · AMC 34th Street 14 ·
AMC Kips Bay 15 · AMC 19th St. East 6 · AMC Village 7

## Calendar reading

- Busy = any timed event the user hasn't declined, *including* ones marked
  "free". Gmail-created travel (flights, trains) means **out of town**
  from departure until arrival back in New York.
- Zoom/online events are still busy (can't take them in a theater).
- Overlapping events are both real: the slot is busy.
- Buffer: travel time from the previous event's location to the theater
  (Manhattan↔Manhattan ~20–30 min, Brooklyn→Manhattan ~35–50 min), and from
  the theater to the next event. If no location: weekdays before ~6pm,
  assume work (Bryant Park); otherwise home (West Village).
- A movie already on the calendar (e.g. a ticket from Gmail) means the user
  may already be seeing it: point that out instead of searching blindly.

## Learned

Observations from use, with dates. Proposed changes wait here for approval.

- 2026-12-15 — On 12/24 a planned "Avengers 11am Empire" sits next to an
  actual ticket for 2pm at 19th St East. Possible preference for afternoon
  over late morning, or for 19th St East. *Unconfirmed.*
- 2026-12-15 — Claude in another chat suggested a 10:30pm show: rejected.
  Source of the "over by 11:30pm" preference.
- 2026-12-15 — User: weekday showtimes from 4:30pm, slightly flexible; can
  arrive up to 25 min after listed start; home and work recorded.
