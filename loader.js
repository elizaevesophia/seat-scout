// Seat Scout loader. Paste this into Scriptable once; it fetches the latest
// Seat Scout from GitHub each time you open it, so updates arrive on their own.
// No signal? It runs the copy it saved last time.
//
// What it runs: https://github.com/elizaevesophia/seat-scout/blob/main/seat-scout.js
// Seat Scout reads AMC's seat maps (and, if you choose, your calendar) on this
// phone and asks Claude to pick seats. It never buys anything.

const SOURCE = 'https://raw.githubusercontent.com/elizaevesophia/seat-scout/main/seat-scout.js';
// Filled in by your install link; saved to the keychain, then cleared below.
const INVITE = '';

if (INVITE && !Keychain.contains('seat_scout_anthropic_key')) Keychain.set('seat_scout_anthropic_key', INVITE);
// Pasted into a new "Untitled Script"? Save it as "Seat Scout" instead,
// without the invite code in it.
if (/^Untitled Script/.test(Script.name())) {
  for (const make of [() => FileManager.iCloud(), () => FileManager.local()]) {
    try {
      const f = make();
      const me = f.joinPath(f.documentsDirectory(), `${Script.name()}.js`);
      const target = f.joinPath(f.documentsDirectory(), 'Seat Scout.js');
      if (!f.fileExists(me) || f.fileExists(target)) continue;
      f.writeString(target, f.readString(me).replace(/^const INVITE = '[^']*';/m, "const INVITE = '';"));
      f.remove(me);
      break;
    } catch (e) { /* iCloud off: try this phone's folder */ }
  }
}

const fm = FileManager.local();
const saved = fm.joinPath(fm.documentsDirectory(), 'seat-scout-latest.js');
let code = null;
try {
  const req = new Request(`${SOURCE}?t=${Date.now()}`);
  req.timeoutInterval = 8;
  const text = await req.loadString();
  if (req.response.statusCode === 200 && text.includes('const VERSION')) {
    code = text;
    fm.writeString(saved, code);
  }
} catch (e) { /* offline: use the saved copy */ }
if (!code && fm.fileExists(saved)) code = fm.readString(saved);

if (code) {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  await new AsyncFunction(code)();
} else {
  const a = new Alert();
  a.title = 'Seat Scout';
  a.message = 'Couldn’t download Seat Scout. Check your connection and open it again.';
  a.addAction('OK');
  await a.presentAlert();
  Script.complete();
}
