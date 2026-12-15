---
name: seat-picker
description: Find the best AMC seats for a movie. Use when the user asks for movie seats, AMC seats, "seats for <movie>", or where to sit for a showtime. Opens AMC in the user's Chrome, reads seat maps, and returns the top 3 seat options with booking links.
---

# Seat picker

Find the user's 3 best seat options for a movie at AMC, using their own Chrome
(Claude in Chrome). They are usually asking from their phone: keep questions
to a minimum and the answer short.

## 1. Read the request

Pull these out of the message. Only ask if the movie is missing.

| Dimension | Default if not said |
|---|---|
| Movie | (ask) |
| Date | today; "Saturday" etc. means the next one |
| Time window: earliest/latest start, or "done by" a time | any time today that hasn't started yet |
| Dolby: required / preferred / doesn't matter | doesn't matter, unless they say "Dolby" (then preferred) or "must be Dolby" |
| Who they're meeting | nobody. "Jeff", "Kyle" or "Jeff & Kyle" → favour AMC Lincoln Square 13 (they live close to it) |
| Theaters | all in the list below |

For "done by", count the runtime (look it up on the AMC movie page) plus 20 min of previews after the listed start.

**Standing rules (always apply, even if not mentioned):**
- **Over by 11:30pm.** Skip any showtime that would end after 11:30pm
  (start + 20 min previews + runtime). Only if *nothing* earlier qualifies,
  offer a later one and say plainly that it ends late and why it's offered.
  A 10:30pm start is never a normal suggestion.
- **Not during the workday.** Skip any showtime that overlaps Monday–Friday,
  9am–6pm, unless the user explicitly asks for a daytime/workday showing.
  Never use a workday showtime as a fallback.

## 2. Theaters

Manhattan AMCs, **never Harlem or the Upper East Side**:

- AMC Lincoln Square 13
- AMC 84th Street 6
- AMC Empire 25
- AMC 34th Street 14
- AMC Kips Bay 15
- AMC 19th St. East 6
- AMC Village 7

Excluded: AMC Magic Johnson Harlem 9, AMC Orpheum 7, and any other Harlem or UES location.

## 3. Get the seat maps (Chrome)

1. On amctheatres.com, open the movie's showtimes for the date and find the
   showtimes at the theaters above that fit the time window and Dolby rule.
2. Open each candidate showtime's seat map (the page you reach by picking a
   showtime; the URL looks like `amctheatres.com/showtimes/<id>/seats`).
   Check at most ~8 showtimes, favouring the best fits (Lincoln Square first
   when meeting Jeff & Kyle; Dolby first when Dolby is preferred).
3. **Never** select seats into a cart, sign in or buy anything. Only look.
4. If AMC shows a login wall, CAPTCHA or "blocked" page, stop and tell the user.

## 4. Score seats

For each seat map, work out the rows (row nearest the screen = front) and the
seat's position across the row (aisles count as width).

**Never suggest:**
- seats already taken;
- wheelchair, companion or any accessibility seat;
- seats in the front 30% of rows. Being too close to the screen is the
  worst outcome.

**Seat score (0–1):**
- Depth: `d` = 0 for the front row, 1 for the back row. Ideal is `d` = 0.5
  (about half-way back).
  - In front of ideal (0.3 ≤ d < 0.5): depth score = 1 − 0.8 × ((0.5 − d) / 0.2)²
  - Behind ideal (d > 0.5): depth score = 1 − 0.3 × ((d − 0.5) / 0.5)
- Center: `o` = 0 at dead center, 1 at the far edge. center score = 1 − 0.35 × o^1.5
- seat score = 0.65 × depth score + 0.35 × center score

So: dead center half-way back is best; back rows and side seats are fine;
anything closer to the screen drops off fast.

**Showtime bonuses** (added to the seat score):
- +0.10 recliners in the auditorium (the user loves recliners)
- +0.15 Dolby, when Dolby is preferred
- +0.30 AMC Lincoln Square 13, when meeting Jeff & Kyle

Format otherwise doesn't change where they sit.

## 5. Pick and reply

Take the best seat in each showtime, rank by total score, return the top 3
(different showtimes when possible; if fewer than 3 showtimes qualify, add
the next-best seats). Reply in this format, nothing more:

```
1. Row G, seat 10 — 7:00pm, AMC Lincoln Square 13 · Dolby · recliners
   Center, half-way back. Close to Jeff & Kyle.
   <seat map link>
2. ...
3. ...
```

Then one line on anything that ruled out showtimes the user might expect
(e.g. "9:45 at Empire: only front rows left"). If nothing qualifies, say why
and offer the closest alternative (another day, a later time, a non-Dolby
showing).
