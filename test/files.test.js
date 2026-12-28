const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../src/main/files.js');

const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'decklog-test-')); made.push(d); return d; };
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const touch = (file, bytes, mtime) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes));
  if (mtime) fs.utimesSync(file, mtime, mtime);
};

test('within keeps paths inside the root', () => {
  const root = path.resolve('some', 'root');
  assert.equal(F.within(root, 'a/b.txt'), path.join(root, 'a', 'b.txt'));
  assert.equal(F.within(root, '..foo/b.txt'), path.join(root, '..foo', 'b.txt'), 'a name that starts with two dots is fine');
  for (const bad of ['../escape.txt', 'a/../../escape.txt', '', '.', path.resolve('elsewhere.txt')]) assert.equal(F.within(root, bad), null, bad);
  assert.equal(F.within('', 'a.txt'), null);
  assert.equal(F.within(root, 42), null);
});

test('within works when the root is a whole drive', () => {
  const root = path.parse(process.cwd()).root;                     // C:\ on Windows, / elsewhere
  assert.equal(F.within(root, 'replays/x.wowsreplay'), path.join(root, 'replays', 'x.wowsreplay'));
});

test('replayPath allows only .wowsreplay files inside the folder', () => {
  const folder = path.resolve('replays');
  assert.equal(F.replayPath(folder, 'sub/20261203_x.WOWSREPLAY'), path.join(folder, 'sub', '20261203_x.WOWSREPLAY'));
  assert.equal(F.replayPath(folder, 'notes.txt'), null);
  assert.equal(F.replayPath(folder, '../other/x.wowsreplay'), null);
  assert.equal(F.replayPath('', 'x.wowsreplay'), null);
  assert.equal(F.replayPath(folder, null), null);
});

test('assetPath maps app addresses to files', () => {
  const base = tmp(), dirs = { page: path.join(base, 'page'), replay: path.join(base, 'replay'), userData: path.join(base, 'user') };
  assert.equal(F.assetPath('/', dirs), path.join(dirs.page, 'index.html'));
  assert.equal(F.assetPath('/app.js', dirs), path.join(dirs.page, 'app.js'));
  assert.equal(F.assetPath('/replay/pyodide/pyodide.mjs', dirs), path.join(dirs.replay, 'pyodide', 'pyodide.mjs'));
  assert.equal(F.assetPath('/data/expected.json', dirs), path.join(dirs.userData, 'expected.json'));
  assert.equal(F.assetPath('/replay/defs/15_11_0.zip', dirs), path.join(dirs.replay, 'defs', '15_11_0.zip'));
  touch(path.join(dirs.userData, 'defs', '15_11_0.zip'), 10);
  assert.equal(F.assetPath('/replay/defs/15_11_0.zip', dirs), path.join(dirs.userData, 'defs', '15_11_0.zip'), 'downloaded data wins');
  assert.equal(F.assetPath('/%2e%2e/%2e%2e/secret.txt', dirs), null);
  assert.equal(F.assetPath('/replay/%2e%2e/%2e%2e/secret.txt', dirs), null);
  assert.throws(() => F.assetPath('/%E0%A4%A', dirs), URIError);
});

test('writeAtomic replaces the file and leaves nothing behind', () => {
  const dir = tmp(), file = path.join(dir, 'new', 'settings.json');
  F.writeAtomic(file, 'one');
  F.writeAtomic(file, 'two');
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['settings.json']);
});

test('readJson falls back on missing or broken files', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'bad.json'), '{"half":');
  assert.deepEqual(F.readJson(path.join(dir, 'bad.json'), { ok: 1 }), { ok: 1 });
  assert.equal(F.readJson(path.join(dir, 'missing.json'), null), null);
});

test('versionsIn lists parser data versions only', () => {
  const dir = tmp();
  for (const f of ['15_11_0.zip', '15_10_0.zip', 'index.json', '15_12_0.zip.4242.tmp', 'notes.zip']) touch(path.join(dir, f), 1);
  assert.deepEqual(F.versionsIn(dir).sort(), ['15_10_0', '15_11_0']);
  assert.deepEqual(F.versionsIn(path.join(dir, 'missing')), []);
});

test('listReplays finds finished replays newest first', async () => {
  const dir = tmp(), t = Date.now() / 1000;
  touch(path.join(dir, 'old.wowsreplay'), 2000, t - 300);
  touch(path.join(dir, '15.11.0', 'new.wowsreplay'), 2000, t - 10);
  touch(path.join(dir, 'a', 'b', 'c', 'deep.wowsreplay'), 2000, t - 100);
  touch(path.join(dir, 'a', 'b', 'c', 'd', 'too-deep.wowsreplay'), 2000, t);
  touch(path.join(dir, 'temp.wowsreplay'), 2000, t);
  touch(path.join(dir, 'tiny.wowsreplay'), 10, t);
  touch(path.join(dir, 'notes.txt'), 2000, t);
  const list = await F.listReplays(dir);
  assert.deepEqual(list.map(f => f.rel), [path.join('15.11.0', 'new.wowsreplay'), path.join('a', 'b', 'c', 'deep.wowsreplay'), 'old.wowsreplay']);
  assert.equal(list[0].name, 'new.wowsreplay');
  assert.equal(list[0].size, 2000);
  assert.deepEqual(await F.listReplays(''), []);
});

test('guessReplayFolder only looks on Windows', () => {
  assert.equal(F.guessReplayFolder({}, 'linux'), '');
});

test('arenaFrom keeps the players of the battle being played and drops everything else', () => {
  const raw = { dateTime: '05.12.2026 17:47:54', mapName: 'spaces/47_Sleeping_Giant', matchGroup: 'pvp', playerName: 'Me', weatherParams: { 0: ['x'] },
    vehicles: [{ shipId: 3759585072, relation: 2, id: 1, name: 'Foe' }, { shipId: 4179572688, relation: 0, id: 2, name: 'Me' },
      { shipId: 'x', relation: 1, name: 'BadShip' }, { shipId: 5, relation: 7, name: 'BadSide' }, { shipId: 5, relation: 1, name: '' }, null] };
  assert.deepEqual(F.arenaFrom(raw, 123), { at: 123, date: '05.12.2026 17:47:54', map: '47_Sleeping_Giant', mode: 'pvp', me: 'Me',
    players: [{ name: 'Foe', ship: 3759585072, rel: 2 }, { name: 'Me', ship: 4179572688, rel: 0 }] });
  for (const bad of [null, 'text', {}, { vehicles: 'none' }, { vehicles: [] }]) assert.equal(F.arenaFrom(bad, 1), null);
  assert.equal(F.arenaFrom({ vehicles: [{ shipId: 1, relation: 1, name: 'n'.repeat(90) }] }).players[0].name.length, 40);
});

test('readArena reads tempArenaInfo.json from the replay folder, null when no battle is running', async () => {
  const dir = tmp();
  assert.equal(await F.readArena(dir), null);
  assert.equal(await F.readArena(''), null);
  fs.writeFileSync(path.join(dir, F.ARENA_FILE), '{"vehicles": [{"shipId": 7, "relation": 1, "name": "A"}], "mapName": "spaces/01_x"');     // cut short: still being written
  assert.equal(await F.readArena(dir), null);
  fs.writeFileSync(path.join(dir, F.ARENA_FILE), '{"vehicles": [{"shipId": 7, "relation": 1, "name": "A"}], "mapName": "spaces/01_x"}');
  const a = await F.readArena(dir);
  assert.equal(a.map, '01_x');
  assert.deepEqual(a.players, [{ name: 'A', ship: 7, rel: 1 }]);
  assert.ok(a.at > 0);
});

test('contentPolicy lets the page load its own files and reach Wargaming, and nothing else', () => {
  const policy = F.contentPolicy(''), part = name => policy.split('; ').find(p => p.startsWith(name + ' '));
  assert.equal(part('default-src'), "default-src 'self'");
  assert.equal(part('script-src'), "script-src 'self' 'wasm-unsafe-eval'", 'no inline script, no eval beyond WebAssembly for Pyodide');
  assert.equal(part('style-src'), "style-src 'self'", 'no <style> blocks');
  assert.equal(part('style-src-attr'), "style-src-attr 'unsafe-inline'", 'style attributes colour the rating chips and bars');
  assert.equal(part('connect-src'), "connect-src 'self' https://api.worldofwarships.com https://api.worldofwarships.eu https://api.worldofwarships.asia");
  assert.doesNotMatch(policy, /\*|data:|blob:|http:/);
  // the tests' mock API is added to what the page may reach, and to nothing else
  const mock = F.contentPolicy('http://127.0.0.1:4321');
  assert.equal(mock.replace(' http://127.0.0.1:4321', ''), policy);
  assert.ok(mock.endsWith('https://api.worldofwarships.asia http://127.0.0.1:4321'));
  assert.equal(F.TYPES['.html'], 'text/html; charset=utf-8');
});

test('validateExpected enforces schema bounds, minimum count, monotonicity, and drop guard', () => {
  const mk = (n, extra = {}) => {
    const data = Object.assign({}, extra);
    for (let i = 1; i <= n; i++) data[String(i)] = { average_damage_dealt: 50000, average_frags: 0.9, win_rate: 51 };
    return { time: 1700000100, data };
  };
  const good = F.validateExpected(mk(250, {
    badDmg: { average_damage_dealt: -10, average_frags: 1, win_rate: 50 },
    badWr: { average_damage_dealt: 50000, average_frags: 1, win_rate: 150 },
    badFrags: { average_damage_dealt: 50000, average_frags: 99, win_rate: 50 },
  }), null);
  assert.equal(Object.keys(good.data).length, 250);
  assert.throws(() => F.validateExpected(mk(150), null), /too few ships/);
  assert.throws(() => F.validateExpected({ time: 1700000000, data: mk(250).data }, mk(250)), /older/);
  assert.throws(() => F.validateExpected({ time: 1700000200, data: mk(205).data }, mk(400)), /dropped/);
  const okUpdate = F.validateExpected({ time: 1700000200, data: mk(350).data }, mk(400));
  assert.equal(Object.keys(okUpdate.data).length, 350);
  assert.equal(okUpdate.time, 1700000200);
  assert.match(okUpdate.sha, /^[0-9a-f]{12}$/, 'stamps deterministic 12-char content hash');
  const reordered = { time: 1700000200, data: Object.fromEntries(Object.entries(mk(350).data).reverse()) };
  assert.equal(F.validateExpected(reordered, null).sha, okUpdate.sha, 'hash is invariant to object key insertion order');
});

test('writeAtomic flushes and replaces without leaving temporary files behind', () => {
  const dir = tmp(), target = path.join(dir, 'state.json');
  F.writeAtomic(target, '{"a":1}');
  assert.equal(fs.readFileSync(target, 'utf8'), '{"a":1}');
  F.writeAtomic(target, '{"a":2}');
  assert.equal(fs.readFileSync(target, 'utf8'), '{"a":2}');
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});
