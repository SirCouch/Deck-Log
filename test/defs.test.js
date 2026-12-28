// The parser definitions fetched beside the app's own (src/main/defs.js), in folders of their own and from a
// made-up repository.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const D = require('../src/main/defs.js');
const { assetPath } = require('../src/main/files.js');

const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const zip = text => Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from(text), Buffer.alloc(20000)]);          // what differs is the text
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const listed = (files, engine = 9, minEngine = 6) => JSON.stringify({ versions: Object.keys(files), files: Object.fromEntries(Object.entries(files).map(([v, t]) => [v, D.shaOf(zip(t))])), engine, minEngine });
// An install whose own files are { version: text }; install() again is an update to another installer.
function computer(files) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'decklog-defs-')), dirs = { replay: path.join(base, 'replay'), userData: path.join(base, 'user'), page: base };
  made.push(base);
  const install = own => {
    fs.rmSync(dirs.replay, { recursive: true, force: true });
    for (const [v, t] of Object.entries(own)) write(path.join(dirs.replay, 'defs', v + '.zip'), zip(t));
    write(path.join(dirs.replay, 'defs', 'index.json'), listed(own));
    D.settle(dirs);
  };
  install(files);
  return { dirs, install, reads: v => { const f = assetPath(`/replay/defs/${v}.zip`, dirs); return fs.existsSync(f) ? fs.readFileSync(f).subarray(4).toString('latin1').replace(/\0+$/, '') : null; }, has: () => Object.keys(D.index(dirs).files) };
}
// The repository: { version: text }, or an older index without the files' hashes. asked: what was fetched.
function site(files, o = {}) {
  const asked = [], serve = o.serve || files;
  return { asked, get: async rel => {
    asked.push(rel);
    if (o.offline) throw new Error('offline');
    if (rel === 'defs/index.json') return Buffer.from(o.plain ? JSON.stringify({ versions: Object.keys(files), engine: 9 }) : listed(files, o.engine, o.minEngine));
    const v = rel.slice(5, -4);
    if (!(v in serve)) throw new Error('status 404');
    return zip(serve[v]);
  } };
}

test('a new game version is fetched, and one that has not changed is not fetched again', async () => {
  const pc = computer({ '15_10_0': 'ten', '15_11_0': 'eleven' }), s = site({ '15_10_0': 'ten', '15_11_0': 'eleven', '15_12_0': 'twelve' });
  assert.deepEqual(await D.update(pc.dirs, s.get), { checked: true, changed: ['15_12_0'] });
  assert.deepEqual([s.asked, pc.reads('15_12_0'), pc.has()], [['defs/index.json', 'defs/15_12_0.zip'], 'twelve', ['15_10_0', '15_11_0', '15_12_0']]);
  assert.equal(D.index(pc.dirs).files['15_12_0'], D.shaOf(zip('twelve')));
  s.asked.length = 0;
  assert.deepEqual(await D.update(pc.dirs, s.get), { checked: true, changed: [] });
  assert.deepEqual(s.asked, ['defs/index.json']);
  assert.deepEqual(await D.update(pc.dirs, site({}, { offline: true }).get), { checked: false, changed: [] });
});
test('a corrected file replaces a faulty one, fetched or the app’s own', async () => {
  const pc = computer({ '15_11_0': 'eleven, faulty' });
  await D.update(pc.dirs, site({ '15_11_0': 'eleven, faulty', '15_12_0': 'twelve, faulty' }).get);
  assert.deepEqual((await D.update(pc.dirs, site({ '15_11_0': 'eleven', '15_12_0': 'twelve' }).get)).changed, ['15_11_0', '15_12_0']);
  assert.deepEqual([pc.reads('15_11_0'), pc.reads('15_12_0')], ['eleven', 'twelve']);
  // published again as it was: the app's own file is that one, so the fetched one goes
  const s = site({ '15_11_0': 'eleven, faulty', '15_12_0': 'twelve' });
  assert.deepEqual([(await D.update(pc.dirs, s.get)).changed, s.asked, pc.reads('15_11_0')], [['15_11_0'], ['defs/index.json'], 'eleven, faulty']);
});
test('a file that is not the one the index names, or cut short, is left for another time', async () => {
  const pc = computer({ '15_11_0': 'eleven' }), files = { '15_11_0': 'eleven', '15_12_0': 'twelve' };
  assert.deepEqual((await D.update(pc.dirs, site(files, { serve: { '15_12_0': 'twelve, as a cache still has it' } }).get)).changed, []);
  const s = site(files), cut = async rel => { const b = await s.get(rel); return rel.endsWith('.zip') ? b.subarray(0, 9000) : b; };
  assert.deepEqual([(await D.update(pc.dirs, cut)).changed, pc.reads('15_12_0')], [[], null]);
  assert.deepEqual((await D.update(pc.dirs, site(files, { serve: {} }).get)).changed, []);
  assert.deepEqual((await D.update(pc.dirs, s.get)).changed, ['15_12_0']);
});
test('an index from before it named the files brings new versions only', async () => {
  const pc = computer({ '15_11_0': 'eleven' });
  assert.deepEqual((await D.update(pc.dirs, site({ '15_11_0': 'other', '15_12_0': 'twelve' }, { plain: true }).get)).changed, ['15_12_0']);
  assert.equal(pc.reads('15_11_0'), 'eleven');
  for (const odd of ['null', '[]', '{"versions":"x"}', '{"versions":["../../evil","15_12_0/../x",5]}', 'not json']) {
    const asked = [];
    assert.deepEqual((await D.update(pc.dirs, async rel => { asked.push(rel); return Buffer.from(odd); })).changed, [], odd);
    assert.deepEqual(asked, ['defs/index.json'], odd);
  }
});
test('a new installer’s files count over those fetched beside the old one', async () => {
  const pc = computer({ '15_11_0': 'eleven' });
  await D.update(pc.dirs, site({ '15_11_0': 'eleven', '15_12_0': 'twelve, faulty', '15_13_0': 'thirteen' }).get);
  D.settle(pc.dirs);
  assert.equal(pc.reads('15_12_0'), 'twelve, faulty', 'the same installer at its next start');
  pc.install({ '15_11_0': 'eleven', '15_12_0': 'twelve' });
  assert.deepEqual([pc.reads('15_12_0'), pc.reads('15_13_0'), pc.has()], ['twelve', 'thirteen', ['15_11_0', '15_12_0', '15_13_0']]);
  // a file from before Deck Log kept a note of this
  const old = computer({ '15_12_0': 'twelve' });
  fs.rmSync(path.join(old.dirs.userData, 'defs'), { recursive: true });
  write(path.join(old.dirs.userData, 'defs', '15_12_0.zip'), zip('twelve, faulty'));
  D.settle(old.dirs);
  assert.equal(old.reads('15_12_0'), 'twelve');
});
test('a correction that does not fit either gives way to the app’s own file, and is not fetched again', async () => {
  const pc = computer({ '15_11_0': 'eleven' }), s = site({ '15_11_0': 'eleven, made worse' }), worse = D.shaOf(zip('eleven, made worse'));
  await D.update(pc.dirs, s.get);
  D.refuse(pc.dirs, '15_11_0', worse);
  await D.update(pc.dirs, s.get); D.fallBack(pc.dirs, '15_11_0');
  assert.equal(pc.reads('15_11_0'), 'eleven');
  s.asked.length = 0;
  assert.deepEqual([(await D.update(pc.dirs, s.get)).changed, s.asked], [[], ['defs/index.json']]);
  assert.deepEqual((await D.update(pc.dirs, site({ '15_11_0': 'eleven, better' }).get)).changed, ['15_11_0'], 'the next one is');
  // a battle refused because of itself must not shut out the right file for good
  const two = computer({ '15_11_0': 'faulty' }), right = site({ '15_11_0': 'right' });
  await D.update(two.dirs, right.get);
  D.refuse(two.dirs, '15_11_0', D.shaOf(zip('right'))); D.fallBack(two.dirs, '15_11_0');
  assert.equal(two.reads('15_11_0'), 'faulty');
  D.refuse(two.dirs, '15_11_0', D.shaOf(zip('faulty')));
  await D.update(two.dirs, right.get); D.fallBack(two.dirs, '15_11_0');
  assert.equal(two.reads('15_11_0'), 'right');
  D.refuse(two.dirs, '15_11_0', D.shaOf(zip('faulty'))); D.refuse(two.dirs, '../x', 'y'); D.refuse(two.dirs, '15_11_0', '');          // not the file in use, or nonsense
  D.fallBack(two.dirs, '15_11_0');
  assert.equal(two.reads('15_11_0'), 'right');
});
test('files made for another engine are fetched only where there is nothing that works, unless minEngine shutting them out', async () => {
  const pc = computer({ '15_11_0': 'eleven', '15_10_0': 'ten, faulty' }), s = site({ '15_11_0': 'eleven for ten', '15_10_0': 'ten for ten', '15_12_0': 'twelve for ten' }, { engine: 10 });
  assert.deepEqual((await D.update(pc.dirs, s.get)).changed, ['15_12_0']);
  D.refuse(pc.dirs, '15_10_0', D.shaOf(zip('ten, faulty')));
  assert.deepEqual((await D.update(pc.dirs, s.get)).changed, ['15_10_0']);
  assert.equal(pc.reads('15_11_0'), 'eleven');
  const incompatible = site({ '15_11_0': 'eleven v2', '15_13_0': 'thirteen v2' }, { engine: 13, minEngine: 10 });
  assert.deepEqual(await D.update(pc.dirs, incompatible.get), { checked: true, changed: [] });
  assert.deepEqual([incompatible.asked, pc.reads('15_13_0')], [['defs/index.json'], null]);
});
test('a damaged note is as none', async () => {
  const pc = computer({ '15_11_0': 'eleven' });
  await D.update(pc.dirs, site({ '15_11_0': 'eleven', '15_12_0': 'twelve' }).get);
  for (const odd of ['', '{"own":5,"bad":[1]}', '{"bad":{"15_12_0":"x"}}', 'null']) {
    write(path.join(pc.dirs.userData, 'defs', 'state.json'), odd);
    D.refuse(pc.dirs, '15_12_0', D.shaOf(zip('twelve'))); D.fallBack(pc.dirs, '15_12_0'); D.settle(pc.dirs);
    assert.equal(pc.reads('15_12_0'), 'twelve', odd);
  }
});
