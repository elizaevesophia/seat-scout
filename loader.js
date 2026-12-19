// Seat Scout loader. Paste this into Scriptable once; it fetches the latest
// Seat Scout from GitHub each time you open it, so updates arrive on their own.
// No signal? It runs the copy it saved last time.
//
// What it runs: https://github.com/elizaevesophia/seat-scout/blob/main/seat-scout.js
// Seat Scout reads your calendar and AMC's seat maps on this phone and sends
// them to Claude (with your own API key) to pick seats. It never buys anything.

const SOURCE = 'https://raw.githubusercontent.com/elizaevesophia/seat-scout/main/seat-scout.js';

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
