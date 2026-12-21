// Starts the app as it was built and has it read a battle, as a player's first start does. The packaged app finds its page,
// the replay engine and the parser data in other places than the one run from source (app.isPackaged in main.js), and
// every other test runs from source. The release workflow publishes nothing unless this passes.
//
//   npm install --no-save playwright          (it needs no browser)
//   node tools/ui/packaged.js "dist/win-unpacked/Deck Log.exe" [where the build should fetch parser data from]
//
// It has a profile and a replay folder of its own, both thrown away, and no network. Exits with 1 when something is wrong.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..'), REPLAYS = path.join(ROOT, 'test', 'replays');
const BATTLE = 'random-15.11';            // the test battle it reads; what it must come to is in the file beside it
const NOWHERE = 'http://127.0.0.1:9';     // nothing answers there

async function main([exe, updates]) {
  if (!exe || !fs.existsSync(exe)) throw new Error(`There is no built app at ${exe || '(no path given)'}`);
  let electron;
  try { electron = require('playwright')._electron; } catch (e) { throw new Error('Playwright is not installed. Run: npm install --no-save playwright'); }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'decklog-built-')), replays = path.join(home, 'replays'), wrong = [];
  fs.mkdirSync(replays);
  fs.writeFileSync(path.join(replays, BATTLE + '.wowsreplay'), fs.readFileSync(path.join(REPLAYS, BATTLE + '.wowsreplay')));      // dated now, as a battle just played
  const want = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(REPLAYS, BATTLE + '.json.gz'))));
  const data = want.meta.ver.split('.').slice(0, 3).join('_'), defs = data + ':' + JSON.parse(fs.readFileSync(path.join(ROOT, 'replay', 'defs', 'index.json'), 'utf8')).files[data];      // the bundled parser data
  const same = (what, got, right) => { if (JSON.stringify(got) !== JSON.stringify(right)) wrong.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(right)}`); };
  let app = null;
  try {
    app = await electron.launch({ executablePath: path.resolve(exe), timeout: 60000, env: Object.assign({}, process.env, {
      DECKLOG_USER_DATA: path.join(home, 'profile'), DECKLOG_REPLAY_DIR: replays, DECKLOG_HEADLESS: '1', DECKLOG_TEST_API: NOWHERE, DECKLOG_EXPECTED_URL: NOWHERE + '/', DECKLOG_UPDATE_BASE: NOWHERE }) });
    const page = await app.firstWindow();
    page.on('pageerror', e => wrong.push('an error on the page: ' + e.message));
    page.setDefaultTimeout(120000);
    await page.waitForFunction(() => typeof RP !== 'undefined' && RP.ready && FR.ready);
    const built = await app.evaluate(({ app: a }) => {
      const read = process.getBuiltinModule('fs').readFileSync, pkg = JSON.parse(read(a.getAppPath() + '/package.json', 'utf8'));
      return { packaged: a.isPackaged, version: a.getVersion(), updates: (pkg.decklog || {}).updateBase };
    });
    same('a packaged app', built.packaged, true);
    if (updates) same('where it fetches parser data from', built.updates, updates);
    await page.waitForFunction(() => RP.list.length > 0 || RP.errors.length > 0 || RP.desk.held.size > 0);
    const got = await page.evaluate(async () => {
      const a = RP.list.length ? await DB.read('rp:' + RP.list[0].id) : null, me = a && a.players.find(p => p.e === a.meta.me);
      return { errors: RP.errors, waiting: [...RP.desk.held], battle: a && [a.v, a.players.length, a.meta.result, a.meta.damage, me.res.kills, a.meta.defs] };
    });
    const me = want.players.find(p => p.e === want.meta.me);
    same('what the import says', [got.errors, got.waiting], [[], []]);
    same('the battle read', got.battle, [want.v, want.players.length, want.meta.result, want.meta.damage, me.res.kills, defs]);
    if (!wrong.length) console.log(`Deck Log ${built.version} starts and reads a battle: ${got.battle[1]} players, ${got.battle[2]}, ${got.battle[3]} damage. Parser data from ${built.updates || 'its own files only'}.`);
  } finally {
    if (app) await app.close().catch(() => {});
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  if (wrong.length) throw new Error('The built app is not right:\n  ' + wrong.join('\n  '));
}

main(process.argv.slice(2)).then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
