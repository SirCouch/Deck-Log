// Deck Log desktop app: main process.
// Serves the page from a private decklog:// address and does what the page cannot do on its own:
// watch the game's replay folder, download Personal Rating data, and pick up parser data for new
// game versions.
const { app, BrowserWindow, protocol, ipcMain, dialog, shell, net, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { replayPath, assetPath, readJson, writeAtomic, validateExpected, listReplays, guessReplayFolder, ARENA_FILE, readArena, TYPES, contentPolicy } = require('./files');
const { findGameRoot, gameMaps, gameNames, latestIdxDir } = require('./gamefiles');
const { backup } = require('./backup');
const defs = require('./defs');
const { Worker } = require('worker_threads');

const pkg = require('../../package.json');
const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..');
const PAGE_DIR = app.isPackaged ? path.join(ROOT, 'renderer') : path.join(ROOT, 'src', 'renderer');
const REPLAY_DIR = path.join(ROOT, 'replay');
const ORIGIN = 'decklog://app';
const EXPECTED_URL = process.env.DECKLOG_EXPECTED_URL || 'https://api.wows-numbers.com/personal/rating/expected/json/';
const UPDATE_BASE = (process.env.DECKLOG_UPDATE_BASE || (pkg.decklog && pkg.decklog.updateBase) || '').replace(/\/+$/, '');
const TEST_API = (process.env.DECKLOG_TEST_API || '').replace(/\/+$/, '');     // tests point the page at a mock Wargaming API
const CSP = contentPolicy(TEST_API);

if (process.env.DECKLOG_USER_DATA) app.setPath('userData', process.env.DECKLOG_USER_DATA);    // tests use a throwaway profile
const userFile = (...parts) => path.join(app.getPath('userData'), ...parts);

protocol.registerSchemesAsPrivileged([{ scheme: 'decklog', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }]);

let win = null;
let settings = { replayFolder: '', autoImport: true };
let watcher = null, poll = null;
const settling = new Map();
const seen = new Map();          // replay file -> its size when it was announced, or when the folder was first looked at

/* ---------- settings ---------- */
function loadSettings() {
  settings = Object.assign(settings, readJson(userFile('settings.json'), {}));
  if (process.env.DECKLOG_REPLAY_DIR) settings.replayFolder = process.env.DECKLOG_REPLAY_DIR;
  if (!settings.replayFolder) settings.replayFolder = guessReplayFolder();
}
function saveSettings() { writeAtomic(userFile('settings.json'), JSON.stringify(settings, null, 2)); }

/* ---------- serving the page ---------- */
// Map images come from the game install that holds the replay folder (DECKLOG_GAME_DIR for tests).
let maps = null, mapsRoot = null, texts = null;
function gameRoot() {
  const root = process.env.DECKLOG_GAME_DIR || findGameRoot(settings.replayFolder);
  if (root !== mapsRoot) { mapsRoot = root; maps = root ? gameMaps(root) : null; texts = root ? gameNames(root) : null; }
}
// Ship ranges for the Replay tab's circles, cut out of the install's GameParams.data (gameparams.js).
// Reading it takes a few seconds and much memory, so it runs in a worker thread, once per game
// build; the result (under 100 KB) is kept in userData as params-<build>.json.
let paramsJob = null, paramsFor = '';
function gameParams() {
  gameRoot();
  const root = mapsRoot, idx = root ? latestIdxDir(root) : '';
  if (!idx) return Promise.resolve(null);
  const build = path.basename(path.dirname(idx)), file = userFile(`params4-${build}.json`);
  if (paramsJob && paramsFor === file) return paramsJob;
  paramsFor = file;
  return paramsJob = (async () => {
    const saved = readJson(file, null);
    if (saved && saved.ships && saved.shells) return saved;
    const got = await new Promise(resolve => {
      const w = new Worker(path.join(__dirname, 'gameparams.js'), { workerData: { decklogParams: root }, resourceLimits: { maxOldGenerationSizeMb: 3072 } });
      w.once('message', m => { resolve(m && m.ok ? m.v : null); w.terminate(); });
      w.once('error', () => resolve(null));
      w.once('exit', () => resolve(null));
    });
    let got2 = got;
    if (!got2) try { got2 = await require('./gameparams').readParams(root); } catch (e) { got2 = null; }      // no worker (or it failed): read here
    if (!got2) { paramsJob = null; return null; }             // tried again on the next request
    return save(got2);
  })();
  function save(got) {
    try { writeAtomic(file, JSON.stringify(got)); } catch (e) { /* kept in memory only */ }
    return got;
  }
}
// One ship's hull armour (triangles, mm per plate, zones) from the install, by the ship's game id.
let geoDirs = null, geoFor = '';
const armorMade = new Map();
async function gameArmor(id) {
  const params = await gameParams().catch(() => null), entry = params && params.armor && params.armor[id];
  if (!entry) return null;
  const key = paramsFor + ':' + id;
  if (!armorMade.has(key)) {
    const gp = require('./gameparams');
    if (!geoDirs || geoFor !== paramsFor) { geoDirs = gp.geometryIndex(mapsRoot); geoFor = paramsFor; }
    if (armorMade.size > 40) armorMade.clear();
    armorMade.set(key, gp.shipArmor(mapsRoot, entry, geoDirs).catch(() => null));
  }
  return armorMade.get(key);
}
function gameMap(key) {
  gameRoot();
  return maps ? maps.map(key).catch(() => null) : Promise.resolve(null);
}
async function serve(request) {
  try {
    const url = new URL(request.url);
    if (url.host !== 'app') throw new Error('other host');
    if (url.pathname === '/replay/defs/index.json') {          // waits for the network only when asked to
      return new Response(JSON.stringify(await defsIndex(url.searchParams)), { headers: { 'content-type': TYPES['.json'], 'cache-control': 'no-cache' } });
    }
    if (url.pathname === '/game/names.json') {          // the game's own names for ships, upgrades, skills; always answers
      gameRoot();
      const names = texts ? await texts.names() : null;
      return new Response(JSON.stringify({ found: !!names, names: names || {} }), { headers: { 'content-type': TYPES['.json'], 'cache-control': 'no-cache' } });
    }
    if (url.pathname === '/game/params.json') {         // ship ranges from the install; always answers
      const params = await gameParams().catch(() => null);
      return new Response(JSON.stringify(params ? Object.assign({ found: true }, params, { armor: undefined }) : { found: false }), { headers: { 'content-type': TYPES['.json'], 'cache-control': 'no-cache' } });
    }
    const armorReq = /^\/game\/armor\/(\d+)\.json$/.exec(url.pathname);
    if (armorReq) {                                 // one ship's armour model from the install; always answers
      const armor = await gameArmor(armorReq[1]).catch(() => null);
      return new Response(JSON.stringify(armor ? Object.assign({ found: true }, armor) : { found: false }), { headers: { 'content-type': TYPES['.json'], 'cache-control': 'no-cache' } });
    }
    const mapReq = /^\/maps\/([\w-]+)\.(png|json)$/.exec(url.pathname);
    if (mapReq) {                                   // .json always answers, so a missing map is not a failed request
      const info = await gameMap(mapReq[1]);
      if (mapReq[2] === 'json') return new Response(JSON.stringify({ found: !!info, size: info ? info.size : null }), { headers: { 'content-type': TYPES['.json'], 'cache-control': 'no-cache' } });
      if (!info) throw new Error('no map');
      return new Response(info.png, { headers: { 'content-type': TYPES['.png'], 'cache-control': 'max-age=3600' } });
    }
    const file = assetPath(url.pathname, dirs());
    if (!file || !(await fsp.stat(file)).isFile()) throw new Error('missing');
    const ext = path.extname(file).toLowerCase();
    const headers = { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-cache' };
    if (ext === '.html') headers['content-security-policy'] = CSP;
    return new Response(await fsp.readFile(file), { headers });
  } catch (e) { return new Response('Not found', { status: 404 }); }
}

/* ---------- replay folder ---------- */
// A replay is announced once it has stopped growing: the game writes temp.wowsreplay during the
// battle and the finished, named file appears when the battle is over. It is announced again when it
// changes after that: when the player leaves before the end, the game writes the replay then and adds
// the results to the same file when the battle ends, minutes later (the page reads it again, rpLate).
function settle(full) {
  const folder = settings.replayFolder;
  clearTimeout(settling.get(full));
  settling.set(full, setTimeout(async () => {
    settling.delete(full);
    try {
      const a = await fsp.stat(full);
      await new Promise(r => setTimeout(r, 1200));
      const b = await fsp.stat(full);
      if (settings.replayFolder !== folder) return;                                     // the folder changed meanwhile
      if (a.size !== b.size) return settle(full);
      if (b.size > 1000 && seen.get(full) !== b.size && win && !win.isDestroyed()) {
        seen.set(full, b.size);
        win.webContents.send('replays:new', { name: path.basename(full), rel: path.relative(folder, full), size: b.size, mtime: b.mtimeMs });
      }
    } catch (e) { /* file went away */ }
  }, 1500));
}
// The battle being played is announced when the game writes or removes its tempArenaInfo.json
// (null: no battle). The same battle is announced once.
let arenaTimer = null, arenaKey;
function announceArena() {
  const folder = settings.replayFolder;
  clearTimeout(arenaTimer);
  arenaTimer = setTimeout(async () => {
    const a = await readArena(folder), key = a ? `${a.date}|${a.map}|${a.players.length}` : '';
    if (settings.replayFolder !== folder || key === arenaKey) return;
    arenaKey = key;
    if (win && !win.isDestroyed()) win.webContents.send('arena:change', a);
  }, 700);
}
async function watchFolder() {
  if (watcher) { watcher.close(); watcher = null; }
  clearInterval(poll); poll = null;
  clearTimeout(arenaTimer); arenaKey = undefined;
  for (const t of settling.values()) clearTimeout(t);
  settling.clear();
  const folder = settings.replayFolder;
  if (!folder) return;
  for (const f of await listReplays(folder)) seen.set(path.join(folder, f.rel), f.size);       // only files that arrive or change from now on are announced
  if (settings.replayFolder !== folder) return;
  const consider = name => { if (name && /\.wowsreplay$/i.test(name) && !/(^|[\\/])temp\.wowsreplay$/i.test(name)) settle(path.join(folder, name)); };
  const changed = name => { if (name && path.basename(name) === ARENA_FILE) announceArena(); else consider(name); };
  try { watcher = fs.watch(folder, { recursive: true }, (event, name) => changed(name && name.toString())); watcher.on('error', () => {}); }
  catch (e) { watcher = null; }
  poll = setInterval(async () => {                                                        // safety net where file events are unreliable (network drives)
    for (const f of await listReplays(folder)) if (seen.get(path.join(folder, f.rel)) !== f.size) consider(f.rel);
    announceArena();
  }, 20000);
  announceArena();
}

/* ---------- downloaded data ---------- */
// Personal Rating needs per-ship server averages from WoWS Numbers; fetched at most once every 20 hours.
async function refreshExpected() {
  const file = userFile('expected.json');
  try { if (Date.now() - fs.statSync(file).mtimeMs < 20 * 3600e3) return { updated: false, have: true }; } catch (e) { /* none yet */ }
  try {
    const r = await net.fetch(EXPECTED_URL, { headers: { 'user-agent': 'deck-log desktop (one request a day)' }, signal: AbortSignal.timeout(60e3) });
    if (!r.ok) throw new Error('status ' + r.status);
    const raw = await r.json(), prev = readJson(file, null);
    const validated = validateExpected(raw, prev), payload = JSON.stringify(validated);
    writeAtomic(file, payload);
    if (!prev || prev.sha !== validated.sha) {
      try {
        const histDir = userFile('expected-history'), day = new Date((validated.time || Math.floor(Date.now() / 1000)) * 1000).toISOString().slice(0, 10);
        writeAtomic(path.join(histDir, `expected-${day}-${validated.sha}.json`), payload);
        const snaps = fs.readdirSync(histDir).filter(f => /^expected-\d{4}-\d{2}-\d{2}-[0-9a-f]+\.json$/.test(f)).sort();
        for (const old of snaps.slice(0, -12)) try { fs.unlinkSync(path.join(histDir, old)); } catch (e2) { /* ignore */ }
      } catch (e2) { /* archiving is best-effort */ }
    }
    return { updated: true, have: true };
  } catch (e) { return { updated: false, have: fs.existsSync(file), error: String(e.message || e) }; }
}

// Parser definitions newer than this build's, or corrected since, from the repository it was built from (defs.js).
// Checked once at start, and again when a replay cannot be read with what is here or Settings asks, but
// not more often than gap allows: so neither a patch day nor a faulty file needs a restart or a new installer.
const dirs = () => ({ page: PAGE_DIR, replay: REPLAY_DIR, userData: app.getPath('userData') });
async function fetchDefs(rel) {
  const r = await net.fetch(`${UPDATE_BASE}/${rel}`, { cache: 'no-store', signal: AbortSignal.timeout(rel.endsWith('.zip') ? 120e3 : 20e3) });
  if (!r.ok) throw new Error('status ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}
let defsJob = null, defsAt = 0, defsLast = { checked: undefined };          // checked: undefined when this build fetches nothing
function checkDefs(gap = Infinity) {
  if (UPDATE_BASE && !defsJob && (!defsAt || Date.now() - defsAt > gap)) {
    defsJob = defs.update(dirs(), fetchDefs).then(r => { defsLast = r; }, () => { defsLast = { checked: false }; }).finally(() => { defsAt = Date.now(); defsJob = null; });
  }
  return defsJob || Promise.resolve();
}
// defs/index.json. ?recheck looks for newer ones first, ?recheck=now also when that was done a moment ago;
// &bad=<version>:<sha256> says that this file did not fit a battle.
async function defsIndex(query) {
  const bad = /^([\d_]+):([0-9a-f]+)$/.exec(query.get('bad') || '');
  if (bad) defs.refuse(dirs(), bad[1], bad[2]);
  if (query.has('recheck')) await checkDefs(query.get('recheck') === 'now' ? 20e3 : 10 * 60e3);
  if (bad) defs.fallBack(dirs(), bad[1]);
  return Object.assign(defs.index(dirs()), { checked: defsLast.checked });
}

/* ---------- window ---------- */
function savedBounds() {
  const b = readJson(userFile('window.json'), null);
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
  const cx = b.x + b.width / 2, cy = b.y + 16;                                                // middle of the title bar
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) => cx >= a.x && cx < a.x + a.width && cy >= a.y && cy < a.y + a.height);
  return onScreen ? b : null;
}
function saveBounds() {
  try { writeAtomic(userFile('window.json'), JSON.stringify(Object.assign(win.getNormalBounds(), { maximized: win.isMaximized() }))); } catch (e) { /* not worth failing a close over */ }
}

function fromApp(event) { return event.senderFrame && String(event.senderFrame.url).startsWith(ORIGIN + '/'); }
function handle(channel, fn) { ipcMain.handle(channel, (event, ...args) => { if (!fromApp(event)) throw new Error('refused'); return fn(...args); }); }

async function start() {
  loadSettings();
  defs.settle(dirs());
  checkDefs();
  protocol.handle('decklog', serve);

  handle('desk:state', async () => ({ folder: settings.replayFolder, auto: settings.autoImport, version: pkg.version, platform: process.platform, apiBase: TEST_API }));
  handle('desk:chooseFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose the World of Warships replays folder', defaultPath: settings.replayFolder || undefined, properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { folder: settings.replayFolder, changed: false };
    settings.replayFolder = r.filePaths[0]; saveSettings(); seen.clear(); await watchFolder();
    return { folder: settings.replayFolder, changed: true };
  });
  handle('desk:setAuto', async on => { settings.autoImport = !!on; saveSettings(); return settings.autoImport; });
  handle('desk:list', async () => listReplays(settings.replayFolder));
  handle('desk:read', async rel => { const full = replayPath(settings.replayFolder, rel); if (!full) throw new Error('That file is not in the replay folder.'); return fsp.readFile(full); });
  handle('desk:expected', refreshExpected);
  handle('desk:arena', async () => readArena(settings.replayFolder));
  const copy = backup(userFile('backup'));
  handle('desk:backup', async (op, ...args) => { if (!['list', 'read', 'put', 'drop', 'clear'].includes(op)) throw new Error('refused'); return copy[op](...args); });

  const bounds = savedBounds();
  win = new BrowserWindow({
    width: 1320, height: 900, ...(bounds && { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }),
    minWidth: 1000, minHeight: 640, backgroundColor: '#0E1A22', title: 'Deck Log', show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  if (!process.env.DECKLOG_HEADLESS) { if (bounds && bounds.maximized) win.maximize(); win.show(); }
  win.on('close', saveBounds);
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(ORIGIN + '/')) { event.preventDefault(); if (/^https:\/\//i.test(url)) shell.openExternal(url); } });
  await win.loadURL(ORIGIN + '/index.html');
  watchFolder();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();                         // another Deck Log is running; it brings its window forward
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(start);
}
