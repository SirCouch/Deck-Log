// The parser definitions: one zip per game version, without which a replay cannot be read. They come with
// the app (replay/defs), and new and corrected ones are fetched into userData/defs, where a file wins over
// the app's own (assetPath in files.js). Plain Node with no Electron, so the tests can load it.
// dirs: { replay, userData }. A file is known by its SHA-256; the index published with them lists each one's.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { readJson, writeAtomic, versionsIn } = require('./files');

const VERSION = /^\d+(_\d+)+$/, SHA = /^[0-9a-f]{64}$/;
const shaOf = data => crypto.createHash('sha256').update(data).digest('hex');
const fileSha = file => { try { return shaOf(fs.readFileSync(file)); } catch (e) { return ''; } };
const own = (dirs, v) => path.join(dirs.replay, 'defs', v + '.zip');
const fetched = (dirs, v) => path.join(dirs.userData, 'defs', v + '.zip');
const inUse = (dirs, v) => fileSha(fetched(dirs, v)) || fileSha(own(dirs, v));
const ownIndex = dirs => readJson(path.join(dirs.replay, 'defs', 'index.json'), { versions: [] });

// What is remembered beside the fetched files: which installer they were fetched beside, and for each
// version the files that did not fit a battle.
const NOTE = 'state.json';
function noteOf(dirs) {
  const n = readJson(path.join(dirs.userData, 'defs', NOTE), null) || {};
  return { own: typeof n.own === 'string' ? n.own : '', bad: n.bad && typeof n.bad === 'object' && !Array.isArray(n.bad) ? n.bad : {} };
}
const badOf = (note, v) => (Array.isArray(note.bad[v]) ? note.bad[v] : []);
function keepNote(dirs, note) { try { writeAtomic(path.join(dirs.userData, 'defs', NOTE), JSON.stringify(note)); } catch (e) { /* asked again next time */ } }
function drop(dirs, v) { try { fs.unlinkSync(fetched(dirs, v)); return true; } catch (e) { return false; } }

// After an update of the app its own files count again, not those fetched beside the version before it. Only
// a game version this installer does not have stays as it was fetched.
function settle(dirs) {
  const note = noteOf(dirs), now = fileSha(path.join(dirs.replay, 'defs', 'index.json'));
  if (note.own === now) return;
  for (const v of versionsIn(path.join(dirs.userData, 'defs'))) if (fs.existsSync(own(dirs, v)) && fileSha(own(dirs, v)) !== fileSha(fetched(dirs, v)) && !drop(dirs, v)) return;      // in use: at the next start
  keepNote(dirs, { own: now, bad: {} });
}

// What the page is told: every game version there is a file for, and each file's SHA-256.
function index(dirs) {
  const idx = ownIndex(dirs);
  idx.versions = [...new Set((idx.versions || []).concat(versionsIn(path.join(dirs.userData, 'defs'))))];
  idx.files = Object.fromEntries(idx.versions.map(v => [v, inUse(dirs, v)]));
  return idx;
}

// A battle came out wrong with this file, as its own header shows (check_roster in the engine).
function refuse(dirs, v, sha) {
  if (!VERSION.test(v) || !SHA.test(sha) || inUse(dirs, v) !== sha) return;          // replaced since
  const note = noteOf(dirs);
  note.bad[v] = [...new Set(badOf(note, v).concat(sha))].slice(-20);
  keepNote(dirs, note);
}
// When there is nothing better to fetch, the app's own file is used instead of a fetched one that was refused.
function fallBack(dirs, v) {
  const bad = badOf(noteOf(dirs), v), mine = fileSha(own(dirs, v));
  if (mine && !bad.includes(mine) && bad.includes(fileSha(fetched(dirs, v)))) drop(dirs, v);
}

// Fetches what the published index has and this computer has not: new game versions, and those whose file has
// changed since. get(path) -> Buffer, or it throws. -> { checked: whether the index could be read, changed: [versions] }
async function update(dirs, get) {
  const out = { checked: false, changed: [] };
  let remote;
  try { remote = JSON.parse((await get('defs/index.json')).toString('utf8')); } catch (e) { return out; }            // offline: try again later
  if (!remote || !Array.isArray(remote.versions)) return out;
  out.checked = true;
  const ownIdx = ownIndex(dirs), myEngine = ownIdx.engine;
  if (Number.isInteger(remote.minEngine) && Number.isInteger(myEngine) && remote.minEngine > myEngine) return out;
  const note = noteOf(dirs), files = remote.files || {}, other = remote.engine !== myEngine;
  for (const v of remote.versions) {
    if (!VERSION.test(v)) continue;
    const now = inUse(dirs, v), want = SHA.test(files[v]) ? files[v] : '', bad = badOf(note, v);
    if (now && (!want || want === now)) continue;
    if (now && !bad.includes(now) && (other || bad.includes(want))) continue;      // the one here works as far as is known, and that one was made for another engine or refused
    if (want && want === fileSha(own(dirs, v))) { if (drop(dirs, v)) out.changed.push(v); continue; }
    try {
      const zip = await get(`defs/${v}.zip`);
      if (zip.length < 20000 || zip.readUInt32LE(0) !== 0x04034b50 || (want && shaOf(zip) !== want)) continue;      // cut short, or older than the index: try again later
      writeAtomic(fetched(dirs, v), zip);
      out.changed.push(v);
    } catch (e) { /* this one another time */ }
  }
  return out;
}

module.exports = { settle, index, refuse, fallBack, update, shaOf };
