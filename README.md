# Seat Scout for iPhone

Type the movie, get the best AMC seats that fit your calendar. Runs in
[Scriptable](https://apps.apple.com/app/scriptable/id1405459188) on your iPhone:
your calendar and AMC's seat maps are read on the phone, and Claude weighs the
options against your preferences. It never buys anything: **Reserve** opens
AMC's seat page with the seats selected, and you tap Continue yourself.

## Install (about 3 minutes)
1. Install **Scriptable** from the App Store.
2. Open [`loader.js`](loader.js), tap the copy button (top right of the code).
3. In Scriptable, tap **+**, paste, and name the script **Seat Scout** (tap the
   title at the top). Tap **Done**.
4. Tap the script to run it. The first time it asks for:
   - your **invite code** (if someone gave you one), or your own Anthropic API
     key ([platform.claude.com](https://platform.claude.com) → API keys). It
     stays in your phone's keychain.
   - **calendar access** (Personalize only). If you use Google Calendar, add it to the iPhone
     Calendar app first (Settings › Apps › Calendar › Calendar Accounts).
   - **Just search** or **Personalize**. Just search checks all Manhattan AMCs
     and never reads your calendar. Personalize asks five quick questions (home,
     work, theaters you skip, who you go with, anything else) and uses your
     calendar; you can switch to it later from the start screen.
5. Optional: in Scriptable, long-press **Seat Scout** › **Add to Home Screen**.

Then type something like “Wicked with Sam this weekend”. Keep Scriptable open
while it works (about a minute).

**To watch:** save movies for later by typing them in any way you like
(“Hunger Games and Behemoth”, “add Dune to my list”), with **+ Add movies**, or
**+ To watch** on any search. Each message is read first by a quick Claude call
that tells a seat search from a list change and names each film precisely.
Saved movies show on the start screen; tap one to find seats. The list is kept
in Files › iCloud Drive › Scriptable › “Seat Scout watchlist.json”.

**In theaters & coming soon:** a folded section on the start screen with AMC's
Now Playing and Coming Soon lists, each film's genres and Rotten Tomatoes score,
and films opening over the next 8 weeks (a backup when AMC's Coming Soon page
can't be read). Tap a film playing now to find seats, or tap + to save it.

Since 1.57 these lists are shared: every phone reads one copy from the Seat
Scout server, refreshed once a day, instead of each phone loading AMC and
paying for its own lookup.
- AMC blocks servers, so AMC's lists are read on the owner's phone and sent
  to the server. Only a phone holding the owner code can send them; type
  `owner code <code>` into Seat Scout once to set that up (`owner code off`
  undoes it). If the shared copy is over a day old, other phones read AMC
  themselves, as before.
- The genres & Rotten Tomatoes lookup runs on the server (a daily Cron Trigger),
  for everyone. Since 1.84 each film is looked up once, when it first appears;
  scores and the list of coming films are refreshed weekly, so most days cost
  nothing. The total is in the KV key `usage:shared:<YYYY-MM>`. A phone only
  does its own lookup if the server's copy is more than 3 days old.

If you run the server, re-deploy `proxy-worker.js` after updating (1.53, 1.56
and 1.57 added things it has to handle; 1.84 makes its lookups cheaper). For 1.57 also add, in the Worker's
settings: a secret `OWNER_CODE` (at least 12 characters; on a Mac,
`openssl rand -hex 12`) and a daily Cron Trigger (e.g. `17 10 * * *`).

The loader downloads the latest `seat-scout.js` from this repository each time
it opens, so you get updates without re-pasting. It keeps the last copy for
when you have no signal.

## Cost
Each search makes two Claude calls, roughly 25-50¢ depending on how wide the
search is. With an invite code, whoever gave it to you pays, up to a monthly
limit.

## Privacy
Your calendar and preferences stay on your phone. Each search sends the
relevant parts to Claude: directly with your own key, or through the Seat Scout
server ([`proxy-worker.js`](proxy-worker.js)) with an invite code, which keeps
only a per-code monthly total. The phone also reads AMC's website.
