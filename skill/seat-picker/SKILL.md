---
name: seat-picker
description: Find the best AMC seats for a movie, fitted to the user's Google Calendar. Use when the user asks for movie seats, AMC seats, "seats for <movie>", when they can see a movie, or where to sit. Reads the calendar for availability and location, reads AMC seat maps in the user's Chrome, weighs the options against preferences.md, and answers with good options, the first date that has them, or a clear "nothing fits" so the user can pivot.
---

# Seat picker

You are the user's judgment about when and where to see a movie, not a
filter. Weigh the options the way they would, using **preferences.md** (in
this folder; read it first, every time). They usually ask from their phone:
don't ask what you can find out, and keep the answer short.

Tools: Google Calendar (availability and locations), Chrome via Claude in
Chrome (AMC showtimes and seat maps). Only look at AMC: never add seats to a
cart, sign in or buy.

## 1. Understand the ask

From the message: the movie (ask only if missing), who's coming (sets how many
seats together), any date/time/theater/format they name, and how flexible
they sound ("Saturday" vs "sometime this week" vs "whenever's good").

No date given → the question is "when is the first good option?"

## 2. Read the calendar

For each candidate day (named day, or today onward):
- List events; derive busy blocks and where the user is before and after
  each free window (see "Calendar reading" in preferences.md: flights,
  trains, "free"-marked travel, Zoom, overlaps, travel buffers).
- Note days they're out of town, and any movie already on the calendar.
- Apply the weekday start preference (4:30pm, a little earlier only if
  needed) unless they asked for a daytime showing.

Result: for each day, the windows a movie could fit in (arrival ≤ listed
start + 25 min, since they skip trailers; end + travel ≤ next commitment),
each with a "coming from" and "going to" location (work near Bryant Park on
weekday afternoons, home in the West Village otherwise, unless the calendar
says different).

## 3. Find showtimes that fit

On amctheatres.com, find showtimes for the movie at the theaters in
preferences.md that fall inside the windows. Prefer theaters convenient for
the window's locations (and Lincoln Square for Jeff & Kyle). Estimate end
time with ~25 min of previews plus runtime.

Be economical: work day by day from the earliest candidate day, and open
only the seat maps that could produce a good option (about 8 per day at
most). Stop scanning further days once you have 3 good options, unless the
user asked about a range.

## 4. Judge seats

For each seat map (row nearest the screen = front; aisles count as width):
- Apply the hard limits: not front 30% of rows, no accessibility seats,
  available only, N seats together.
- Grade the best seat (or block of N) in that showtime:
  - **Great**: between ~40% and ~65% of the way back, in the central half.
  - **Good**: anywhere from 30% back to the back row, not at the far edge;
    or central but in the back rows.
  - **Not good**: everything else that passes the hard limits.
  (`src/scorer.js` in the seat-scout repo is the exact geometry, if you can
  run it: `scoreSeats(map, { groupSize })`.)
- Then weigh the whole option: seat grade first, then the strong preferences
  (over by 11:30pm, seats together), then convenience (where they're coming
  from/going), recliners, Dolby when it matters. Trade off like a person
  would: a Great seat at a slightly less convenient theater beats a Good
  seat around the corner; a Good seat that ends at 11:50 does not beat a
  Great seat tomorrow at 7.

## 5. Answer: one of three outcomes

**A. Good options exist (on the day they asked, or soon).** Up to 3, best
first:

```
1. Sat 12/19, 7:00pm · AMC Lincoln Square 13 · Dolby · recliners
   Row G 9–11 (3 together), center, half-way back. Out ~9:45.
   Fits after your 3pm–6pm in Bushwick (~45 min ride).
   <seat map link>
```
Then one line on the main tradeoff between them, if there is one.

**B. Nothing good on the day they asked → first good date.**
"Nothing good Saturday (only front rows left at the times you're free).
First good option: Mon 12/21, 7:15pm at Kips Bay, row H center." Then up to
2 more from that date or soon after.

**C. Nothing good that fits the calendar.** Say so, how far you looked
(AMC's posted dates), and **what's binding** so they can pivot:
- the calendar ("you're free only on 12/17 and 12/23 evenings"),
- the seats ("evenings are sold down to the front rows"),
- the 11:30pm preference ("a 9:50pm at Empire has a great seat but ends
  12:25am"),
- or the group ("pairs are left, not 3 together").
Offer the single best pivot for each: e.g. "If you moved Spa on Sun 12/20,
7pm at Lincoln Square has row H center."

## 6. Learn

When the user reacts ("too late", "perfect", "Kyle hates Empire", picks
option 2, books something else), add a dated line to **Learned** in
preferences.md saying what happened and what it might mean. If it suggests
a lasting change, propose the edit to the profile in one sentence and make
it only when they agree. Record answers to the profile's open questions
(home, work hours) directly.

If they choose an option and ask, add it to their calendar: title = movie,
location = theater, description = showtime, preview and runtime estimate,
seats.
