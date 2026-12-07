const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const G = require('../src/main/gamefiles.js');

const made = [];
const tmp = prefix => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; };
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// Writes an index + archive pair in the game's layout: a 0x38-byte header (table offsets relative to
// 0x10), 32-byte name records with parent ids, 48-byte file records, 24-byte archive records.
function buildIdx(files, pkgName, { stored = [], badCrc = [] } = {}) {
  const nodes = [], ids = new Map();
  let next = 100n;
  const nodeFor = parts => {
    const key = parts.join('/');
    if (!ids.has(key)) { const id = next++; ids.set(key, id); nodes.push({ id, name: parts[parts.length - 1], parent: parts.length > 1 ? nodeFor(parts.slice(0, -1)) : 7n }); }
    return ids.get(key);
  };
  const pkgParts = [], recs = [];
  let off = 0;
  for (const [p, data] of Object.entries(files)) {
    const keep = stored.includes(p), packed = keep ? data : zlib.deflateRawSync(data);
    recs.push({ id: nodeFor(p.split('/')), off, size: packed.length, crc: (zlib.crc32(data) ^ (badCrc.includes(p) ? 1 : 0)) >>> 0, unpacked: data.length, flag: keep ? 0 : 5 });
    pkgParts.push(packed); off += packed.length;
  }
  const names = nodes.map(n => Buffer.from(n.name + '\0'));
  const pNodes = 0x38, nodesLen = nodes.length * 32, namesLen = names.reduce((t, b) => t + b.length, 0);
  const pFiles = pNodes + nodesLen + namesLen, pVols = pFiles + recs.length * 48, vName = Buffer.from(pkgName + '\0');
  const buf = Buffer.alloc(pVols + 24 + vName.length);
  buf.write('ISFP', 0, 'latin1'); buf.writeUInt32LE(0x2000000, 4); buf.writeUInt32LE(0x40, 12);
  buf.writeUInt32LE(nodes.length, 0x10); buf.writeUInt32LE(recs.length, 0x14); buf.writeUInt32LE(1, 0x18);
  buf.writeBigUInt64LE(BigInt(pNodes - 0x10), 0x20); buf.writeBigUInt64LE(BigInt(pFiles - 0x10), 0x28); buf.writeBigUInt64LE(BigInt(pVols - 0x10), 0x30);
  let nameAt = pNodes + nodesLen;
  nodes.forEach((n, i) => {
    const o = pNodes + i * 32;
    buf.writeBigUInt64LE(BigInt(names[i].length), o); buf.writeBigUInt64LE(BigInt(nameAt - o), o + 8);
    buf.writeBigUInt64LE(n.id, o + 16); buf.writeBigUInt64LE(n.parent, o + 24);
    names[i].copy(buf, nameAt); nameAt += names[i].length;
  });
  recs.forEach((r, i) => {
    const o = pFiles + i * 48;
    buf.writeBigUInt64LE(r.id, o); buf.writeBigUInt64LE(42n, o + 8); buf.writeBigUInt64LE(BigInt(r.off), o + 16);
    buf.writeUInt32LE(r.flag, o + 24); buf.writeUInt32LE(r.flag ? 1 : 0, o + 28);
    buf.writeUInt32LE(r.size, o + 32); buf.writeUInt32LE(r.crc, o + 36); buf.writeUInt32LE(r.unpacked, o + 40);
  });
  buf.writeBigUInt64LE(BigInt(vName.length), pVols); buf.writeBigUInt64LE(24n, pVols + 8); buf.writeBigUInt64LE(42n, pVols + 16);
  vName.copy(buf, pVols + 24);
  return { idx: buf, pkg: Buffer.concat(pkgParts) };
}

function fakeInstall(maps) {          // maps: { key: { png, settings, idxName } }
  const root = tmp('decklog-game-');
  for (const d of ['bin/7919265/idx', 'bin/13699633/idx', 'res_packages', 'replays']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const [key, m] of Object.entries(maps)) {
    const files = { [`spaces/${key}/minimap.png`]: m.png, [`spaces/${key}/space.settings`]: Buffer.from(m.settings), [`spaces/${key}/terrain.bin`]: Buffer.alloc(64, 1) };
    const pkgName = `spaces_${m.idxName}_0001.pkg`, built = buildIdx(files, pkgName, { badCrc: m.badSettings ? [`spaces/${key}/space.settings`] : [] });
    fs.writeFileSync(path.join(root, 'bin', '13699633', 'idx', `spaces_${m.idxName}.idx`), built.idx);
    fs.writeFileSync(path.join(root, 'res_packages', pkgName), built.pkg);
  }
  return root;
}

const ATTR = '<space.settings>\n\t<bounds\n\t\t\tminX="-9"\n\t\t\tmaxX="8"\n\t\t\tminY="-9"\n\t\t\tmaxY="8" />\n</space.settings>';
const ELEM = '<space.settings>\r\n\t<chunkSize>\t100.0000\t</chunkSize>\r\n\t<bounds>\r\n\t\t<minX>\t-7\t</minX>\r\n\t\t<maxX>\t6\t</maxX>\r\n\t\t<minY>\t-7\t</minY>\r\n\t\t<maxY>\t6\t</maxY>\r\n\t</bounds>\r\n</space.settings>';
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(3000, 7)]);

test('parseIdx reads paths, archives and records', () => {
  const { idx, pkg } = buildIdx({ 'spaces/20_NE_two_brothers/minimap.png': PNG, 'spaces/20_NE_two_brothers/space.settings': Buffer.from(ATTR) }, 'spaces_two_brothers_0001.pkg');
  const files = G.parseIdx(idx);
  assert.deepEqual(files.map(f => f.path), ['spaces/20_NE_two_brothers/minimap.png', 'spaces/20_NE_two_brothers/space.settings']);
  assert.equal(files[0].pkg, 'spaces_two_brothers_0001.pkg');
  assert.equal(files[0].deflated, true);
  assert.equal(files[0].unpacked, PNG.length);
  assert.equal(files[1].offset, files[0].size);
  assert.ok(pkg.length < PNG.length);
  assert.throws(() => G.parseIdx(Buffer.from('PK\x03\x04 not an index at all, just some bytes......')), /not a game index/);
});

test('readEntry inflates, and checks size and checksum', async () => {
  const dir = tmp('decklog-pkg-');
  const { idx, pkg } = buildIdx({ 'a/deflated.png': PNG, 'a/stored.bin': Buffer.from('as is') }, 'x_0001.pkg', { stored: ['a/stored.bin'] });
  fs.writeFileSync(path.join(dir, 'x_0001.pkg'), pkg);
  const [png, stored] = G.parseIdx(idx);
  assert.deepEqual(await G.readEntry(dir, png), PNG);
  assert.equal((await G.readEntry(dir, stored)).toString(), 'as is');
  await assert.rejects(G.readEntry(dir, { ...png, crc: png.crc ^ 1 }), /checksum/);
  await assert.rejects(G.readEntry(dir, { ...png, unpacked: png.unpacked + 1 }), /size/);
  await assert.rejects(G.readEntry(dir, { ...png, pkg: '../x_0001.pkg' }), /archive name/);
});

test('battleSize reads both forms of space.settings', () => {
  assert.equal(G.battleSize(ATTR), 1400);                 // 18 chunks of 100, less a 200 border each side
  assert.equal(G.battleSize(ELEM), 1000);
  assert.equal(G.battleSize(ATTR.replace('maxY="8"', 'maxY="9"')), null, 'not square');
  assert.equal(G.battleSize('<space.settings/>'), null);
});

test('findGameRoot walks up from the replay folder', () => {
  const root = fakeInstall({});
  assert.equal(G.findGameRoot(path.join(root, 'replays')), root);
  fs.mkdirSync(path.join(root, 'replays', '15.11.0.0'));
  assert.equal(G.findGameRoot(path.join(root, 'replays', '15.11.0.0')), root);
  assert.equal(G.findGameRoot(os.tmpdir()), '');
  assert.equal(G.findGameRoot(''), '');
  assert.equal(G.latestIdxDir(root), path.join(root, 'bin', '13699633', 'idx'), 'the newest build, compared as numbers');
});

test('gameMaps finds a map by key, whatever the case', async () => {
  const root = fakeInstall({ '20_NE_two_brothers': { png: PNG, settings: ATTR, idxName: 'two_brothers' }, '19_OC_prey': { png: PNG, settings: ELEM, idxName: 'prey' } });
  const maps = G.gameMaps(root);
  const tb = await maps.map('20_NE_Two_Brothers');
  assert.deepEqual(tb.png, PNG);
  assert.equal(tb.size, 1400);
  assert.equal((await maps.map('19_OC_prey')).size, 1000);
  assert.equal(await maps.map('99_nowhere'), null);
  assert.equal(await G.gameMaps(path.join(root, 'missing')).map('19_OC_prey'), null);
});

test('gameMaps still shows a map whose space.settings cannot be read, without a size', async () => {
  const root = fakeInstall({ '51_Greece': { png: PNG, settings: ATTR, idxName: 'greece', badSettings: true } });
  const m = await G.gameMaps(root).map('51_Greece');
  assert.deepEqual(m.png, PNG);
  assert.equal(m.size, null);
});

test('gameMaps reads the index again after a failed read, instead of keeping the failure', async () => {
  const root = fakeInstall({ '20_NE_two_brothers': { png: PNG, settings: ATTR, idxName: 'two_brothers' } });
  let calls = 0;
  const flaky = dir => (++calls === 1 ? Promise.reject(new Error('the game is updating')) : G.scanMaps(dir));
  const maps = G.gameMaps(root, flaky);
  assert.equal(await maps.map('20_NE_two_brothers'), null, 'the first read fails');
  assert.equal((await maps.map('20_NE_two_brothers')).size, 1400, 'and the next one works');
  assert.equal(calls, 2);
});

// A gettext catalogue: header, a table of (length, offset) per key, the same per text, then the strings.
function buildMo(pairs) {
  const keys = Object.keys(pairs).map(k => Buffer.from(k)), texts = Object.values(pairs).map(t => Buffer.from(t)), n = keys.length;
  const head = Buffer.alloc(28 + n * 16);
  head.writeUInt32LE(0x950412de, 0); head.writeUInt32LE(n, 8); head.writeUInt32LE(28, 12); head.writeUInt32LE(28 + n * 8, 16);
  let off = head.length; const parts = [head];
  [keys, texts].forEach((list, t) => list.forEach((b, i) => { head.writeUInt32LE(b.length, 28 + t * n * 8 + i * 8); head.writeUInt32LE(off, 28 + t * n * 8 + i * 8 + 4); parts.push(b, Buffer.from([0])); off += b.length + 1; }));
  return Buffer.concat(parts);
}

test('parseMo keeps the names the page shows and nothing else', () => {
  const mo = buildMo({ IDS_PBSB110: 'Conqueror', IDS_PBSB110_DESCR: 'A long history', IDS_TITLE_PCM030_MAINWEAPON_MOD_I: 'Main Armaments Modification\u00a01',
    IDS_SKILL_DETECTION_VISIBILITY_RANGE: 'Concealment Expert', IDS_SKILL_DESC_DETECTION_VISIBILITY_RANGE: 'Hides', IDS_DOCK_CONSUME_TITLE_PCY009_CRASHCREWPREMIUM: 'Damage Control Party',
    IDS_ACHIEVEMENT_FIRST_BLOOD: 'First Blood', IDS_ACHIEVEMENT_DESCRIPTION_FIRST_BLOOD: 'Be the first', IDS_BATTLE_HINT: 'Press F', IDS_PASD001: 'x'.repeat(200) });
  assert.deepEqual(G.parseMo(mo), { IDS_PBSB110: 'Conqueror', IDS_TITLE_PCM030_MAINWEAPON_MOD_I: 'Main Armaments Modification 1', IDS_SKILL_DETECTION_VISIBILITY_RANGE: 'Concealment Expert',
    IDS_DOCK_CONSUME_TITLE_PCY009_CRASHCREWPREMIUM: 'Damage Control Party', IDS_ACHIEVEMENT_FIRST_BLOOD: 'First Blood' });
  assert.throws(() => G.parseMo(Buffer.from('not a catalogue, just some text here')));
  const cut = buildMo({ IDS_PBSB110: 'Conqueror' }); cut.writeUInt32LE(900000, 8);
  assert.throws(() => G.parseMo(cut));
});

test('gameNames reads the newest build that has texts, null when there is none', async () => {
  const root = tmp('decklog-names-');
  assert.equal(await G.gameNames(root).names(), null);
  const put = (build, pairs) => { const d = path.join(root, 'bin', build, 'res', 'texts', 'en', 'LC_MESSAGES'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'global.mo'), buildMo(pairs)); };
  put('900', { IDS_PASB001: 'Old name' });
  put('1200', { IDS_PASB001: 'New name' });
  fs.mkdirSync(path.join(root, 'bin', '5000'), { recursive: true });                  // a newer build with no texts yet
  assert.deepEqual(await G.gameNames(root).names(), { IDS_PASB001: 'New name' });
});
