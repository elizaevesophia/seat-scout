// Seat Scout for iPhone (Scriptable)
// Tap, type the movie, get your best options. Your calendar and AMC's seat maps
// are read right on this phone (no computer needed); Claude judges the options
// against your preferences. It only looks at AMC: it never signs in or buys.

const VERSION = '1.84';
const MODEL = 'claude-opus-5-5';
// Friends without their own Anthropic key enter an invite code instead; their
// requests then go through this server, which adds the key and keeps a monthly cap.
const PROXY_URL = 'https://seat-scout.elizaeve-leas.workers.dev';
const isInviteCode = (k) => !/^sk-ant-/.test(String(k || ''));
// Shared movie lists (1.57+): every phone reads AMC's lists and the daily genres
// & Rotten Tomatoes lookup from the server above. Only the owner's phone sends
// AMC's lists there; it is set up once by typing  owner code <code>.
const OWNER_NAME = 'seat_scout_owner_code';
const ownerCode = () => { try { return Keychain.contains(OWNER_NAME) ? Keychain.get(OWNER_NAME) : ''; } catch (e) { return ''; } };
let sharedMem = null, sharedAt = 0;
async function fetchShared() {
  if (sharedMem && Date.now() - sharedAt < 60000) return sharedMem;
  try {
    const req = new Request(`${PROXY_URL}/shared`);
    req.timeoutInterval = 15;
    const j = await withTimeout(req.loadJSON(), 15000, 'shared lists');
    if (j && j.type !== 'error') { sharedMem = j; sharedAt = Date.now(); }
  } catch (e) { report.sharedError = String(e.message || e).slice(0, 120); }
  return sharedMem;
}
async function postShared(path, body) {
  const req = new Request(`${PROXY_URL}${path}`);
  req.method = 'POST';
  req.timeoutInterval = 300;
  req.headers = { 'x-seat-scout-owner': ownerCode(), 'content-type': 'application/json' };
  req.body = JSON.stringify(body || {});
  const j = await withTimeout(req.loadJSON(), 280000, 'shared lists');
  if (j && j.type === 'error') throw new Error((j.error && j.error.message) || 'refused');
  return j;
}
// Fast mode: the same Claude, up to 2.5x faster, for twice the price per token
// (measured Dec 2026: 55-63c a search, against about half that at normal speed).
// Off since 1.84: theater pages load while Claude plans, which hides much of the
// wait. Set to true to turn it back on.
const FAST = false;
let fastOff = false; // set if the API ever refuses fast mode, for the rest of this run
const KEY_NAME = 'seat_scout_anthropic_key';
const BASE = 'https://www.amctheatres.com';
const MARKET = 'new-york-city';
const THEATERS = [
  { slug: 'amc-lincoln-square-13', name: 'AMC Lincoln Square 13' },
  { slug: 'amc-84th-street-6', name: 'AMC 84th Street 6' },
  { slug: 'amc-empire-25', name: 'AMC Empire 25' },
  { slug: 'amc-34th-street-14', name: 'AMC 34th Street 14' },
  { slug: 'amc-kips-bay-15', name: 'AMC Kips Bay 15' },
  { slug: 'amc-19th-st-east-6', name: 'AMC 19th St. East 6' },
  { slug: 'amc-village-7', name: 'AMC Village 7' },
];
// Read on every search, however far from the day's plans: it carries nearly
// every release and has the best screens, so leaving it out hides real options.
const ALWAYS_CHECK = ['amc-lincoln-square-13'];
// The plan's theaters for a day, plus the always-checked ones it left out. Those
// go last (the least convenient place cost), and stay out if the user ruled them out.
function dayTheaters(day) {
  const out = day.theatersOut || [], listed = day.theaters || [];
  return [...listed, ...ALWAYS_CHECK.filter((s) => !listed.includes(s) && !out.includes(s))];
}
// [format, pattern matched against a lowercased label]. "Standard" marks a
// plain section, so a Dolby label above it stops applying.
const FORMAT_RULES = [
  ['Dolby Cinema', 'dolby'],
  ['IMAX', 'imax'],
  ['Laser at AMC', 'laser at amc'],
  ['PRIME', '\\bprime\\b'],
  ['3D', '\\b(3d|reald)\\b'],
  ['70mm', '\\b70\\s?mm\\b'],
  ['ScreenX', 'screenx'],
  ['4DX', '\\b4dx\\b'],
  ['Standard', '^(digital|standard)\\b'],
];
const LOOKAHEAD_DAYS = 60;
const MAX_SEATMAPS = 24;
// Depth "all" (the user asked to check everything): every showtime at a time
// they'd go has its seat map read, up to this many per message (AMC page loads
// add up; follow-ups reuse what was read).
const MAX_SEATMAPS_ALL = 60;
const PREVIEWS_MIN = 25;
// Seats sell fast for a popular film: a seat map read within this many minutes
// is reused, and any showtime about to be recommended is read again if its map
// is older than PICK_FRESH_MIN. Listings (and AMC's Almost Full labels) last longer.
const SEAT_MAP_FRESH_MIN = 5;
const PICK_FRESH_MIN = 2;
const LISTINGS_FRESH_MIN = 15;
// Seat geometry. A seat map gives rows and columns, not distances, so the
// room is modeled on a typical auditorium, in screen widths (W): front row
// ~0.45 W from the screen, back row ~1.6 W (where the screen fills ~36° of
// view, THX's figure for the farthest seat), seats spanning ~1.2 W side to side.
// From that, two angles grade a seat, as cinema design does:
//   - how much of your view the screen fills (horizontal field of view):
//     ideal ~40-52° (about 2/3 back, where THX and sound engineers calibrate);
//     for IMAX/70mm, where filling your view is the point, ~46-62°. Much wider
//     means craning your neck and scanning the screen; narrower, a small picture.
//   - how far off-axis you sit (angle from your seat to the screen's center):
//     under ~12° is as good as center, ~30° is noticeable but fine, and 45° is
//     the classic limit of tolerable distortion (SMPTE EG-18). So an edge seat
//     half-way back (~30°) is Good, while the same edge in row B (~47°) is Poor.
const P = { minDepth: 0.3, frontDist: 0.45, backDist: 1.6, halfRoom: 0.6,
  fov: { standard: [40, 52], immersive: [46, 62] }, farLoss: 0.02, nearLoss: 0.025,
  axisFree: 12, axisFine: 30, axisLimit: 45, distWeight: 0.6 };

// Copy of the seat-picker preferences (2026-12-15). If a file named
// "Seat Scout preferences.md" exists in Scriptable's iCloud folder, that is used instead.
const DEFAULT_PREFERENCES = `# Seat & showtime preferences

## Givens
- Skips trailers. The user can arrive up to 25 min after the listed start (the film starts ~25 min after it). Arriving by listed start + 25 is on time.
- AMC A-List. Price is irrelevant: never weigh it, never mention it.
- The calendar is the source of truth for when and where the user is.

## Always
- No wheelchair, companion or other accessibility seats.
- Calendar conflicts. Never propose a showtime that overlaps a calendar commitment, including travel time to and from it, unless the user asks to see every showtime: then a clash is a cost, shown plainly, not a reason to hide it.
- Seats together when going with others: N adjacent seats in one row. Splitting a group is a last resort, and only with the user's say-so.
- Theaters that are out: (none yet; list any you never want, e.g. "AMC Orpheum 7").
- Not in the middle of the night: no starts from ~1am to ~8am unless the user asks for one.

## An ordinary week (defaults: what the user says about this outing changes them)
- Workday. Work isn't on the calendar. On weekdays, nothing listed before ~4:00pm unless the user is free (asks for a daytime showing, is off work or on vacation).
- Weekdays: listed start 4:30pm or later. 4:00-4:30pm is acceptable when nothing later is good. Bend this before bending the 11:30pm end.
- Weekend mornings. Usually not open before noon on weekends.
- No late show straight from work. Never a ~9pm weekday show that assumes the user goes directly from work and waits around for it.
- Over by 11:30pm. End = listed start + ~25 min previews + runtime. Ending later is "almost never" in an ordinary week, acceptable only when nothing earlier is good. Say so plainly.
- Not too close to the screen: normally never the front 30% of rows. For a format worth the trip (70mm, IMAX) the user would rather sit closer than miss it, but a close seat still ranks below any comparable seat further back.

## Seat position
- Dead center, about half-way back is ideal. Further back is fine and side seats are fine; closer to the screen drops off fast.

## Nice to have
- Recliners. Loved. Worth a somewhat less central seat, not a worse distance from the screen.
- Dolby. Depends on the movie: when the user asks for it, or for a big spectacle film; otherwise neutral.

## Context
- People you often go with: (e.g. "Sam lives near Lincoln Square 13: when meeting Sam, favour it, seats for 2").
- Where the user is coming from / going next decides which theater is convenient: read it from the calendar events either side of the showtime.
- Home: (your neighborhood, and the theaters closest to it with rough travel times).
- Work: (where you usually are on weekday daytimes, and which theaters are easy from there; or "none").

## Calendar reading
Be thoughtful, not rule-based. An empty slot is not automatically a good time. Ask whether a real person would want to go then: how the day flows, what comes before and after, dead time to kill, early starts, late nights before work, travel days.
- Busy = any timed event, including ones marked "free". Flights/trains mean out of town from departure until arrival back in New York.
- Zoom/online events are still busy.
- Events with a "?" in the title (e.g. "Dinner?") are tentative: maybe-busy. Still consider that slot, and say plainly when an option conflicts with one.
- Buffer: travel time from the previous event's location to the theater (Manhattan-Manhattan ~20-30 min, Brooklyn-Manhattan ~35-50 min), and from the theater to the next event. If no location: weekdays before ~6pm assume work; otherwise home.
- A movie already on the calendar means the user may already be seeing it: point that out.

## Learned
- Weekend mornings are rarely open; never a 9pm show straight from work.
- A 10:30pm show was rejected on a work night (source of the 11:30pm rule).
- On a broad search for the best 70mm seats: flexible about the hour (a 9am or 11pm show is fine), never the middle of the night (2:50am, 6am), and closer seats are acceptable to get the format.
- Dolby is a format choice once a film is picked, not a taste signal.
`;

const JUDGING = `How to judge:
- Seat Scout has already applied the hard limits: only showtimes at times the plan allows, in the required format, were read; seat blocks are N seats together, open, never accessibility seats, and follow the plan's front-row rule.
- Each read showtime has a "value": its best seat score (0-1) minus the costs of its time ("timeFit"), its day ("dayFit") and its theater, weighted by this search's priority. Higher is better. It already encodes the tradeoffs the plan decided: start from it.
- Seat grades come from two viewing angles: how much of your view the screen fills (ideal about 40-52°, around two-thirds back; 46-62° for IMAX/70mm, which are made to fill your view) and how far off-axis the seat is (under ~12° is as good as center, ~30° is fine, 45° is the limit of tolerable distortion). Great = both near ideal; Good = both fine (an edge seat half-way back is Good); Poor = too close, too far, or too far to the side for its distance. Each block's "view" says its angles. A block with "front": true is in the front 30% of rows.
- A showtime with "clash" overlaps that calendar event; it was read only because the user asked to see every showtime (or the event is tentative), and its value already counts the clash. If you recommend it, headsUp names the clash.
- Then weigh what "value" can't see, like a person would: how the day flows on the calendar, tentative events, where they're coming from and going, recliners, Dolby when it matters. Don't put an option above one with clearly higher value unless one of those decides it; then "fit" says why.
- Choose the day thoughtfully, not just the first open one. A good day: free with room on both sides, nothing early the next morning, not the day after a late night or travel, not wedged between plans.
- Offer real trade-offs, not three versions of one answer. Option 1 is the best overall. Each other option must win on something option 1 gives up, enough that a person might well choose it: a clearly better seat, a more natural hour (noon instead of 10am, before dinner instead of late), a nearer or better theater, the preferred format, or another day. Two options that differ only slightly (a Great seat a row apart, 15 minutes) are one choice: keep the better. Never offer a showtime with "beatenBy" (another showtime beats it on every count). Fewer options is better than a filler one.
- In "fit", name the trade-off in a few words so the choice is obvious at a glance, e.g. "Best seat, but 10am", "Noon start, seat a bit off-center", "Nearest theater", "Dolby, later night".
- Answer with one of three outcomes. A: good options exist: up to 3, best first; the headline names the pick and why in a few words. B: nothing good on the day they asked: say why and lead with the first good date. C: nothing good fits: the headline says so, "checked" lists what was looked at in a few words, and "alternatives" gives tappable next tries (the first one loosens whatever is binding: the times, the calendar, the seats, the format or the group).
- Only state what the scan data shows. If a day or theater wasn't checked, say so and never guess why (no "not on sale yet"). Formats come from AMC's own labels in the data.
- Never mention price. They read this on a phone: short, concrete, no filler.`;

// How Claude turns a request into this search's tradeoffs: the saved
// preferences are the user's ordinary week, the request says what's different.
const PLANNING = `## Reading the request: what matters to this person, this time
People describe what they want in endlessly different ways: casually, in shorthand, by implication, sometimes contradicting their usual habits. Your job is to understand the intent behind their words, the way a perceptive friend would, and turn it into the dimensions below. Never match keywords: any example wording here only illustrates an idea. If a sensible person would infer something, infer it; the user should never have to spell it out.

The dimensions:
- Priority: what this outing is mostly about. seats when the experience is the point (best seats, a premium format they'd plan around, "worth the trip"); time when it has to fit a slot in their life (tonight, after work, between plans); balanced otherwise. Seats counts time and day costs half; time counts them double.
- Flexibility about when: how far they'd rearrange their life. Read it from everything they say and imply: being flexible, free, off work, on holiday, retired, "whenever", indifference to timing, or just how much more they care about the seats than the slot. More flexibility means wider time bands, weekday daytime as fine, the calendar as a cost rather than a limit, and dates as far out as AMC sells (up to 31 days; good seats for a popular film are usually further out). Less means their ordinary week and the next ~2 weeks.
- The calendar (calendar): hard (a firm clash rules a showtime out; the default for someone fitting a movie into a busy life), cost (a clash only lowers the rank and is named: when they're flexible, want to see everything, or would move plans for the right seats), ignore (they don't want it used at all, however they put it: then rate days and pick dates as if it were empty. It frees the hour too: use the flexible bands below unless they name a time of day. It doesn't make every hour equal: a noon show still beats a 10am one). Tentative ("?") events are always a cost.
- Time of day (weekdayTimes, weekendTimes): bands of listed start times with a fit: ideal, fine, stretch (they'd go, at a cost), onlyIfMuchBetter, never (ruled out in words). A start in no band is not read. The middle of the night (about 1am to 8:30am) is out unless they ask for it. Anchors, to adjust by judgment: an ordinary week is weekdays ideal 18:00-20:30, fine 16:30-18:00 and 20:30-21:15, stretch 16:00-16:30, weekends ideal 13:00-20:00, fine 12:00-13:00 and 20:00-21:00, stretch 21:00-22:00; flexible (they say so, say any time, or ignore their calendar or time preferences) is every day ideal 12:00-21:30, fine 10:30-12:00 and 21:30-23:00, stretch 09:00-10:30 and 23:00-24:00, onlyIfMuchBetter 00:00-01:00: every sensible hour is in play, and the natural preference for a midday or evening start stays as a small cost. Most requests sit somewhere between.
- Distance from the screen (frontRows): never by default; stretch when seats are the priority and the format is scarce (they'd rather sit close than miss it, but close seats rank below comparable seats further back); fine when they like sitting close. frontRowsOut: rows they rule out in words.
- Days: rate each day (fit: great, good, ok, tight) by how it flows (with the calendar: free with room either side vs squeezed, early next morning, after travel; without: by the request alone). With calendar hard or cost, list each day's clashes: listed start times that would overlap an event, travel included (start + ~25 min + runtime), naming the event.
- depth: enough (stop once there are good options on 3 days), wide (seats priority: read more, show every seat map ranked), all (they want everything checked, what was skipped read, or no guessing).

Weights: every dimension (seats, time of day, day, theater, format) always counts, at a natural weight a sensible person would give it. What the user states gets more weight; what they drop stops being a limit but not a preference: "best seats, ignore my calendar" still prefers noon to 10am when the seats are close, and only takes 10am for a clearly better seat. Read the film too: a premium-format spectacle earns Dolby or IMAX weight unprompted.

The saved preferences describe the user's ordinary week: the starting point, not rules, even where they call something a hard limit. What the user says now always wins, and what they imply counts too.

Before you answer, check the plan against how this person would react: which showtimes will it hide (a weekday morning? a late show? a whole day for one dinner? next month?) and would they say "why didn't you include that?" If so, make it a cost instead of a limit.
- readBack: the 2-4 assumptions that most shape this search, in plain words, each with its reason, so they can correct you, e.g. "Any day 9am-midnight, calendar only lowers rank: you're flexible", "Front rows only if nothing else: 70mm is scarce".
- A follow-up keeps the earlier plan ("Planned before" in the conversation) except what the new message changes, said or implied.`;

// ---------- small helpers ----------
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const mins = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
const wk = (d) => d.toLocaleDateString('en-US', { weekday: 'short' });
const stamp = (d) => `${wk(d)} ${ymd(d)} ${hm(d)}`;
const END_SCRIPT = '<' + '/script>';

// Every slow step gets a time limit, so a hang becomes an error you can report.
const sleep = (ms) => new Promise((r) => Timer.schedule(ms, false, r));

function withTimeout(promise, ms, what) {
  return new Promise((resolve, reject) => {
    const t = Timer.schedule(ms, false, () => reject(new Error(`${what} took longer than ${Math.round(ms / 1000)}s`)));
    promise.then((v) => { t.invalidate(); resolve(v); }, (e) => { t.invalidate(); reject(e); });
  });
}

function to24h(text) {
  const m = /(\d{1,2}):(\d{2})\s*([ap])?/i.exec(text || '');
  if (!m) return null;
  let h = Number(m[1]);
  const ap = (m[3] || '').toLowerCase();
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return `${pad(h)}:${m[2]}`;
}
function prettyTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${pad(m)}${h < 12 ? 'am' : 'pm'}`;
}
// "2 HR 31 MIN", "2 hr", "151 min" -> minutes, or 0.
function parseRuntime(text) {
  const t = String(text || '');
  const hm = /(\d)\s*hrs?\b(?:\s*(\d{1,2})\s*min)?/i.exec(t);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2] || 0);
  const m = /\b(\d{2,3})\s*min/i.exec(t);
  return m ? Number(m[1]) : 0;
}
// Listed start + trailers + the film = when you walk out.
function endOf(startHHMM, runtimeMin) {
  const t = mins(startHHMM) + PREVIEWS_MIN + runtimeMin;
  return prettyTime(`${pad(Math.floor(t / 60) % 24)}:${pad(t % 60)}`);
}
// ---- runtime begin ----
// AMC's own runtime for a film, in minutes, or 0: from any theater listing that
// showed it, else from AMC's movie lists. Titles must match exactly here: a
// near match ("Dune" for "Dune: Part Three") would give another film's length.
function amcRuntime(movie, slug, listings, catalogs) {
  for (const g of listings) {
    const m = slug && parseRuntime((g.runtimes || {})[slug]);
    if (m) return m;
  }
  const want = watchNorm(movie);
  for (const c of catalogs) {
    for (const x of [...((c && c.now) || []), ...((c && c.soon) || [])]) {
      const m = want && watchNorm(x.title) === want && parseRuntime(x.runtime);
      if (m) return m;
    }
  }
  return 0;
}
// The calendar block for a showing: listed start through trailers and the film.
function calendarBlock(start, runtimeMin, exact) {
  const length = `${Math.floor(runtimeMin / 60)}h ${runtimeMin % 60}m`;
  return { end: new Date(start.getTime() + (PREVIEWS_MIN + runtimeMin) * 60000),
    how: `${PREVIEWS_MIN} min of trailers + ${length} movie${exact ? '' : ' (estimated: AMC’s runtime wasn’t available)'}` };
}
// ---- runtime end ----
function dateAt(day, hhmm) {
  const [y, mo, d] = day.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  return new Date(y, mo - 1, d, h, mi);
}

// Rules agreed after the preferences file was first saved on the phone. Each is
// added to that file once (so your own edits there are kept), matched by `key`.
const PREFERENCE_ADDITIONS = [
  { key: 'tentative', text: '- Events with a "?" in the title (e.g. "Dinner?") are tentative: maybe-busy. Still consider that slot, and say plainly when an option conflicts with one. (Agreed 2026-12-17.)' },
];

async function loadPreferences() {
  try {
    const fm = FileManager.iCloud();
    const path = fm.joinPath(fm.documentsDirectory(), 'Seat Scout preferences.md');
    if (fm.fileExists(path)) {
      await fm.downloadFileFromiCloud(path);
      let text = fm.readString(path);
      const missing = PREFERENCE_ADDITIONS.filter((a) => !text.toLowerCase().includes(a.key));
      if (text && missing.length) {
        text = `${text.trimEnd()}\n\n## Added later\n${missing.map((a) => a.text).join('\n')}\n`;
        fm.writeString(path, text);
      }
      if (text && text.trim()) return text;
    } else {
      fm.writeString(path, DEFAULT_PREFERENCES);
    }
  } catch (e) { /* iCloud off: use the built-in copy */ }
  return DEFAULT_PREFERENCES;
}

// ---------- to watch ----------
// Movies you want to see, kept in iCloud (Files › iCloud Drive › Scriptable ›
// "Seat Scout watchlist.json") so the list survives reinstalls and syncs.
// Every AMC listing page Seat Scout reads lists every movie at that theater,
// so it notes for free which saved movies are playing, and where.
// ---- watch begin (pure: tested by test/watchlist.test.js) ----
const watchNorm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
// "add Dune to my list", "save Wicked for later", "to watch: Nosferatu",
// "remove Dune from my list". Anything else is a normal search.
function watchCommand(text) {
  const t = String(text || '').trim();
  const LIST = '(?:my\\s+|the\\s+)?(?:to[-\\s]?(?:be[-\\s]?)?watch(?:ed)?(?:\\s+list)?|watch\\s*list|watchlist|list|queue)';
  let m = new RegExp(`^(?:please\\s+)?(?:add|save|put|remember|keep)\\s+(.+?)\\s+(?:to|on|in|onto)\\s+${LIST}\\s*[.!]?$`, 'i').exec(t)
    || /^(?:please\s+)?(?:save|remember|add)\s+(.+?)\s+for\s+later\s*[.!]?$/i.exec(t)
    || /^(?:to[-\s]?watch|watch\s+later|want\s+to\s+see|wanna\s+see)\s*[:\-–]\s*(.+)$/i.exec(t);
  if (m) return { action: 'add', title: m[1].replace(/^["“']|["”']$/g, '').trim() };
  m = new RegExp(`^(?:please\\s+)?(?:remove|delete|drop|take)\\s+(.+?)\\s+(?:off|from)\\s+${LIST}\\s*[.!]?$`, 'i').exec(t);
  if (m) return { action: 'remove', title: m[1].replace(/^["“']|["”']$/g, '').trim() };
  return null;
}
// Whole-word match either way round: "dune" finds "Dune: Part Three", and a
// saved "Dune: Part Three" finds AMC's "Dune: Part Three (70mm)".
function sameMovie(a, b) {
  const x = ` ${watchNorm(a)} `, y = ` ${watchNorm(b)} `;
  return x.trim().length >= 3 && y.trim().length >= 3 && (x.includes(y) || y.includes(x));
}
function watchFind(list, title) { return list.findIndex((w) => sameMovie(w.title, title)); }
function watchAdd(list, title, now = Date.now()) {
  const t = String(title || '').trim();
  if (!t) return list;
  const i = watchFind(list, t);
  if (i >= 0) {
    // Keep one entry; prefer AMC's longer official title when we learn it.
    if (t.length > list[i].title.length) list[i] = { ...list[i], title: t };
    return list;
  }
  return [...list, { title: t, added: now }];
}
function watchRemove(list, title) { const i = watchFind(list, title); return i < 0 ? list : list.filter((_, k) => k !== i); }
// Listings read for any search: note which saved movies AMC is showing.
// day = YYYY-MM-DD, theater = display name, movies = titles on that page.
function watchNoteListings(list, movies, day, theater, now = Date.now()) {
  let changed = false;
  const out = list.map((w) => {
    const hit = (movies || []).find((m) => sameMovie(w.title, m));
    if (!hit) return w;
    const p = w.playing;
    // Keep the soonest day seen; refresh it once it's in the past.
    const today = new Date(now); const todayYmd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    if (p && p.day >= todayYmd && p.day <= day) return w;
    changed = true;
    return { ...w, title: hit.length > w.title.length && sameMovie(w.title, hit) ? hit : w.title, playing: { day, theater, at: now } };
  });
  return changed ? out : list;
}
// One line under each saved movie on the start screen. cat: what AMC's
// Now Playing / Coming Soon lists say about it ({ now: true } or { release }).
function watchLine(w, now = Date.now(), cat = null) {
  if (w.booked) return `On your calendar ${w.booked}`;
  // Kept short: a film in theaters needs no label (genre and score follow);
  // a coming one shows just its opening date.
  const t = new Date(now), todayYmd = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const opens = (day) => { const [, mo, d] = String(day).split('-').map(Number); return mo && d ? `Opens ${mo}/${d}` : ''; };
  if (w.playing && now - w.playing.at < 14 * 86400000) return w.playing.day > todayYmd ? opens(w.playing.day) : '';
  if (cat && cat.now) return '';
  if (cat && cat.release) return cat.release > todayYmd ? opens(cat.release) : '';
  if (cat && cat.soon) return 'Coming soon';
  return '';
}
// "Releases Friday, December 25", "Opens Jan 9, 2027" -> "2026-12-25" (the
// next such date: a month already well past means next year), or ''.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function parseRelease(text, now = Date.now()) {
  const m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s*(\d{4}))?/i.exec(String(text || ''));
  if (!m) return '';
  const mo = MONTHS.indexOf(m[1].toLowerCase()), d = Number(m[2]);
  if (d < 1 || d > 31) return '';
  const today = new Date(now);
  let y = m[3] ? Number(m[3]) : today.getFullYear();
  if (!m[3] && new Date(y, mo, d).getTime() < now - 60 * 86400000) y += 1;
  return `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function releaseLabel(day) {
  const [, mo, d] = String(day).split('-').map(Number);
  return mo && d ? `opens ${mo}/${d}` : '';
}
// Only when Claude can't be reached: "Hunger Games and Behemoth" -> two titles.
// Titles AMC lists (known) are taken whole first, so "Pride and Prejudice" stays one.
function splitTitles(text, known = []) {
  let rest = String(text || '');
  const found = [];
  [...known].sort((a, b) => b.length - a.length).forEach((k) => {
    const words = watchNorm(k).split(' ').filter(Boolean);
    if (words.length < 2) return;
    const re = new RegExp(`(^|[^a-z0-9])${words.join('[^a-z0-9]+')}(?=$|[^a-z0-9])`, 'i');
    const m = re.exec(rest.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
    if (m) { found.push(k); rest = `${rest.slice(0, m.index + m[1].length)} , ${rest.slice(m.index + m[0].length)}`; }
  });
  return [...found, ...splitPlain(rest)];
}
function splitPlain(text) {
  return String(text || '').split(/\s*(?:,|;|\n|\s&\s|\s\+\s|\band\b|\balso\b)\s*/i)
    .map((t) => t.replace(/^["“']|["”'.!]$/g, '').trim()).filter((t) => t.length >= 2);
}
// ---- watch end ----
const watchPath = (fm) => fm.joinPath(fm.documentsDirectory(), 'Seat Scout watchlist.json');
function watchStore() { try { return FileManager.iCloud(); } catch (e) { return FileManager.local(); } }
let watchCache = null;
function loadWatch() {
  if (watchCache) return watchCache;
  watchCache = [];
  for (const fm of [watchStore(), FileManager.local()]) {
    try {
      const p = watchPath(fm);
      if (!fm.fileExists(p)) continue;
      const got = JSON.parse(fm.readString(p));
      if (Array.isArray(got)) { watchCache = got; break; }
    } catch (e) { /* not downloaded yet or unreadable: try the next */ }
  }
  return watchCache;
}
async function loadWatchFresh() {
  watchCache = null;
  try { const fm = watchStore(); const p = watchPath(fm); if (fm.fileExists(p)) await fm.downloadFileFromiCloud(p); } catch (e) { /* local only */ }
  return loadWatch();
}
function saveWatch(list) {
  watchCache = list;
  try { watchStore().writeString(watchPath(watchStore()), JSON.stringify(list, null, 2)); } catch (e) {
    try { FileManager.local().writeString(watchPath(FileManager.local()), JSON.stringify(list, null, 2)); } catch (e2) { report.watchError = String(e2); }
  }
}
// What the start screen shows.
// Each saved film keeps its pitch, so the list says why it's there.
function watchView() {
  return loadWatch().map((w) => { const i = infoFor(w.title) || {};
    const cat = catalogInfo(w.title);
    return { title: w.title, sub: [watchLine(w, Date.now(), cat), cat && cat.now ? String(cat.runtime || '').toLowerCase() : '', infoLine(w.title)].filter(Boolean).join(' · '), pr: i.pitchV ? i.pitch || '' : i.pitch || i.premise || '' }; });
}

// ---------- in theaters & coming soon ----------
// AMC's own Now Playing and Coming Soon pages, read in a hidden page on this
// phone like any other AMC page, at most every CATALOG_FRESH_H hours. Shown
// folded on the start screen, and given to Claude so "Hunger Games" resolves
// to the film actually in (or coming to) theaters.
const CATALOG_FRESH_H = 24;   // AMC's lists: read at most once a day
const CATALOG_RETRY_H = 3;    // after a failed read, wait this long before trying again
const CATALOG_URLS = {
  now: [`${BASE}/movies?availability=NOW_PLAYING`, `${BASE}/movies`],
  // AMC's own "Coming soon" link is followed when the Now Playing page has one.
  // Guessed addresses are not tried: on AMC's site today they either time out
  // (30s) or show Now Playing again, and the daily web lookup covers coming soon.
  soon: [],
};
const catalogPath = () => { const fm = FileManager.local(); return fm.joinPath(fm.documentsDirectory(), 'seat-scout-catalog.json'); };
let catalogMem = null, catalogBusy = null, catalogOpen = false, catalogStatus = '';
function loadCatalog() {
  if (catalogMem) return catalogMem;
  try { const fm = FileManager.local(); if (fm.fileExists(catalogPath())) catalogMem = JSON.parse(fm.readString(catalogPath())); } catch (e) { /* none yet */ }
  return catalogMem;
}
function saveCatalog(c) { catalogMem = c; try { FileManager.local().writeString(catalogPath(), JSON.stringify(c)); } catch (e) { /* kept in memory */ } }
// AMC's own lists, for the planner: a film that's coming soon is planned from
// its opening day, not searched for before it exists.
function catalogForPlan() {
  const c = loadCatalog();
  const soon = soonList();
  if (!c || (!(c.now || []).length && !soon.length)) return '';
  return `\n\nAMC lists (read from AMC ${Math.round((Date.now() - c.at) / 3600000)}h ago). Now playing: ${(c.now || []).map((x) => x.title).join('; ') || '(unknown)'}. Coming soon: ${soon.map((x) => `${x.title}${x.release ? ` (opens ${x.release})` : ''}`).join('; ') || '(none)'}. If the movie is coming soon, plan days from its opening.`;
}
function catalogTitles() { const c = loadCatalog() || {}; return [...(c.now || []), ...soonList()].map((x) => x.title); }
function catalogInfo(title) {
  const c = loadCatalog() || { now: [], soon: [] };
  const playing = (c.now || []).find((x) => sameMovie(x.title, title));
  if (playing) return { now: true, runtime: playing.runtime || '' };
  const s = soonList().find((x) => sameMovie(x.title, title));
  return s ? { soon: true, release: s.release } : null;
}
// The ---- catalog begin/end ---- block runs inside AMC's page (tested on a fixture).
// ---- catalog begin ----
const CATALOG_READER = function () {
  var MOVIE = /\/movies\/([a-z0-9][a-z0-9-]*)(?:[\/?#]|$)/i;
  var NOT_MOVIES = /^(coming-soon|now-playing|on-demand|all|search|genres?|imax|dolby|premium-formats?)$/;
  var GENERIC = /^(movie info|more info|details|trailer|watch trailer|play trailer|buy tickets|get tickets|see all|see showtimes|showtimes|view showtimes|learn more|notify me|add to watchlist|watchlist|share)$/i;
  if (/attention required|just a moment|access denied|forbidden/i.test(document.title)) return JSON.stringify({ blocked: true, title: document.title });
  function slugOf(a) { var m = MOVIE.exec(a.getAttribute('href') || ''); var s = m ? m[1].toLowerCase() : ''; return s && !NOT_MOVIES.test(s) ? s : ''; }
  function clean(t) {
    t = String(t || '').replace(/\s+/g, ' ').trim()
      .replace(/^(movie\s+)?poster\s*(for|of)?\s*:?\s*/i, '').replace(/\s+(movie\s+)?poster$/i, '').trim();
    return t && t.length <= 100 && !GENERIC.test(t) && !/^\d/.test(t) ? t : '';
  }
  var byId = {}, order = [];
  var links = document.querySelectorAll('a[href*="/movies/"]');
  for (var i = 0; i < links.length; i++) {
    var a = links[i], slug = slugOf(a);
    if (!slug) continue;
    // The movie's card: the largest wrapper that holds links to this movie only.
    var card = a;
    for (var p = a.parentElement, k = 0; p && k < 6; p = p.parentElement, k++) {
      var seen = {}, ls = p.querySelectorAll('a[href*="/movies/"]'), n = 0;
      for (var j = 0; j < ls.length; j++) { var sj = slugOf(ls[j]); if (sj && !seen[sj]) { seen[sj] = 1; n++; } }
      if (n > 1 || (p.innerText || '').length > 600) break;
      card = p;
    }
    var e = byId[slug];
    if (!e) { e = byId[slug] = { slug: slug, url: a.href || a.getAttribute('href'), names: [], text: '' }; order.push(slug); }
    var h = card.querySelector('h1,h2,h3,h4');
    if (h) e.names.push(h.innerText);
    e.names.push(a.innerText, a.getAttribute('aria-label'), a.getAttribute('title'));
    var img = a.querySelector('img'); if (img) e.names.push(img.getAttribute('alt'));
    var ct = (card.innerText || '').replace(/\s+/g, ' ').trim();
    if (ct.length > e.text.length) e.text = ct.slice(0, 400);
  }
  var withIds = order.filter(function (s) { return /-\d+$/.test(s); });
  var use = withIds.length >= 3 ? withIds : order;
  var movies = use.map(function (slug) {
    var e = byId[slug], title = '';
    for (var q = 0; q < e.names.length && !title; q++) title = clean(e.names[q]);
    if (!title) title = slug.replace(/-\d+$/, '').replace(/-/g, ' ').replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); });
    var rel = /(?:releas\w*|opens?|opening|in theat\w*|arrives?|coming)\s*(?:on\s+)?(?:[a-z]+day,?\s+)?((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s*\d{4})?)/i.exec(e.text)
      || /((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s*\d{4})?)/i.exec(e.text);
    var rt = /\b\d\s*hrs?(?:\s*\d{1,2}\s*min)?|\b\d{2,3}\s*min\b/i.exec(e.text);
    var lg = /\b(hindi|telugu|tamil|malayalam|kannada|punjabi|marathi|bengali|gujarati)\b/i.exec(title + ' ' + e.text);
    return { title: title, slug: slug, url: e.url, releaseText: rel ? rel[1] : '', runtime: rt ? rt[0] : '', lang: lg ? lg[1] : '' };
  });
  // AMC's own link to its Coming Soon list, so the app follows it instead of guessing.
  var soonHref = '';
  var as = document.querySelectorAll('a[href]');
  for (var z = 0; z < as.length && !soonHref; z++) {
    var tx = ((as[z].innerText || '') + ' ' + (as[z].getAttribute('aria-label') || '')).trim();
    if (/^coming\s*soon\b/i.test(tx) && as[z].href && as[z].href !== location.href) soonHref = as[z].href;
  }
  // A next-page link, when the list is split into pages.
  var nextHref = '';
  var cand = document.querySelectorAll('a[rel~="next"], a[href*="page="], a[aria-label]');
  var here = /[?&]page=(\d+)/.exec(location.href), want = here ? Number(here[1]) + 1 : 2;
  for (var y = 0; y < cand.length && !nextHref; y++) {
    var c = cand[y], href = c.href || '', lab = ((c.innerText || '') + ' ' + (c.getAttribute('aria-label') || '')).trim();
    if (!href || href === location.href) continue;
    if (c.getAttribute('rel') && /next/.test(c.getAttribute('rel'))) nextHref = href;
    else if (/^(next|›|»)$|next page/i.test(lab)) nextHref = href;
    else { var pm = /[?&]page=(\d+)/.exec(href); if (pm && Number(pm[1]) === want) nextHref = href; }
  }
  return JSON.stringify({ title: document.title, url: location.href, soonHref: soonHref, nextHref: nextHref, movies: movies });
};
// What on the page might load more films: for the debug report.
const MORE_PROBE = function () {
  var out = [];
  var els = document.querySelectorAll('button, a, [role="button"]');
  for (var i = 0; i < els.length && out.length < 12; i++) {
    var e = els[i], t = ((e.innerText || '') + ' ' + (e.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim();
    if (/^(more info|get tickets)/i.test(t)) continue;
    if (/more|next|page|all movies|see all|view all|\b\d+\b\s*$/i.test(t) && t.length < 60) out.push(t + (e.getAttribute('href') ? ' -> ' + e.getAttribute('href').slice(0, 80) : ''));
  }
  return JSON.stringify({ more: out, height: document.body.scrollHeight, view: window.innerHeight + 'x' + window.innerWidth });
};
// ---- catalog end ----
// Reads one AMC movie-list page; returns { movies, soonHref } and logs the try.
async function readCatalogUrl(wv, kind, url, tries) {
  const rec = amcRecord('catalog', `${kind} ${url.replace(BASE, '')}`);
  const t = { kind, url: url.replace(BASE, '') };
  tries.push(t);
  try {
    await openPage(wv, url, rec);
    await waitUntil(wv, `document.querySelectorAll('a[href*="/movies/"]').length > 3 || /attention required|just a moment|access denied|forbidden/i.test(document.title)`, 12000);
    // AMC loads more movies as you scroll, or behind a "Load more" button.
    // Scroll the last film into view too (some pages only notice that), and
    // stop once two rounds in a row add nothing.
    let count = -1, still = 0;
    t.rounds = [];
    for (let k = 0; k < 14 && still < 2; k++) {
      const n = await withTimeout(wv.evaluateJavaScript(`(function(){var re=/^(load|show|view|see)\\s+(more|all)\\b|^more\\s+(movies|films|titles)\\b/i;var b=[].slice.call(document.querySelectorAll('button,a,[role="button"]')).filter(function(x){return re.test((x.innerText||'').trim())||re.test(x.getAttribute('aria-label')||'');});b.forEach(function(x){try{x.click();}catch(e){}});var ls=document.querySelectorAll('a[href*="/movies/"]');if(ls.length)try{ls[ls.length-1].scrollIntoView();}catch(e){}window.scrollTo(0,document.body.scrollHeight);try{window.dispatchEvent(new Event('scroll'));}catch(e){}var u={};for(var i=0;i<ls.length;i++)u[ls[i].getAttribute('href')]=1;return Object.keys(u).length+(b.length?0.5:0);})()`, false), 5000, 'Scrolling AMC');
      t.rounds.push(n);
      if (n === count) still++; else still = 0;
      count = n;
      await sleep(1000);
    }
    try { Object.assign(t, JSON.parse(await withTimeout(wv.evaluateJavaScript(`(${MORE_PROBE.toString()})()`, false), 5000, 'AMC page'))); } catch (e) { /* just for the report */ }
    let r = await pageEval(wv, `(${CATALOG_READER.toString()})()`);
    // A list split into pages: read the next ones too (up to 5 more).
    t.pages = 1;
    while (r.nextHref && t.pages < 6 && !r.blocked) {
      const all = r.movies || [];
      await openPage(wv, r.nextHref, rec);
      await waitUntil(wv, `document.querySelectorAll('a[href*="/movies/"]').length > 3`, 12000);
      const r2 = await pageEval(wv, `(${CATALOG_READER.toString()})()`);
      const fresh = (r2.movies || []).filter((m) => !all.some((x) => x.slug === m.slug));
      t.pages++;
      if (!fresh.length) break;
      r = { ...r, movies: all.concat(fresh), nextHref: r2.nextHref };
    }
    if (r.blocked) { t.outcome = 'bot check'; amcDone(rec, 'bot check'); throw new Error('AMC showed a bot check'); }
    const movies = r.movies || [];
    Object.assign(t, { landedOn: String(r.url || '').replace(BASE, ''), title: String(r.title || '').slice(0, 60), movies: movies.length, sample: movies.slice(0, 4).map((m) => m.title), soonHref: r.soonHref ? r.soonHref.replace(BASE, '') : '' });
    amcDone(rec, movies.length ? 'ok' : 'empty', { movies: movies.length });
    return { movies, soonHref: r.soonHref || '' };
  } catch (e) {
    t.outcome = t.outcome || `error: ${String(e.message || e).slice(0, 80)}`;
    amcDone(rec, t.outcome);
    if (/bot check/.test(String(e))) throw e;
    return { movies: [], soonHref: '' };
  }
}
// How much of list b is already in list a (by AMC's movie id).
const overlap = (a, b) => { const k = new Set(a.map((x) => x.slug)); return b.length ? b.filter((x) => k.has(x.slug)).length / b.length : 0; };
async function readCatalogPages(wv, tries) {
  let now = [], soonHref = '';
  for (const url of CATALOG_URLS.now) {
    const r = await readCatalogUrl(wv, 'now', url, tries);
    if (!soonHref) soonHref = r.soonHref;
    if (r.movies.length >= 3) { now = r.movies; break; }
  }
  // Coming soon: AMC's own link first (found on the Now Playing page), then the
  // usual addresses. A page that is really Now Playing again is rejected.
  let soon = [];
  const urls = [...new Set([soonHref, ...CATALOG_URLS.soon].filter(Boolean))];
  for (const url of urls) {
    const r = await readCatalogUrl(wv, 'soon', url, tries);
    const ov = now.length ? overlap(now, r.movies) : 0;
    tries[tries.length - 1].overlapWithNow = Math.round(ov * 100) / 100;
    if (r.movies.length >= 2 && ov < 0.6) { soon = r.movies; break; }
  }
  return { now, soon };
}
// AMC's national Now Playing page shows only its first 20 films (it never loads
// more in the hidden page Seat Scout reads it in), so every film showing at the
// Manhattan theaters is added from their own showtime pages: today's, or
// tomorrow's in the evening, when today's are mostly over. Those pages are kept
// for a search soon after, like any listing read during a search.
//
// Coming soon the same way: AMC's Coming Soon page can't be read, but a
// theater's showtime page for a future date lists every film with advance
// tickets on sale. The two biggest theaters carry nearly every release, so
// their pages for the next 4 Fridays find what can already be booked; the
// earliest of those dates is when it's first on (the web lookup's exact
// opening date is used when it has one).
const BIG_THEATERS = ['amc-lincoln-square-13', 'amc-empire-25'];
async function readTheaterFilms(tries) {
  const now = new Date();
  const today = ymd(now.getHours() >= 17 ? new Date(now.getTime() + 86400000) : now);
  const fridays = [];
  for (let k = 2; fridays.length < 4 && k < 40; k++) { const d = new Date(now.getTime() + k * 86400000); if (d.getDay() === 5) fridays.push(ymd(d)); }
  const jobs = THEATERS.map((th) => [th, today]).concat(
    fridays.flatMap((d) => THEATERS.filter((th) => BIG_THEATERS.includes(th.slug)).map((th) => [th, d])));
  const t = { kind: 'theaters', url: `${THEATERS.length} theaters on ${today}; ${BIG_THEATERS.length} on ${fridays.join(', ')}`, read: 0, failed: [] };
  tries.push(t);
  const nowFilms = new Map(), later = new Map();
  await Promise.all(jobs.map(([th, day]) => withPage(async (wv) => {
    const got = await getShowtimes(wv, th, day);
    cache.showtimes[`${th.slug}|${day}`] = { ...got, at: Date.now() };
    t.read++;
    (got.showtimes || []).forEach((x) => {
      if (!x.movie || !x.slug) return;
      const into = day === today ? nowFilms : later;
      const f = into.get(x.slug) || { title: x.movie, slug: x.slug, runtime: (got.runtimes || {})[x.slug] || '', first: day };
      if (day < f.first) f.first = day;
      into.set(x.slug, f);
    });
  }, true).catch((e) => t.failed.push(`${th.slug} ${day}: ${String(e.message || e).slice(0, 60)}`))));
  const now_ = [...nowFilms.values()].map(({ first, ...f }) => f);
  const soon = [...later.values()].filter((f) => !nowFilms.has(f.slug)).map(({ first, ...f }) => ({ ...f, release: first, onSale: true }));
  Object.assign(t, { now: now_.length, soon: soon.length });
  return { now: now_, soon };
}
// Same film on both lists: AMC's address for it, or the same words in the title.
const sameFilm = (a, b) => (a.slug && b.slug && a.slug.replace(/-\d+$/, '') === b.slug.replace(/-\d+$/, '')) || watchNorm(a.title) === watchNorm(b.title);
// Titles from theater listings already read this session: a fallback for "now".
function titlesFromListings() {
  const seen = new Set();
  Object.values(cache.showtimes || {}).forEach((g) => (g.showtimes || []).forEach((x) => x.movie && seen.add(x.movie)));
  return [...seen].sort().map((title) => ({ title }));
}
async function refreshCatalog(force = false, skipShared = false) {
  const c = loadCatalog();
  const age = c ? Date.now() - c.at : Infinity;
  const tried = c && c.lastTry ? Date.now() - c.lastTry : Infinity;
  if (!force && c && ((age < CATALOG_FRESH_H * 3600000 && ((c.now || []).length || (c.soon || []).length)) || tried < CATALOG_RETRY_H * 3600000)) return c;
  if (catalogBusy) return catalogBusy;
  catalogBusy = (async () => {
    // Today's shared copy, when there is one: no AMC pages to load.
    const sh = await fetchShared();
    const sc = sh && sh.catalog;
    if (!skipShared && sc && (sc.now || []).length && Date.now() - sc.at < CATALOG_FRESH_H * 3600000) {
      const now = sc.now;
      const soon = (sc.soon || []).map((x) => ({ ...x, release: x.release || parseRelease(x.releaseText) }))
        .filter((x) => !now.some((y) => sameMovie(y.title, x.title)))
        .sort((a, b) => (a.release || '9999').localeCompare(b.release || '9999'));
      const fromShared = { at: sc.at, lastTry: Date.now(), now, soon, tries: [], nowFrom: 'shared', soonFrom: soon.length ? 'shared' : '' };
      saveCatalog(fromShared);
      return fromShared;
    }
    const tries = [];
    let got = { now: [], soon: [] }, err = '';
    try { got = await withPage((wv) => readCatalogPages(wv, tries), true); } catch (e) { err = String(e.message || e); }
    if (!/bot check/.test(err)) {
      try {
        const th = await readTheaterFilms(tries);
        const nowAll = (got.now || []).concat(th.now.filter((m) => !(got.now || []).some((x) => sameFilm(x, m))));
        // On sale for a later date and not playing now: coming soon (dates refined when shown, see soonList).
        const soonAll = (got.soon || []).concat(th.soon
          .filter((m) => !nowAll.some((x) => sameFilm(x, m)) && !(got.soon || []).some((x) => sameFilm(x, m)))
          );
        got = { ...got, now: nowAll, soon: soonAll };
      } catch (e) { /* the national list is still worth keeping */ }
    }
    const film = (x) => !/^private theat(re|er) rental|^(gift card|merch)/i.test(x.title);
    got = { now: (got.now || []).filter(film), soon: (got.soon || []).filter(film) };
    const nowList = got.now.length ? got.now : titlesFromListings();
    const soonList = got.soon.map((x) => ({ ...x, release: x.release || parseRelease(x.releaseText) }))
      .filter((x) => !nowList.some((y) => sameMovie(y.title, x.title)))
      .sort((a, b) => (a.release || '9999').localeCompare(b.release || '9999'));
    report.catalogTries = tries;
    if (!nowList.length && !soonList.length) {
      // Keep the last good lists; just note the failed try so it isn't retried every launch.
      saveCatalog({ ...(c || { at: 0, now: [], soon: [] }), lastTry: Date.now(), tries });
      throw new Error(err || 'AMC’s movie pages came back empty');
    }
    const fresh = { at: Date.now(), lastTry: Date.now(), now: nowList, soon: soonList, tries,
      nowFrom: got.now.length ? 'amc' : 'listings', soonFrom: soonList.length ? 'amc' : '' };
    saveCatalog(fresh);
    // The owner's phone shares what it read, so other phones skip AMC today.
    if (ownerCode() && got.now.length) {
      try { report.sharedUpload = await postShared('/shared/catalog', { now: fresh.now, soon: fresh.soon }); } catch (e) { report.sharedUpload = `failed: ${String(e.message || e).slice(0, 120)}`; }
    }
    return fresh;
  })();
  try { return await catalogBusy; } finally { catalogBusy = null; }
}

// ---------- genres & Rotten Tomatoes scores ----------
// Once a day, one Claude call with web search looks up the genre and Rotten
// Tomatoes score of every film on AMC's lists, plus films opening in US
// theaters over the next 8 weeks: a backup Coming Soon list when AMC's page
// can't be read. Since 1.57 the server does this once for every phone; a phone
// only does it itself if the server's copy is days old.
const INFO_FRESH_H = 24, INFO_RETRY_H = 6, INFO_SEARCHES = 5;
const SHARED_INFO_OK_H = 26;     // the server's copy counts as today's
const SHARED_INFO_STALE_H = 72;  // older than this, this phone looks them up itself
const infoPath = () => { const fm = FileManager.local(); return fm.joinPath(fm.documentsDirectory(), 'seat-scout-movie-info.json'); };
let infoMem = null, infoBusy = null;
function loadInfo() {
  if (infoMem) return infoMem;
  try { const fm = FileManager.local(); if (fm.fileExists(infoPath())) infoMem = JSON.parse(fm.readString(infoPath())); } catch (e) { /* none yet */ }
  return infoMem || (infoMem = { at: 0, movies: {}, soon: [] });
}
function saveInfo(x) { infoMem = x; try { FileManager.local().writeString(infoPath(), JSON.stringify(x)); } catch (e) { /* memory only */ } }
function infoFor(title) {
  const m = loadInfo().movies || {};
  const k = Object.keys(m).find((t) => sameMovie(t, title));
  return k ? m[k] : null;
}
async function askClaudeSearch(key, system, user) {
  const viaInvite = isInviteCode(key);
  const messages = [{ role: 'user', content: user }];
  let container = null, res = null;
  const rec = { call: 'movie info', search: curSearch ? curSearch.n : undefined, effort: 'low', fast: false, searches: 0 };
  perf.claude.push(rec); keepLast(perf.claude);
  const began = Date.now();
  // A long search can pause; the request is sent again with what came back, up to 3 times.
  for (let turn = 0; turn < 4; turn++) {
    const req = new Request(viaInvite ? PROXY_URL : 'https://api.anthropic.com/v1/messages');
    req.method = 'POST';
    req.timeoutInterval = 300;
    req.headers = { ...(viaInvite ? { 'x-seat-scout-code': key } : { 'x-api-key': key }),
      'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01', 'content-type': 'application/json' };
    req.body = JSON.stringify({ model: MODEL, max_tokens: 8000, system, messages,
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: INFO_SEARCHES }],
      output_config: { effort: 'low' }, fallbacks: 'default', ...(container ? { container } : {}) });
    res = await withTimeout(req.loadJSON(), 240000, 'Claude (movie info)');
    if (res.type === 'error') { rec.error = String(res.error && res.error.message || 'error').slice(0, 120); throw new Error(`Claude: ${rec.error}`); }
    if (res.usage) { rec.tokensIn = (rec.tokensIn || 0) + res.usage.input_tokens; rec.tokensOut = (rec.tokensOut || 0) + res.usage.output_tokens; rec.searches += (res.usage.server_tool_use && res.usage.server_tool_use.web_search_requests) || 0; }
    if (res.container && res.container.id) container = res.container.id;
    if (res.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: res.content });
  }
  rec.wallSecs = secs(Date.now() - began);
  if (res.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  return (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}
async function refreshInfo(force = false) {
  const info = loadInfo();
  if (!runCtx) return info;
  const age = Date.now() - (info.at || 0), tried = Date.now() - (info.lastTry || 0);
  const c = loadCatalog() || { now: [], soon: [] };
  const titles = [...new Set([...(c.now || []), ...(c.soon || [])].map((x) => x.title).concat(loadWatch().map((w) => w.title)))].slice(0, 70);
  // Only AMC's films count as missing: the server's daily lookup covers those.
  const missing = [...new Set([...(c.now || []), ...(c.soon || [])].map((x) => x.title))].filter((t) => !infoFor(t));
  // The server looks these up once a day for everyone, and fills gaps
  // (synopses, genres) in between: "rev" is when its copy last changed. Use
  // its copy when it's newer. (Checked before the retry wait: reading it is free.)
  const useShared = (si) => {
    const fresh = { at: si.at, rev: si.rev || si.at, lastTry: Date.now(), movies: { ...(loadInfo().movies || {}), ...(si.movies || {}) }, soon: si.soon || [], from: 'shared' };
    saveInfo(fresh);
    return fresh;
  };
  const newer = (si) => si && si.at && (si.rev || si.at) > (info.rev || info.at || 0) && Date.now() - si.at < SHARED_INFO_OK_H * 3600000;
  if (!force && age < INFO_FRESH_H * 3600000 && !missing.length) {
    const s0 = await fetchShared().catch(() => null);
    return newer(s0 && s0.info) ? useShared(s0.info) : info;
  }
  const sh = await fetchShared();
  const si = sh && sh.info;
  if (newer(si)) return useShared(si);
  // The owner's phone asks the server about missing films (it decides whether to look again).
  if (!force && tried < INFO_RETRY_H * 3600000 && !(ownerCode() && missing.length)) return info;
  if (infoBusy) return infoBusy;
  infoBusy = (async () => {
    saveInfo({ ...info, lastTry: Date.now() });
    if (ownerCode()) {
      try { const r = await postShared('/shared/info'); if (r && r.info && r.info.at) { sharedMem = null; return useShared(r.info); } } catch (e) { report.sharedInfo = `failed: ${String(e.message || e).slice(0, 120)}`; }
    }
    // The server has nothing recent: look them up on this phone, as before 1.57.
    // Only with your own key: the server doesn't pass web searches on for invite codes.
    if (si && si.at && Date.now() - si.at < SHARED_INFO_STALE_H * 3600000) return useShared(si);
    if (isInviteCode(runCtx.key)) return si && si.at ? useShared(si) : loadInfo();
    const text = await askClaudeSearch(runCtx.key,
      'You look up movie facts for Seat Scout, an app that finds AMC seats in New York. Be accurate: leave a field empty rather than guess.',
      `Today is ${stamp(new Date())}.\n\nFilms (from AMC's lists and the user's to-watch list):\n${titles.map((t) => `- ${t}`).join('\n') || '(none yet)'}\n\nFor each film: its main genres (one or two, e.g. "Sci-fi, action"), its original language (e.g. "English", "Hindi"), and its Rotten Tomatoes Tomatometer score as a whole number (null if it has no score yet or you can't find it: never estimate).\n\nAlso list up to 15 films opening in US theaters over the next 8 weeks (wide releases first): exact title, opening date, genres, original language, and Tomatometer if it already has one.\n\nUse few searches (you have ${INFO_SEARCHES}): a current box-office or Rotten Tomatoes roundup, and an upcoming release calendar.\n\nReply with only this JSON, no other text:\n{"movies":[{"title":"","genre":"","lang":"","rt":null}],"comingSoon":[{"title":"","opens":"YYYY-MM-DD","genre":"","lang":"","rt":null}]}`);
    const j = JSON.parse((/\{[\s\S]*\}/.exec(text.replace(/```json|```/g, '')) || ['{}'])[0]);
    const movies = { ...(info.movies || {}) };
    (j.movies || []).forEach((m) => { if (m && m.title) movies[m.title] = { genre: String(m.genre || '').slice(0, 40), lang: String(m.lang || '').slice(0, 30), rt: Number.isFinite(m.rt) ? m.rt : null, at: Date.now() }; });
    (j.comingSoon || []).forEach((m) => { if (m && m.title && !movies[m.title]) movies[m.title] = { genre: String(m.genre || '').slice(0, 40), lang: String(m.lang || '').slice(0, 30), rt: Number.isFinite(m.rt) ? m.rt : null, at: Date.now() }; });
    const soon = (j.comingSoon || []).filter((m) => m && m.title && /^\d{4}-\d\d-\d\d$/.test(m.opens || ''))
      .map((m) => ({ title: m.title, release: m.opens })).sort((a, b) => a.release.localeCompare(b.release));
    const fresh = { at: Date.now(), lastTry: Date.now(), movies, soon };
    saveInfo(fresh);
    return fresh;
  })();
  try { return await infoBusy; } catch (e) { report.infoError = String(e); return loadInfo(); } finally { infoBusy = null; }
}
// "Sci-fi · 🍅 92%"
function infoLine(title) {
  const i = infoFor(title);
  if (!i) return '';
  return [i.genre, Number.isFinite(i.rt) ? `🍅 ${i.rt}%` : ''].filter(Boolean).join(' · ');
}
// Coming soon: AMC's list when it could be read, plus the web list for anything it lacks.
function soonList() {
  const c = loadCatalog() || { now: [], soon: [] };
  const today = ymd(new Date());
  const allWeb = loadInfo().soon || [];
  // A date from a theater page is the first sampled Friday it was on sale, so
  // it opens on or before then: the web lookup's exact date is used when it
  // falls in the 7 days up to that Friday (a later or much earlier one is wrong).
  const amc = (c.soon || []).map((x) => {
    if (!x.onSale || !x.release) return x;
    const w = allWeb.find((y) => sameFilm(y, x));
    const gap = w ? (Date.parse(x.release) - Date.parse(w.release)) / 86400000 : -1;
    return w && w.release >= today && gap >= 0 && gap <= 7 ? { ...x, release: w.release } : x;
  });
  const web = allWeb.filter((x) => x.release >= today
    && !amc.some((y) => sameMovie(y.title, x.title)) && !(c.now || []).some((y) => sameMovie(y.title, x.title)));
  return [...amc.map((x) => ({ ...x, from: 'amc' })), ...web.map((x) => ({ ...x, from: 'web' }))]
    .sort((a, b) => (a.release || '9999').localeCompare(b.release || '9999'));
}
// Coming films: who and what is behind it (only what's notable), and a one-line premise.
function soonDetails(title) {
  const i = infoFor(title) || {};
  // Claude's one-line pitch, written with judgment about what's worth knowing.
  // An empty pitch written to the current brief means the title says it all.
  if (i.pitch || i.pitchV) return { who: '', premise: i.pitch || '' };
  const who = [i.studio, i.director ? `Dir. ${i.director}` : '', (i.stars || []).join(', '), i.basis, i.buzz].filter(Boolean).join(' · ');
  return { who, premise: i.premise || '' };
}
// "PENDULUM Special Q&A with…" or "Avengers: Doomsday RealD 3D Fan Event" is
// a special showing of a film already listed: shown once, as the film.
const EVENT_WORDS = /\b(q ?& ?a|q and a|fan event|special|screening|premiere|early access|sneak|preview|marathon|double feature|3d|imax|dolby|70 ?mm|with (writer|director|cast)|live)\b/i;
// Mystery screenings (the film isn't announced): nothing to decide on, so not listed.
// A real film can have "Unseen" in its name, so only AMC's series names count.
const MYSTERY = /\b(scream unseen|amc unseen|mystery (movie|screening|film)|secret (screening|movie)|surprise screening)\b/i;
function withoutEventCopies(list) {
  const names = list.map((x) => watchNorm(x.title));
  return list.filter((x, i) => !MYSTERY.test(x.title) && !names.some((n, j) => j !== i && n && names[i] !== n && names[i].startsWith(`${n} `) && EVENT_WORDS.test(x.title.slice(n.length))));
}
function catalogView() {
  const c = loadCatalog();
  const list = loadWatch();
  const on = (t) => watchFind(list, t) >= 0;
  // Each fact once: coming films sit under their opening date (a heading, not
  // repeated on every row); the ✓ already says it's on your list.
  const dateHead = (x) => {
    if (!x.release) return x.releaseText ? `Opens ${x.releaseText}` : 'Date to come';
    const d = new Date(`${x.release}T12:00:00`);
    return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getMonth() + 1}/${d.getDate()}`;
  };
  const row = (x, playing) => ({ t: x.title, on: on(x.title), playing, ...(playing ? {} : { ...soonDetails(x.title), grp: dateHead(x) }),
    sub: playing ? [String(x.runtime || '').toLowerCase(), infoLine(x.title)].filter(Boolean).join(' · ') : '' });
  const nowRows = c ? withoutEventCopies(c.now || []).map((x) => row(x, true)) : [];
  const soonRows = withoutEventCopies(soonList()).map((x) => row(x, false));
  const ago = c && c.at ? (Date.now() - c.at < 3600000 ? 'just now' : `${Math.round((Date.now() - c.at) / 3600000)}h ago`) : '';
  const notes = [ago ? `From AMC${c.nowFrom === 'shared' ? ' (shared copy)' : ''}, ${ago}` : '', c && c.nowFrom === 'listings' ? 'now playing from theater listings' : '',
    c && !(c.soon || []).length && soonRows.length ? 'coming soon from the web (AMC’s page couldn’t be read)' : ''].filter(Boolean);
  return { open: catalogOpen, now: nowRows, soon: soonRows, count: nowRows.length + soonRows.length,
    status: catalogStatus || (catalogOpen ? notes.join(' · ') : '') };
}
async function toggleCatalog() {
  catalogOpen = !catalogOpen;
  const c = loadCatalog();
  const have = c && ((c.now || []).length || (c.soon || []).length);
  if (catalogOpen && !have) catalogStatus = 'Loading the movie lists…';
  state.catalog = catalogView();
  await draw();
  // Cached lists show at once; only a first-ever open waits for AMC.
  if (catalogOpen && !have) await updateCatalog(true);
}
async function updateCatalog(force, fromAmc = false) {
  try { await refreshCatalog(force, fromAmc); catalogStatus = ''; } catch (e) {
    catalogStatus = `Couldn’t read AMC’s movie lists (${String(e.message || e).slice(0, 80)}).`;
    report.catalogError = String(e);
  }
  if (state.catalog) { state.catalog = catalogView(); state.watch = watchView(); await draw(); }
  // Then genres and scores (once a day), and show them when they arrive.
  await refreshInfo(false);
  if (state.catalog) { state.catalog = catalogView(); state.watch = watchView(); await draw(); }
}
async function catalogAdd(title) {
  const list = loadWatch();
  saveWatch(watchFind(list, title) >= 0 ? watchRemove(list, title) : watchAdd(list, title));
  state.watch = watchView(); state.catalog = catalogView();
  await draw();
}

// ---------- the screen you see ----------
const SCREEN_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark">
<style>
:root{--bg:#0a0a0a;--card:#161616;--line:#2a2a2a;--text:#f5f5f5;--muted:#a3a3a3;--red:#e1252f;--redText:#ff5a60;--amber:#f0b35a}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{font:17px/1.45 -apple-system,system-ui,sans-serif;margin:0;background:var(--bg);color:var(--text)}
.hrow{display:flex;align-items:center;gap:12px}
#home{display:none;margin-left:auto;padding:6px 12px;border-radius:99px;background:#222;color:var(--text);text-decoration:none;font-weight:700;font-size:14px;white-space:nowrap}
header{position:sticky;top:0;z-index:2;background:var(--bg);padding:calc(14px + env(safe-area-inset-top)) 18px 12px;border-bottom:1px solid var(--line)}
.brand{font-weight:900;font-size:15px;letter-spacing:.14em;text-transform:uppercase;display:flex;align-items:center;gap:8px}
.brand i{width:10px;height:10px;background:var(--red);border-radius:2px;transform:rotate(45deg)}
#sub{color:var(--muted);margin-top:3px;font-size:14px;line-height:1.3}
#bar{position:absolute;left:0;right:0;bottom:-1px;height:2px;overflow:hidden;display:none}
#bar:after{content:'';position:absolute;top:0;bottom:0;width:35%;background:var(--red);animation:slide 1.4s ease-in-out infinite}
@keyframes slide{from{left:-35%}to{left:100%}}
.working #bar{display:block}
main{padding:18px 16px calc(96px + env(safe-area-inset-bottom))}
.past{border-left:3px solid var(--red);padding:1px 0 1px 11px;margin:0 0 14px;font-size:15px}
.past .u{font-weight:650}.past .a{color:var(--muted);margin-top:2px}
.head{scroll-margin-top:84px;font-weight:850;font-size:26px;line-height:1.12;letter-spacing:-.01em;margin:6px 0 8px}
.note{color:var(--muted);font-size:15px;margin:0 0 16px}
.label{font-size:12px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin:22px 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin:0 0 12px}
.card.top{border-color:rgba(225,37,47,.55)}
.tag{display:inline-block;font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--redText);margin-bottom:6px}
.r1{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}
.when{font-weight:800;font-size:20px;line-height:1.2}
.where{color:var(--muted);font-size:15px;margin-top:2px}
.seatmap{flex:none;display:grid;grid-template-columns:repeat(9,7px);gap:3px;padding:14px 8px 8px;border-radius:10px;background:#0e0e0e;border:1px solid var(--line);position:relative}
.seatmap:before{content:'';position:absolute;left:10px;right:10px;top:5px;height:3px;border-radius:3px;background:#e8e8e8;box-shadow:0 2px 8px rgba(255,255,255,.25)}
.seatmap b{height:6px;border-radius:2px;background:#3a3a3a}.seatmap b.front{opacity:.4}
.seatmap b.me{background:#e8e8e8;box-shadow:0 0 6px rgba(255,255,255,.6)}
.seatmap b.mGreat{background:#2fbf63;box-shadow:0 0 6px #2fbf63}.seatmap b.mGood{background:#f0b35a;box-shadow:0 0 6px #f0b35a}.seatmap b.mPoor{background:#e5484d;box-shadow:0 0 6px #e5484d}
.sl{display:flex;align-items:center;gap:10px;margin-top:14px;font-weight:700;font-size:17px}
.grade{display:inline-flex;align-items:center;gap:7px;font-size:14px;font-weight:800;letter-spacing:.02em}
.pips{display:inline-flex;gap:3px}.pips i{width:14px;height:6px;border-radius:2px;background:#3a3a3a}
.gGreat .pips i{background:#2fbf63}
.gGood .pips i:nth-child(-n+2){background:#f0b35a}
.gPoor .pips i:first-child{background:#e5484d}
.meta{color:var(--muted);font-size:15px;margin-top:6px}
.warn{margin-top:6px;font-size:15px;color:var(--amber)}
.acts{display:grid;grid-template-columns:1.2fr 1fr .9fr;gap:8px;margin-top:14px}
a.btn{display:flex;align-items:center;justify-content:center;min-height:46px;padding:0 8px;white-space:nowrap;border-radius:12px;text-decoration:none;font-weight:700;font-size:16px;color:var(--text);border:1px solid #3a3a3a;background:transparent}
a.btn.primary{background:var(--red);border-color:var(--red);color:#fff}
a.btn.done{color:var(--muted)}
a.btn.sel{border-color:var(--red);color:var(--redText)}
.card.picked{border-color:var(--red)}
.sharebar{position:fixed;left:0;right:0;bottom:calc(66px + env(safe-area-inset-bottom));display:flex;gap:10px;align-items:center;padding:10px 12px;background:rgba(10,10,10,.96);border-top:1px solid var(--line)}
.sharebar a.btn{flex:1}.sharebar a.x{color:var(--muted);font-size:15px;padding:0 6px}
.sharing main{padding-bottom:calc(160px + env(safe-area-inset-bottom))}
.box{border:1px solid var(--line);border-radius:14px;padding:10px 14px;margin:0 0 12px}
.box ul{margin:0;padding-left:18px;color:var(--muted);font-size:15px}.box li{margin:3px 0}
.rk a,.rk div.x{display:flex;align-items:center;gap:12px;padding:11px 2px;border-bottom:1px solid var(--line);color:inherit;text-decoration:none}
.rk .s.who{color:#d4d4d4}.rk .s.pr{font-style:italic}
.rk .grp{font-weight:800;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--redText);padding:14px 0 2px}
.rk .w{flex:1;min-width:0}.rk .t{font-weight:700;font-size:15px}.rk .s{color:var(--muted);font-size:14px;margin-top:1px}
.rk .go{color:var(--muted);font-size:20px;line-height:1}
.rk .pips{flex:none;width:48px}
.alts{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 6px}
.alts a{padding:10px 15px;border-radius:99px;border:1px solid var(--red);color:var(--text);text-decoration:none;font-weight:650;font-size:15px}
.wl a.rm{color:var(--muted);font-size:15px;padding:6px 4px 6px 12px;border:0;flex:none}
.wl .hint{color:var(--muted);font-size:14px;padding:4px 2px}
a.dbg.blk{display:table;margin-top:10px}
a.dbg{display:inline-block;margin:0 0 6px;color:var(--muted);font-size:14px;text-decoration:underline;text-underline-offset:3px}
a.cathead{display:block;margin:22px 0 4px;padding:12px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);color:var(--text);text-decoration:none;font-weight:750;font-size:16px}
.wl a.rm.on{color:var(--redText)}
.rk.wl a.addm+a.addm{margin-left:18px}
.rk.wl a.addm{display:inline-block;border:0;padding:12px 2px 4px;margin:0;color:var(--redText);text-decoration:none;font-weight:700;font-size:15px}
.wbtn{display:inline-block;margin:0 0 14px;padding:8px 14px;border-radius:99px;border:1px solid #3a3a3a;color:var(--text);text-decoration:none;font-weight:650;font-size:15px}
.wbtn.on{border-color:var(--red);color:var(--redText)}
.chk{margin:0;padding-left:18px;color:var(--muted);font-size:14px}.chk li{margin:3px 0}
.log div{color:var(--muted);font-size:15px;padding:4px 0 4px 18px;position:relative}
.log div:before{content:'';position:absolute;left:3px;top:12px;width:6px;height:6px;border-radius:50%;background:#4a4a4a}
.working .log div:last-child{color:var(--text);font-weight:650}
.working .log div:last-child:before{background:var(--red);animation:pulse 1s ease-in-out infinite alternate}
@keyframes pulse{from{opacity:.35}to{opacity:1}}
.links{display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:22px}
.links a{color:var(--muted);font-size:14px;text-decoration:underline;text-underline-offset:3px}
form{position:fixed;left:0;right:0;bottom:0;display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:rgba(10,10,10,.94);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border-top:1px solid var(--line)}
form input{flex:1;font:17px -apple-system,system-ui,sans-serif;padding:12px 14px;border-radius:12px;border:1px solid #3a3a3a;background:#141414;color:var(--text);min-width:0}
form input:focus{outline:none;border-color:var(--red)}
#qh{flex-basis:100%;color:var(--muted);font-size:14px;line-height:1.3;padding:0 2px}
#qh b{color:var(--text)}
form button{font:700 16px -apple-system,system-ui,sans-serif;padding:0 18px;border:0;border-radius:12px;background:var(--red);color:#fff}
</style></head><body><header><div class="hrow"><div class="brand"><i></i>Seat Scout</div><a id="home" href="seatscout://home">＋ New search</a></div><div id="sub"></div><div id="bar"></div></header><main id="m"></main>
<form id="f"><div id="qh" hidden></div><input id="q" autocomplete="off" enterkeyhint="send" placeholder="What do you want to see?"><button>Send</button></form>
<script>
document.getElementById('f').addEventListener('submit',function(e){
  e.preventDefault();
  var q=document.getElementById('q'),v=q.value.trim();
  if(!v)return;
  q.value='';q.blur();document.getElementById('qh').hidden=true;
  location.href='seatscout://ask/'+encodeURIComponent(v);
});
// iPhone keeps a bottom-pinned bar behind the keyboard: lift the box above it.
(function(){
  var vv=window.visualViewport,f=document.getElementById('f');
  if(!vv||!f)return;
  function lift(){
    var gap=Math.max(0,window.innerHeight-vv.height-vv.offsetTop);
    f.style.bottom=gap+'px';
    f.style.paddingBottom=gap>0?'10px':'';
  }
  vv.addEventListener('resize',lift);vv.addEventListener('scroll',lift);
  document.getElementById('q').addEventListener('focus',function(){setTimeout(lift,50);setTimeout(lift,350);});
  document.getElementById('q').addEventListener('blur',function(){setTimeout(lift,50);});
})();
// A to-watch title goes in the box so you can add who, when or where first.
function pickWatch(t){
  var q=document.getElementById('q'),h=document.getElementById('qh');
  h.textContent='';h.appendChild(el('b',null,t));h.appendChild(document.createTextNode(': add who, when or where, then Send. Or just Send.'));h.hidden=false;
  q.value=t+', ';q.focus();try{q.setSelectionRange(q.value.length,q.value.length);}catch(e){}
}
function el(tag, cls, text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;}
function btn(cls, text, href){var a=el('a',cls,text);a.href=href;return a;}
function pips(g){var p=el('span','pips');for(var i=0;i<3;i++)p.appendChild(el('i'));var w=el('span','grade g'+g);w.appendChild(p);return w;}
function label(m,t){m.appendChild(el('div','label',t));}
function render(s){
  document.getElementById('sub').textContent=s.sub||'';
  document.getElementById('home').style.display=s.back?'block':'none';
  var m=document.getElementById('m');m.innerHTML='';
  document.body.className=!s.done&&(s.you||(s.log&&s.log.length))?'working':'done';
  document.getElementById('q').placeholder=s.placeholder||'Reply, e.g. “what about Saturday?”';
  (s.past||[]).forEach(function(p){
    var d=el('div','past');d.appendChild(el('div','u',p.user));if(p.answer)d.appendChild(el('div','a',p.answer));m.appendChild(d);
  });
  if(s.you)m.appendChild(el('div','past',null)).appendChild(el('div','u',s.you));
  if(s.headline)m.appendChild(el('div','head',s.headline));
  if(s.note)m.appendChild(el('div','note',s.note));
  if(s.watchMovie)m.appendChild(btn('wbtn'+(s.watchOn?' on':''),s.watchOn?'✓ On your to-watch list':'+ To watch: '+s.watchMovie,'seatscout://watchtoggle'));
  (s.options||[]).forEach(function(o,i){
    var v=o.view||{}, k=v.grade||'';
    var c=el('div','card'+(i===0&&(s.options.length>1)?' top':'')+((s.shareSel||[]).indexOf(i)>=0?' picked':''));
    if(i===0&&s.options.length>1)c.appendChild(el('div','tag','Top pick'));
    var r1=el('div','r1'), tx=el('div');
    tx.appendChild(el('div','when',o.day+' · '+o.time));
    tx.appendChild(el('div','where',o.theater+(o.format?' · '+o.format:'')));
    r1.appendChild(tx);
    if(v.pos){
      // The room in miniature: screen on top, the front rows faded, your seat lit.
      var g=el('div','seatmap'), rr=Math.max(0,Math.min(5,Math.round(v.pos[0]*5))), n=Math.min(3,v.n||1);
      var c0=Math.max(0,Math.min(9-n,Math.round((Math.max(-1,Math.min(1,v.pos[1]))+1)*4)-Math.floor((n-1)/2)));
      for(var y=0;y<6;y++)for(var x=0;x<9;x++){var b=el('b',y<2?'front':'');if(y===rr&&x>=c0&&x<c0+n)b.className='me m'+k;g.appendChild(b);}
      r1.appendChild(g);
    }
    c.appendChild(r1);
    var sl=el('div','sl');
    if(k){var gr=pips(k);gr.appendChild(document.createTextNode(k));sl.appendChild(gr);}
    sl.appendChild(el('span',null,o.seats));
    c.appendChild(sl);
    c.appendChild(el('div','meta','Out '+o.out+(o.fit?' · '+o.fit:'')));
    if(o.headsUp)c.appendChild(el('div','warn','⚠︎ '+o.headsUp));
    var a=el('div','acts');
    a.appendChild(btn('btn primary','Reserve','seatscout://reserve/'+i));
    a.appendChild(btn('btn'+(o.added?' done':''),o.added?'✓ Added':'+ Calendar','seatscout://add/'+i));
    var on=(s.shareSel||[]).indexOf(i)>=0;
    a.appendChild(btn('btn'+(on?' sel':''),on?'✓ Share':'Share','seatscout://share/'+i));
    c.appendChild(a);m.appendChild(c);
  });
  if(s.alternatives&&s.alternatives.length){
    label(m,s.altLabel||(s.options&&s.options.length?'Or try':'Try instead'));
    var al=el('div','alts');
    s.alternatives.forEach(function(x){al.appendChild(btn('',x.label,'seatscout://ask/'+encodeURIComponent(x.ask)));});
    m.appendChild(al);
  }
  if(s.examples&&s.examples.length){
    label(m,'For example');
    var ex=el('div','alts');
    s.examples.forEach(function(x){ex.appendChild(btn('',x,'seatscout://ask/'+encodeURIComponent(x)));});
    m.appendChild(ex);
  }
  if(s.watch){
    label(m,'To watch');
    var wl=el('div','rk wl');
    if(!s.watch.length)wl.appendChild(el('div','hint','Nothing saved yet. Type “add Dune to my list”, or tap “+ To watch” on any search.'));
    s.watch.forEach(function(w,i){
      var row=el('div','x'),go=btn('',null,'#');
      go.onclick=(function(t){return function(e){e.preventDefault();pickWatch(t);};})(w.title);
      go.style.cssText='flex:1;min-width:0;border:0;padding:0';
      var t=el('div','w');t.appendChild(el('div','t',w.title));if(w.sub)t.appendChild(el('div','s',w.sub));if(w.pr)t.appendChild(el('div','s pr',w.pr));go.appendChild(t);
      row.appendChild(go);row.appendChild(btn('rm','✕','seatscout://unwatch/'+i));wl.appendChild(row);
    });
    wl.appendChild(btn('addm','+ Add movies','seatscout://watchadd'));
    if(s.watch.length)wl.appendChild(btn('addm','Share list','seatscout://watchshare'));
    m.appendChild(wl);
  }
  if(s.catalog){
    var cg=s.catalog;
    m.appendChild(btn('cathead',(cg.open?'▾ ':'▸ ')+'In theaters & coming soon'+(cg.count?' · '+cg.count:''),'seatscout://catalog'));
    if(cg.open){
      if(cg.status)m.appendChild(el('div','note',cg.status));
      m.appendChild(btn('dbg blk','↻ Read AMC again','seatscout://catalogrefresh'));
      [['Now playing',cg.now],['Coming soon',cg.soon]].forEach(function(sec){
        if(!sec[1]||!sec[1].length)return;
        label(m,sec[0]);
        var cl=el('div','rk wl'),grp=null;
        sec[1].forEach(function(x){
          if(x.grp&&x.grp!==grp){grp=x.grp;cl.appendChild(el('div','grp',grp));}
          var row=el('div','x'),go=btn('',null,x.playing?'seatscout://ask/'+encodeURIComponent(x.t):'seatscout://cadd/'+encodeURIComponent(x.t));
          go.style.cssText='flex:1;min-width:0;border:0;padding:0';
          var t=el('div','w');t.appendChild(el('div','t',x.t));if(x.sub)t.appendChild(el('div','s',x.sub));if(x.who)t.appendChild(el('div','s who',x.who));if(x.premise)t.appendChild(el('div','s pr',x.premise));go.appendChild(t);
          row.appendChild(go);row.appendChild(btn('rm'+(x.on?' on':''),x.on?'✓':'+','seatscout://cadd/'+encodeURIComponent(x.t)));cl.appendChild(row);
        });
        m.appendChild(cl);
      });
      // For troubleshooting, so it sits below the lists.
      m.appendChild(btn('dbg blk',s.debugCopied?'✓ Copied: paste it to Claude':'Copy details for Claude','seatscout://debug'));
    }
  }
  if(s.readBack&&s.readBack.length){
    label(m,'How I read it · reply to change');
    var bx=el('div','box'),rb=el('ul');s.readBack.forEach(function(x){rb.appendChild(el('li',null,x));});bx.appendChild(rb);m.appendChild(bx);
  }
  if(s.ranked&&s.ranked.length){
    label(m,'Every seat map read · best for you first');
    var rl=el('div','rk');
    s.ranked.forEach(function(x){
      var row=x.i!=null?btn('',null,'seatscout://reserve/'+x.i):el('div','x');
      row.appendChild(x.g?pips(x.g):el('span','pips'));
      var w=el('div','w');w.appendChild(el('div','t',x.when||x.t));if(x.sub)w.appendChild(el('div','s',(x.g?x.g+' · ':'')+x.sub));row.appendChild(w);
      if(x.i!=null)row.appendChild(el('span','go','›'));
      rl.appendChild(row);
    });
    m.appendChild(rl);
  }
  if(s.checked&&s.checked.length){label(m,'Checked');var ul=el('ul','chk');s.checked.forEach(function(x){ul.appendChild(el('li',null,x));});m.appendChild(ul);}
  if(s.log&&s.log.length){var l=el('div','log');s.log.forEach(function(x){l.appendChild(el('div',null,x));});m.appendChild(l);}
  var ln=el('div','links');
  if(s.reload)ln.appendChild(btn('',s.done?'↻ Run this search again':'Stuck? Reload','seatscout://reload'));
  if(s.startOver&&s.done)ln.appendChild(btn('','Start over with a new movie','seatscout://reset'));
  if(s.debug)ln.appendChild(btn('',s.debugCopied?'✓ Copied: paste it to Claude':'Copy debug report','seatscout://debug'));
  if(ln.childNodes.length)m.appendChild(ln);
  var old=document.getElementById('sb');if(old)old.remove();
  var n=(s.shareSel||[]).length;
  if(n){var sb=el('div','sharebar');sb.id='sb';sb.appendChild(btn('btn primary',n===1?'Send this pick':'Send '+n+' picks','seatscout://sendshare'));sb.appendChild(btn('x','Cancel','seatscout://sharecancel'));document.body.appendChild(sb);}
  document.body.classList.toggle('sharing',!!n);
  // When the answer arrives, jump to it (its headline, just under the header),
  // instead of leaving the reader at the bottom where the progress steps were.
  var arrived=s.done&&!window.__wasDone&&((s.options&&s.options.length)||s.headline);
  window.__wasDone=!!s.done;
  if(arrived){var h=m.querySelector('.head');if(h)h.scrollIntoView({block:'start'});else window.scrollTo(0,0);}
}
${END_SCRIPT}</body></html>`;

const state = { sub: '', log: [], options: [], headline: '', note: '', debug: true, done: false };
const report = { version: VERSION, steps: [] };
// Timing for the performance log, kept with the session so a reopen or reload
// still shows what came before: each launch of Scriptable (and how long it
// took to get going), each search (what started it and how long each phase
// took), every AMC page load and every Claude call, failed ones included.
const perf = { launches: [], searches: [], amc: [], claude: [] };
const PERF_KEEP = 150;
const keepLast = (a) => { if (a.length > PERF_KEEP) a.splice(0, a.length - PERF_KEEP); };
const clock = () => new Date().toTimeString().slice(0, 8);
const secs = (ms) => Math.round(ms / 100) / 10;
let curSearch = null; // the perf record of the search now running
const screen = new WebView();
let picks = []; // showtime data behind each option

async function draw() {
  // Every screen but the home screen (the only one with the to-watch list) gets ‹ Home.
  state.back = state.watch == null;
  saveSession();
  try { await screen.evaluateJavaScript(`render(${JSON.stringify(state)})`); } catch (e) { /* screen closed */ }
}

// The session is saved on this phone as it goes: the conversation, the
// results on screen, and every listing and seat map already read. If iOS
// closes Scriptable while you're in another app, opening Seat Scout again
// brings it all back, and an unfinished search carries on from where it was.
// Listings and seat maps are kept for a few hours, so later searches reuse them.
const SESSION_HOURS = 4;
const sessionPath = () => { const fm = FileManager.local(); return fm.joinPath(fm.documentsDirectory(), 'seat-scout-session.json'); };
// The debug report: every message with what it was planned as (including how
// the request was read) and what came back, then this run's steps.
function debugReport() {
  const turns = convo.map((t) => ({ user: t.user, plan: t.plan, answer: t.answer }));
  const cat = loadCatalog();
  const info = loadInfo();
  return JSON.stringify({ ...report, owner: !!ownerCode(), catalog: cat ? { at: cat.at, lastTry: cat.lastTry, now: (cat.now || []).length, soon: (cat.soon || []).length, nowFrom: cat.nowFrom, tries: cat.tries } : null,
    movieInfo: { at: info.at, lastTry: info.lastTry, from: info.from || 'phone', titles: Object.keys(info.movies || {}).length, webSoon: (info.soon || []).length }, perf: perfSummary(), turns }, null, 2);
}
function saveSession() {
  if (!convo.length) return;
  try {
    FileManager.local().writeString(sessionPath(), JSON.stringify({
      savedAt: Date.now(), convo, cache, state, steps: report.steps.slice(-400), perf,
      picks: picks.map((p) => ({ ...p, start: p.start.toISOString() })),
    }));
  } catch (e) { /* not worth stopping for */ }
}
function loadSession() {
  try {
    const fm = FileManager.local();
    if (!fm.fileExists(sessionPath())) return null;
    const s = JSON.parse(fm.readString(sessionPath()));
    return Date.now() - s.savedAt < SESSION_HOURS * 3600000 && s.convo && s.convo.length ? s : null;
  } catch (e) { return null; }
}
function forgetSession() {
  try { FileManager.local().remove(sessionPath()); } catch (e) { /* already gone */ }
}

// Share an option, e.g. to check with a friend before booking.
// ---- share begin (the image and message sent to friends; previewed in test/share-preview) ----
const GRADE_COLORS = { Great: '#2fbf63', Good: '#f0b35a', Poor: '#e5484d' };
// What a friend receives: a picture of the picks, the same layout as the app's
// cards, plus a plain message. With more than one pick it asks which works.
function shareText(items) {
  const ask = items.length > 1;
  const { pick, o } = items[0];
  const title = `${pick.movie}${o.format ? ` (${o.format})` : ''}`;
  const lines = items.map(({ o: x, pick: p }, k) => {
    const lead = ask ? `${k + 1}. ` : '';
    const g = x.view && x.view.grade, many = (p.seats || []).length > 1;
    const seat = `${x.seats}${g === 'Great' || g === 'Good' ? `, ${g.toLowerCase()} seat${many ? 's' : ''}` : ''}`;
    return `${lead}${x.day} · ${x.time} · ${x.theater}\n${ask ? '    ' : ''}${seat} · out ${x.out}${ask ? '' : `\n${p.url.replace(/\/seats$/, '')}`}`;
  });
  const reply = ask ? '\n\nAny preference?' : '';
  return `${ask ? `Want to see ${title}?` : title}\n\n${lines.join('\n\n')}${reply}`;
}
function shareImage(items) {
  const ask = items.length > 1;
  const W = 600, pad = 24, rowH = 132, gap = 12, headH = 104, footH = ask ? 58 : 18;
  const H = headH + items.length * (rowH + gap) - gap + footH + pad;
  const dc = new DrawContext();
  dc.size = new Size(W, H); dc.opaque = true; dc.respectScreenScale = true;
  const shape = (hex, x, y, w, h, r, ellipse) => {
    dc.setFillColor(new Color(hex));
    const p = new Path();
    if (ellipse) p.addEllipse(new Rect(x, y, w, h)); else p.addRoundedRect(new Rect(x, y, w, h), r, r);
    dc.addPath(p); dc.fillPath();
  };
  const text = (t, x, y, w, h, font, hex, center) => {
    dc.setFont(font); dc.setTextColor(new Color(hex));
    if (center) dc.setTextAlignedCenter(); else dc.setTextAlignedLeft();
    dc.drawTextInRect(String(t), new Rect(x, y, w, h));
  };
  shape('#0a0a0a', 0, 0, W, H, 0);
  const { pick, o } = items[0];
  shape('#e1252f', pad + 1, pad + 4, 9, 9, 2);
  text('SEAT SCOUT', pad + 18, pad, 200, 18, Font.heavySystemFont(12), '#a3a3a3');
  text(pick.movie, pad, pad + 22, W - pad * 2, 34, Font.heavySystemFont(26), '#f5f5f5');
  text(o.format || ' ', pad, pad + 54, W - pad * 2, 24, Font.semiboldSystemFont(16), '#a3a3a3');
  items.forEach(({ o: x }, k) => {
    const y = headH + k * (rowH + gap), cx = pad, cw = W - pad * 2;
    shape('#161616', cx, y, cw, rowH, 16);
    let tx = cx + 18;
    if (ask) {
      shape('#e1252f', cx + 16, y + 18, 30, 30, 0, true);
      text(String(k + 1), cx + 16, y + 22, 30, 24, Font.heavySystemFont(17), '#ffffff', true);
      tx = cx + 60;
    }
    const tw = cw - (tx - cx) - 150;
    text(`${x.day} · ${x.time}`, tx, y + 16, tw + 40, 28, Font.heavySystemFont(21), '#f5f5f5');
    text(x.theater, tx, y + 44, tw, 22, Font.systemFont(16), '#a3a3a3');
    const g = x.view && x.view.grade, color = GRADE_COLORS[g] || '#3a3a3a';
    const bars = g === 'Great' ? 3 : g === 'Good' ? 2 : g ? 1 : 0;
    for (let b = 0; b < 3; b++) shape(b < bars ? color : '#3a3a3a', tx + b * 19, y + 81, 16, 7, 2);
    text(`${g ? `${g} · ` : ''}${x.seats}`, tx + 64, y + 73, tw + 20, 24, Font.boldSystemFont(17), '#f5f5f5');
    text(`Out ${x.out}`, tx, y + 99, tw, 20, Font.systemFont(14), '#a3a3a3');
    // The room in miniature, with the seat lit in its grade's color.
    const mx = cx + cw - 128, my = y + 20, mw = 108, mh = 90;
    shape('#0e0e0e', mx, my, mw, mh, 10);
    shape('#e8e8e8', mx + 12, my + 8, mw - 24, 3, 1.5);
    const v = x.view || {}, rr = v.pos ? Math.max(0, Math.min(5, Math.round(v.pos[0] * 5))) : -1, n = Math.min(3, v.n || 1);
    const c0 = v.pos ? Math.max(0, Math.min(9 - n, Math.round((Math.max(-1, Math.min(1, v.pos[1])) + 1) * 4) - Math.floor((n - 1) / 2))) : -1;
    for (let r = 0; r < 6; r++) for (let c = 0; c < 9; c++) {
      const lit = r === rr && c >= c0 && c < c0 + n;
      shape(lit ? color : r < 2 ? '#262626' : '#3a3a3a', mx + 10 + c * 10, my + 22 + r * 10, 8, 6, 2);
    }
  });
  if (ask) text('Any preference?', pad, H - pad - footH + 18, W - pad * 2, 26, Font.semiboldSystemFont(17), '#f5f5f5', true);
  return dc.getImage();
}
// ---- share end ----
// Share: tap Share on the cards to pick which to send, then Send in the bar.
function toggleShare(i) {
  if (!state.options[i]) return draw();
  const sel = new Set(state.shareSel || []);
  if (sel.has(i)) sel.delete(i); else sel.add(i);
  state.shareSel = [...sel].sort((a, b) => a - b);
  return draw();
}
// The to-watch list as plain text for a message: just titles, under "In theaters
// now" and "Coming soon" (with opening dates). No synopses: they made it too long.
function watchShareText(list = loadWatch(), info = catalogInfo, now = Date.now()) {
  const on = [], soon = [], other = [];
  for (const w of list) {
    const cat = info(w.title) || {};
    // Not the user's own booking: that's their calendar, not the recipient's business.
    const line = watchLine({ ...w, booked: '' }, now, cat);
    const seen = w.playing && now - w.playing.at < 14 * 86400000;
    if (cat.now || (!line && (seen || cat.release))) on.push(`• ${w.title}`);
    else if (line) soon.push({ day: seen ? w.playing.day : cat.release || '9999', t: `• ${w.title}${line.startsWith('Opens ') ? ` (${line.slice(6)})` : ''}` });
    else other.push(`• ${w.title}`);
  }
  soon.sort((a, b) => a.day.localeCompare(b.day));
  return [['In theaters now', on], ['Coming soon', soon.map((x) => x.t)], ['Also on my list', other]]
    .filter(([, rows]) => rows.length).map(([head, rows]) => [head, ...rows].join('\n')).join('\n\n');
}
async function shareWatch() {
  if (!loadWatch().length) return;
  try { await ShareSheet.present([watchShareText()]); } catch (e) { /* cancelled */ }
}
async function sendShare() {
  const items = (state.shareSel || []).map((i) => ({ pick: picks[i], o: state.options[i] })).filter((x) => x.pick && x.o);
  if (!items.length) return;
  const message = shareText(items);
  let image = null;
  try { image = shareImage(items); } catch (e) { report.shareError = String(e); }
  try {
    await ShareSheet.present(image ? [image, message] : [message]);
    state.shareSel = [];
    await draw();
  } catch (e) { /* cancelled: keep the selection */ }
}
const t0 = Date.now();
perf.launches.push({ n: 1, clock: clock(), marks: {} });
const launch = () => perf.launches[perf.launches.length - 1];
// A moment in this launch, in seconds since Scriptable started the script.
function markLaunch(what) { launch().marks[what] = secs(Date.now() - t0); }
const sinceSearch = () => (curSearch ? secs(Date.now() - curSearch._t) : undefined);
function perfSummary() {
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')));
  const amcOk = perf.amc.filter((a) => a.outcome === 'ok');
  const avg = (xs) => (xs.length ? secs(xs.reduce((n, x) => n + x, 0) / xs.length * 1000) : undefined);
  return {
    launches: perf.launches,
    searches: perf.searches.map(strip),
    amcTotals: {
      pages: perf.amc.length, ok: amcOk.length,
      notOk: perf.amc.filter((a) => a.outcome !== 'ok').map((a) => `${a.kind} ${a.what}: ${a.outcome}${a.status ? ` (HTTP ${a.status})` : ''}`),
      httpStatuses: perf.amc.reduce((m, a) => { const k = a.status || 'unknown'; m[k] = (m[k] || 0) + 1; return m; }, {}),
      avgListingSecs: avg(amcOk.filter((a) => a.kind === 'listing').map((a) => a.secs)),
      avgSeatMapSecs: avg(amcOk.filter((a) => a.kind === 'seats').map((a) => a.secs)),
      maxPagesAtOnce: perf.amc.reduce((m, a) => Math.max(m, a.pagesBusy || 0), 0),
    },
    amc: perf.amc.map(strip),
    claude: perf.claude,
  };
}
async function say(line) {
  state.log.push(line);
  report.steps.push({ at: `${Math.round((Date.now() - t0) / 1000)}s`, s: sinceSearch(), status: line });
  await draw();
}

screen.shouldAllowRequest = (req) => {
  const url = String(req.url || '');
  if (!url.startsWith('seatscout://')) return true;
  const [, action, idx] = url.replace('seatscout://', '/').split('/');
  if (action === 'debug') {
    Pasteboard.copy(debugReport());
    state.debugCopied = true; draw();
    Timer.schedule(3000, false, () => { state.debugCopied = false; draw(); });
    return false;
  }
  if (action === 'reload') { search('Reload tapped'); return false; }
  if (action === 'reset') { startOver(); return false; }
  if (action === 'home') { goHome(); return false; }
  if (action === 'sendshare') { sendShare(); return false; }
  if (action === 'sharecancel') { state.shareSel = []; draw(); return false; }
  if (action === 'watchtoggle') { toggleWatchCurrent(); return false; }
  if (action === 'unwatch') { unwatch(Number(idx)); return false; }
  if (action === 'watchadd') { askToAdd(); return false; }
  if (action === 'watchshare') { shareWatch(); return false; }
  if (action === 'catalog') { toggleCatalog(); return false; }
  if (action === 'catalogrefresh') { catalogStatus = 'Reading AMC’s lists and the Manhattan theaters… (about a minute)'; state.catalog = catalogView(); draw(); updateCatalog(true, true); return false; }
  if (action === 'cadd') { let t = ''; try { t = decodeURIComponent(idx || ''); } catch (e) { /* bad link */ } if (t) catalogAdd(t); return false; }
  if (action === 'ask') {
    let text = '';
    try { text = decodeURIComponent(idx || '').trim(); } catch (e) { text = ''; }
    if (text) (setup ? setupAnswer(text) : text === PERSONAL ? startPersonal() : handleMessage(text));
    return false;
  }
  const pick = picks[Number(idx)];
  if (!pick) return false;
  if (action === 'open') Safari.open(pick.url);
  if (action === 'reserve') reserve(Number(idx));
  if (action === 'share') toggleShare(Number(idx));
  if (action === 'add') addToCalendar(Number(idx));
  return false;
};

// Reserve: AMC's own seat page, inside Seat Scout, with the recommended seats
// already selected. You check them and tap AMC's Continue yourself: Seat Scout
// never goes past seat selection. Log in to AMC here once; it stays logged in.
async function reserve(i) {
  const p = picks[i];
  if (!p) return;
  const wv = new WebView();
  const shown = wv.present(true);
  try {
    await withTimeout(wv.loadURL(p.url), 30000, 'Loading AMC');
    const ready = await waitUntil(wv, `(function(){var m=document.querySelector('[aria-label*="Seat Selection" i]');return !!m&&m.querySelectorAll('input').length>10;})()`, 15000);
    if (!ready) throw new Error('the seat map did not appear');
    await sleep(500);
    const got = [], taken = [];
    for (const name of p.seats || []) {
      const r = await withTimeout(wv.evaluateJavaScript(`(function(){
        var want=${JSON.stringify(String(name))};
        var el=[].slice.call(document.querySelectorAll('[aria-label*="Seat Selection" i] input')).filter(function(x){return x.name===want;})[0];
        if(!el||el.disabled)return 'taken';
        if(!el.checked)el.click();
        return 'ok';})()`, false), 5000, 'Selecting seats');
      (r === 'ok' ? got : taken).push(name);
      await sleep(350);
    }
    const msg = !p.seats || !p.seats.length ? 'Pick your seats, then tap Continue.'
      : taken.length ? `${taken.join(', ')} ${taken.length === 1 ? 'was' : 'were'} just taken.${got.length ? ` Selected ${got.join(', ')}.` : ''} Pick nearby seats, then tap Continue.`
      : `Seat Scout selected ${got.join(', ')}. Check them, then tap Continue.`;
    await wv.evaluateJavaScript(`(function(){var b=document.createElement('div');b.textContent=${JSON.stringify(msg + ' (Tap to hide.)')};
      b.style.cssText='position:fixed;left:12px;right:12px;top:12px;z-index:2147483647;background:#00463c;color:#fff;font:600 15px -apple-system,sans-serif;padding:12px 14px;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.3)';
      b.onclick=function(){b.remove();};document.body.appendChild(b);setTimeout(function(){b.remove();},12000);})()`, false);
  } catch (e) {
    try {
      await wv.evaluateJavaScript(`(function(){var b=document.createElement('div');b.textContent=${JSON.stringify(`Couldn't pre-select seats (${e.message || e}). Pick ${(p.seats || []).join(', ') || 'your seats'} by hand.`)};b.style.cssText='position:fixed;left:12px;right:12px;top:12px;z-index:2147483647;background:#8a2d12;color:#fff;font:600 15px -apple-system,sans-serif;padding:12px 14px;border-radius:12px';b.onclick=function(){b.remove();};document.body.appendChild(b);})()`, false);
    } catch (e2) { /* page didn't load; the sheet still lets you see what happened */ }
  }
  await shown;
}

// One option as plain text, for calendar notes, the conversation, and pop-ups.
function optText(o) {
  return [`${o.day} ${o.time}, ${o.theater}${o.format ? ` (${o.format})` : ''}`, `${o.view ? `${o.view.grade} seats` : 'seats'}: ${o.seats}`, `out ${o.out}`, o.fit, o.headsUp].filter(Boolean).join(' · ');
}

async function addToCalendar(i) {
  const p = picks[i];
  if (!p || state.options[i].added) return;
  try {
    // A runtime that was only an estimate is looked up once more before saving.
    let exact = p.runtimeFrom === 'AMC';
    if (!exact) {
      const look = (catalogs) => amcRuntime(p.movie, p.slug, Object.values(cache.showtimes || {}), catalogs);
      const found = look([loadCatalog()]) || look([((await fetchShared()) || {}).catalog]);
      if (found) { Object.assign(p, { runtime: found, runtimeFrom: 'AMC' }); state.options[i].out = endOf(hm(p.start), found); exact = true; }
    }
    const block = calendarBlock(p.start, p.runtime || 120, exact);
    const ev = new CalendarEvent();
    ev.title = p.movie;
    ev.location = p.theater;
    ev.startDate = p.start;
    ev.endDate = block.end;
    ev.notes = `Listed start ${prettyTime(hm(p.start))} (film ~${PREVIEWS_MIN} min later). Blocked: ${block.how}. ${optText(state.options[i])}\n${p.url}`;
    ev.calendar = await Calendar.defaultForEvents();
    ev.save();
    state.options[i].added = true;
    if (!exact) state.note = `Added, but the end time is a guess: AMC’s runtime for ${p.movie} wasn’t available.`;
    const list = loadWatch(), wi = watchFind(list, p.movie);
    if (wi >= 0) { list[wi] = { ...list[wi], booked: `${p.start.getMonth() + 1}/${p.start.getDate()}` }; saveWatch(list); }
  } catch (e) {
    state.note = `Couldn't add to your calendar: ${e}`;
  }
  await draw();
}

// The movie the current search is about: AMC's title once matched, else the plan's.
function currentMovie() { return cache.title || (cache.plan && !cache.plan.askUser && cache.plan.movie) || ''; }
function syncWatchState() {
  state.watchMovie = currentMovie();
  state.watchOn = !!state.watchMovie && watchFind(loadWatch(), state.watchMovie) >= 0;
}
async function toggleWatchCurrent() {
  const movie = currentMovie();
  if (!movie) return;
  const list = loadWatch();
  saveWatch(watchFind(list, movie) >= 0 ? watchRemove(list, movie) : watchAdd(list, movie));
  syncWatchState();
  await draw();
}
async function unwatch(i) {
  const list = loadWatch();
  if (!list[i]) return;
  saveWatch(list.filter((_, k) => k !== i));
  state.watch = watchView();
  await draw();
}
// Every message is read first by a quick Claude call: is it a seat search, or
// about the to-watch list (add, remove, what's on)? It also splits a message
// into distinct, specific films ("Hunger Games and Behemoth" = two), matched
// to AMC's own Now Playing / Coming Soon titles when they're known.
const ROUTE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['intent', 'movies', 'reply'],
  properties: {
    intent: { type: 'string', enum: ['search', 'add', 'remove', 'browse'] },
    movies: { type: 'array', items: { type: 'string' }, description: 'For add/remove: each distinct film, one per entry. Empty for search and browse.' },
    reply: { type: 'string', description: 'For add/remove/browse: a short confirmation, at most 12 words. Empty for search.' },
  },
};
// Mid-conversation, only messages that sound like the list are read first, so
// follow-ups like "what about Saturday?" go straight to the search.
const LISTY = /\b(list|watch\s*list|to[-\s]?watch|save|add|remove|delete|later|remember|want to see|playing|coming( soon| out)?|out now|new movies?|opening)\b/i;
async function routeMessage(text, forceAdd) {
  const c = loadCatalog();
  const lines = (xs, f) => xs.slice(0, 150).map(f).join('\n');
  const catalogText = c ? `AMC Now Playing:\n${lines(c.now || [], (x) => `- ${x.title}`) || '(none)'}\n\nComing Soon:\n${lines(soonList(), (x) => `- ${x.title}${x.release ? ` (opens ${x.release})` : ''}`) || '(none)'}` : '(AMC’s lists not read yet: use your own knowledge of current and upcoming films)';
  const list = loadWatch().map((w) => `- ${w.title}`).join('\n') || '(empty)';
  const discussed = convo.length ? currentMovie() : '';
  return askClaude(runCtx.key,
    `You read messages typed into Seat Scout, an iPhone app that finds the best AMC seats for a movie and keeps a to-watch list. Today is ${stamp(new Date())}.`,
    `Message: "${text}"${forceAdd ? '\n(Typed into the "Add movies" box: the intent is add.)' : ''}\n\nTo-watch list now:\n${list}\n\n${catalogText}${discussed ? `\n\nMovie being discussed: ${discussed}` : ''}

Decide the intent:
- search: they want showtimes or seats for one movie: a single title alone, or with who/when/where/format, or a follow-up about the current search.
- add: they want films saved for later: add, save, remember, "want to see", "watch later", "put on my list"; or they just list two or more films with nothing about when, who or seats. "Add it/that/this" means the movie being discussed.
- remove: take films off the list (seen it, not interested, remove, delete).
- browse: they ask what's playing, out now, new, or coming soon.

For add and remove, movies = each distinct, specific film, one per entry. "Hunger Games and Behemoth" is two films. Name each one precisely: its exact title from AMC's lists above when it's there; for a series or a shortened name, the film in theaters or coming soon, else the most recent one, by its full official title. Never merge two films into one or split one title into two ("Pride and Prejudice" is one). For remove, copy titles exactly from the to-watch list.`,
    ROUTE_SCHEMA, 'low', 'route');
}
async function handleMessage(text, forceAdd = false) {
  if (!runCtx) return;
  // Set-up for the owner's phone:  owner code <code>  (or  owner code off).
  const oc = /^owner code\s+(\S+)$/i.exec(String(text).trim());
  if (oc) {
    if (/^off$/i.test(oc[1])) { try { Keychain.remove(OWNER_NAME); } catch (e) { /* none */ } state.note = 'This phone no longer sends the shared movie lists.'; return draw(); }
    Keychain.set(OWNER_NAME, oc[1]);
    state.note = 'Checking the owner code…';
    await draw();
    try {
      await postShared('/shared/check');
      state.note = 'Owner code works. This phone now sends AMC’s lists to the server for everyone.';
      updateCatalog(true);
    } catch (e) {
      Keychain.remove(OWNER_NAME);
      state.note = `The server didn’t accept that owner code (${String(e.message || e).slice(0, 80)}).`;
    }
    return draw();
  }
  text = String(text).trim().replace(/[,\s]+$/, '');
  if (!text) return;
  if (!forceAdd && convo.length && !LISTY.test(text)) return startTurn(text);
  if (!forceAdd && loadWatch().some((w) => watchNorm(w.title) === watchNorm(text))) return startTurn(text);
  const onWelcome = !convo.length;
  state.sub = 'Reading that…';
  if (onWelcome) Object.assign(state, { you: text, log: ['Reading that…'], note: '' });
  await draw();
  const epoch = navEpoch;
  let r = null;
  try { r = await routeMessage(text, forceAdd); } catch (e) {
    report.routeError = String(e);
    // No Claude (no signal?): the clear cases still work on the phone.
    const cmd = watchCommand(text);
    if (cmd) r = { intent: cmd.action, movies: splitTitles(cmd.title, catalogTitles()), reply: '' };
    else if (forceAdd) r = { intent: 'add', movies: splitTitles(text, catalogTitles()), reply: '' };
  }
  // The Add box always means add, whatever the reading.
  if (forceAdd && (!r || r.intent !== 'add' || !(r.movies || []).length)) r = { intent: 'add', movies: (r && r.movies && r.movies.length) ? r.movies : splitTitles(text, catalogTitles()), reply: '' };
  if (epoch !== navEpoch) return; // ‹ Home was tapped meanwhile
  report.route = r;
  state.sub = '';
  if (!r || r.intent === 'search' || (/^(add|remove)$/.test(r.intent) && !(r.movies || []).length)) {
    if (onWelcome) Object.assign(state, { you: '', log: [] });
    if (forceAdd) { showWelcome(); state.note = 'Couldn’t tell which movies to add. Try titles separated by commas.'; return draw(); }
    return startTurn(text);
  }
  let note = r.reply || '';
  if (r.intent === 'add' || r.intent === 'remove') {
    let list = loadWatch();
    const changed = [], already = [];
    for (const m of r.movies) {
      const there = watchFind(list, m) >= 0;
      if (r.intent === 'add') { if (there) already.push(m); else { list = watchAdd(list, m); changed.push(m); } }
      else if (there) { list = watchRemove(list, m); changed.push(m); } else already.push(m);
    }
    saveWatch(list);
    const and = (xs) => xs.map((x) => `“${x}”`).join(xs.length > 2 ? ', ' : ' and ');
    note = r.intent === 'add'
      ? [changed.length ? `Added ${and(changed)}.` : '', already.length ? `${and(already)} ${already.length > 1 ? 'were' : 'was'} already on your list.` : ''].filter(Boolean).join(' ')
      : [changed.length ? `Removed ${and(changed)}.` : '', already.length ? `${and(already)} wasn’t on your list.` : ''].filter(Boolean).join(' ');
  }
  if (r.intent === 'browse') catalogOpen = true;
  if (onWelcome) {
    showWelcome();
    state.note = note;
    await draw();
    if (r.intent === 'browse') { const c = loadCatalog(); if (!c || Date.now() - c.at > CATALOG_FRESH_H * 3600000) { catalogStatus = 'Loading from AMC… (about 20 seconds)'; state.catalog = catalogView(); await draw(); await updateCatalog(true); } }
  } else {
    // Keep the results on screen; just confirm at the top.
    state.sub = note;
    syncWatchState();
    await draw();
  }
}
async function askToAdd() {
  const a = new Alert();
  a.title = 'Add to your to-watch list';
  a.message = 'One movie or several, any way you like: “Hunger Games and Behemoth”.';
  a.addTextField('Movies');
  a.addAction('Add');
  a.addCancelAction('Cancel');
  if ((await a.presentAlert()) === -1) return;
  const text = a.textFieldValue(0).trim();
  if (text) await handleMessage(text, true);
}

// ---------- Claude ----------
// Invite codes the server turned down. An old install script can put its
// built-in code back into the keychain on every launch, so a rejected code is
// remembered and never used again: the app asks for the new one instead.
const REJECTED_NAME = 'seat_scout_rejected_codes';
const normCode = (k) => String(k || '').trim().toLowerCase();
function rejectedCodes() {
  try { return Keychain.contains(REJECTED_NAME) ? JSON.parse(Keychain.get(REJECTED_NAME)) : []; } catch (e) { return []; }
}
function rejectCode(key) {
  if (!isInviteCode(key)) return;
  const r = rejectedCodes();
  if (!r.includes(normCode(key))) Keychain.set(REJECTED_NAME, JSON.stringify([...r, normCode(key)].slice(-10)));
  if (Keychain.contains(KEY_NAME) && normCode(Keychain.get(KEY_NAME)) === normCode(key)) Keychain.remove(KEY_NAME);
}
async function getKey(why) {
  if (Keychain.contains(KEY_NAME)) {
    const kept = Keychain.get(KEY_NAME);
    if (!rejectedCodes().includes(normCode(kept))) return kept;
    Keychain.remove(KEY_NAME);
    why = why || 'Your invite code has been replaced. Paste the new code you were sent.';
  }
  const a = new Alert();
  a.title = why ? 'New invite code needed' : 'One-time setup';
  a.message = why || 'Paste your invite code, or your own Anthropic API key (platform.claude.com, API keys). It stays in this phone’s keychain.';
  a.addSecureTextField('Invite code or sk-ant-…');
  a.addAction('Save');
  a.addCancelAction('Cancel');
  if ((await a.presentAlert()) === -1) return null;
  const key = a.textFieldValue(0).trim();
  if (!key) return null;
  Keychain.set(KEY_NAME, key);
  return key;
}

async function askClaude(key, system, user, schema, effort, label = '') {
  const fast = FAST && !fastOff;
  try { return await askClaudeOnce(key, system, user, schema, effort, fast, label); } catch (e) {
    // Fast mode busy or unavailable: same request at normal speed.
    if (!fast || /declined|authentication|invalid x-api-key/i.test(String(e))) throw e;
    if (/speed|fast/i.test(String(e))) fastOff = true;
    report.fastFallback = String(e).slice(0, 200);
    return askClaudeOnce(key, system, user, schema, effort, false, label);
  }
}
async function askClaudeOnce(key, system, user, schema, effort, fast, label) {
  const viaInvite = isInviteCode(key);
  const req = new Request(viaInvite ? PROXY_URL : 'https://api.anthropic.com/v1/messages');
  req.method = 'POST';
  req.timeoutInterval = 300;
  req.headers = {
    ...(viaInvite ? { 'x-seat-scout-code': key } : { 'x-api-key': key }),
    'anthropic-version': '2023-06-01',
    'anthropic-beta': 'server-side-fallback-2026-07-01',
    'content-type': 'application/json',
  };
  req.body = JSON.stringify({
    model: MODEL,
    max_tokens: 16000,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort, format: { type: 'json_schema', schema } },
    fallbacks: 'default',
    ...(fast ? { speed: 'fast' } : {}),
  });
  const began = Date.now();
  // Every call is logged, failed ones too: which step asked, which search,
  // when it started in that search, and the wall time including the network.
  const rec = { call: label, search: curSearch ? curSearch.n : undefined, startedAt: sinceSearch(), effort, fast };
  perf.claude.push(rec); keepLast(perf.claude);
  let res;
  try { res = await withTimeout(req.loadJSON(), 150000, 'Claude'); } catch (e) {
    Object.assign(rec, { wallSecs: secs(Date.now() - began), error: String(e.message || e).slice(0, 160) });
    throw e;
  }
  rec.wallSecs = secs(Date.now() - began);
  if (res.usage) {
    (report.claude = report.claude || []).push({ call: label, effort, secs: Math.round((Date.now() - began) / 1000),
      speed: res.usage.speed || (fast ? 'fast?' : 'standard'), tokensIn: res.usage.input_tokens, tokensOut: res.usage.output_tokens });
    Object.assign(rec, { speed: res.usage.speed || (fast ? 'fast?' : 'standard'), tokensIn: res.usage.input_tokens, tokensOut: res.usage.output_tokens });
  }
  if (res.type === 'error') rec.error = `${res.error ? res.error.type : 'error'}: ${res.error ? String(res.error.message || '').slice(0, 120) : ''}`;
  if (res.type === 'error') {
    // A code the server turned down (or that keeps being turned down) is
    // retired on this phone, so the next step asks for the new one.
    if (res.error && (res.error.type === 'authentication_error' || /wrong invite codes/i.test(res.error.message || ''))) {
      if (viaInvite) rejectCode(key); else Keychain.remove(KEY_NAME);
    }
    throw new Error(`Claude: ${res.error ? res.error.message : 'error'}`);
  }
  if (res.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

// ---------- calendar ----------
// Just the calendar lines for the given days and the day before and after each,
// plus all-day events (trips span days). Keeps the choosing step small.
function calendarNear(calendar, dates) {
  const keep = new Set();
  for (const d of dates) for (const k of [-1, 0, 1]) keep.add(ymd(new Date(dateAt(d, '12:00').getTime() + k * 86400000)));
  return String(calendar || '').split('\n').filter((l) => / all day /.test(l) || [...keep].some((d) => l.includes(d))).join('\n');
}
// ---- guess begin ----
// The days a search will probably need, guessed from the message so their
// theater pages can load while Claude is still planning. Only a head start: the
// plan alone decides what is checked, so a wrong guess costs a few page loads
// and never hides a showtime. Likeliest days first.
const GUESS_DAYS = 4;       // days named in the message, or a span like "next week"
const GUESS_DAYS_VAGUE = 2; // nothing said about when
const plusDays = (d, n) => ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
// Minutes of calendar events in that day's usual movie hours.
function busyMinutes(calendar, day) {
  const dow = dateAt(day, '12:00').getDay(), weekend = dow === 0 || dow === 6;
  const [from, to] = weekend ? [12 * 60, 21 * 60] : [17 * 60, 22 * 60];
  return String(calendar || '').split('\n').reduce((n, l) => {
    const m = /^\w+ (\d{4}-\d\d-\d\d) (\d\d:\d\d)-(\d\d:\d\d): (.*)$/.exec(l);
    if (!m || m[1] !== day || /\bcancell?ed\b/i.test(m[4])) return n;
    const a = mins(m[2]); let b = mins(m[3]);
    if (b <= a) b += 24 * 60; // past midnight
    return n + Math.max(0, Math.min(b, to) - Math.max(a, from));
  }, 0);
}
function guessDays(text, now, calendar, { prior = [], opens = '' } = {}) {
  const t = String(text || '').toLowerCase(), today = ymd(now), dow = (now.getDay() + 6) % 7; // Monday = 0
  const span = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => plusDays(now, a + i));
  const named = [], range = [];
  if (/\b(today|tonight)\b/.test(t)) named.push(today);
  if (/\btomorrow\b/.test(t)) named.push(plusDays(now, 1));
  ['mon(?:day)?', 'tue(?:s|sday)?', 'wed(?:nesday)?', 'thu(?:r|rs|rsday)?', 'fri(?:day)?', 'sat(?:urday)?', 'sun(?:day)?'].forEach((w, i) => {
    const m = new RegExp(`\\b(next )?${w}s?\\b`).exec(t);
    if (!m) return;
    const ahead = (i - dow + 7) % 7;
    named.push(plusDays(now, ahead));
    if (m[1]) named.push(plusDays(now, ahead + 7)); // "next Friday" means either, depending on who says it
  });
  const date = (mo, d) => {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return;
    const y = now.getFullYear(), day = `${y}-${pad(mo)}-${pad(d)}`;
    named.push(day < today ? `${y + 1}-${pad(mo)}-${pad(d)}` : day);
  };
  for (const m of t.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) date(+m[1], +m[2]);
  for (const m of t.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})(?:st|nd|rd|th)?\b/g)) date('janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1]) / 3 + 1, +m[2]);
  if (/\bnext week\b/.test(t)) range.push(...span(7 - dow, 13 - dow));
  if (/\bthis week\b/.test(t)) range.push(...span(0, 6 - dow));
  if (/\bweekend\b/.test(t)) { const k = /\bnext weekend\b/.test(t) ? 7 : 0; range.push(...span(Math.max(0, 4 - dow + k), 6 - dow + k)); }
  let days = named, most = GUESS_DAYS;
  if (!named.length) {
    days = range;
    if (!range.length && prior.length) days = prior;
    else if (!range.length) { most = GUESS_DAYS_VAGUE; const from = opens > today ? dateAt(opens, '12:00') : now; days = Array.from({ length: 7 }, (_, i) => plusDays(from, i)); }
    // Late in the evening, today is all but over.
    if (now.getHours() >= 21 && days.length > 1) days = days.filter((d) => d !== today);
    if (days !== prior) days = days.map((d) => ({ d, busy: busyMinutes(calendar, d) })).sort((a, b) => a.busy - b.busy || a.d.localeCompare(b.d)).map((x) => x.d);
  }
  return [...new Set(days)].filter((d) => d >= today).slice(0, most);
}
// A film in the message that hasn't opened: the search will start at its opening.
function opensInText(text, soon) {
  const flat = (x) => ` ${String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const t = flat(text);
  const hit = (soon || []).find((s) => s.release && [s.title, String(s.title).split(':')[0]].some((x) => flat(x).length >= 7 && t.includes(flat(x))));
  return hit ? hit.release : '';
}
// Loads them a few at a time until there are none left or `stopped()`, which is
// checked before each page: once the plan is in, nothing more is guessed.
async function loadAhead(jobs, stopped, load) {
  const left = [...jobs];
  let off = false;
  const worker = async () => {
    while (left.length && !off && !stopped()) {
      try { await load(left.shift()); } catch (e) { off = true; } // a bot check: the search itself reports it
    }
  };
  await Promise.all(Array.from({ length: POOL_SIZE }, worker));
}
// ---- guess end ----
async function readCalendar() {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + LOOKAHEAD_DAYS * 86400000);
  const events = await withTimeout(CalendarEvent.between(start, end), 30000, 'Reading the calendar');
  return events
    .sort((a, b) => a.startDate - b.startDate)
    .map((e) => e.isAllDay
      ? `${wk(e.startDate)} ${ymd(e.startDate)} all day to ${ymd(e.endDate)}: ${e.title}${e.location ? ' @ ' + e.location : ''}`
      : `${stamp(e.startDate)}-${hm(e.endDate)}: ${e.title}${e.location ? ' @ ' + e.location : ''}`)
    .join('\n');
}

// ---------- AMC, read in a hidden browser on this phone ----------
// A few hidden browsers work side by side, so pages load in parallel.
const POOL_SIZE = 3;
const freePages = Array.from({ length: POOL_SIZE }, () => new WebView());
// ---- pages begin ----
const waitingForPage = [], waitingLow = [];
let searchLoading = 0; // the search attempt loading pages right now, 0 when none
// `low`: background work (the daily movie lists). It starts only when no search
// is loading pages, so a search never queues behind it.
async function withPage(fn, low = false) {
  const wait = () => new Promise((r) => (low ? waitingLow : waitingForPage).push(r));
  const wv = (low && searchLoading ? null : freePages.pop()) || (await wait());
  try { return await fn(wv); } finally {
    const next = waitingForPage.shift() || (searchLoading ? null : waitingLow.shift());
    if (next) next(wv);
    else {
      freePages.push(wv);
      // An idle page is emptied, so AMC's own scripts (tracking, logging) don't
      // keep running in the background, or fail noisily when Scriptable closes.
      wv.loadHTML('<html></html>').catch(() => {});
    }
  }
}
function searchPagesDone(mine) {
  if (searchLoading !== mine) return; // a newer attempt is loading
  searchLoading = 0;
  while (waitingLow.length && freePages.length) waitingLow.shift()(freePages.pop());
}
// ---- pages end ----

// Pages are read with quick one-shot checks driven from here, not timers inside
// the page: a hidden page's own timers can stall, which left a read hanging.
async function pageEval(wv, js) {
  return JSON.parse(await withTimeout(wv.evaluateJavaScript(js, false), 15000, 'Reading the AMC page'));
}
async function waitUntil(wv, testJs, ms) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try { if (await withTimeout(wv.evaluateJavaScript(testJs, false), 4000, 'check')) return true; } catch (e) { /* still loading */ }
    await sleep(400);
  }
  return false;
}
// Every AMC page loaded, counted on the message that loaded it. The counts are
// saved with the conversation, so the debug report shows them per message and
// for the whole thread, even after iOS closes Scriptable.
function countAmcPage(url) {
  const turn = convo[convo.length - 1];
  if (!turn) return;
  const c = turn.amcPages || (turn.amcPages = { listings: 0, seatMaps: 0 });
  if (/\/seats\b/.test(url)) c.seatMaps += 1; else c.listings += 1;
  noteAmcPages();
}
// How thorough each message's search was, cache included: theater-days and
// showtimes looked at, seat maps checked (fresh from AMC or reused) and failures.
const ZERO_COVERAGE = { theaterDays: 0, theaterDaysFailed: 0, showtimesFit: 0, nearlyFullSkipped: 0, soldOutSkipped: 0, seatMapsChecked: 0, seatMapsReused: 0, seatMapsFailed: 0 };
function noteCoverage(field) {
  const turn = convo[convo.length - 1];
  if (!turn) return;
  const c = turn.coverage || (turn.coverage = { ...ZERO_COVERAGE });
  c[field] = (c[field] || 0) + 1;
  noteAmcPages();
}
function noteAmcPages() {
  // Messages saved by an older version may lack newer fields: count those as 0.
  const cov = convo.map((t) => ({ ...ZERO_COVERAGE, ...(t.coverage || {}) }));
  report.coverage = {
    thread: cov.reduce((a, c) => { const o = {}; Object.keys(ZERO_COVERAGE).forEach((k) => { o[k] = a[k] + c[k]; }); return o; }, { ...ZERO_COVERAGE }),
    perMessage: cov.map((c, i) => `${i + 1}: ${c.theaterDays} theater-days (${c.theaterDaysFailed} failed), ${c.showtimesFit} showtimes fit (${c.nearlyFullSkipped} nearly full and ${c.soldOutSkipped} sold out skipped), ${c.seatMapsChecked} seat maps checked (${c.seatMapsReused} reused, ${c.seatMapsFailed} failed)`),
  };
  const each = convo.map((t) => t.amcPages || { listings: 0, seatMaps: 0 });
  report.amcPages = {
    thread: each.reduce((a, c) => ({ listings: a.listings + c.listings, seatMaps: a.seatMaps + c.seatMaps }), { listings: 0, seatMaps: 0 }),
    perMessage: each.map((c, i) => `${i + 1}: ${c.listings} listings, ${c.seatMaps} seat maps`),
  };
}

// Every AMC page load is logged for the performance log: when it started in
// the search, how many hidden pages were busy at once, how long the load and
// the wait for content took, the HTTP status where the browser reports it,
// and how it ended (ok, a bot check, empty, an error). Bot checks and errors
// are the early signs of AMC pushing back.
function amcRecord(kind, what) {
  const rec = { kind, what, search: curSearch ? curSearch.n : undefined, startedAt: sinceSearch(),
    pagesBusy: POOL_SIZE - freePages.length, _t: Date.now() };
  perf.amc.push(rec); keepLast(perf.amc);
  return rec;
}
function amcDone(rec, outcome, extra = {}) {
  if (!rec || rec.outcome) return;
  Object.assign(rec, { outcome, secs: secs(Date.now() - rec._t), ...extra });
  delete rec._t;
}
async function openPage(wv, url, rec) {
  countAmcPage(url);
  const began = Date.now();
  await withTimeout(wv.loadURL(url), 30000, 'Loading AMC');
  if (rec) rec.loadSecs = secs(Date.now() - began);
  // AMC's scripts log their own failures (an identity or logging request cut
  // off when the page is left), which Scriptable shows as "Errors Logged" on
  // closing. They're the website's, not Seat Scout's: keep them quiet. The same
  // call reads the page's HTTP status, where the browser reports it.
  try {
    const status = await withTimeout(wv.evaluateJavaScript('try{console.error=console.warn=function(){};}catch(e){} (function(){try{var n=performance.getEntriesByType("navigation")[0];return n&&n.responseStatus||0;}catch(e){return 0;}})()', false), 3000, 'quiet');
    if (rec && status) rec.status = status;
  } catch (e) { /* not worth stopping for */ }
}

// Returns every showtime on the page, for every movie, so a listing loaded once
// serves any title (and any follow-up about another movie) without reloading.
// Which formats each theater has shown (Dolby, IMAX, Laser...), remembered on
// this phone across searches, so a Dolby-only search skips theaters without it.
const formatsPath = () => { const fm = FileManager.local(); return fm.joinPath(fm.documentsDirectory(), 'seat-scout-formats.json'); };
function knownFormats() {
  try { const fm = FileManager.local(); return fm.fileExists(formatsPath()) ? JSON.parse(fm.readString(formatsPath())) : {}; } catch (e) { return {}; }
}
function noteFormats(slug, showtimes) {
  try {
    const all = knownFormats();
    const seen = new Set((all[slug] && all[slug].formats) || []);
    showtimes.forEach((s) => (s.formats || []).forEach((f) => seen.add(f)));
    all[slug] = { formats: [...seen].sort(), pages: ((all[slug] && all[slug].pages) || 0) + 1 };
    FileManager.local().writeString(formatsPath(), JSON.stringify(all));
  } catch (e) { /* not worth stopping for */ }
}

// ---- listing begin ----
// Runs inside AMC's page. Without `only`: a theater's page, every movie on it.
// With `only` ({ slug, movie, names, slugs }): one movie's page, where the
// showtimes are grouped by theater.
function listingScript(only = null) {
  return `(function () {
    var FORMATS = ${JSON.stringify(FORMAT_RULES)};
    var ONLY = ${JSON.stringify(only)};
    function fmtOf(text) {
      var low = String(text || '').toLowerCase().trim(), out = [];
      FORMATS.forEach(function (f) { if (new RegExp(f[1]).test(low)) out.push(f[0]); });
      return out;
    }
    function ownLabel(el) {
      var t = el.children.length === 0 ? (el.textContent || '') : '';
      ['alt', 'aria-label', 'title'].forEach(function (k) { var v = el.getAttribute && el.getAttribute(k); if (v) t += ' ' + v; });
      return t.trim();
    }
    // Movie pages: the theater a heading (or a link to a theater's page) names,
    // 'other' for one Seat Scout doesn't cover, '' if it isn't a theater.
    function theaterOf(el, href) {
      var m = /\\/movie-theatres\\/[^/?#]+\\/([a-z0-9-]+)/i.exec(href);
      if (m) return ONLY.slugs.indexOf(m[1].toLowerCase()) >= 0 ? m[1].toLowerCase() : 'other';
      if (el.children.length && !/^H[1-6]$/.test(el.tagName)) return '';
      var t = String(el.children.length ? el.innerText : el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      if (ONLY.names[t]) return ONLY.names[t];
      return /^amc .{2,50} \\d{1,2}$/.test(t) ? 'other' : '';
    }
    function notStandard(list) { return list.filter(function (f) { return f !== 'Standard'; }); }
    function read() {
      var title = document.title;
      if (/attention required|just a moment|access denied|forbidden/i.test(title)) return { blocked: true, title: title };
      // A day AMC hasn't scheduled yet: nothing showing, and that's an answer, not a failure.
      if (!ONLY && /no showtimes (have been announced|found|available|scheduled)/i.test((document.body && document.body.innerText) || '')) return { notAnnounced: true, title: title, showtimes: [], runtimes: {}, headings: [] };
      var out = [], movies = {}, runtimes = {}, samples = [];
      var curSlug = ONLY ? ONLY.slug : '', curMovie = ONLY ? ONLY.movie : '', curFmt = [], curLabel = '', curTheater = '', pages = {};
      var all = document.body.getElementsByTagName('*');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        var href = el.tagName === 'A' ? (el.getAttribute('href') || '') : '';
        var mm = href ? /\\/movies\\/([^/?#]+)/.exec(href) : null;
        if (ONLY) {
          var th = theaterOf(el, href);
          if (th) { if (th !== curTheater) { curTheater = th; curFmt = []; curLabel = ''; } continue; }
          if (mm && !/\\/showtimes\\/\\d+/.test(href)) continue;
        } else if (mm) {
          var slug = mm[1].replace(/-\\d+$/, ''), name = (el.innerText || '').trim();
          // Generic link text ("Movie Info", "Trailer"...) is not a title.
          if (/^(movie info|more info|details|trailer|watch trailer|buy tickets|get tickets|see all)$/i.test(name)) name = '';
          if (slug !== curSlug) { curSlug = slug; curFmt = []; curLabel = ''; curMovie = name || slug.replace(/-/g, ' '); }
          else if (name && curMovie === slug.replace(/-/g, ' ')) curMovie = name;
          movies[curSlug] = curMovie;
          if (/-\\d+$/.test(mm[1])) { var pg = pages[curSlug] = pages[curSlug] || []; if (pg.indexOf(mm[1]) < 0) pg.push(mm[1]); }
          if (!runtimes[curSlug]) {
            for (var p = el, j = 0; j < 5 && p; j++, p = p.parentElement) {
              var txt = p.innerText || '';
              if (txt.length > 800) break;
              var rt = /\\b(\\d)\\s*hrs?\\b(\\s*(\\d{1,2})\\s*min)?|\\b(\\d{2,3})\\s*min\\b/i.exec(txt);
              if (rt) { runtimes[curSlug] = rt[0]; break; }
            }
          }
          continue;
        }
        var sm = href ? /\\/showtimes\\/(\\d+)/.exec(href) : null;
        if (sm) {
          if (!curSlug) continue;
          var own = notStandard(fmtOf((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')));
          // AMC's availability label on or right beside the showtime button
          // ("Almost Full", "Sold Out"...), in its text, accessible name or class.
          // AMC's availability label ("Almost Full", "Sold Out") sits on or just
          // under the showtime button. Look at the button and its nearest
          // wrappers, but only while a wrapper holds this one showtime, so a
          // neighbour's label is never borrowed.
          // Visible text and accessible names only: style class names can mention
          // states that don't apply (e.g. a style for "almost full" on every button).
          var near = [el.innerText, el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled') ? 'sold out (button disabled)' : ''];
          for (var up = el.parentElement, k = 0; k < 3 && up; k++, up = up.parentElement) {
            var tx = up.innerText || '';
            if ((tx.match(/\\d{1,2}:\\d{2}/g) || []).length > 1 || tx.length > 80) break;
            near.push(tx, up.getAttribute('aria-label') || '');
          }
          for (var sbase = el, k2 = 0; k2 < 3 && sbase; k2++, sbase = sbase.parentElement) {
            var sib = sbase.nextElementSibling, st = sib ? (sib.innerText || '') : '';
            if (st && st.length < 30 && !/\\d{1,2}:\\d{2}/.test(st)) { near.push(st); break; } // a label, not the next showtime
            if ((sbase.parentElement && (sbase.parentElement.innerText || '').match(/\\d{1,2}:\\d{2}/g) || []).length > 1) break;
          }
          var nearText = near.filter(Boolean).join(' | ');
          var mSold = /sold\\s*out|unavailable/i.exec(nearText), mFull = /almost\\s*full|nearly\\s*full|selling\\s*(out|fast)|filling\\s*(up|fast)|limited\\s*(seats|availability)|few\\s*seats\\s*left/i.exec(nearText);
          var hit = mSold || mFull;
          var avail = mSold ? 'Sold out' : mFull ? 'Nearly full' : '';
          var availWhy = hit ? nearText.slice(Math.max(0, hit.index - 25), hit.index + hit[0].length + 10).replace(/\\s+/g, ' ') : '';
          if (samples.length < 3) samples.push({ time: (el.innerText || '').trim().slice(0, 20), around: nearText.replace(/\\s+/g, ' ').slice(0, 200), avail: avail });
          out.push({ id: sm[1], avail: avail, availWhy: availWhy, movie: curMovie, slug: curSlug, theater: curTheater || undefined, time: (el.innerText || el.getAttribute('aria-label') || '').trim(),
                     formats: own.length ? own : notStandard(curFmt), section: curLabel.slice(0, 60) });
          continue;
        }
        var lb = ownLabel(el);
        if (lb && lb.length < 80) { var f = fmtOf(lb); if (f.length) { curFmt = f; curLabel = lb; } }
      }
      var names = Object.keys(movies).map(function (k) { return movies[k]; });
      // A movie's title is only known once its title link is seen, so name every
      // showtime from the final map.
      out.forEach(function (s) { s.movie = movies[s.slug] || s.movie; });
      return { title: title, showtimes: out, runtimes: runtimes, pages: pages, headings: names.slice(0, 60), samples: samples,
               snippet: out.length ? '' : String((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim().slice(0, 120) };
    }
    try { return JSON.stringify(read()); } catch (e) { return JSON.stringify({ error: String(e) }); }
  })()`;
}
// ---- listing end ----
async function getShowtimes(wv, theater, day) {
  const url = `${BASE}/movie-theatres/${MARKET}/${theater.slug}/showtimes/all/${day}/${theater.slug}/all`;
  const rec = amcRecord('listing', `${theater.slug} ${day}`);
  try { return await readShowtimes(wv, theater, url, rec); } catch (e) {
    amcDone(rec, /bot check/.test(String(e)) ? 'bot check' : `error: ${String(e.message || e).slice(0, 100)}`);
    throw e;
  }
}
async function readShowtimes(wv, theater, url, rec) {
  await openPage(wv, url, rec);
  // Read the page top to bottom, the way a person does: a movie's title comes
  // first, then its format sections ("Dolby Cinema at AMC", "Digital", ...),
  // each followed by its showtimes. Every showtime belongs to the movie and the
  // format label seen most recently above it. Labels may be text, image alt
  // text, or an icon's accessible name, in any capitalization.
  const waitBegan = Date.now();
  const ready = await waitUntil(wv, `document.querySelectorAll('a[href*="/showtimes/"]').length > 0 || /attention required|just a moment|access denied|forbidden/i.test(document.title) || /no showtimes (have been announced|found|available|scheduled)/i.test((document.body && document.body.innerText) || '')`, 10000);
  Object.assign(rec, { readySecs: secs(Date.now() - waitBegan), ready });
  await sleep(800);
  const r = await pageEval(wv, listingScript());
  if (r.blocked) amcDone(rec, 'bot check', { title: String(r.title || '').slice(0, 60) });
  else if (r.notAnnounced) amcDone(rec, 'ok', { note: 'no showtimes announced' });
  else if (!(r.showtimes || []).length && !(r.headings || []).length) amcDone(rec, 'empty page', { title: String(r.title || '').slice(0, 60) });
  else amcDone(rec, 'ok', { showtimes: (r.showtimes || []).length });
  if (r.blocked) throw new Error(`AMC showed a bot check ("${r.title}"). AMC’s site is blocking this phone’s connection for now. If you use a VPN, turn it off; otherwise try again later, or switch between Wi-Fi and cellular.`);
  if (r.notAnnounced) return { showtimes: [], runtimes: {}, headings: [], notAnnounced: true };
  if (!(r.showtimes || []).length && !(r.headings || []).length) throw new Error(`the page came back empty; title "${r.title || ''}", text "${r.snippet || ''}"`);
  const seen = {};
  const showtimes = (r.showtimes || [])
    .filter((s) => !seen[s.id] && (seen[s.id] = 1))
    .map((s) => ({ ...s, start: to24h(s.time) }))
    .filter((s) => s.start);
  noteFormats(theater.slug, showtimes);
  if (!report.labelSamples && (r.samples || []).length) report.labelSamples = r.samples; // what AMC's showtime buttons say, for checking label detection
  return { showtimes, runtimes: r.runtimes || {}, pages: r.pages || {}, headings: r.headings || [], error: r.error };
}

// ---------- one movie, every theater ----------
// AMC's page for a movie lists its showtimes at every theater nearby: one page
// a day instead of one per theater. It is only trusted where it has proved
// itself: on the search's first day it must show exactly what the theaters' own
// pages show, and on every later day it must agree with one theater's own page.
// Anything it can't vouch for is read theater by theater, as before.
// While it is being tried out it is used on the owner's phone only.
const moviePageOn = () => !!ownerCode();
const MOVIE_PAGE_FROM = 'amc-34th-street-14'; // central: AMC lists the theaters around the chosen one
// AMC's address for a movie on a given day isn't documented: the first of these
// that checks out is remembered.
const MOVIE_PAGE_URLS = [
  (id, day) => `${BASE}/movies/${id}/showtimes/${id}/${day}/${MOVIE_PAGE_FROM}/all`,
  (id, day) => `${BASE}/movies/${id}/showtimes?date=${day}`,
  (id, day) => `${BASE}/movies/${id}?date=${day}`,
];
const MOVIE_PAGE_RETRY_H = 24;
const moviePagePath = () => { const fm = FileManager.local(); return fm.joinPath(fm.documentsDirectory(), 'seat-scout-movie-page.json'); };
function loadMoviePage() { try { const fm = FileManager.local(); return fm.fileExists(moviePagePath()) ? JSON.parse(fm.readString(moviePagePath())) : {}; } catch (e) { return {}; } }
function saveMoviePage(m) { try { FileManager.local().writeString(moviePagePath(), JSON.stringify(m)); } catch (e) { /* tried again next time */ } }
// ---- movie page begin ----
// The same showtimes in the same formats?
function sameShows(a, b) {
  const key = (xs) => xs.map((x) => `${x.id}:${[...(x.formats || [])].sort().join('/')}`).sort().join();
  return key(a) === key(b);
}
// A movie page against the theaters' own pages for the same day.
// truth: { theater: showtimes of the movie }. ok: shown exactly; bad: not.
// A theater without the movie on either says nothing: it may just be out of range.
function checkMoviePage(shows, truth) {
  const ok = [], bad = [];
  for (const [slug, own] of Object.entries(truth)) {
    const mine = shows.filter((x) => x.theater === slug);
    if (own.length || mine.length) (sameShows(own, mine) ? ok : bad).push(slug);
  }
  return { ok, bad };
}
// A later day: showtimes, none of them another day's (AMC ignored the date),
// and the anchor theater's own page agrees.
function dayProblem(shows, anchor, own, otherDayIds) {
  if (!shows.length) return 'no showtimes on it';
  if (shows.some((x) => otherDayIds.has(x.id))) return 'it shows another day';
  if (!sameShows(own, shows.filter((x) => x.theater === anchor))) return `it disagrees with ${anchor}`;
  return '';
}
// ---- movie page end ----
async function getMoviePage(wv, page, day, form) {
  const url = MOVIE_PAGE_URLS[form](page.id, day);
  const rec = amcRecord('movie page', `${page.id} ${day}`);
  try {
    await openPage(wv, url, rec);
    rec.ready = await waitUntil(wv, `[].some.call(document.querySelectorAll('a[href*="/showtimes/"]'), function (a) { return /\\/showtimes\\/\\d+/.test(a.getAttribute('href')); }) || /attention required|just a moment|access denied|forbidden/i.test(document.title)`, 6000);
    // Theaters further down may only load once scrolled to.
    await wv.evaluateJavaScript('window.scrollTo(0, document.body.scrollHeight); 1', false);
    await sleep(800);
    const names = {};
    THEATERS.forEach((t) => { names[t.name.toLowerCase()] = t.slug; });
    const r = await pageEval(wv, listingScript({ slug: page.slug, movie: page.movie, names, slugs: THEATERS.map((t) => t.slug) }));
    if (r.blocked) throw new Error('AMC showed a bot check');
    if (r.error) throw new Error(r.error);
    const seen = {};
    const shows = (r.showtimes || []).filter((x) => !seen[x.id] && (seen[x.id] = 1)).map((x) => ({ ...x, start: to24h(x.time) })).filter((x) => x.start);
    amcDone(rec, shows.length ? 'ok' : 'empty', { showtimes: shows.length });
    // For the debug report: what the page was, and how AMC itself links to other days.
    let links = [];
    if (!report.moviePageLinks) {
      try { links = await pageEval(wv, `JSON.stringify([location.href].concat([].map.call(document.querySelectorAll('a[href]'), function (a) { return a.getAttribute('href'); }).filter(function (h) { return /\\d{4}-\\d{2}-\\d{2}|date=/.test(h); })).slice(0, 12))`); report.moviePageLinks = links; } catch (e) { /* just for the report */ }
    }
    return shows;
  } catch (e) { amcDone(rec, /bot check/.test(String(e)) ? 'bot check' : `error: ${String(e.message || e).slice(0, 100)}`); throw e; }
}
// Every listing of the movie (AMC can have several, e.g. a 70mm one), one day.
const moviePageCache = {};
async function moviePageShows(pages, day, form, low = false) {
  const all = await Promise.all(pages.map(async (p) => {
    const k = `${p.id}|${day}|${form}`, kept = moviePageCache[k];
    if (kept && Date.now() - kept.at < LISTINGS_FRESH_MIN * 60000) return kept.shows;
    const shows = await shared(`M${k}`, () => withPage((wv) => getMoviePage(wv, p, day, form), low));
    moviePageCache[k] = { shows, at: Date.now() };
    return shows;
  }));
  return all.flat();
}
// Finds the address that works, checked against a day whose theaters were read.
// Returns { form, covered } (theaters it can speak for) or null.
async function proveMoviePage(pages, day, truth, low = false) {
  const known = loadMoviePage(), log = report.moviePage = { pages: pages.map((p) => p.id), day, tries: [] };
  const forms = known.form != null ? [known.form] : MOVIE_PAGE_URLS.map((_, i) => i);
  for (const form of forms) {
    const t = { form };
    log.tries.push(t);
    try {
      const shows = await moviePageShows(pages, day, form, low);
      const { ok, bad } = checkMoviePage(shows, truth);
      Object.assign(t, { showtimes: shows.length, theaters: [...new Set(shows.map((x) => x.theater || '(none)'))], ok, bad });
      if (bad.length) t.example = { theater: bad[0], own: truth[bad[0]].slice(0, 3).map((x) => [x.id, x.start, ...(x.formats || [])].join(' ')), here: shows.filter((x) => x.theater === bad[0]).slice(0, 3).map((x) => [x.id, x.start, ...(x.formats || [])].join(' ')) };
      if (!ok.length) continue;
      const covered = [...new Set([...(known.covered || []), ...ok])].filter((x) => !bad.includes(x));
      saveMoviePage({ form, covered });
      return { form, covered };
    } catch (e) {
      t.error = String(e.message || e).slice(0, 120);
      if (/bot check/.test(t.error)) break;
    }
  }
  saveMoviePage({ failedAt: Date.now() });
  return null;
}

async function getSeats(wv, id) {
  const rec = amcRecord('seats', id);
  try {
    await openPage(wv, `${BASE}/showtimes/${id}/seats`, rec);
    const waitBegan = Date.now();
    const ready = await waitUntil(wv, `(function(){var m=document.querySelector('[aria-label*="Seat Selection" i]');return !!m&&m.querySelectorAll('input').length>10;})()`, 12000);
    Object.assign(rec, { readySecs: secs(Date.now() - waitBegan), ready });
    const got = await readSeatPage(wv);
    amcDone(rec, got.error ? `error: ${String(got.error).slice(0, 60)}` : 'ok', got.error ? { title: String(got.title || '').slice(0, 60) } : { seats: (got.seats || []).length });
    return got;
  } catch (e) {
    amcDone(rec, `error: ${String(e.message || e).slice(0, 100)}`);
    throw e;
  }
}
function readSeatPage(wv) {
  return pageEval(wv, `(function () {
    function findMap() { return document.querySelector('[aria-label*="Seat Selection" i]'); }
    function read() {
      var map = findMap();
      if (!map) return { error: 'no seat map on page', title: document.title };
      var seats = [];
      map.querySelectorAll('[role="row"]').forEach(function (row, r) {
        Array.prototype.forEach.call(row.children, function (cell, c) {
          var input = cell.querySelector('input');
          if (!input) return;
          var label = input.getAttribute('aria-label') || '';
          var occupied = input.disabled || /^occupied/i.test(label) || /not-allowed/.test((input.closest('label') || {}).className || '');
          seats.push({ n: input.name, k: label.replace(/^occupied\\s*/i, '').replace(new RegExp('\\\\s*' + input.name + '$'), ''), r: r, c: c, a: !occupied });
        });
      });
      return { seats: seats };
    }
    try { return JSON.stringify(read()); } catch (e) { return JSON.stringify({ error: String(e) }); }
  })()`);
}

// ---- tradeoffs begin (pure: tested by test/tradeoffs.test.js) ----
// Best blocks of N seats together, graded the way the playbook grades them.
// front.policy: "never" (the ordinary rule: no seats in the front 30% of rows),
// "stretch" (front seats allowed, scored low: chosen only when nothing further
// back compares) or "fine" (the user likes sitting closer: the ideal moves
// forward). front.rowsOut: front rows the user ruled out in words, always.
function analyze(seats, groupSize, front = {}) {
  if (!seats || !seats.length) return null;
  const policy = ['never', 'stretch', 'fine'].includes(front.policy) ? front.policy : 'never';
  const rowsOut = Math.max(0, Number(front.rowsOut) || 0);
  // Closer is better for a format made to fill your view, or for someone who likes it close.
  const [fovLo, fovHi] = front.immersive || policy === 'fine' ? P.fov.immersive : P.fov.standard;
  const rows = seats.map((s) => s.r), cols = seats.map((s) => s.c);
  const rowOrder = [...new Set(rows)].sort((a, b) => a - b);
  const minRow = Math.min(...rows), rowSpan = Math.max(1, Math.max(...rows) - minRow);
  const minCol = Math.min(...cols), maxCol = Math.max(...cols);
  const center = (minCol + maxCol) / 2, half = Math.max(0.5, (maxCol - minCol) / 2);
  const ok = (s) => s.a && !/wheelchair|companion|accessib|\bada\b|handicap/i.test(s.k);
  const byRow = {};
  for (const s of seats) (byRow[s.r] = byRow[s.r] || []).push(s);
  const blocks = [];
  for (const r of Object.keys(byRow)) {
    const row = byRow[r].sort((a, b) => a.c - b.c);
    for (let i = 0; i + groupSize <= row.length; i++) {
      const blk = row.slice(i, i + groupSize);
      if (!blk.every(ok)) continue;
      if (!blk.every((s, j) => j === 0 || s.c === blk[j - 1].c + 1)) continue;
      const depth = (Number(r) - minRow) / rowSpan;
      if (rowOrder.indexOf(Number(r)) < rowsOut) continue;
      if (policy === 'never' && depth < P.minDepth) continue;
      const mid = (blk[0].c + blk[blk.length - 1].c) / 2;
      const off = Math.abs(mid - center) / half;
      const { fov, axis, d, a } = seatView(depth, off, fovLo, fovHi);
      const score = Math.min(P.distWeight * d + (1 - P.distWeight) * a, Math.min(d, a) + 0.3);
      const grade = d >= 0.9 && a >= 0.9 ? 'Great' : d >= 0.7 && a >= 0.7 ? 'Good' : 'Poor';
      const rowName = blk[0].n.replace(/\d+$/, '');
      const nums = blk.map((s) => Number((/\d+$/.exec(s.n) || [])[0])).sort((x, y) => x - y);
      blocks.push({
        seats: blk.length === 1 ? `Row ${rowName}, seat ${nums[0]}` : `Row ${rowName}, seats ${nums[0]}–${nums[nums.length - 1]}`,
        ids: blk.map((s) => s.n),
        pos: [Math.round(depth * 100) / 100, Math.round(((mid - center) / half) * 100) / 100], // how far back, and left(-) or right(+) of center
        type: blk[0].k,
        back: `${Math.round(depth * 100)}%`,
        offCenter: `${Math.round(off * 100)}%`,
        view: `screen fills ~${fov}° of view, ${axis}° off-axis`,
        front: depth < P.minDepth || undefined,
        grade, score: Math.round(score * 100) / 100,
      });
    }
  }
  blocks.sort((a, b) => b.score - a.score);
  const where = rowsOut ? ` past the first ${rowsOut} rows` : policy === 'never' ? ' outside the front 30%' : '';
  const usable = seats.filter(ok).length;
  const none = !usable ? 'sold out (no open seats)' : groupSize > 1 ? `no ${groupSize} together${where}` : `no open seat${where}`;
  return {
    open: seats.filter((s) => s.a).length,
    total: seats.length,
    recliners: seats.some((s) => /recliner/i.test(s.k)),
    seatTypes: [...new Set(seats.map((s) => s.k))].slice(0, 4),
    best: blocks.slice(0, 3),
    // Open seats a person could take (not accessibility seats), and how far
    // back the furthest one is: shows whether "none" means sold out or front-only.
    openUsable: seats.filter(ok).length,
    furthestOpenBack: seats.filter(ok).length ? `${Math.round(Math.max(...seats.filter(ok).map((s) => (s.r - minRow) / rowSpan)) * 100)}%` : 'none',
    grade: blocks.length ? blocks[0].grade : none,
  };
}

// How a seat sees the screen, from how far back (0 = front row, 1 = back) and
// how far to the side (0 = center, 1 = the end of the widest row) it is.
function seatView(depth, off, fovLo, fovHi) {
  const dist = P.frontDist + depth * (P.backDist - P.frontDist); // in screen widths
  const fov = (2 * Math.atan(0.5 / dist) * 180) / Math.PI;
  const axis = (Math.atan((off * P.halfRoom) / dist) * 180) / Math.PI;
  const d = Math.max(0, fov > fovHi ? 1 - P.nearLoss * (fov - fovHi) : fov < fovLo ? 1 - P.farLoss * (fovLo - fov) : 1);
  const a = axis <= P.axisFree ? 1
    : axis <= P.axisFine ? 1 - 0.25 * (axis - P.axisFree) / (P.axisFine - P.axisFree)
    : Math.max(0, 0.75 - 0.45 * (axis - P.axisFine) / (P.axisLimit - P.axisFine));
  return { fov: Math.round(fov), axis: Math.round(axis), d, a };
}

// This search's tradeoffs, from the plan. Each showtime costs something for
// its time of day, its day and its theater; the priority scales those costs
// (seats: half, time: double). value = best seat score - cost, so a great seat
// at a stretch hour can beat a good seat at an ideal one when seats are what
// this search is about, and not when the time is.
const FIT_COST = { ideal: 0, fine: 0.05, stretch: 0.15, onlyIfMuchBetter: 0.35 };
const DAY_COST = { great: 0, good: 0.03, ok: 0.08, tight: 0.15 };
const PRIORITY_WEIGHT = { seats: 0.5, balanced: 1, time: 2 };
const FIT_WORDS = { stretch: 'a stretch time', onlyIfMuchBetter: 'only if worth it' };
const weekendDay = (date) => { const d = new Date(`${date}T12:00:00`).getDay(); return d === 0 || d === 6; };
function timeFit(plan, day, start) {
  const m = mins(start);
  const bands = (weekendDay(day.date) ? plan.weekendTimes : plan.weekdayTimes) || [];
  for (const b of bands) {
    const from = mins(b.from), to = b.to === '24:00' ? 1440 : mins(b.to);
    if (from <= to ? m >= from && m < to : m >= from || m < to) return FIT_COST[b.fit] == null ? 'never' : b.fit;
  }
  // A seats-first search is flexible by definition: a sensible hour the plan
  // left out (9am to 1am) is a stretch, not hidden. Times the user ruled out
  // are bands with fit "never", so they stay out.
  if ((plan.priority === 'seats' || plan.calendar === 'ignore') && (m >= 9 * 60 || m < 60)) return 'stretch';
  return 'never';
}
// Calendar clashes: a firm one rules the showtime out, unless the plan made the
// calendar a cost (the user asked to see every showtime): then it lowers the
// rank and is named. Tentative ("?") events are always just a cost.
const CLASH_COST = { firm: 0.3, tentative: 0.1 };
function clashAt(day, start) {
  const m = mins(start);
  return (day.clashes || []).find((c) => m >= mins(c.from) && m <= mins(c.to)) || null;
}
function showCost(plan, day, show, theaterIndex = 0) {
  let fit = timeFit(plan, day, show.start);

  const clash = clashAt(day, show.start);
  // Flexible searches never hide a showtime for the calendar: seats first, "check everything", or calendar "cost".
  const calendarIsCost = plan.calendar === 'cost' || plan.calendar === 'ignore' || plan.depth === 'all' || plan.priority === 'seats';
  if (clash && !clash.tentative && !calendarIsCost) fit = 'never';
  const w = PRIORITY_WEIGHT[plan.priority] || 1;
  const dayCost = DAY_COST[day.fit] == null ? 0.05 : DAY_COST[day.fit];
  let cost = w * ((FIT_COST[fit] || 0) + dayCost + 0.02 * theaterIndex);
  if (plan.dolby === 'preferred' && !(show.formats || []).includes('Dolby Cinema')) cost += 0.08;
  if (clash) cost += clash.tentative ? CLASH_COST.tentative : CLASH_COST.firm;
  return { fit, cost: Math.round(cost * 100) / 100, clash: clash ? clash.what : '',
    parts: { time: (FIT_COST[fit] || 0) + (clash ? (clash.tentative ? CLASH_COST.tentative : CLASH_COST.firm) : 0), day: dayCost, place: 0.02 * theaterIndex } };
}
// A Poor seat never outranks a Good one on geometry alone: the grade counts too.
const GRADE_COST = { Great: 0, Good: 0.03, Poor: 0.15 };
const valueOf = (seatScore, cost, grade) => Math.round((seatScore - cost - (GRADE_COST[grade] || 0)) * 100) / 100;
// The trade-off frontier. A showtime is beaten when another one is at least as
// good on every count (seat, time of day, day, theater, format) and better on
// one: no one would pick it. The rest are real choices, each best at something.
// items: { id, seat (0-1, grade included), time, day, place, format (costs) }.
function beatenBy(items) {
  const eps = 0.005;
  return items.map((a) => {
    const b = items.find((x) => x !== a && x.seat >= a.seat - eps && x.time <= a.time + eps && x.day <= a.day + eps && x.place <= a.place + eps && x.format <= a.format + eps
      && (x.seat > a.seat + eps || x.time < a.time - eps || x.day < a.day - eps || x.place < a.place - eps || x.format < a.format - eps));
    return b ? b.id : null;
  });
}
// Why these are the best: the app's own count, under the headline, so the
// picks can be trusted without reading every seat map.
function whyThese({ read, beaten, notReadList, notChecked, picks }) {
  if (!read || !picks.length) return '';
  const why = (re) => notReadList.filter((u) => re.test(u)).length;
  const tie = why(/top grade|already had good/), odds = why(/lower odds/), full = why(/no good seats/);
  const parts = [`Read the seats for ${read} showtime${read === 1 ? '' : 's'}${beaten ? `; ${beaten} lost to another on every count (seat, time, day, theater)` : ''}.`];
  if (picks.length > 1) parts.push('Each pick is best at something different.');
  const not = [];
  if (tie) not.push(`${tie} skipped: their odds were lower and Great seats at good times were already found`);
  if (full) not.push(`${full} in rooms with no good seats left at other times`);
  if (odds) not.push(`${odds} at less likely times or theaters`);
  if (not.length) parts.push(`Not read: ${not.join('; ')}.`);
  if (notChecked.length) parts.push(`${notChecked.length} day${notChecked.length === 1 ? '' : 's'} not checked.`);
  return parts.join(' ');
}
// When a search comes up short: ways to widen it, from what actually bound it.
// facts: movie, found (showtimes of the movie on any listing read), inWindow
// (at times the plan allows), fit (also in the format asked), good (showtimes
// with Great or Good seats), theatersChecked, allTheaters, onList, opens
// (YYYY-MM-DD if AMC lists it as coming soon).
function broadenChips(plan, f) {
  const out = [];
  const md = (d) => { const [, mo, dd] = String(d).split('-').map(Number); return `${mo}/${dd}`; };
  const moreTheaters = f.theatersChecked < f.allTheaters;
  if (!f.found) {
    // Not on any listing: times, seats and the calendar aren't what's binding.
    if (f.opens) out.push({ label: `From opening day ${md(f.opens)}`, ask: `Same movie, from its opening day ${f.opens}, the first two weeks` });
    out.push({ label: 'Look further out', ask: 'Same movie, but check every date AMC has on sale, up to a month out' });
    if (moreTheaters) out.push({ label: 'Check every theater', ask: 'Same, but check all the theaters, not just the convenient ones' });
    if (!f.onList && f.movie) out.push({ label: '+ Save to To watch', ask: `add ${f.movie} to my list` });
    return out;
  }
  if (!f.inWindow) out.push({ label: 'Any time of day', ask: 'Same, but any time from 10am to midnight is fine' });
  if (plan.calendar === 'hard') out.push({ label: 'Ignore my calendar', ask: 'Same, but don’t rule anything out for my calendar: just show the clashes' });
  if (f.inWindow && !f.fit && (plan.dolby === 'required' || plan.format)) out.push({ label: 'Any format', ask: 'Same, any format is fine' });
  if (f.fit && !f.good) {
    if (plan.frontRows === 'never') out.push({ label: 'Closer seats OK', ask: 'Same, closer seats are fine' });
    if ((plan.groupSize || 1) > 1) out.push({ label: 'Seats can split', ask: 'Same, but it’s OK if we don’t all sit together' });
  }
  out.push({ label: 'More days', ask: 'Same, but check more days, further out' });
  if (moreTheaters) out.push({ label: 'Check every theater', ask: 'Same, but check all the theaters, not just the convenient ones' });
  return out;
}
// Ours first (they name what's binding), then Claude's, without repeats.
function mergeChips(...lists) {
  const seen = new Set(), out = [];
  lists.flat().forEach((c) => { const k = String(c.label).toLowerCase().replace(/[^a-z]/g, ''); if (c && c.label && !seen.has(k)) { seen.add(k); out.push(c); } });
  return out;
}
// ---- tradeoffs end ----

// ---------- the run ----------
const TIME_BANDS = (description) => ({
  type: 'array', description,
  items: {
    type: 'object', additionalProperties: false,
    required: ['from', 'to', 'fit'],
    properties: {
      from: { type: 'string', description: 'Listed start, HH:MM 24h' },
      to: { type: 'string', description: 'HH:MM 24h, up to 24:00 (exclusive). Bands never wrap past midnight: split them.' },
      fit: { type: 'string', enum: ['ideal', 'fine', 'stretch', 'onlyIfMuchBetter', 'never'], description: 'never: a time the user ruled out in words.' },
    },
  },
});
const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['askUser', 'movie', 'aliases', 'groupSize', 'runtimeMinutes', 'dolby', 'format', 'priority', 'calendar', 'weekdayTimes', 'weekendTimes', 'frontRows', 'frontRowsOut', 'depth', 'readBack', 'days', 'summary'],
  properties: {
    askUser: { type: 'string', description: 'Empty, unless the request cannot be acted on at all (e.g. no movie named). Then one short question.' },
    movie: { type: 'string', description: 'The official title as AMC would list it, as best you know it, e.g. "Behemoth!" for "behemoth", "Avengers: Doomsday" for "avengers".' },
    aliases: { type: 'array', items: { type: 'string' }, description: 'Other ways the title might appear or the user might mean it: their own wording, a distinctive part of the title, a subtitle. At least 4 letters each.' },
    groupSize: { type: 'integer', description: 'How many seats together, including the user. 1 unless this conversation says otherwise (a number, or people they are going with).' },
    runtimeMinutes: { type: 'integer', description: 'Best estimate of the film runtime, 0 if unknown.' },
    dolby: { type: 'string', enum: ['required', 'preferred', 'neutral'] },
    format: { type: 'string', description: 'Empty unless the user requires one projection format (hard). Then a short word from AMC\'s format labels, e.g. "70mm", "IMAX", "Laser", "Dolby". Only showtimes in that format are read.' },
    priority: { type: 'string', enum: ['seats', 'balanced', 'time'], description: 'What this search is mostly about: seats (time and day costs count half), time (they count double), or balanced.' },
    calendar: { type: 'string', enum: ['hard', 'cost', 'ignore'], description: 'hard: a firm calendar clash rules a showtime out. cost: clashes only lower the rank and are named (the user is flexible or wants to see everything). ignore: the user does not want the calendar used at all.' },
    weekdayTimes: TIME_BANDS('Start-time bands for Mon-Fri, for this search. Times in no band are never read (with priority seats, times 09:00-01:00 in no band count as stretch).'),
    weekendTimes: TIME_BANDS('Start-time bands for Sat-Sun, for this search. Times in no band are never read (with priority seats, times 09:00-01:00 in no band count as stretch).'),
    frontRows: { type: 'string', enum: ['never', 'stretch', 'fine'], description: 'Seats in the front 30% of rows: never (ordinary rule), stretch (allowed, ranked below comparable seats further back), fine (the user likes it closer).' },
    frontRowsOut: { type: 'integer', description: 'Front rows the user ruled out in words ("not the first two rows" = 2), always excluded. 0 if they said nothing.' },
    depth: { type: 'string', enum: ['enough', 'wide', 'all'], description: 'enough: stop at good options on 3 days. wide: read more, show every seat map ranked. all: read every showtime at a time they would go, no guessing.' },
    readBack: { type: 'array', items: { type: 'string' }, description: '2-4 assumptions that shape this search most, each with its reason, at most 14 words each, so the user can correct them.' },
    summary: { type: 'string', description: 'Two short sentences. First, how you read their timeframe as exact dates, with weekdays, and which of those days the calendar rules out and why. Then what you will check. E.g. "Next week = Mon 12/21 to Sun 12/27. Mon-Tue you\'re away, Wed you land at 3:48 with Dinner? at 7:30. Checking Dolby Wed 12/23 to Sun 12/27."' },
    days: {
      type: 'array', description: 'Candidate days, best first (not date order), at most 5; with depth wide or all, every day in their range, up to 31. Include at least 3 days when the timeframe allows.',
      items: {
        type: 'object', additionalProperties: false,
        required: ['date', 'fit', 'clashes', 'theaters', 'theatersOut', 'why'],
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          fit: { type: 'string', enum: ['great', 'good', 'ok', 'tight'], description: 'How good a day for a movie.' },
          clashes: {
            type: 'array', description: 'Listed start times that would overlap a calendar event, travel included. Empty when free or without the calendar.',
            items: {
              type: 'object', additionalProperties: false,
              required: ['from', 'to', 'what', 'tentative'],
              properties: {
                from: { type: 'string', description: 'First clashing listed start, HH:MM 24h' },
                to: { type: 'string', description: 'Last clashing listed start, HH:MM 24h' },
                what: { type: 'string', description: 'The event, a few words, e.g. "Dinner? at 7:30"' },
                tentative: { type: 'boolean', description: 'True for "?" events' },
              },
            },
          },
          theaters: { type: 'array', items: { type: 'string', enum: THEATERS.map((t) => t.slug) }, description: 'Theaters to check that day, most convenient first. One left out is never read, so an out-of-the-way theater goes last rather than missing. Always include amc-lincoln-square-13 unless it is in theatersOut.' },
          // Per day, not a top-level field: the server for invite codes only accepts
          // the top-level fields it knows (SCHEMAS in proxy-worker.js).
          theatersOut: { type: 'array', items: { type: 'string', enum: THEATERS.map((t) => t.slug) }, description: 'Theaters the user ruled out, now or in the saved preferences. If they asked for only certain theaters, every other one. Never for distance or convenience: that is only a matter of order. Usually empty.' },
          why: { type: 'string', description: 'What makes the day good or tight, briefly.' },
        },
      },
    },
  },
};

const TITLE_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'why'],
  properties: {
    title: { type: 'string', description: 'Exact text of the matching title from the list, or empty.' },
    why: { type: 'string', description: 'A few words.' },
  },
};

const ANSWER_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['headline', 'options', 'note', 'checked', 'alternatives'],
  properties: {
    headline: { type: 'string', description: 'The outcome in at most 8 words, e.g. "Fri at Kips Bay is your best bet" or "No Behemoth! in Dolby before 12/27".' },
    options: {
      type: 'array', description: 'Up to 3, best first. Empty if nothing is good.',
      items: {
        type: 'object', additionalProperties: false,
        required: ['showtimeId', 'seatIds', 'day', 'time', 'theater', 'format', 'seats', 'fit', 'headsUp'],
        properties: {
          showtimeId: { type: 'string' },
          seatIds: { type: 'array', items: { type: 'string' }, description: 'The exact seats you recommend, copied from that showtime\'s "ids", e.g. ["G9","G10"]. Seat Scout pre-selects these when the user taps Reserve.' },
          day: { type: 'string', description: 'e.g. "Fri 12/18"' },
          time: { type: 'string', description: 'Listed start, e.g. "7:00pm"' },
          theater: { type: 'string', description: 'Short name without "AMC", e.g. "Kips Bay"' },
          format: { type: 'string', description: 'At most 2 words: the format, plus "recliners" only if that matters, e.g. "Dolby". Empty for standard.' },
          seats: { type: 'string', description: 'Just the row and numbers, e.g. "Row G 9–10". No position words: the screen draws where they are.' },
          fit: { type: 'string', description: 'Why pick this one over the others: its trade-off or how it fits the day, at most 6 words, e.g. "Best seat, but 10am", "Noon start, seat slightly off-center", "Right after work". The end time is shown separately: don\'t repeat it.' },
          headsUp: { type: 'string', description: 'Usually empty. Only a calendar or timing problem, at most 5 words, e.g. "Overlaps Dinner? (tentative)" or "Ends after 11:30". Never about seat position: the grade covers that.' },
        },
      },
    },
    note: { type: 'string', description: 'Empty unless something matters that the cards and the fields below don\'t show. One sentence, at most 15 words. Never an explanation of the search.' },
    checked: {
      type: 'array', items: { type: 'string' },
      description: 'Only when there are no options (else empty): what was checked, 1-3 bullets of at most 8 words each, e.g. "Dolby at Empire, Lincoln Sq, Kips Bay", "Fri 12/25 – Sun 12/27, after 2pm", "Not listed anywhere yet".',
    },
    alternatives: {
      type: 'array', description: 'Only when there are no options or they are weak (else empty): up to 3 concrete next tries, most promising first. Keep the same movie and loosen what bound this search (dates, times, the calendar, theaters, format, seats). Never suggest a different movie unless the user asked for ideas.',
      items: {
        type: 'object', additionalProperties: false,
        required: ['label', 'ask'],
        properties: {
          label: { type: 'string', description: 'Button text, at most 5 words, e.g. "Try non-Dolby", "Look at next week", "Allow side seats".' },
          ask: { type: 'string', description: 'The follow-up message sent for the user when tapped, e.g. "Same, but standard format is fine".' },
        },
      },
    },
  },
};

async function run() {
  markLaunch('script started');
  const key = await getKey();
  if (!key) return;
  runCtx = { key };
  markLaunch('key ready');

  // Show the sheet first, then fill it: on some iPhones a page loaded before
  // the sheet opens stays blank.
  const closed = screen.present(false);
  let screenOk = false;
  try {
    await withTimeout(screen.loadHTML(SCREEN_HTML), 10000, 'Opening the screen');
    screenOk = (await screen.evaluateJavaScript('typeof render')) === 'function';
  } catch (e) { report.screenError = String(e); }
  report.screenOk = screenOk;
  markLaunch('screen ready');

  if (screenOk) {
    await loadWatchFresh(); // the to-watch list may have changed on another device
    // Everything from here happens through the text box at the bottom.
    const saved = loadSession();
    if (saved) {
      // Back from another app: show where things were, and carry on if the
      // search hadn't finished.
      convo.push(...saved.convo);
      Object.assign(cache, saved.cache);
      Object.assign(state, saved.state);
      picks = (saved.picks || []).map((p) => ({ ...p, start: new Date(p.start) }));
      report.steps = saved.steps || [];
      report.restored = true;
      // Earlier launches' timing comes back too; this launch is numbered after them.
      const sp = saved.perf || {};
      const now = launch();
      perf.launches = [...(sp.launches || []), now];
      now.n = perf.launches.length;
      now.restored = true;
      for (const k of ['searches', 'amc', 'claude']) perf[k] = [...(sp[k] || []), ...perf[k]];
      noteAmcPages();
      await draw();
      markLaunch('session restored');
      if (!convo[convo.length - 1].answer) search('reopened: carrying on an unfinished search');
    } else if (await needsSetup()) {
      await setupQuestion();
    } else {
      showWelcome();
      await draw();
      markLaunch('ready for a message');
      // Refresh AMC's Now Playing / Coming Soon in the background (at most every 12h).
      updateCatalog(false).catch(() => {}); // does nothing unless a day has passed
    }
    await closed;
    return;
  }

  // The screen couldn't draw: fall back to plain pop-ups, one question at a time.
  const ask = new Alert();
  ask.title = 'Seat Scout';
  ask.message = 'What do you want to see? Add who and when if it matters.';
  ask.addTextField('Wicked · with 2 friends · this weekend');
  ask.addAction('Find seats');
  ask.addCancelAction('Cancel');
  if ((await ask.presentAlert()) === -1) return;
  const text = ask.textFieldValue(0).trim();
  if (!text) return;
  await startTurn(text);
  await fallbackAnswer();
  await closed;
}

// First-run setup: a few questions in the chat box, written into the
// preferences file in iCloud (Files › iCloud Drive › Scriptable). Runs when
// there's no preferences file yet, or it still has the blanks to fill in.
const SETUP_QUESTIONS = [
  { key: 'home', q: 'Where’s home?', hint: 'Neighborhood or cross streets, e.g. “West Village” or “Bedford Ave & N 7th”. Used to judge which theaters are close.' },
  { key: 'work', q: 'Where are you on weekday daytimes?', hint: 'e.g. “office near Union Square”, or “remote”.' },
  { key: 'out', q: 'Any AMC theaters you never want?', hint: `Seat Scout checks: ${THEATERS.map((t) => t.name.replace('AMC ', '')).join(', ')}. Type any to skip, or “none”.` },
  { key: 'people', q: 'Who do you usually go with?', hint: 'And anything that matters, e.g. “Sam, lives near Lincoln Square”. Or “skip”.' },
  { key: 'extra', q: 'Anything else about how you like to go?', hint: 'e.g. “love recliners”, “always Dolby”, “no AMC A-List, so cheaper is better”, “not after 10pm”. Or “skip”.' },
];
let setup = null; // { i, answers } while the questions are on screen; i = -1 is the first choice
const QUICK = '⚡ Just search';
const PERSONAL = '⚙︎ Personalize';
// Quick start or personalized, kept on this phone. No file (phones set up
// before 1.20) means personalized, with the calendar.
const SETTINGS_FILE = (() => { const fm = FileManager.local(); return fm.joinPath(fm.documentsDirectory(), 'seat-scout-settings.json'); })();
function loadSettings() {
  try { const fm = FileManager.local(); if (fm.fileExists(SETTINGS_FILE)) return JSON.parse(fm.readString(SETTINGS_FILE)); } catch (e) { /* fall through */ }
  return null;
}
function saveSettings(s) { try { FileManager.local().writeString(SETTINGS_FILE, JSON.stringify(s)); } catch (e) { report.settingsError = String(e); } }
const useCalendar = () => (loadSettings() || {}).calendar !== false;
async function startQuick() {
  setup = null;
  saveSettings({ calendar: false, quick: true });
  showWelcome();
  await draw();
}
async function startPersonal() {
  setup = { i: 0, answers: {} };
  await setupQuestion();
}

async function needsSetup() {
  if (loadSettings()) return false;
  try {
    const fm = FileManager.iCloud();
    const path = fm.joinPath(fm.documentsDirectory(), 'Seat Scout preferences.md');
    if (!fm.fileExists(path)) return true;
    await fm.downloadFileFromiCloud(path);
    return /\(your neighborhood/i.test(fm.readString(path));
  } catch (e) { return false; } // iCloud off: skip setup, use the built-in copy
}
async function setupQuestion() {
  setup = setup || { i: -1, answers: {} };
  if (setup.i < 0) {
    Object.assign(state, {
      sub: 'Welcome to Seat Scout', headline: 'Set it up, or just search?',
      note: `Just search: checks all ${THEATERS.length} Manhattan AMCs and doesn’t read your calendar. Personalize: 5 quick questions plus calendar access, so picks fit your schedule and where you’ll be. You can switch later.`,
      placeholder: 'Or type “skip”…', options: [], checked: [], alternatives: [{ label: QUICK, ask: QUICK }, { label: PERSONAL, ask: PERSONAL }], altLabel: ' ', log: [],
      past: [], you: '', done: false, reload: false, debug: false, startOver: false, watch: null, catalog: null,
    });
    return draw();
  }
  const s = SETUP_QUESTIONS[setup.i];
  Object.assign(state, {
    sub: `Setup ${setup.i + 1} of ${SETUP_QUESTIONS.length}`, headline: s.q, note: s.hint,
    placeholder: 'Type your answer…', options: [], checked: [], alternatives: [{ label: 'Skip setup, just search', ask: QUICK }], altLabel: ' ', log: [],
    past: [], you: '', done: false, reload: false, debug: false, startOver: false, watch: null, catalog: null,
  });
  await draw();
}
async function setupAnswer(text) {
  if (text === QUICK || (setup.i < 0 && /^(skip|just search|quick|no)\b/i.test(text))) return startQuick();
  if (setup.i < 0) return startPersonal();
  const s = SETUP_QUESTIONS[setup.i];
  setup.answers[s.key] = /^(skip|none|no|n\/a|-)\.?$/i.test(text.trim()) ? '' : text.trim();
  setup.i++;
  if (setup.i < SETUP_QUESTIONS.length) return setupQuestion();
  const a = setup.answers;
  setup = null;
  let prefs = DEFAULT_PREFERENCES
    .replace(/^- Home: \(.*\)\.?$/m, `- Home: ${a.home || 'not given'}. Judge which theaters are closest from there.`)
    .replace(/^- Work: \(.*\)\.?$/m, `- Work: ${a.work || 'not given'}. On weekdays before ~6pm the user is usually coming from there.`)
    .replace(/^- Theaters that are out: \(.*\)\.?$/m, `- Theaters that are out: ${a.out || 'none'}.`)
    .replace(/^- People you often go with: \(.*\)\.?$/m, `- People the user often goes with: ${a.people || 'not given'}.`);
  if (a.extra) prefs = `${prefs.trimEnd()}\n\n## From setup\n- ${a.extra}\n`;
  try {
    const fm = FileManager.iCloud();
    fm.writeString(fm.joinPath(fm.documentsDirectory(), 'Seat Scout preferences.md'), prefs);
  } catch (e) { report.setupError = String(e); }
  saveSettings({ calendar: true });
  showWelcome();
  state.note = 'All set. Your answers are saved in Files › iCloud Drive › Scriptable › “Seat Scout preferences.md”: edit it anytime. Now: what do you want to see?';
  await draw();
}

// The conversation: each turn is what you typed and the answer it got.
// Earlier turns go to Claude with each new message, so "what about Saturday?"
// keeps the movie, the group and everything else from before.
const convo = [];
// Examples are for getting started: after a few searches they go away.
const SEARCHES_NAME = 'seat_scout_searches_done';
const EXPERIENCED_AFTER = 3;
const searchesDone = () => { try { return Number(Keychain.contains(SEARCHES_NAME) ? Keychain.get(SEARCHES_NAME) : 0) || 0; } catch (e) { return 0; } };
const countSearch = () => { try { Keychain.set(SEARCHES_NAME, String(searchesDone() + 1)); } catch (e) { /* not counted */ } };
// Two examples from what's playing now: a big film in a premium format, and a
// well-reviewed smaller one on a free night. A rough title, as a person would type it.
function currentExamples() {
  const c = loadCatalog();
  const films = withoutEventCopies((c && c.now) || []).map((x) => ({ t: x.title, i: infoFor(x.title) || {} }))
    .filter((x) => x.i.genre && !/\b(event|unseen|anniversary|rental|marathon)\b|\(.*\)/i.test(x.t));
  const rough = (t) => { const head = t.split(':')[0].trim(); return head.length >= 4 ? head : t; };
  const byScore = (a, b) => (b.i.rt || 0) - (a.i.rt || 0);
  const big = films.filter((x) => /sci-fi|action|superhero|adventure|fantasy/i.test(x.i.genre)).sort(byScore)[0];
  const small = films.filter((x) => x !== big && /drama|comedy|romance|documentary/i.test(x.i.genre) && !/action|superhero|sci-fi/i.test(x.i.genre)).sort(byScore)[0];
  const out = [];
  if (big) out.push(`${rough(big.t)} in Dolby, weeknights`);
  if (small) out.push(`${rough(small.t)} ${useCalendar() ? 'on my next free night' : 'Saturday afternoon'}`);
  return out.length ? out : ['Dune in 70mm, best seats, I’m flexible'];
}
function showWelcome() {
  const newcomer = searchesDone() < EXPERIENCED_AFTER;
  Object.assign(state, {
    headline: 'What do you want to see?',
    note: newcomer ? 'Add who and when if it matters. Rough titles are fine.' : '',
    placeholder: 'Movie, who, when…', debug: false, options: [], checked: [], alternatives: [], ranked: [], readBack: [],
    examples: newcomer ? currentExamples() : [],
    past: [], you: '', log: [], sub: '', done: false, reload: false, startOver: false,
    watch: watchView(), catalog: catalogView(), watchMovie: '', watchOn: false,
  });
  if (!useCalendar()) {
    state.note = newcomer ? 'Checking all Manhattan AMCs, not using your calendar. Add who and when if it matters.' : '';
    Object.assign(state, { alternatives: [{ label: PERSONAL, ask: PERSONAL }], altLabel: 'Want picks that fit your schedule?' });
  } else state.altLabel = '';
}
// A new topic: forget the conversation, keep listings and seat maps read
// recently (they still save time).
// ‹ Home: cancel whatever is running (a search, reading a message, setup) and
// go back to the home screen. Work in flight finishes quietly and is ignored.
let navEpoch = 0;
async function goHome() {
  navEpoch++;
  setup = null;
  state.sub = '';
  await startOver();
}
async function startOver() {
  attempt++; // stop anything still running
  convo.length = 0;
  picks = [];
  Object.assign(cache, { plan: null, answer: null, title: null });
  forgetSession();
  showWelcome();
  await draw();
}
async function startTurn(text) {
  if (convo.length) convo[convo.length - 1].final = true;
  convo.push({ user: text });
  report.turns = convo.map((t) => t.user);
  noteAmcPages();
  cache.plan = null;
  cache.answer = null;
  cache.title = null;
  state.past = convo.slice(0, -1).map((t) => ({ user: t.user, answer: t.answer ? t.answer.headline : '' }));
  state.you = text;
  state.watch = null;
  state.catalog = null;
  state.sub = 'Works while Scriptable is open. If you leave, reopen Seat Scout to carry on.';
  state.startOver = true;
  return search('new message');
}
function conversationSoFar() {
  const earlier = convo.slice(0, -1).map((t) => `User: ${t.user}${t.planned ? `\nPlanned before: ${JSON.stringify(t.planned)}` : ''}\nYou answered: ${t.answer ? JSON.stringify(t.answer) : '(no answer)'}`);
  const latest = convo[convo.length - 1].user;
  return `${earlier.length ? `Earlier in this conversation:\n${earlier.join('\n\n')}\n\nLatest message (a follow-up: keep everything from before that it doesn't change): ` : 'Request: '}"${latest}"`;
}

// Reload: work already done survives it. Claude's plan, each theater's
// listings and each seat map are kept, so a reload after the signal drops picks
// up where it stopped instead of starting (and paying for Claude) again.
// Tapping Reload mid-run abandons the current attempt and starts a fresh one.
const cache = { plan: null, answer: null, title: null, showtimes: {}, seats: {} };
let runCtx = null;
let attempt = 0;
const SUPERSEDED = 'superseded by reload';

// Work still running when Reload is tapped is kept, not thrown away: a page
// that's loading is waited for instead of being loaded a second time, and a
// Claude call that's slow races a fresh one, taking whichever answers first.
const inflight = {};
function track(k, p) {
  inflight[k] = p;
  const clear = () => { if (inflight[k] === p) delete inflight[k]; };
  p.then(clear, clear);
  return p;
}
function shared(k, make) { return inflight[k] || track(k, make()); }
function firstOk(ps) {
  return new Promise((res, rej) => {
    let left = ps.length;
    ps.forEach((p) => p.then(res, (e) => { if (--left === 0) rej(e); }));
  });
}
function raced(k, make) { const fresh = make(); return track(k, inflight[k] ? firstOk([inflight[k], fresh]) : fresh); }

function retryable(e) { return !/bot check|declined|authentication|invalid x-api-key|invite code|limit .* is used up|server’s Claude key/i.test(String(e)); }
async function twice(fn) {
  try { return await fn(); } catch (e) {
    if (!retryable(e)) throw e;
    await new Promise((r) => Timer.schedule(3000, false, r));
    return fn();
  }
}

async function search(trigger = 'unknown') {
  if (!runCtx || !convo.length) return;
  const mine = ++attempt;
  // What started this search, and what was still running from the one before
  // (a Reload mid-plan races a second Claude call against the first).
  if (curSearch && !curSearch.ended) curSearch.ended = `replaced by search ${perf.searches.length + 1} at ${sinceSearch()}s`;
  curSearch = { n: perf.searches.length + 1, launch: launch().n, trigger, message: convo.length, clock: clock(),
    startedAt: secs(Date.now() - t0), stillRunning: Object.keys(inflight), reused: { plan: !!cache.plan, title: !!cache.title, answer: !!cache.answer },
    phases: {}, _t: Date.now() };
  perf.searches.push(curSearch); keepLast(perf.searches);
  const me = curSearch;
  // Phases are written to this search's own record, even if a Reload has started another.
  const phase = (what) => { me.phases[what] = secs(Date.now() - me._t); };
  const finish = (how) => { if (!me.ended) { me.ended = how; me.totalSecs = secs(Date.now() - me._t); } };
  const live = () => { if (mine !== attempt) throw new Error(SUPERSEDED); };
  const step = async (line) => { live(); await say(line); };
  const { key } = runCtx;
  const turn = convo[convo.length - 1];
  const asked = conversationSoFar();
  // A reload redoes this message's search: count its thoroughness afresh.
  turn.coverage = { ...ZERO_COVERAGE };
  Object.assign(state, { watchMovie: '', watchOn: false, headline: '', note: '', options: [], ranked: [], readBack: [], examples: [], shareSel: [], checked: [], alternatives: [], altLabel: '', log: [], done: false, reload: true, debug: true });
  picks = [];
  await draw();

  try {
    if (mine > 1) await step('Reloading: keeping what was already done…');
    // Whether to use the calendar this time is Claude's call from the user's
    // words (plan.calendar "ignore"); the code then enforces it below.
    const calendarOn = useCalendar();
    if (calendarOn) await step('Reading your calendar…');
    const now = new Date();
    const calendar = calendarOn ? await readCalendar() : '';
    if (calendarOn) phase('calendar read');
    const preferences = await loadPreferences();
    phase('preferences loaded');
    if (calendarOn && /\(your neighborhood/i.test(preferences)) await say('Tip: fill in Home and Work in Files › iCloud Drive › Scriptable › “Seat Scout preferences.md” for better picks.');
    live();
    const quickNote = calendarOn ? '' : '\n\n## Quick start (overrides the above where they disagree)\n- The calendar is NOT connected: you know nothing about the user\'s schedule. Assume nothing is booked; never mention the calendar, conflicts or "free evenings".\n- Home and work are unknown: treat all theaters as equally convenient.\n- With no day named, soonest is good; give options on different days.';
    const system = `You plan movie outings for one person in New York, using their preferences${calendarOn ? ' and calendar' : ''}. Today is ${stamp(now)}.\n\n${preferences}${quickNote}\n\n${JUDGING}`;
    const IGNORE_NOTE = '\n\n## This search (overrides the above where they disagree)\n- The user asked not to use their calendar. You are not given it: assume nothing is booked; never mention the calendar, conflicts or "free evenings". Ignoring it doesn\'t make every hour equal: a midday or evening start is still more natural than 10am or late night.';
    const answerSystem = (ignore) => ignore ? `You plan movie outings for one person in New York, using their preferences. Today is ${stamp(now)}.\n\n${preferences}${IGNORE_NOTE}\n\n${JUDGING}` : system;
    const seenFormats = knownFormats();
    const theaterList = THEATERS.map((t) => {
      const k = seenFormats[t.slug];
      return `${t.slug} = ${t.name}${k && k.pages >= 2 ? ` (formats seen on ${k.pages} listing pages: ${k.formats.join(', ') || 'standard only'})` : ''}`;
    }).join('\n');

    if (!cache.plan) {
      await step('Working out when you could go… (up to a minute)');
      // Meanwhile, load the theater pages this search will probably need.
      const lastPlan = convo.slice(0, -1).reverse().find((t) => t.plan && (t.plan.days || []).length);
      const ahead = { days: guessDays(turn.user, now, calendar, { prior: lastPlan ? lastPlan.plan.days.map((d) => d.date) : [], opens: opensInText(turn.user, soonList()) }), pages: 0 };
      const guessed = { loadedWhilePlanning: ahead };
      report.steps.push(guessed);
      let planned = false;
      searchLoading = mine; // from here on, background page loads wait
      loadAhead(ahead.days.flatMap((date) => THEATERS.map((theater) => ({ date, theater }))), () => planned || mine !== attempt,
        async ({ date, theater }) => { const got = await listingsFor({ date }, theater, true); if (!got.failed) ahead.pages += 1; }).catch(() => {});
      try { cache.plan = await raced(`plan${convo.length}`, () => twice(() => askClaude(key, system,
        `${asked}\n\nTheaters:\n${theaterList}${catalogForPlan()}\n\nCalendar, next ${LOOKAHEAD_DAYS} days:\n${calendarOn ? calendar || '(no events)' : '(not connected)'}\n\n${PLANNING}\n\nPlan this search: which days, the start times they'd go to and how much each costs, the front-row rule, the priority and the depth. The user often abbreviates or misstates titles: give the official title as AMC would list it, plus aliases. If the user named one specific day, plan just that day. With no date named, look from today through the next couple of weeks. Skip days the calendar rules out, unless the calendar is a cost. If a format is required, set "format" and only list theaters that have shown it (when known). Seat Scout skips seat maps for showtimes AMC marks Sold Out, reads "Almost Full" ones later than the rest, and reads the most promising showtimes first (good seats at low cost), stopping when the depth is met; it reports exactly what it didn't read. Don't promise anything beyond that.`,
        PLAN_SCHEMA, 'high', 'plan'))); } finally { planned = true; }
      ahead.usedDays = (cache.plan.days || []).map((d) => d.date).filter((d) => ahead.days.includes(d));
    }
    const plan = cache.plan;
    phase('plan ready');
    report.plan = plan;
    turn.plan = plan;
    live();
    if (plan.askUser) {
      turn.answer = { headline: plan.askUser };
      finish('asked the user a question');
      Object.assign(state, { headline: plan.askUser, done: true, reload: false, debug: false, watchMovie: '' });
      await draw();
      return;
    }
    for (const d of plan.days || []) d.theaters = dayTheaters(d);
    // The user asked not to use the calendar (however they put it): enforced
    // here, so nothing calendar-based can creep back in.
    const ignoreCalendar = calendarOn && plan.calendar === 'ignore';
    if (ignoreCalendar) { for (const d of plan.days || []) d.clashes = []; await step('Not using your calendar for this search, as you asked.'); }
    await step(plan.summary);
    if ((plan.readBack || []).length) await step(`Reading it as: ${plan.readBack.join(' · ')}`);

    const scanned = [];
    const listings = [];
    const unopened = [];
    const checkedDays = [];
    let stopReason = '';
    const pool = []; // every showtime that fits, across all days, before any seat map is read
    let mapsOpened = 0;
    let freshMaps = 0; // seat maps actually loaded from AMC this message (reused ones are free)
    const front = { policy: plan.frontRows, rowsOut: plan.frontRowsOut };
    const depth = ['enough', 'wide', 'all'].includes(plan.depth) ? plan.depth : 'enough';
    const isDolby = (s) => (s.formats || []).includes('Dolby Cinema');
    // A good option: good seats at little cost (by this search's priority).
    const isGood = (x) => (x.seats.grade === 'Great' || x.seats.grade === 'Good') && x._cost <= 0.08;
    // Great is the top grade: once there are 3 Great seats at good times
    // (ideal or fine), an unread map is unlikely to be a better trade-off.
    const isGreat = (x) => x.seats.grade === 'Great' && x._cost <= 0.08 && /^(ideal|fine)$/.test(x.timeFit);
    let outsideTimes = 0; // showtimes of the movie at hours this search rules out
    const short = (t) => t.name.replace('AMC ', '');

    async function listingsFor(day, theater, prefetch = false) {
      const ck = `${theater.slug}|${day.date}`;
      // A prefetch is counted when its day is actually used, not twice.
      if (!prefetch) noteCoverage('theaterDays');
      const keptL = cache.showtimes[ck];
      if (keptL && Date.now() - (keptL.at || 0) < LISTINGS_FRESH_MIN * 60000) return keptL;
      try {
        cache.showtimes[ck] = { ...(await shared(`L${ck}`, () => twice(() => withPage((wv) => getShowtimes(wv, theater, day.date))))), at: Date.now() };
        try {
          const got = cache.showtimes[ck], list = loadWatch();
          const seen = [...new Set([...(got.showtimes || []).map((x) => x.movie), ...(got.headings || [])])];
          const next = list.length ? watchNoteListings(list, seen, day.date, theater.name) : list;
          if (next !== list) saveWatch(next);
        } catch (e) { /* the list is a nicety: never stop a search for it */ }
        return cache.showtimes[ck];
      } catch (e) {
        if (!prefetch) noteCoverage('theaterDaysFailed');
        if (!retryable(e)) throw e;
        // One slow theater doesn't sink the search: skip it and say so.
        return { failed: String(e.message || e), showtimes: [], runtimes: {}, headings: [] };
      }
    }
    async function seatsFor(s, freshMin = SEAT_MAP_FRESH_MIN) {
      // Seats sell: a recently read seat map is reused, older ones are read again.
      const kept = cache.seats[s.id];
      noteCoverage('seatMapsChecked');
      if (kept && Date.now() - (kept.at || 0) < freshMin * 60000) { noteCoverage('seatMapsReused'); return kept; }
      freshMaps++;
      try {
        const r = await shared(`S${s.id}`, () => twice(() => withPage(async (wv) => {
          const got = await getSeats(wv, s.id);
          if (got.error) throw new Error(got.error); // a half-loaded page: try once more
          return got;
        })));
        cache.seats[s.id] = { ...r, at: Date.now() };
        return r;
      } catch (e) {
        if (String(e).includes(SUPERSEDED)) throw e;
        noteCoverage('seatMapsFailed');
        return { error: String(e.message || e) };
      }
    }

    // After the first day: the movie's own page, where it has proved itself.
    let route = null; // { form, covered, pages, dayIds }
    const theatersOf = (day) => day.theaters.map((slug) => THEATERS.find((t) => t.slug === slug)).filter(Boolean);
    const anchorOf = (theaters) => theaters.find((t) => ALWAYS_CHECK.includes(t.slug)) || theaters[0];
    const routeOpen = (known) => moviePageOn() && plan.days.length >= 2 && !(known.failedAt && Date.now() - known.failedAt < MOVIE_PAGE_RETRY_H * 3600000);
    const routeLikely = () => { const known = loadMoviePage(); return known.form != null && routeOpen(known); };
    async function openRoute(day, theaters, results) {
      const known = loadMoviePage();
      if (!routeOpen(known)) return;
      const pages = [], truth = {}, dayIds = new Set();
      results.forEach((g, i) => {
        if (g.failed) return;
        const own = truth[theaters[i].slug] = g.showtimes.filter(isMovie);
        own.forEach((x) => { dayIds.add(x.id); ((g.pages || {})[x.slug] || []).forEach((id) => { if (!pages.some((p) => p.id === id)) pages.push({ id, slug: x.slug, movie: x.movie }); }); });
      });
      if (!pages.length || pages.length > 3) return;
      const prove = proveMoviePage(pages, day.date, truth, known.form == null);
      // The very first time, finding the address runs behind this search, not in its way.
      const found = known.form == null ? (prove.catch(() => {}), null) : await prove.catch(() => null);
      if (found) route = { ...found, pages, dayIds };
    }
    async function listingsForDay(day, theaters) {
      const each = () => Promise.all(theaters.map((t) => listingsFor(day, t)));
      if (!route) return each();
      const anchor = anchorOf(theaters);
      const [own, shows] = await Promise.all([listingsFor(day, anchor), moviePageShows(route.pages, day.date, route.form).catch((e) => ({ error: String(e.message || e) }))]);
      const mine = own.failed ? [] : own.showtimes.filter(isMovie);
      // A listing of this movie that wasn't there on the first day isn't on the pages read here.
      const extra = mine.some((x) => !((own.pages || {})[x.slug] || []).every((id) => route.pages.some((p) => p.id === id)));
      const why = shows.error || (own.failed ? `${anchor.slug} didn't load` : extra ? 'a new listing of the movie' : dayProblem(shows, anchor.slug, mine, route.dayIds));
      report.steps.push({ day: day.date, moviePage: why ? `not used: ${why}` : `used, checked against ${anchor.slug}` });
      if (why) return each();
      return Promise.all(theaters.map((t) => {
        if (t === anchor) return own;
        if (!route.covered.includes(t.slug)) return listingsFor(day, t);
        noteCoverage('theaterDays');
        return { showtimes: shows.filter((x) => x.theater === t.slug), runtimes: route.runtimes, headings: [] };
      }));
    }

    // Title matching ignores case, accents and punctuation ("behemoth" finds
    // "Behemoth!"), against the official title, its aliases, or the title the
    // user turned out to mean.
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    const names = () => {
      const all = (cache.title ? [cache.title] : [plan.movie, ...(plan.aliases || [])]).map(norm).filter(Boolean);
      const long = all.filter((n) => n.length >= 4);
      return long.length ? long : all;
    };
    const isMovie = (s) => {
      const t = ` ${norm(s.movie)} ${norm(s.slug)} `;
      return names().some((n) => t.includes(` ${n} `)); // whole words only
    };
    let titleTries = 0;

    // ---- Seat maps, efficiently ----
    // Each seat map is an AMC page load, so they're read in order of how likely
    // the show is to have good seats, and only as many as the goal needs:
    //   Pass 1: the most promising few. Stop if the goal is met.
    //   Pass 2: deeper, still most promising first, skipping shows whose room
    //           was all but sold out on the same day. Stop when the goal is met.
    //   The rest only when the user asks ("Check the N not read").
    // "Promising" starts from when the show is (weekday daytime and late shows
    // beat weekend evenings; further out beats this week; holiday weeks are
    // busy) and learns from every map read: a room that's 97% sold at 4pm is
    // likely similar at 12:30pm that day, an open matinee lifts similar shows.
    const HOLIDAYS = /-(12-2[4-9]|12-3[01]|01-0[1-3])$/;
    const todayMs = new Date(new Date().toDateString()).getTime();
    function likelihood(c) {
      const dt = dateAt(c.day, '12:00'), dow = dt.getDay(), m = mins(c.start);
      const weekend = dow === 0 || dow === 6, friSat = dow === 5 || dow === 6;
      let v = 0;
      if (!weekend && m < 16 * 60) v += 2;            // weekday daytime
      if (m >= 22 * 60 || m < 4 * 60) v += 1.5;        // late shows
      if (friSat && m >= 17 * 60 && m < 22 * 60) v -= 2; // Friday/Saturday evening
      if (dow === 0 && m >= 12 * 60 && m < 19 * 60) v -= 1;
      v += Math.min(28, Math.max(0, (dt.getTime() - todayMs) / 86400000)) / 7; // up to +4 further out
      if (HOLIDAYS.test(c.day)) v -= 1.5;
      // Learned: how open the same room (same seat count, same theater) was.
      // Same room ~ same theater and same format (a 70mm show is always in the 70mm room).
      const room = scanned.filter((x) => x._room === roomOf(c));
      const same = room.filter((x) => x._day === c.day);
      const slot = room.filter((x) => x._start === c.start); // the same showtime on other days
      const open = (xs) => xs.reduce((n, x) => n + x._q, 0) / xs.length; // 0 = nothing usable, up to 1 = great seats
      if (same.length) v += (open(same) - 0.25) * 6;
      if (slot.length) v += (open(slot) - 0.25) * 6;
      if (!same.length && !slot.length && room.length) v += (open(room) - 0.25) * 4;
      v -= c.cost * 8;                                  // what this time, day and theater cost the user
      if (c.avail === 'Nearly full') v -= 1.5;          // AMC says Almost Full: fewer seats, not none
      return v;
    }
    const roomOf = (c) => `${c.theater.slug}|${(c.formats || []).join('/') || 'standard'}`;
    // Goal: good options on 3 different days (or as many days as were planned);
    // wide searches: 3 good options on any days; "all": every one is read.
    const goalMet = () => depth === 'all' ? false : depth === 'wide' ? scanned.filter(isGreat).length >= 3
      : new Set(scanned.filter(isGood).map((x) => x._day)).size >= Math.min(3, new Set(pool.map((c) => c.day)).size);
    async function readOne(c, freshMin) {
      const seatsRead = await seatsFor(c, freshMin);
      const was = scanned.findIndex((x) => x.showtimeId === c.id);
      if (was >= 0) scanned.splice(was, 1); // read again: replace the older result
      const a = seatsRead.error ? null : analyze(seatsRead.seats, plan.groupSize || 1, { ...front, immersive: /imax|70\s*mm/i.test(`${(c.formats || []).join(' ')} ${c.section || ''} ${plan.format || ''}`) });
      // Named, because maps in a batch finish in any order.
      report.steps.push({ seatmap: c.id, show: `${c.label} ${prettyTime(c.start)} ${short(c.theater)}${c.avail ? ` (AMC: ${c.avail})` : ''}`, s: sinceSearch(), seats: seatsRead.seats ? seatsRead.seats.length : 0, open: a ? a.openUsable : undefined, furthestOpenBack: a ? a.furthestOpenBack : undefined, grade: a ? a.grade : undefined, error: seatsRead.error });
      // End time is computed, not guessed: AMC's runtime (this listing, another
      // theater's, or its movie lists; the plan's estimate only if none has it)
      // plus ~25 minutes of trailers after the listed start.
      const pageRt = parseRuntime(c.runtimeText) || amcRuntime(c.movie, c.slug, Object.values(cache.showtimes || {}), [loadCatalog()]);
      const rt = pageRt || plan.runtimeMinutes || 120;
      scanned.push({
        showtimeId: c.id, day: `${c.label} (${c.day})`, listedStart: prettyTime(c.start), theater: c.theater.name,
        movie: c.movie, formats: c.formats, timeFit: c.fit, dayFit: c.dayFit, clash: c.clash || undefined, cost: c.cost,
        value: a && a.best && a.best.length ? valueOf(a.best[0].score, c.cost, a.best[0].grade) : null, runtimeMinutes: rt, runtimeFrom: pageRt ? 'AMC' : 'estimate',
        endsAt: endOf(c.start, rt), _end: { text: endOf(c.start, rt), estimated: !pageRt },
        seats: a || { error: seatsRead.error || 'could not read seats' },
        _pick: { movie: c.movie, theater: c.theater.name, start: dateAt(c.day, c.start), slug: c.slug, runtime: rt, runtimeFrom: pageRt ? 'AMC' : 'estimate', url: `${BASE}/showtimes/${c.id}/seats` },
        _c: c, _at: (cache.seats[c.id] || {}).at || Date.now(), _day: c.day, _start: c.start, _theater: c.theater.slug, _room: roomOf(c), _seatCount: seatsRead.seats ? seatsRead.seats.length : 0, // _q: how open the room was for this search: 0 = nothing usable, low = only Poor seats (e.g. the front rows), up to 1 = great seats.
        _q: a && a.best && a.best.length ? (a.best[0].grade === 'Poor' ? 0.15 : 0.5 + a.best[0].score / 2) : 0, _cost: c.cost,
        _seat: a && a.best && a.best.length ? a.best[0].score - (GRADE_COST[a.best[0].grade] || 0) : null, _parts: c._parts || { time: 0, day: 0, place: 0 },
        _format: plan.dolby === 'preferred' && !(c.formats || []).includes('Dolby Cinema') ? 0.08 : 0,
      });
    }
    async function readSeatMaps(all) {
      // Depth "all" (the user asked for everything, or for the ones not read): nothing is guessed away.
      const budgets = depth === 'all' ? [MAX_SEATMAPS_ALL] : depth === 'wide' ? [15, MAX_SEATMAPS_ALL - 15] : [12, MAX_SEATMAPS - 12];
      let left = [...all], pass = 0;
      const guessedFull = [];
      for (const budget of budgets) {
        pass++;
        if (pass > 1 && goalMet()) break;
        const start = freshMaps;
        while (left.length && freshMaps - start < budget && mapsOpened < MAX_SEATMAPS_ALL * 4) {
          if (pass === 1 && goalMet()) break;
          left.forEach((c) => { c._score = likelihood(c); });
          left.sort((x, y) => y._score - x._score);
          // Pass 2 drops shows whose room had no good seats (Great or Good) at other times that day, or at this time on other days.
          if (pass > 1 && depth !== 'all') {
            left = left.filter((c) => {
              const same = scanned.filter((x) => x._room === roomOf(c) && x._day === c.day);
              const slot = scanned.filter((x) => x._room === roomOf(c) && x._start === c.start);
              // Only when the maps read are clearly one room (same seat count):
              // a multiplex shows one format in several rooms.
              const oneRoom = (xs) => new Set(xs.map((x) => x._seatCount)).size === 1;
              const why = same.length >= 2 && oneRoom(same) && same.every((x) => x._q < 0.5) ? 'same room had no good seats at other times that day'
                : slot.length >= 3 && oneRoom(slot) && slot.every((x) => x._q < 0.5) ? `this showtime had no good seats on ${slot.length} other days` : '';
              if (why) guessedFull.push({ c, why });
              return !why;
            });
            if (!left.length) break;
          }
          const batch = left.splice(0, POOL_SIZE);
          mapsOpened += batch.length;
          await step(`Seat maps${budgets.length > 1 ? ` (pass ${pass})` : ''}: ${batch.map((c) => `${c.label.split(' ')[0]} ${c.day.slice(5).replace('-', '/')} ${prettyTime(c.start)} ${short(c.theater)}`).join(' · ')}…`);
          await Promise.all(batch.map(readOne));
          live();
        }
      }
      for (const { c, why } of guessedFull) unopened.push(`${c.label} ${prettyTime(c.start)} ${c.theater.name} (not read: ${why})`);
      for (const c of left) unopened.push(`${c.label} ${prettyTime(c.start)} ${c.theater.name} (not read: ${goalMet() ? (depth === 'wide' ? 'already had 3 Great seats, the top grade' : 'already had good options') : 'lower odds, beyond this search’s seat-map budget'})`);
      return { passes: pass, guessedFull: guessedFull.length };
    }

    searchLoading = mine; // from here on, background page loads wait
    for (const [di, day] of plan.days.entries()) {
      const label = `${wk(dateAt(day.date, '12:00'))} ${day.date.slice(5).replace('-', '/')}`;
      const theaters = day.theaters.map((slug) => THEATERS.find((t) => t.slug === slug)).filter(Boolean);

      // 1. All of the day's theater listings at once.
      await step(`${label}: listings at ${theaters.map(short).join(', ')}…`);
      const loading = listingsForDay(day, theaters);
      // The next day's pages line up behind this day's, so no hidden browser
      // sits idle. If the movie's own page is about to cover some theaters,
      // only the ones it can't are loaded now.
      const next = plan.days[di + 1];
      if (next && !route) {
        const covered = routeLikely() ? loadMoviePage().covered || [] : [];
        theatersOf(next).filter((t) => t === anchorOf(theatersOf(next)) || !covered.includes(t.slug)).forEach((t) => listingsFor(next, t, true).catch(() => {}));
      }
      const results = await loading;
      phase(`listings ${day.date}`);
      live();
      if (results.length && results.every((g) => g.failed)) {
        throw new Error(`Couldn't load AMC's listings for ${label} (${results[0].failed}).`);
      }

      // Settle the title once, on the first day with listings: the most likely
      // match among what AMC actually shows. One clear word match is taken as
      // is; no match, or several different titles matching, goes to Claude,
      // which handles shortenings, typos and missing subtitles or numbers.
      const matched = [...new Set(results.flatMap((g) => g.showtimes.filter(isMovie).map((s) => s.movie)))];
      if (!cache.title && matched.length === 1) cache.title = matched[0];
      if (!cache.title && titleTries < 2) {
        const titles = [...new Set(results.flatMap((g) => g.showtimes.map((s) => s.movie)))];
        if (titles.length) {
          titleTries++;
          await step(matched.length
            ? `“${plan.movie}” could be ${matched.map((t) => `“${t}”`).join(' or ')}: picking the likeliest…`
            : `No “${plan.movie}” by that name on AMC for ${label}: finding the likeliest match…`);
          const pick = await raced(`title${convo.length}`, () => twice(() => askClaude(key, system,
            `${asked}\n\nThe user means the movie "${plan.movie}" (also: ${(plan.aliases || []).join(', ') || 'none'}). They often shorten, misspell or misremember titles, or leave out a subtitle or number.${matched.length ? ` These titles matched their words: ${matched.join('; ')}.` : ''} These are all the titles AMC lists at the checked theaters on ${day.date}:\n${titles.map((t) => `- ${t}`).join('\n')}\n\nWhich one did they most likely mean? Give its exact text from the list. Return an empty string only if none of them could reasonably be the movie they mean.`,
            TITLE_SCHEMA, 'low', 'title')));
          live();
          if (pick.title && titles.includes(pick.title)) {
            cache.title = pick.title;
            await step(`Matched “${plan.movie}” to AMC’s “${pick.title}”.`);
          } else {
            await step(`“${plan.movie}” isn’t on AMC’s listings for ${label}.`);
          }
          phase('title matched');
        }
      }

      // Start loading what comes next while this day is worked through: the
      // movie's page and one theater for every day left, or else the next day's theaters.
      if (di === 0) {
        await openRoute(day, theaters, results);
        live();
        if (route) {
          route.runtimes = Object.assign({}, ...results.map((g) => g.runtimes || {}));
          for (const d of plan.days.slice(1)) {
            listingsFor(d, anchorOf(theatersOf(d)), true).catch(() => {});
            moviePageShows(route.pages, d.date, route.form).catch(() => {});
            theatersOf(d).filter((t) => t !== anchorOf(theatersOf(d)) && !route.covered.includes(t.slug)).forEach((t) => listingsFor(d, t, true).catch(() => {}));
          }
        }
      }
      if (!route && plan.days[di + 1]) theatersOf(plan.days[di + 1]).forEach((t) => listingsFor(plan.days[di + 1], t, true).catch(() => {}));

      const candidates = [];
      results.forEach((got, ti) => {
        const theater = theaters[ti];
        if (got.failed) {
          listings.push({ day: day.date, theater: theater.slug, notChecked: `page didn't load: ${got.failed}` });
          report.steps.push({ day: day.date, theater: theater.slug, failed: got.failed });
          state.log.push(`${label} · ${short(theater)}: didn't load, skipped`);
          return;
        }
        const shows = got.showtimes.filter(isMovie);
        // Hours this search rules out (no time band, or outside the calendar's window) aren't read.
        const inWindow = shows.filter((s) => showCost(plan, day, s).fit !== 'never');
        outsideTimes += shows.length - inWindow.length;
        const wantFormat = norm(plan.format || '');
        const inFormat = (x) => !wantFormat || norm(`${(x.formats || []).join(' ')} ${x.section || ''}`).includes(wantFormat);
        const fits = (plan.dolby === 'required' ? inWindow.filter(isDolby) : inWindow).filter(inFormat);
        const listing = {
          day: day.date, theater: theater.slug, movie: shows.length ? shows[0].movie : undefined,
          found: shows.length, inWindow: inWindow.length, fit: fits.length,
          listed: shows.map((s) => `${s.start} ${s.formats.join('/') || 'standard'}${s.section ? ` [${s.section}]` : ''}${s.avail ? ` (${s.avail}: «${s.availWhy || ''}»)` : ''}`),
          moviesOnPage: shows.length ? undefined : got.headings, error: got.error,
          note: got.notAnnounced ? 'AMC lists no showtimes at all for this day yet (not on sale yet)' : undefined,
        };
        listings.push(listing);
        report.steps.push(listing);
        const dolbyNote = plan.dolby === 'required' ? `, ${fits.length} Dolby` : '';
        state.log.push(`${label} · ${short(theater)}: ${shows.length ? `${inWindow.length} of ${shows.length} showtimes at times you'd go${dolbyNote}` : got.notAnnounced ? 'no showtimes on AMC yet' : 'not showing it'}`);
        // What each showtime costs: its time band, the day, the theater's place in the list.
        for (const s of fits) {
          noteCoverage('showtimesFit');
          // Sold Out is final: no seat map. "Almost Full" can still hold a good
          // seat (especially for one person), so it is read, just later.
          if (s.avail === 'Sold out') {
            noteCoverage('soldOutSkipped');
            unopened.push(`${label} ${prettyTime(s.start)} ${theater.name} (AMC marks it ${s.avail.toLowerCase()}; seats not checked)`);
            continue;
          }
          const { fit, cost, clash, parts } = showCost(plan, day, s, ti);
          candidates.push({ ...s, day: day.date, label, theater, runtimeText: (got.runtimes || {})[s.slug] || '', fit, dayFit: day.fit, cost, clash, _parts: parts });
        }
      });
      await draw();
      checkedDays.push(day.date);
      pool.push(...candidates);
    }

    // 2. Seat maps, most promising first, in passes (see readSeatMaps).
    phase('seat maps started');
    const passInfo = await readSeatMaps(pool);
    phase('seat maps done');
    // 3. Before choosing: the front-runners are read again if their maps are
    // more than a couple of minutes old (from earlier in this run, a follow-up
    // or a reopened session), so a recommended seat is one that's still open.
    const stale = scanned.filter((x) => x.value != null && Date.now() - x._at > PICK_FRESH_MIN * 60000)
      .sort((p, q) => q.value - p.value).slice(0, 6).map((x) => x._c);
    if (stale.length) {
      await step(`Re-checking the ${stale.length} best seat map${stale.length === 1 ? '' : 's'} so the seats are still open…`);
      for (let k = 0; k < stale.length; k += POOL_SIZE) { await Promise.all(stale.slice(k, k + POOL_SIZE).map((c) => readOne(c, PICK_FRESH_MIN))); live(); }
    }
    searchPagesDone(mine);
    const notChecked = plan.days.map((d) => d.date).filter((d) => !checkedDays.includes(d));
    // What was really read, counted here and not left to Claude: shown on the
    // screen as is, so the app never implies it checked more than it did.
    const notReadList = unopened.filter((u) => / \(not read:/.test(u));
    const notRead = notReadList.length, skippedFull = unopened.length - notRead;
    const complete = !notRead && !notChecked.length;
    const coverageLine = `Read ${scanned.length} of ${scanned.length + unopened.length} matching showtimes${skippedFull ? ` (${skippedFull} skipped: AMC marks them sold out)` : ''}${notChecked.length ? `; ${notChecked.length} planned day${notChecked.length === 1 ? '' : 's'} not checked (${notChecked.map((d) => d.slice(5).replace('-', '/')).join(', ')})` : ''}${scanned.length && complete && !skippedFull ? ': all of them' : ''}.${outsideTimes ? ` ${outsideTimes} more at hours this search rules out${plan.calendar === 'cost' || depth === 'all' || plan.priority === 'seats' ? '' : ' or that clash with your calendar'}.` : ''}`;

    // Which read showtimes another one beats on every count: never worth offering.
    const rated = scanned.filter((x) => x._seat != null);
    beatenBy(rated.map((x) => ({ id: x.showtimeId, seat: x._seat, ...x._parts, format: x._format || 0 })))
      .forEach((b, i) => { const by = b && rated.find((x) => x.showtimeId === b); rated[i].beatenBy = by ? `${by.day} ${by.listedStart} ${by.theater}` : undefined; });
    const beatenCount = rated.filter((x) => x.beatenBy).length;
    report.frontier = { read: rated.length, beaten: beatenCount };
    await step(`Read ${mapsOpened} seat map${mapsOpened === 1 ? '' : 's'}. Choosing…`);
    if (!cache.answer) {
      const forClaude = scanned.map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !k.startsWith('_'))));
      cache.answer = await raced(`answer${convo.length}`, () => twice(() => askClaude(key, answerSystem(ignoreCalendar),
        `${asked}\n\nYour plan: ${JSON.stringify({ ...plan, askUser: undefined })}${cache.title ? `\n\nOn AMC the movie is listed as "${cache.title}": use that title.` : ''}\n\nCalendar around the checked days:\n${ignoreCalendar ? '(the user asked not to use it)' : calendarOn ? calendarNear(calendar, checkedDays) || '(no events)' : '(not connected)'}\n\nWhat AMC showed (only showtimes at times the plan allows had their seat maps read; "best" lists the best blocks of ${plan.groupSize} seats together under the plan's front-row rule (${plan.frontRows}${plan.frontRowsOut ? `, first ${plan.frontRowsOut} rows out` : ''}); "value" = best seat score minus "cost" (time, day, theater, by priority "${plan.priority}"); "openUsable" counts open non-accessibility seats and "furthestOpenBack" is how far back the furthest one is):\n${JSON.stringify(forClaude)}\n\nEvery showtime listed at each theater and day that was checked (time, format from AMC's labels, [section label]):\n${JSON.stringify(listings)}\n\nDays in the plan that were NOT checked: ${notChecked.length ? `${notChecked.join(', ')} (${stopReason})` : 'none'}.${plan.dolby === 'required' ? ' Only Dolby showtimes had their seat maps read.' : ''}\n\nShowtimes that fit but whose seat maps were NOT read (reason in brackets): ${unopened.length ? unopened.join('; ') : 'none'}. You may mention one as a fallback, but say its seats weren't checked.${listings.length && listings.every((l) => !l.found) ? '\n\nThe movie is on NONE of the listings read: it may not be playing yet, or any more. Say that plainly in the headline; never imply other days or times would have it unless the data shows it.' : ''}\n\nCoverage, counted by the app: ${coverageLine} Never say or imply that everything was checked unless this says "all of them". If something wasn't read, say what in "checked".\n\nGive the answer. Use only showtimeIds from the list above. "endsAt" is when they walk out (listed start + ~25 min of trailers + the runtime): use it for calendar fit and how late they get out. The user reads this at a glance on a phone: keep every field as short as its description says, and don't repeat in the note what the cards already show.`,
        ANSWER_SCHEMA, 'medium', 'answer')));
    }
    live();
    const answer = cache.answer;
    phase('answer ready');
    finish('answer');
    countSearch();
    report.answer = answer;
    report.steps.push({ at: `${Math.round((Date.now() - t0) / 1000)}s`, s: sinceSearch(), status: 'answer ready' });

    const cards = [];
    for (const o of answer.options.slice(0, 3)) {
      const s = scanned.find((x) => x.showtimeId === o.showtimeId);
      if (!s) continue;
      // Seats to pre-select: Claude's pick if it's one of the blocks actually
      // read from the map, otherwise the best block.
      const blocks = (s.seats && s.seats.best) || [];
      const same = (b) => b.ids.join() === (o.seatIds || []).join();
      const block = blocks.find(same) || blocks[0];
      cards.push({
        pick: { ...s._pick, seats: block ? block.ids : [] },
        option: { ...o, showtimeId: undefined, seatIds: undefined, added: false,
          out: `${s._end.estimated ? '~' : ''}${s._end.text}`,
          view: block ? { grade: block.grade, pos: block.pos, n: block.ids.length } : null },
      });
    }
    // Claude's order weighs the day and the seats together; Poor seats never
    // rank above Great or Good ones.
    const rank = (c) => ({ Great: 0, Good: 0, Poor: 1 })[c.option.view ? c.option.view.grade : 'Poor'];
    cards.sort((a, b) => rank(a) - rank(b));
    for (const c of cards) { picks.push(c.pick); state.options.push(c.option); }
    // Wide and "all" searches: every seat map read, best value first (seats
    // minus what the time and day cost), each tappable to Reserve.
    if (depth !== 'enough') {
      const all = scanned.map((x) => ({ x, b: x.seats && x.seats.best && x.seats.best[0] }));
      all.sort((p, q) => (q.b ? q.x.value : -9) - (p.b ? p.x.value : -9));
      state.ranked = all.map(({ x, b }) => {
        const when = `${x.day.replace(/ \(.*\)$/, '')} ${x.listedStart}${x.formats && x.formats.length ? ` ${x.formats.join('/')}` : ''}`;
        if (!b) { const why = x.seats && x.seats.grade ? x.seats.grade : 'seats not read'; return { t: `${when}: ${why}`, when, sub: why }; }
        picks.push({ ...x._pick, seats: b.ids });
        const costs = [x.clash ? `clashes with ${x.clash}` : '', FIT_WORDS[x.timeFit], x.dayFit === 'tight' ? 'tight day' : '', b.front ? 'front rows' : ''].filter(Boolean);
        return { t: `${b.grade} · ${when} · ${b.seats} (${b.back} back)${costs.length ? ` · ${costs.join(', ')}` : ''}`, i: picks.length - 1,
          g: b.grade, when, sub: `${b.seats.replace(/, seats? /, ' ')} · ${b.back} back${costs.length ? ` · ${costs.join(', ')}` : ''}` };
      });
    }
    turn.answer = { headline: answer.headline, note: answer.note, options: state.options.map(optText),
      ranked: (state.ranked || []).slice(0, 12).map((r) => r.t) };
    // What this search assumed, so a follow-up keeps it unless the user changes it.
    turn.planned = { priority: plan.priority, calendar: plan.calendar, weekdayTimes: plan.weekdayTimes, weekendTimes: plan.weekendTimes, frontRows: plan.frontRows, frontRowsOut: plan.frontRowsOut, format: plan.format, groupSize: plan.groupSize, depth, theatersOut: [...new Set((plan.days || []).flatMap((d) => d.theatersOut || []))], readBack: plan.readBack };
    const foundAny = listings.reduce((n, l) => n + (l.found || 0), 0);
    const facts = {
      movie: cache.title || plan.movie, found: foundAny,
      inWindow: listings.reduce((n, l) => n + (l.inWindow || 0), 0), fit: listings.reduce((n, l) => n + (l.fit || 0), 0),
      good: state.options.filter((o) => o.view && /Great|Good/.test(o.view.grade)).length,
      theatersChecked: new Set(listings.map((l) => l.theater)).size, allTheaters: THEATERS.length,
      onList: watchFind(loadWatch(), cache.title || plan.movie) >= 0,
      opens: ((catalogInfo(cache.title || plan.movie) || {}).release) || '',
    };
    report.broadenFacts = facts;
    const weak = !facts.good;
    const alternatives = weak ? mergeChips(broadenChips(plan, facts), answer.alternatives || []) : (answer.alternatives || []);
    if (!complete) {
      const rest = [...notReadList.map((u) => u.replace(/ \(not read:.*\)$/, '')), ...notChecked.map((d) => `all of ${d}`)];
      alternatives.unshift({ label: `Check the ${rest.length} not read`, ask: `Read every showtime you skipped or guessed was full, no guessing, same settings: ${rest.slice(0, 40).join('; ')}` });
    }
    const coverNote = whyThese({ read: rated.length, beaten: beatenCount, notReadList, notChecked, picks: state.options });
    Object.assign(state, { headline: answer.headline, note: [coverNote, answer.note].filter(Boolean).join(' '), readBack: plan.readBack || [], altLabel: weak ? 'Broaden the search' : '', checked: [foundAny || !listings.length ? coverageLine : `Not on any listing: ${listings.length} theater-days checked.`, ...(answer.checked || [])], alternatives: alternatives.slice(0, 5), log: [], sub: '', done: true, reload: false, debug: true });
    (report.coverage = report.coverage || {}).lastSearch = coverageLine;
    syncWatchState();
    await draw();
  } catch (e) {
    if (String(e).includes(SUPERSEDED)) return; // a newer attempt owns the screen
    finish(`error: ${String(e.message || e).slice(0, 120)}`);
    // The invite code was turned down: ask for the new one right here, then carry on.
    if (/invite code/i.test(String(e)) && isInviteCode(key) && rejectedCodes().includes(normCode(key))) {
      const fresh = await getKey('That invite code isn’t valid anymore. Paste the new code you were sent.');
      if (fresh && normCode(fresh) !== normCode(key)) { runCtx.key = fresh; return search('new invite code'); }
    }
    report.error = String(e);
    const lost = retryable(e);
    Object.assign(state, {
      headline: lost ? 'Lost the connection' : 'Something went wrong',
      note: `${e.message || e}${lost ? ' Tap Reload when you have signal: finished steps are kept, so it picks up where it stopped.' : ''}`,
      debug: true, done: true, reload: true,
    });
    await draw();
    Pasteboard.copy(debugReport());
  } finally { searchPagesDone(mine); }
}

// If the results screen can't draw, show the answer in plain alerts instead.
async function fallbackAnswer() {
  const a = new Alert();
  a.title = state.headline || 'Seat Scout';
  const lines = state.options.map((o, i) => `${i + 1}. ${optText(o)}`);
  if (state.note) lines.push(state.note);
  if (report.error) lines.push('The debug report is copied: paste it to Claude.');
  a.message = lines.join('\n\n');
  state.options.forEach((o, i) => a.addAction(`Add #${i + 1} to calendar`));
  a.addCancelAction('Done');
  const choice = await a.presentAlert();
  if (choice >= 0) await addToCalendar(choice);
}

await run();
Script.complete();
