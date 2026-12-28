// A copy of what Deck Log cannot get again, beside the page's own database: Chromium empties a database it finds
// damaged. One packed file per record, named after its key in hex, so that a record is written without touching the
// others and one damaged file costs one record. Behind a dash in the name is the number of the last change the database
// had when the record was read from it (n, 0 when there is none): a database that has come to fewer changes than its copy
// lost some. What goes in is decided by the page (src/renderer/backup.js).
// Plain Node, no Electron imports: test/backup.test.js loads it as it is.
'use strict';
const fsp = require('fs').promises;
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);

const NAME = /^((?:[0-9a-f]{2})+)(?:-([1-9]\d{0,9}))?\.gz$/, TMP = /^[0-9a-f]+(?:-\d+)?\.gz\.tmp$/;

function backup(dir) {
  const hex = key => {
    const h = typeof key === 'string' && key ? Buffer.from(key, 'utf8').toString('hex') : '';
    if (!h || h.length > 237) throw new Error('not a key');
    return h;
  };
  const gone = e => { if (e.code !== 'ENOENT') throw e; };
  // [{ name, hex, n }], the newest of a record first: there are two files of it when the app was closed between writing one and dropping the other.
  const files = async () => {
    const names = await fsp.readdir(dir).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
    return names.map(name => [name, NAME.exec(name)]).filter(x => x[1]).map(([name, m]) => ({ name, hex: m[1], n: +(m[2] || 0) })).sort((a, b) => b.n - a.n);
  };
  let seen = [];                         // the last look at the folder, so that filling a database does not look again for each record
  const of = async h => (seen = await files()).filter(f => f.hex === h);
  // The text of one file, null when it is damaged (gzip carries a checksum) or not there any more. Throws when it is there and cannot be read.
  async function text(name) {
    for (let left = 6; ; left--) {
      try { return (await gunzip(await fsp.readFile(path.join(dir, name)))).toString('utf8'); }
      catch (e) {
        if (e.code === 'ENOENT' || /^Z_/.test(e.code || '')) return null;
        if (left <= 0) throw e;
        await new Promise(r => setTimeout(r, 300));          // in use for a moment, by a virus scanner say
      }
    }
  }
  return {
    // [{ key, n }]: what there is; with times also `at`, when each was written. Throws when the folder is there but cannot be read.
    async list(times) {
      const out = new Map();
      for (const f of seen = await files()) {
        if (out.has(f.hex)) continue;
        const st = times ? await fsp.stat(path.join(dir, f.name)).catch(gone) : null;
        if (!times || st) out.set(f.hex, Object.assign({ key: Buffer.from(f.hex, 'hex').toString('utf8'), n: f.n }, st && { at: st.mtimeMs }));
      }
      return [...out.values()];
    },
    // The text kept for a key, or null when there is none or it is damaged. Throws when it is there and cannot be read now.
    async read(key) {
      const h = hex(key), known = seen.find(f => f.hex === h), t = known ? await text(known.name) : null;
      if (t !== null) return t;
      for (const f of await of(h)) { const x = await text(f.name); if (x !== null) return x; }
      return null;
    },
    // Written beside the old one and flushed to the disk before it takes its place: what empties the database, a
    // power cut, leaves the old file or the new one.
    async put(key, value, n = 0) {
      const h = hex(key), name = h + (n > 0 ? '-' + Math.floor(n) : '') + '.gz', tmp = path.join(dir, name + '.tmp'), packed = await gzip(String(value));
      if (!NAME.test(name)) throw new Error('not a number');
      await fsp.mkdir(dir, { recursive: true });
      try {
        const fh = await fsp.open(tmp, 'w');
        try { await fh.writeFile(packed); await fh.sync(); } finally { await fh.close(); }
        await fsp.rename(tmp, path.join(dir, name));
      } catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
      for (const f of await of(h)) if (f.name !== name) await fsp.unlink(path.join(dir, f.name)).catch(gone);
    },
    async drop(key) { for (const f of await of(hex(key))) await fsp.unlink(path.join(dir, f.name)).catch(gone); },
    // Only files this wrote, never the folder itself. Keys in `keep` are left untouched on disk.
    async clear(keep = []) {
      const stay = new Set((Array.isArray(keep) ? keep : []).map(hex));
      const names = await fsp.readdir(dir).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
      for (const name of names) {
        const m = NAME.exec(name);
        if (m) { if (!stay.has(m[1])) await fsp.unlink(path.join(dir, name)).catch(gone); }
        else if (TMP.test(name)) await fsp.unlink(path.join(dir, name)).catch(gone);
      }
    },
  };
}

module.exports = { backup };
