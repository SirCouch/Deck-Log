// File helpers for the main process. Plain Node with no Electron, so the tests can load them.
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const VERSION_ZIP = /^\d+(_\d+)+\.zip$/;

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

// Write to a temporary file, then rename over the target, so a crash or power cut mid-write
// leaves the old file rather than half of the new one.
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* nothing to clean up */ }
    throw e;
  }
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

module.exports = { within, replayPath, assetPath, readJson, writeAtomic, versionsIn, listReplays, guessReplayFolder };
