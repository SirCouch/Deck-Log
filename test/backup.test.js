// The copy of what the page stores (src/main/backup.js): one packed file per record.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { backup } = require('../src/main/backup.js');

const made = [];
const box = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'decklog-copy-')); made.push(root); const dir = path.join(root, 'backup'); return { dir, copy: backup(dir) }; };
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const keys = async copy => (await copy.list()).map(x => x.key).sort();
const fileOf = (dir, key) => path.join(dir, Buffer.from(key).toString('hex') + '.gz');

test('a record comes back as it was written, whatever is in its key', async () => {
  const { dir, copy } = box(), odd = ['rp:06.06.2026 19:58:00|Some_One|20_NE_two_brothers', 'hist:na:1001', 'a/../b\\c:*?', 'Žluť'];
  assert.deepEqual(await copy.list(), [], 'no folder yet');
  assert.equal(await copy.read(odd[0]), null);
  for (const k of odd) await copy.put(k, JSON.stringify({ k }));
  assert.deepEqual(await keys(copy), [...odd].sort());
  for (const k of odd) assert.deepEqual(JSON.parse(await copy.read(k)), { k });
  assert.ok(fs.readdirSync(dir).every(f => /^[0-9a-f]+\.gz$/.test(f)), 'every file inside the folder, under a plain name, and nothing half written left');
  await copy.put(odd[1], '"newer"');
  assert.equal(await copy.read(odd[1]), '"newer"');
  await copy.drop(odd[1]); await copy.drop(odd[1]);
  assert.deepEqual(await keys(copy), odd.filter(k => k !== odd[1]).sort());
});

test('a record carries the number of the change it was read at, and the newest one counts', async () => {
  const { dir, copy } = box(), names = () => fs.readdirSync(dir).sort(), hex = Buffer.from('notes').toString('hex');
  await copy.put('notes', '"none"');
  assert.deepEqual(await copy.list(), [{ key: 'notes', n: 0 }], 'as older versions of Deck Log wrote them');
  await copy.put('notes', '"nine"', 9);
  assert.deepEqual([names(), await copy.list(), await copy.read('notes')], [[`${hex}-9.gz`], [{ key: 'notes', n: 9 }], '"nine"'], 'one file of it, not two');
  fs.copyFileSync(path.join(dir, `${hex}-9.gz`), path.join(dir, `${hex}-12.gz`)); await copy.put('rp:index', '[]', 3);      // closed between writing the new one and dropping the old one
  fs.writeFileSync(path.join(dir, `${hex}-100.gz`), 'damaged'); fs.writeFileSync(path.join(dir, `${hex}-100.gz.tmp`), 'cut short');
  assert.deepEqual((await copy.list()).sort((a, b) => a.n - b.n), [{ key: 'rp:index', n: 3 }, { key: 'notes', n: 100 }], 'by number, not by name: 100 is newer than 12 and 9');
  assert.equal(await copy.read('notes'), '"nine"', 'the newest one that is whole');
  const t = (await copy.list(true)).map(x => Date.now() - x.at);
  assert.ok(t.length === 2 && t.every(ms => ms > -5000 && ms < 60000), 'with the times when asked');
  await copy.put('notes', '"last"', 101);
  assert.deepEqual([names().filter(f => !/tmp$/.test(f)).length, await copy.read('notes')], [2, '"last"'], 'the others are gone');
  await copy.put('notes', '"twice"', 101);
  assert.equal(await copy.read('notes'), '"twice"');
  fs.copyFileSync(path.join(dir, `${hex}-101.gz`), path.join(dir, `${hex}.gz`));
  await copy.drop('notes');
  assert.deepEqual(await keys(copy), ['rp:index'], 'a record dropped is dropped in every number');
  for (const n of [1.5, 1e10, -1, NaN]) await copy.put('odd', '1', n).catch(e => assert.match(e.message, /not a number/));
  assert.ok((await copy.list()).every(x => Number.isInteger(x.n) && x.n >= 0));
});

test('a file in use for a moment is not a damaged one', async () => {
  const { dir, copy } = box(), file = path.join(dir, Buffer.from('notes').toString('hex') + '-4.gz');
  await copy.put('notes', '"kept"', 4);
  fs.renameSync(file, file + '-away'); fs.mkdirSync(file);                // it is there and cannot be read
  const back = setTimeout(() => { fs.rmdirSync(file); fs.renameSync(file + '-away', file); }, 500);
  assert.equal(await copy.read('notes'), '"kept"', 'read once it can be');
  clearTimeout(back);
  fs.renameSync(file, file + '-away'); fs.mkdirSync(file);
  await assert.rejects(copy.read('notes'), 'never null, which is said of a record that is lost');
});

test('a key that cannot be a file name is refused', async () => {
  const { dir, copy } = box();
  for (const bad of ['', null, 42, { toString: () => 'x' }, 'x'.repeat(119)]) for (const op of ['put', 'read', 'drop']) await assert.rejects(copy[op](bad, '1'), /not a key/);
  assert.equal(fs.existsSync(dir), false);
});

test('a damaged file costs that record only', async () => {
  const { dir, copy } = box(), text = JSON.stringify(Array.from({ length: 5000 }, (_, i) => i * 7919 % 10007));
  for (const k of ['cut', 'empty', 'flipped', 'whole']) await copy.put(k, text);
  fs.truncateSync(fileOf(dir, 'cut'), 900);
  fs.writeFileSync(fileOf(dir, 'empty'), '');
  const b = fs.readFileSync(fileOf(dir, 'flipped')); b[b.length >> 1] ^= 0xff; fs.writeFileSync(fileOf(dir, 'flipped'), b);
  assert.deepEqual([await copy.read('cut'), await copy.read('flipped')], [null, null]);
  assert.ok(!(await copy.read('empty')), 'nothing in it, so nothing that parses');
  assert.equal(await copy.read('whole'), text);
});

test('a write that fails leaves the record as it was', async () => {
  const { dir, copy } = box();
  await copy.put('notes', '"old"');
  fs.mkdirSync(fileOf(dir, 'notes') + '.tmp');                      // in the way of the new file
  await assert.rejects(copy.put('notes', '"new"'));
  assert.equal(await copy.read('notes'), '"old"');
  assert.deepEqual(await keys(copy), ['notes'], 'what is half written is not listed');
});

test('a folder that cannot be listed is an error, not an empty copy', async () => {
  const { dir, copy } = box();
  fs.writeFileSync(dir, 'a file in its place');
  await assert.rejects(copy.list());
});

test('clearing takes only the files of the copy', async () => {
  const { dir, copy } = box();
  await copy.clear();
  await copy.put('notes', '1'); await copy.put('rp:index', '[]');
  fs.writeFileSync(fileOf(dir, 'rp:x') + '.tmp', 'cut short'); fs.writeFileSync(path.join(dir, 'mine.txt'), 'kept');
  await copy.clear();
  assert.deepEqual(fs.readdirSync(dir), ['mine.txt']);
  assert.deepEqual(await copy.list(), []);
});

test('clearing with keep leaves named records untouched on disk', async () => {
  const { dir, copy } = box();
  await copy.put('notes', '{"a":"keep"}', 4);
  await copy.put('rp:index', '[]', 4);
  await copy.put('rp:1', '{}', 4);
  fs.writeFileSync(fileOf(dir, 'rp:x') + '.tmp', 'cut short');
  await copy.clear(['notes']);
  assert.deepEqual(await keys(copy), ['notes']);
  assert.equal(await copy.read('notes'), '{"a":"keep"}');
  assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.tmp')));
});
