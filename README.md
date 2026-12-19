# Seat Scout for iPhone

Type the movie, get the best AMC seats that fit your calendar. Runs in
[Scriptable](https://apps.apple.com/app/scriptable/id1405459188) on your iPhone:
your calendar and AMC's seat maps are read on the phone, and Claude (with your
own Anthropic API key) weighs the options against your preferences. It never
buys anything: **Reserve** opens AMC's seat page with the seats selected, and
you tap Continue yourself.

## Install
1. Install Scriptable from the App Store.
2. In Scriptable, tap **+**, paste the contents of [`loader.js`](loader.js), and
   name the script **Seat Scout**.
3. Run it. The first time, it asks for an Anthropic API key
   ([platform.claude.com](https://platform.claude.com) → API keys) and for
   calendar access. The key stays in your phone's keychain.
4. Fill in your details in **Files › iCloud Drive › Scriptable › Seat Scout
   preferences.md** (home, work, theaters you never want, who you go with).

The loader downloads the latest `seat-scout.js` from this repository each time
it opens, so you get updates without re-pasting. It keeps the last copy for
when you have no signal.

## Cost
Each search makes two Claude calls, roughly 25-50¢ depending on how wide the
search is.

## Privacy
Your calendar, preferences and API key stay on your phone and go only to
Anthropic's API (for the Claude calls) and AMC's website (to read listings).
