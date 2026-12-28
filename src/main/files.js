// File helpers for the main process. Plain Node with no Electron, so the tests can load them.
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');

const VERSION_ZIP = /^\d+(_\d+)+\.zip$/;

// The page may load only its own files and talk only to Wargaming's API. Style attributes are
// allowed (rating chips and bars are coloured with them); inline scripts and <style> blocks are not.
// testApi is the mock Wargaming API the tests point the page at, or ''.
const contentPolicy = testApi => [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self'", "style-src-attr 'unsafe-inline'",
  "img-src 'self'", "font-src 'self'", "worker-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  "connect-src 'self' https://api.worldofwarships.com https://api.worldofwarships.eu https://api.worldofwarships.asia" + (testApi ? ' ' + testApi : ''),
].join('; ');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.json': 'application/json', '.zip': 'application/zip', '.png': 'image/png', '.woff2': 'font/woff2',
};

// `rel` resolved inside `root`, or null when it would land on or outside the root.
// Uses path.relative rather than a prefix check so a drive root such as D:\ works.
function within(root, rel) {
  if (!root || typeof rel !== 'string') return null;
  const base = path.resolve(root), full = path.resolve(base, rel);
  const r = path.relative(base, full);
  if (!r || path.isAbsolute(r) || r.split(path.sep)[0] === '..') return null;
  return full;
}

// A .wowsreplay file inside the chosen replay folder, or null.
function replayPath(folder, rel) {
  if (typeof rel !== 'string' || !/\.wowsreplay$/i.test(rel)) return null;
  return within(folder, rel);
}

// Maps a decklog://app path to a file on disk. Downloaded data in the user folder wins over the
// copies shipped with the app. Throws URIError on a malformed % sequence.
function assetPath(pathname, dirs) {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html';
  if (rel === 'data/expected.json') return path.join(dirs.userData, 'expected.json');
  const m = /^replay\/defs\/(\d+(?:_\d+)+\.zip)$/.exec(rel);
  if (m && fs.existsSync(path.join(dirs.userData, 'defs', m[1]))) return path.join(dirs.userData, 'defs', m[1]);
  if (rel.startsWith('replay/')) return within(dirs.replay, rel.slice('replay/'.length));
  return within(dirs.page, rel);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

// Write to a temporary file, flush to disk, then rename over the target, so a crash or power cut
// mid-write leaves the old file rather than half of the new one.
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* nothing to clean up */ }
    throw e;
  }
}

// Validate a downloaded WoWS Numbers expected-values payload against basic sanity bounds and the
// previous on-disk copy (if any), rejecting corrupt, truncated, or older payloads before caching.
function validateExpected(raw, prev, fetchedAt) {
  if (!raw || typeof raw !== 'object' || !raw.data || typeof raw.data !== 'object') throw new Error('malformed expected values');
  if (prev && typeof prev.time === 'number' && typeof raw.time === 'number' && raw.time < prev.time) throw new Error('older expected values');
  const ships = {};
  for (const id of Object.keys(raw.data).sort()) {
    const v = raw.data[id];
    if (!v || typeof v !== 'object') continue;
    const dmg = Number(v.average_damage_dealt), frags = Number(v.average_frags), wr = Number(v.win_rate);
    if (!Number.isFinite(dmg) || dmg <= 0 || dmg >= 5e6) continue;
    if (!Number.isFinite(frags) || frags < 0 || frags >= 20) continue;
    if (!Number.isFinite(wr) || wr <= 0 || wr > 100) continue;
    ships[id] = v;
  }
  const n = Object.keys(ships).length;
  if (n < 200) throw new Error('too few ships');
  const prevN = prev && prev.data && typeof prev.data === 'object' ? Object.keys(prev.data).length : 0;
  if (prevN >= 200 && n < prevN * 0.7) throw new Error('expected ship count dropped');
  const time = typeof raw.time === 'number' && Number.isFinite(raw.time) ? raw.time : Math.floor((fetchedAt || Date.now()) / 1000);
  const sha = crypto.createHash('sha256').update(JSON.stringify(ships)).digest('hex').slice(0, 12);
  return { time, sha, data: ships };
}

// Game versions ("15_11_0") with parser data in a folder of <version>.zip files.
function versionsIn(dir) {
  try { return fs.readdirSync(dir).filter(f => VERSION_ZIP.test(f)).map(f => f.slice(0, -4)); } catch (e) { return []; }
}

// Finished replays in the folder and up to three levels below, newest first. The game writes
// temp.wowsreplay during a battle; files under 1 KB are not complete replays.
async function listReplays(folder) {
  const out = [];
  async function walk(dir, depth) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (depth < 3) await walk(full, depth + 1); continue; }
      if (!/\.wowsreplay$/i.test(ent.name) || /^temp\.wowsreplay$/i.test(ent.name)) continue;
      try { const st = await fsp.stat(full); if (st.size > 1000) out.push({ name: ent.name, rel: path.relative(folder, full), size: st.size, mtime: st.mtimeMs }); } catch (e) { /* vanished */ }
    }
  }
  if (folder) await walk(folder, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}

// The battle being played, from the tempArenaInfo.json the game keeps in the replay folder from the
// moment a battle loads until it ends: who is in it and in which ship. Only the fields the page
// uses are passed on, with their types checked. rel: 0 the player, 1 own team, 2 enemy.
const ARENA_FILE = 'tempArenaInfo.json';
function arenaFrom(raw, at) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.vehicles)) return null;
  const text = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';
  const players = raw.vehicles.filter(v => v && typeof v.name === 'string' && v.name && Number.isSafeInteger(v.shipId) && [0, 1, 2].includes(v.relation))
    .slice(0, 64).map(v => ({ name: v.name.slice(0, 40), ship: v.shipId, rel: v.relation }));
  if (!players.length) return null;
  return { at: at || 0, date: text(raw.dateTime, 24), map: text(raw.mapName, 80).split('/').pop(), mode: text(raw.matchGroup, 24), me: text(raw.playerName, 40), players };
}
async function readArena(folder) {
  if (!folder) return null;
  try {
    const file = path.join(folder, ARENA_FILE), st = await fsp.stat(file);
    if (!st.isFile() || st.size > 2e6) return null;
    return arenaFrom(JSON.parse(await fsp.readFile(file, 'utf8')), st.mtimeMs);
  } catch (e) { return null; }            // no battle running, or the game is still writing the file
}

// The replays folder of a World of Warships install in one of the usual places, or ''.
function guessReplayFolder(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return '';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const roots = ['C:', 'D:', 'E:', 'F:'].flatMap(d => [`${d}\\Games\\World_of_Warships`, `${d}\\Games\\World_of_Warships_NA`, `${d}\\Games\\World_of_Warships_EU`,
    `${d}\\Games\\World_of_Warships_ASIA`, `${d}\\World_of_Warships`, `${d}\\SteamLibrary\\steamapps\\common\\World of Warships`])
    .concat([`${pf86}\\Steam\\steamapps\\common\\World of Warships`]);
  for (const root of roots) {
    const dir = path.join(root, 'replays');
    try { if (fs.statSync(dir).isDirectory()) return dir; } catch (e) { /* keep looking */ }
  }
  return '';
}

module.exports = { within, replayPath, assetPath, readJson, writeAtomic, validateExpected, versionsIn, listReplays, guessReplayFolder, ARENA_FILE, arenaFrom, readArena, TYPES, contentPolicy };
