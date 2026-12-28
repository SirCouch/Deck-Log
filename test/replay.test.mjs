// Runs the replay analyser exactly as it ships (replay/: worker, codec, Pyodide, engine.zip, defs) over the
// anonymous battles in test/replays and compares the summary with the one kept beside each. They are made by
// tools/replay/make_fixture.py, which also writes the summaries again (--expect) after a change to the engine.
// update-replay-parser.yml runs this on every new parser bundle before it is published.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { zipWith } from './zipfile.js';
import { leftAt, retimed } from './replayfile.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), BUNDLE = path.join(HERE, '..', 'replay'), REPLAYS = path.join(HERE, 'replays');
const names = fs.readdirSync(REPLAYS).filter(f => f.endsWith('.wowsreplay')).map(f => f.slice(0, -'.wowsreplay'.length)).sort();

// The worker expects a browser: it is given postMessage, and fetch reads the bundle. Pyodide wants a folder
// and not a URL under Node, so it is loaded through a one-line stand-in; everything else is the shipped file.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decklog-replay-'));
let answer = null;
const swap = new Map();          // path in the bundle -> other bytes, or a function of the query
async function start() {
  fs.mkdirSync(path.join(dir, 'pyodide'));
  for (const f of ['worker.mjs', 'codec.mjs']) fs.copyFileSync(path.join(BUNDLE, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'pyodide', 'pyodide.mjs'), `import { loadPyodide as load } from ${JSON.stringify(pathToFileURL(path.join(BUNDLE, 'pyodide', 'pyodide.mjs')).href)};
export const loadPyodide = o => load({ ...o, indexURL: ${JSON.stringify(path.join(BUNDLE, 'pyodide'))} });\n`);
  const base = pathToFileURL(fs.realpathSync(dir) + path.sep).href, web = globalThis.fetch;
  globalThis.fetch = async (url, o) => {
    const at = String(url).split('?')[0];
    if (!at.startsWith(base)) return web(url, o);
    const rel = decodeURIComponent(at.slice(base.length)), file = path.join(BUNDLE, rel), other = swap.get(rel);
    if (other) return new Response(typeof other === 'function' ? other(String(url).split('?')[1] || '') : other);
    return fs.existsSync(file) ? new Response(fs.readFileSync(file)) : new Response('', { status: 404 });
  };
  globalThis.postMessage = m => { if (m.type !== 'status') answer(m); };
  globalThis.onmessage = null;
  await import(base + 'worker.mjs');
}
const analyse = (name, bytes) => new Promise((resolve, reject) => {
  answer = m => (m.type === 'done' ? resolve(JSON.parse(m.json)) : reject(Object.assign(new Error(m.error), { wait: m.wait })));
  globalThis.onmessage({ data: { id: 1, name, buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } });
});

function differences(got, want, at = '', out = []) {
  if (out.length >= 12) return out;
  const kind = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  if (kind(got) !== kind(want)) out.push(`${at}: ${JSON.stringify(got)?.slice(0, 80)}, not ${JSON.stringify(want)?.slice(0, 80)}`);
  else if (kind(want) === 'array') {
    if (got.length !== want.length) out.push(`${at}: ${got.length} of them, not ${want.length}`);
    else want.forEach((w, i) => differences(got[i], w, `${at}[${i}]`, out));
  } else if (kind(want) === 'object') for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) differences(got[k], want[k], at ? `${at}.${k}` : k, out);
  else if (got !== want) out.push(`${at}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  return out;
}

// Which parser data read a battle (format 10, meta.defs) is the file the worker used; the summaries kept here were
// made on the command line, which says ''. read() gives the summary as kept here and the file it names.
const readBy = got => ({ got: { ...got, meta: { ...got.meta, defs: '' } }, defs: got.meta.defs });
const shaOf = b => createHash('sha256').update(b).digest('hex');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
test('the analyser as it ships gives each test battle its summary', { timeout: 240000 }, async t => {
  assert.ok(names.length, 'test/replays holds no replay');
  await start();
  for (const name of names) {
    await t.test(name, async () => {
      const { got, defs } = readBy(await analyse(name + '.wowsreplay', fs.readFileSync(path.join(REPLAYS, name + '.wowsreplay'))));
      const want = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(REPLAYS, name + '.json.gz'))));
      assert.deepEqual(differences(got, want), []);
      const index = JSON.parse(fs.readFileSync(path.join(BUNDLE, 'defs', 'index.json'))), version = want.meta.ver.split('.').join('_');
      assert.equal(defs, `${version}:${index.files[version]}`, 'the parser data that read it');
    });
  }
});

// The parser itself says nothing when the definitions are wrong: the battle just has nobody in it.
test('a battle its definitions do not fit is refused, and read once the app has others', { timeout: 240000 }, async t => {
  const name = names.find(n => n.startsWith('random')), bytes = fs.readFileSync(path.join(REPLAYS, name + '.wowsreplay'));
  const index = JSON.parse(fs.readFileSync(path.join(BUNDLE, 'defs', 'index.json'))), want = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(REPLAYS, name + '.json.gz'))));
  const version = want.meta.ver.split('.').slice(0, 3).join('_'), zip = v => fs.readFileSync(path.join(BUNDLE, 'defs', v + '.zip')), sha = b => createHash('sha256').update(b).digest('hex');
  const old = zip(index.versions[index.versions.indexOf(version) - 2]);              // two patches older reads nothing of it, one patch older may well read all
  let app = old;                                                                    // the file the app has for the version
  const queries = [];
  swap.set(`defs/${version}.zip`, () => app);
  swap.set('defs/index.json', q => { if (q) { queries.push(q); if (next) app = next; } return JSON.stringify({ ...index, files: { ...index.files, [version]: sha(app) } }); });
  let next = null;
  t.after(() => swap.clear());
  // afresh, as the app would start with the faulty file: the test above left the worker with the right one
  const other = { ...index, versions: index.versions.filter(v => v !== version) };
  await t.test('with no definitions for its version it has to wait', async () => {
    const keep = swap.get('defs/index.json');
    swap.set('defs/index.json', () => JSON.stringify(other));
    await import(pathToFileURL(fs.realpathSync(dir) + path.sep).href + 'worker.mjs?again');
    await assert.rejects(analyse('new.wowsreplay', bytes), e => e.wait === want.meta.ver.split('.').slice(0, 3).join('.') && /is not in the parser data yet/.test(e.message));
    swap.set('defs/index.json', keep);
  });
  await t.test('with a faulty file it is refused, and the app is told which', async () => {
    queries.length = 0;
    await assert.rejects(analyse('faulty.wowsreplay', bytes), e => !!e.wait && /does not fit this battle/.test(e.message));
    assert.ok(queries.includes(`recheck&bad=${version}:${sha(old)}`), queries.join(' '));
  });
  await t.test('after three in a row the rest are answered without working through them', async () => {
    for (let i = 0; i < 2; i++) await assert.rejects(analyse('faulty.wowsreplay', bytes), e => !!e.wait);
    const at = Date.now();
    queries.length = 0;
    await assert.rejects(analyse('faulty.wowsreplay', bytes), e => !!e.wait && /does not fit this battle/.test(e.message));
    assert.ok(Date.now() - at < 250, `${Date.now() - at} ms`);
    assert.equal(queries.length, 1, 'but the app is still asked for another file');
  });
  await t.test('with the right file it is read in the same go', async () => {
    next = zip(version);
    let engines = 0;
    swap.set('engine.zip', () => { engines++; return fs.readFileSync(path.join(BUNDLE, 'engine.zip')); });
    const { got, defs } = readBy(await analyse(name + '.wowsreplay', bytes));
    assert.deepEqual(differences(got, want), []);
    assert.equal(defs, `${version}:${sha(next)}`, 'it names the right file');
    assert.equal(engines, 1, 'Python starts afresh: it keeps the modules of the old definitions');
  });
  await t.test('a battle from before the oldest definitions does not wait', async () => {
    const keep = swap.get('defs/index.json');
    swap.set('defs/index.json', () => JSON.stringify({ ...index, versions: ['15_12_0', '16_0_0'] }));
    await import(pathToFileURL(fs.realpathSync(dir) + path.sep).href + 'worker.mjs?old');
    await assert.rejects(analyse('old.wowsreplay', bytes), e => !e.wait && /is older than the parser data/.test(e.message));
    swap.set('defs/index.json', keep);
    await import(pathToFileURL(fs.realpathSync(dir) + path.sep).href + 'worker.mjs?after');
  });
  await t.test('a damaged replay is an error and does not wait', async () => {
    const hurt = Buffer.from(bytes); hurt.fill(0, hurt.length >> 1);
    await assert.rejects(analyse('hurt.wowsreplay', hurt), e => !e.wait);
  });
});

// The results come as rows of bare values named by position with the lists in the parser data's constants.py. A list one
// name short (as data a patch behind the game would be) once stored every player's figures shifted, without a word.
test('a battle whose results the parser data does not name as they are waits, and is read with corrected data', { timeout: 240000 }, async t => {
  const name = names.find(n => n.startsWith('random')), bytes = fs.readFileSync(path.join(REPLAYS, name + '.wowsreplay'));
  const index = JSON.parse(fs.readFileSync(path.join(BUNDLE, 'defs', 'index.json'))), want = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(REPLAYS, name + '.json.gz'))));
  const version = want.meta.ver.split('.').slice(0, 3).join('_'), right = fs.readFileSync(path.join(BUNDLE, 'defs', version + '.zip'));
  const short = zipWith(right, 'constants.py', text => text.replace("'first_plane_items_spotted_by_plane', ", ''));
  let app = short, next = null;
  const queries = [];
  swap.set(`defs/${version}.zip`, () => app);
  swap.set('defs/index.json', q => { if (q) { queries.push(q); if (next) app = next; } return JSON.stringify({ ...index, files: { ...index.files, [version]: shaOf(app) } }); });
  t.after(() => swap.clear());
  await import(pathToFileURL(fs.realpathSync(dir) + path.sep).href + 'worker.mjs?short');
  await t.test('one name short: refused, nothing read, and the app is told which file', async () => {
    await assert.rejects(analyse('short.wowsreplay', bytes), e => !!e.wait && /does not fit this battle/.test(e.message));
    assert.ok(queries.includes(`recheck&bad=${version}:${shaOf(short)}`), queries.join(' '));
  });
  await t.test('with the corrected file it is read as it should be', async () => {
    next = right;
    const { got, defs } = readBy(await analyse(name + '.wowsreplay', bytes));
    assert.deepEqual(differences(got, want), []);
    assert.equal(defs, `${version}:${shaOf(right)}`);
  });
  // Two names swapped leave the rows as long as the names: the replay's own record of the kills, the recorder's damage and the
  // winner refuses such data for those (check_evidence in the engine); for the other figures it is read wrong, and says so.
  await t.test('names swapped that the replay keeps a record of are refused, and the app is told which file', async () => {
    next = null;
    const swapped = (a, b) => zipWith(right, 'constants.py', text => text.replace(`'${a}', `, "'x_x', ").replace(`'${b}', `, `'${a}', `).replace("'x_x', ", `'${b}', `));
    for (const [a, b] of [['ships_killed', 'team_ships_killed'], ['damage', 'raw_exp'], ['damage', 'agro_art'], ['winner_team_id', 'win_type_id']]) {
      app = swapped(a, b);
      await assert.rejects(analyse('swapped.wowsreplay', bytes), e => !!e.wait && /does not fit this battle/.test(e.message), `${a} and ${b}`);
      assert.ok(queries.includes(`recheck&bad=${version}:${shaOf(app)}`), `${a} and ${b}`);
    }
  });
  await t.test('a file corrected while the worker runs is used for the next battle', async () => {
    const swapped = zipWith(right, 'constants.py', text => text.replace("'scouting_damage', ", "'x_x', ").replace("'agro_art', ", "'scouting_damage', ").replace("'x_x', ", "'agro_art', "));
    app = swapped;                                               // as the app had fetched it through Settings: no query
    const first = await analyse(name + '.wowsreplay', bytes), me = first.players.find(p => p.e === first.meta.me), wme = want.players.find(p => p.e === want.meta.me);
    assert.equal(first.meta.defs, `${version}:${shaOf(swapped)}`);
    assert.deepEqual([me.res.dmg, me.res.spot === wme.res.spot, me.res.spot > wme.res.spot], [wme.res.dmg, false, true], 'spotting and potential damage swapped: read wrong, but it says by which file');
    app = right;
    const { got, defs } = readBy(await analyse(name + '.wowsreplay', bytes));
    assert.deepEqual(differences(got, want), []);
    assert.equal(defs, `${version}:${shaOf(right)}`);
  });
});

// The game writes a replay when its recorder goes back to port before the end, and adds the results to the same file when
// the battle ends, minutes later (leftAt makes both). The app then reads it again (rpLate in replays.js): the second reading
// has to be the same battle, so that it takes the place of the first, and has the result and the server's figures.
test('a battle read before the game added its results is the same battle once they are in', { timeout: 240000 }, async () => {
  const name = names.find(n => n.startsWith('random')), bytes = fs.readFileSync(path.join(REPLAYS, name + '.wowsreplay'));
  const want = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(REPLAYS, name + '.json.gz'))));
  if (!fs.existsSync(path.join(dir, 'worker.mjs'))) await start();        // run on its own
  await import(pathToFileURL(fs.realpathSync(dir) + path.sep).href + 'worker.mjs?left');
  const { early, later } = leftAt(bytes, 300), out = [];
  for (const file of [early, later]) {
    const a = await analyse(name + '.wowsreplay', file), me = a.players.find(p => p.e === a.meta.me);
    out.push([a.id, a.file, a.players.length, a.meta.hasResults, a.meta.result, me.res ? me.res.dmg : null, a.meta.damage === want.meta.damage]);
  }
  const me = want.players.find(p => p.e === want.meta.me), same = [want.id, want.file, want.players.length];
  assert.deepEqual(out, [[...same, false, null, null, false], [...same, true, want.meta.result, me.res.dmg, true]]);
});

// A replay says which battle it is (meta.arena, the game's number of it): a second replay of the same battle, written when the
// player rejoins it, has its own date and id and the same number (the app keeps one battle for both, rpTwin in replays.js),
// and two battles have two. The test battles have numbers made up by make_fixture.py.
test('a replay says which battle it is, also when the player rejoined it', { timeout: 240000 }, async () => {
  if (!fs.existsSync(path.join(dir, 'worker.mjs'))) await start();        // run on its own
  await import(pathToFileURL(fs.realpathSync(dir) + path.sep).href + 'worker.mjs?rejoined');
  const read = async (name, bytes) => (await analyse(name + '.wowsreplay', bytes ? bytes : fs.readFileSync(path.join(REPLAYS, name + '.wowsreplay'))));
  const random = names.find(n => n.startsWith('random')), coop = names.find(n => n.startsWith('coop'));
  const a = await read(random), b = await read(random, retimed(fs.readFileSync(path.join(REPLAYS, random + '.wowsreplay')), '01.01.2026 12:10:00')), c = await read(coop);
  assert.match(a.meta.arena, /^[1-9][0-9]+$/);
  assert.deepEqual([b.meta.arena === a.meta.arena, b.id === a.id, c.meta.arena === a.meta.arena], [true, false, false]);
});
