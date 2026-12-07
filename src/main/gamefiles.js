// Map images and battle-area sizes, read from the World of Warships install.
// The game keeps its files in res_packages/*.pkg archives. Each bin/<build>/idx/*.idx file says where
// its files sit: a tree of names, then one record per file (archive, offset, deflated size, CRC-32,
// size), then the archive names. Each map has its own spaces_*.idx with spaces/<map>/minimap.png
// (islands on a transparent sea, covering exactly the battle area) and spaces/<map>/space.settings.
// Plain Node with no Electron, so the tests can load it.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');

function parseIdx(buf) {
  if (buf.length < 0x38 || buf.toString('latin1', 0, 4) !== 'ISFP') throw new Error('not a game index file');
  const u32 = o => buf.readUInt32LE(o), u64 = o => Number(buf.readBigUInt64LE(o)), id = o => buf.readBigUInt64LE(o);
  const text = (o, n) => buf.toString('utf8', o, o + n).replace(/\0+$/, '');
  const pNodes = 0x10 + u64(0x20), pFiles = 0x10 + u64(0x28), pVols = 0x10 + u64(0x30);
  const nodes = new Map(), vols = new Map(), files = [];
  for (let i = 0, n = u32(0x10); i < n; i++) { const o = pNodes + i * 32; nodes.set(id(o + 16), { name: text(o + u64(o + 8), u64(o)), parent: id(o + 24) }); }
  for (let i = 0, n = u32(0x18); i < n; i++) { const o = pVols + i * 24; vols.set(id(o + 16), text(o + u64(o + 8), u64(o))); }
  const fullName = key => {
    const parts = [];
    for (let n = nodes.get(key), depth = 0; n && depth < 64; n = nodes.get(n.parent), depth++) parts.unshift(n.name);
    return parts.join('/');
  };
  for (let i = 0, n = u32(0x14); i < n; i++) {
    const o = pFiles + i * 48;
    files.push({ path: fullName(id(o)), pkg: vols.get(id(o + 8)) || '', offset: u64(o + 16), deflated: u32(o + 24) !== 0, size: u32(o + 32), crc: u32(o + 36), unpacked: u32(o + 40) });
  }
  return files;
}

async function readEntry(pkgDir, rec) {
  if (!rec.pkg || path.basename(rec.pkg) !== rec.pkg) throw new Error('bad archive name');
  const fh = await fsp.open(path.join(pkgDir, rec.pkg), 'r');
  let raw;
  try {
    raw = Buffer.alloc(rec.size);
    const { bytesRead } = await fh.read(raw, 0, rec.size, rec.offset);
    if (bytesRead !== rec.size) throw new Error('archive is shorter than its index says');
  } finally { await fh.close(); }
  const data = rec.deflated ? zlib.inflateRawSync(raw) : raw;
  if (data.length !== rec.unpacked) throw new Error('unpacked size does not match the index');
  if (zlib.crc32 && (zlib.crc32(data) >>> 0) !== rec.crc) throw new Error('checksum does not match the index');
  return data;
}

// The battle area is the space minus a 200-unit border on each side. That holds for every map whose
// size is known independently (tools/replay/map_sizes.json), so it gives the size of new maps too.
// space.settings comes in two forms: <bounds minX="-9" .../> and <bounds><minX>-9</minX>...</bounds>.
function battleSize(xml) {
  const bounds = /<bounds\b[\s\S]*?(?:\/>|<\/bounds>)/.exec(xml);
  if (!bounds) return null;
  const num = (src, tag) => { const m = new RegExp(`<${tag}>\\s*(-?[\\d.]+)\\s*</${tag}>|\\b${tag}="\\s*(-?[\\d.]+)\\s*"`).exec(src); return m ? +(m[1] !== undefined ? m[1] : m[2]) : NaN; };
  const chunk = num(xml, 'chunkSize'), c = chunk > 0 ? chunk : 100;
  const w = (num(bounds[0], 'maxX') - num(bounds[0], 'minX') + 1) * c, h = (num(bounds[0], 'maxY') - num(bounds[0], 'minY') + 1) * c;
  return w > 400 && w === h ? w - 400 : null;
}

const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };

// The install folder: the replay folder's parent, or a little further up.
function findGameRoot(replayFolder) {
  let dir = replayFolder ? path.resolve(replayFolder) : '';
  for (let i = 0; dir && i < 4; i++) {
    if (isDir(path.join(dir, 'bin')) && isDir(path.join(dir, 'res_packages'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return '';
}

// bin/ can hold several builds after updates; the game runs the newest.
function latestIdxDir(root) {
  let builds = [];
  try { builds = fs.readdirSync(path.join(root, 'bin')).filter(d => /^\d+$/.test(d)).sort((a, b) => b - a); } catch (e) { return ''; }
  for (const b of builds) { const d = path.join(root, 'bin', b, 'idx'); if (isDir(d)) return d; }
  return '';
}

async function scanMaps(idxDir) {
  const table = new Map();
  for (const f of (await fsp.readdir(idxDir)).filter(f => /^spaces_.*\.idx$/i.test(f))) {
    let files;
    try { files = parseIdx(await fsp.readFile(path.join(idxDir, f))); } catch (e) { continue; }
    for (const rec of files) {
      const m = /^spaces\/([^/]+)\/(minimap\.png|space\.settings)$/i.exec(rec.path);
      if (!m) continue;
      const key = m[1].toLowerCase(), entry = table.get(key) || {};
      entry[/png$/i.test(m[2]) ? 'png' : 'settings'] = rec;
      table.set(key, entry);
    }
  }
  return table;
}

// One install's maps: map(key) -> { png, size } or null. The index is read once and again when the
// game installs a new build (looked for at most every 30 seconds). A failed read, such as the game
// updating its archives, forces a fresh index next time. Without a readable space.settings the map
// still comes back, with size null, and the page falls back to the engine's table of sizes.
function gameMaps(root, scan = scanMaps) {
  const pkgDir = path.join(root, 'res_packages'), done = new Map();
  let idxDir = '', checked = 0, table = null;
  return {
    async map(key) {
      if (Date.now() - checked > 30e3) {
        const now = latestIdxDir(root);
        checked = Date.now();
        if (now !== idxDir) { idxDir = now; table = null; done.clear(); }
      }
      if (!idxDir) return null;
      const k = String(key).toLowerCase();
      if (done.has(k)) return done.get(k);
      if (!table) { const job = scan(idxDir); table = job; job.catch(() => { if (table === job) table = null; }); }
      let entry;
      try { entry = (await table).get(k); } catch (e) { return null; }
      if (!entry || !entry.png) return null;
      let png, size = null, sizeRead = true;
      try { png = await readEntry(pkgDir, entry.png); } catch (e) { table = null; checked = 0; return null; }
      if (entry.settings) {
        try { size = battleSize((await readEntry(pkgDir, entry.settings)).toString('latin1')); } catch (e) { sizeRead = false; }
      }
      const result = { png, size };
      if (sizeRead) done.set(k, result);            // a failed settings read is tried again next time
      return result;
    },
  };
}

// The game's own English names, from bin/<build>/res/texts/en/LC_MESSAGES/global.mo (a gettext
// catalogue: a table of key offsets and a table of text offsets). Only what the page shows is kept:
// ships (IDS_PBSB110), upgrades (IDS_TITLE_PCM...), captain skills (IDS_SKILL_...), consumables
// (IDS_DOCK_CONSUME_TITLE_...) and achievements (IDS_ACHIEVEMENT_...).
const NAME_KEYS = /^IDS_(?:P[A-Z]{3}\d{3}|TITLE_PCM\w+|SKILL_(?!DESC_)\w+|DOCK_CONSUME_TITLE_\w+|ACHIEVEMENT_(?!DESCRIPTION_)\w+|PCEF\d+_\w+?_SIGNALFLAG|BATTLEHINT_TYPE_CONSUMABLE_\w+)$/;
function parseMo(buf, keep = NAME_KEYS) {
  if (buf.length < 28 || buf.readUInt32LE(0) !== 0x950412de) throw new Error('not a text catalogue');
  const n = buf.readUInt32LE(8), keys = buf.readUInt32LE(12), texts = buf.readUInt32LE(16), out = {};
  if (n > 500000 || keys + n * 8 > buf.length || texts + n * 8 > buf.length) throw new Error('text catalogue is damaged');
  const str = table => { const len = buf.readUInt32LE(table), at = buf.readUInt32LE(table + 4); return at + len <= buf.length ? buf.toString('utf8', at, at + len) : ''; };
  for (let i = 0; i < n; i++) {
    const key = str(keys + i * 8);
    if (!keep.test(key)) continue;
    const text = str(texts + i * 8).replace(/\u00a0/g, ' ').trim();
    if (text && text.length <= 80) out[key] = text;
  }
  return out;
}
function latestTexts(root) {
  let builds = [];
  try { builds = fs.readdirSync(path.join(root, 'bin')).filter(d => /^\d+$/.test(d)).sort((a, b) => b - a); } catch (e) { return ''; }
  for (const b of builds) { const f = path.join(root, 'bin', b, 'res', 'texts', 'en', 'LC_MESSAGES', 'global.mo'); try { if (fs.statSync(f).isFile()) return f; } catch (e) { /* older build without texts */ } }
  return '';
}
// names() -> { KEY: text } or null. Read once, and again when the game installs a new build.
function gameNames(root) {
  let file = '', at = 0, names = null;
  return {
    async names() {
      const now = latestTexts(root);
      if (!now) return null;
      try {
        const st = await fsp.stat(now);
        if (now !== file || st.mtimeMs !== at || !names) { names = parseMo(await fsp.readFile(now)); file = now; at = st.mtimeMs; }
      } catch (e) { names = null; }
      return names;
    },
  };
}

module.exports = { parseIdx, readEntry, battleSize, findGameRoot, latestIdxDir, scanMaps, gameMaps, parseMo, latestTexts, gameNames };
