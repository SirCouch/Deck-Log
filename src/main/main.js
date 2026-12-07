// Deck Log desktop app: main process.
// Serves the page from a private decklog:// address and does what the page cannot do on its own:
// watch the game's replay folder, download Personal Rating data, and pick up parser data for new
// game versions.
const { app, BrowserWindow, protocol, ipcMain, dialog, shell, net, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { replayPath, assetPath, readJson, writeAtomic, versionsIn, listReplays, guessReplayFolder, ARENA_FILE, readArena } = require('./files');
const { findGameRoot, gameMaps, gameNames, latestIdxDir } = require('./gamefiles');
const { Worker } = require('worker_threads');

const pkg = require('../../package.json');
const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..');
const PAGE_DIR = app.isPackaged ? path.join(ROOT, 'renderer') : path.join(ROOT, 'src', 'renderer');
const REPLAY_DIR = path.join(ROOT, 'replay');
const ORIGIN = 'decklog://app';
const EXPECTED_URL = process.env.DECKLOG_EXPECTED_URL || 'https://api.wows-numbers.com/personal/rating/expected/json/';
const UPDATE_BASE = (process.env.DECKLOG_UPDATE_BASE || (pkg.decklog && pkg.decklog.updateBase) || '').replace(/\/+$/, '');
const TEST_API = (process.env.DECKLOG_TEST_API || '').replace(/\/+$/, '');     // tests point the page at a mock Wargaming API
// The page may load only its own files and talk only to Wargaming's API. Style attributes are
// allowed (rating chips and bars are coloured with them); inline scripts and <style> blocks are not.
const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self'", "style-src-attr 'unsafe-inline'",
  "img-src 'self'", "font-src 'self'", "worker-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  "connect-src 'self' https://api.worldofwarships.com https://api.worldofwarships.eu https://api.worldofwarships.asia" + (TEST_API ? ' ' + TEST_API : ''),
].join('; ');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.json': 'application/json', '.zip': 'application/zip', '.png': 'image/png', '.woff2': 'font/woff2',
};

if (process.env.DECKLOG_USER_DATA) app.setPath('userData', process.env.DECKLOG_USER_DATA);    // tests use a throwaway profile
const userFile = (...parts) => path.join(app.getPath('userData'), ...parts);

protocol.registerSchemesAsPrivileged([{ scheme: 'decklog', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }]);

let win = null;
let settings = { replayFolder: '', autoImport: true };
let watcher = null, poll = null;
const settling = new Map();
const seen = new Set();

/* ---------- settings ---------- */
function loadSettings() {
  settings = Object.assign(settings, readJson(userFile('settings.json'), {}));
  if (process.env.DECKLOG_REPLAY_DIR) settings.replayFolder = process.env.DECKLOG_REPLAY_DIR;
  if (!settings.replayFolder) settings.replayFolder = guessReplayFolder();
}
function saveSettings() { writeAtomic(userFile('settings.json'), JSON.stringify(settings, null, 2)); }

/* ---------- serving the page ---------- */
function knownVersions() {
  const idx = readJson(path.join(REPLAY_DIR, 'defs', 'index.json'), { versions: [] });
  idx.versions = [...new Set((idx.versions || []).concat(versionsIn(userFile('defs'))))];
  return idx;
}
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
    try { fs.writeFileSync(file, JSON.stringify(got)); } catch (e) { /* kept in memory only */ }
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
    if (url.pathname === '/replay/defs/index.json') {          // waits for the network only when a replay's version is missing
      if (url.searchParams.has('recheck')) await checkDefs(true);
      return new Response(JSON.stringify(knownVersions()), { headers: { 'content-type': TYPES['.json'], 'cache-control': 'no-cache' } });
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
    const file = assetPath(url.pathname, { page: PAGE_DIR, replay: REPLAY_DIR, userData: app.getPath('userData') });
    if (!file || !(await fsp.stat(file)).isFile()) throw new Error('missing');
    const ext = path.extname(file).toLowerCase();
    const headers = { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-cache' };
    if (ext === '.html') headers['content-security-policy'] = CSP;
    return new Response(await fsp.readFile(file), { headers });
  } catch (e) { return new Response('Not found', { status: 404 }); }
}

/* ---------- replay folder ---------- */
// A replay is announced once it has stopped growing: the game writes temp.wowsreplay during the
// battle and the finished, named file appears when the battle is over.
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
      if (b.size > 1000 && !seen.has(full) && win && !win.isDestroyed()) {
        seen.add(full);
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
  for (const f of await listReplays(folder)) seen.add(path.join(folder, f.rel));       // only files that arrive from now on are "new"
  if (settings.replayFolder !== folder) return;
  const consider = name => { if (name && /\.wowsreplay$/i.test(name) && !/(^|[\\/])temp\.wowsreplay$/i.test(name)) settle(path.join(folder, name)); };
  const changed = name => { if (name && path.basename(name) === ARENA_FILE) announceArena(); else consider(name); };
  try { watcher = fs.watch(folder, { recursive: true }, (event, name) => changed(name && name.toString())); watcher.on('error', () => {}); }
  catch (e) { watcher = null; }
  poll = setInterval(async () => {                                                        // safety net where file events are unreliable (network drives)
    for (const f of await listReplays(folder)) if (!seen.has(path.join(folder, f.rel))) consider(f.rel);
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
    const raw = await r.json();
    const ships = {};
    for (const [id, v] of Object.entries(raw.data || {})) if (v && typeof v === 'object' && v.average_damage_dealt) ships[id] = v;
    if (Object.keys(ships).length < 200) throw new Error('too few ships');
    writeAtomic(file, JSON.stringify({ time: raw.time, data: ships }));
    return { updated: true, have: true };
  } catch (e) { return { updated: false, have: fs.existsSync(file), error: String(e.message || e) }; }
}

// Parser data for game versions newer than this build, from the repository it was built from.
async function updateDefs() {
  if (!UPDATE_BASE) return { added: [] };
  const added = [];
  try {
    const r = await net.fetch(`${UPDATE_BASE}/defs/index.json`, { cache: 'no-store', signal: AbortSignal.timeout(20e3) });
    if (!r.ok) return { added };
    const remote = await r.json();
    const have = new Set(knownVersions().versions);
    for (const v of remote.versions || []) {
      if (have.has(v) || !/^\d+(_\d+)+$/.test(v)) continue;
      const z = await net.fetch(`${UPDATE_BASE}/defs/${v}.zip`, { signal: AbortSignal.timeout(120e3) });
      if (!z.ok) continue;
      const buf = Buffer.from(await z.arrayBuffer());
      if (buf.length > 20000 && buf.readUInt32LE(0) === 0x04034b50) { writeAtomic(userFile('defs', v + '.zip'), buf); added.push(v); }
    }
  } catch (e) { /* offline: try again later */ }
  return { added };
}
// Checked once at start, and again (at most every ten minutes) when a replay comes from a game
// version the app does not know yet, so a patch day does not need a restart.
let defsJob = null, defsAt = 0;
function checkDefs(force) {
  if (!defsJob && (!defsAt || (force && Date.now() - defsAt > 10 * 60e3))) {
    defsJob = updateDefs().finally(() => { defsAt = Date.now(); defsJob = null; });
  }
  return defsJob || Promise.resolve();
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
