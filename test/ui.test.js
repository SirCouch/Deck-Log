// The screenshot tool (tools/ui): the stand-in for decklog://app answers as the app does, and the still
// page that wears the frame's styles keeps to the content policy and to the classes app.css defines.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../tools/ui/shots.js');
const { framePage } = require('../tools/ui/sample.js');
const F = require('../src/main/files');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.css'), 'utf8');
const page = q => framePage(new URLSearchParams(q));

test('options reads the command line and turns down what it does not know', () => {
  const all = S.options([]);
  assert.deepEqual([all.sizes, all.themes, all.scale, all.only, all.list], [['1320x900', '1000x640'], ['dark', 'light'], 1, '', false]);
  const one = S.options(['--only', 'battle', '--size', '1000x640', '--theme', 'light', '--scale', '2', '--out', 'x']);
  assert.deepEqual([one.sizes, one.themes, one.scale, one.only, one.out], [['1000x640'], ['light'], 2, 'battle', path.resolve('x')]);
  assert.equal(S.options(['--list']).list, true);
  for (const bad of [['--size', 'big'], ['--theme', 'sepia'], ['--scale', '9'], ['--only'], ['--fast']]) assert.throws(() => S.options(bad), bad.join(' '));
});

test('every screen has a name of its own', () => {
  assert.equal(new Set(S.NAMES).size, S.NAMES.length);
  assert.ok(S.NAMES.length >= 20);
  for (const n of S.NAMES) assert.match(n, /^[a-z][a-z-]+$/);
});

test('the stand-in server answers as the app does with no game install', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'decklog-ui-test-'));
  const server = await S.serve(userData), base = `http://127.0.0.1:${server.address().port}`;
  try {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('content-security-policy'), F.contentPolicy(''));
    assert.match(await home.text(), /<main id="app"/);
    const sheet = await fetch(base + '/app.css');
    assert.equal(sheet.headers.get('content-type'), 'text/css; charset=utf-8');
    assert.equal(sheet.headers.get('content-security-policy'), null);
    assert.deepEqual(await (await fetch(base + '/game/params.json')).json(), { found: false });
    assert.deepEqual(await (await fetch(base + '/game/armor/4181604048.json')).json(), { found: false });
    assert.deepEqual(await (await fetch(base + '/game/names.json')).json(), { found: false, names: {} });
    assert.deepEqual(await (await fetch(base + '/maps/spaces-16_OC_bees_to_honey.json')).json(), { found: false, size: null });
    assert.equal((await fetch(base + '/maps/spaces-16_OC_bees_to_honey.png')).status, 404);
    assert.equal((await fetch(base + '/replay/sample.json')).status, 200);
    assert.ok(Array.isArray((await (await fetch(base + '/replay/defs/index.json')).json()).versions));
    assert.equal((await fetch(base + '/data/expected.json')).status, 404, 'no averages fetched yet');
    for (const out of ['/..%2F..%2Fpackage.json', '/replay/..%2F..%2Fpackage.json', '/%E0%A4%A']) assert.equal((await fetch(base + out)).status, 404, out);
    const sample = await fetch(base + '/__ui/frame.html?tabs=2');
    assert.equal(sample.headers.get('content-security-policy'), F.contentPolicy(''));
    assert.equal(await sample.text(), page('tabs=2'));
  } finally { server.close(); fs.rmSync(userData, { recursive: true, force: true }); }
});

test('the frame sample keeps to the content policy: no script, no style block, no inline handler', () => {
  for (const q of ['', 'tabs=12&on=2', 'tabs=0&on=home&left=0&side=0']) {
    const html = page(q);
    assert.doesNotMatch(html, /<script\b|<style\b|javascript:/i, q);
    assert.doesNotMatch(html, /<[a-z][^>]*\son[a-z]+\s*=/i, q);
    assert.equal((html.match(/aria-selected="true"/g) || []).length, 1, 'one tab shows: ' + q);
  }
  assert.equal((page('tabs=12').match(/class="fr-x"/g) || []).length, 12);
  assert.equal((page('tabs=99').match(/class="fr-x"/g) || []).length, 12);
  assert.doesNotMatch(page('left=0'), /class="fr-left"/);
  assert.doesNotMatch(page('side=0'), /class="fr-side"/);
  assert.match(page(''), /class="fr-left"[\s\S]*class="fr-main"[\s\S]*class="fr-side"/);
  assert.match(page('wleft=300&wside=320'), /--fr-left:300px;--fr-side:320px/);
  assert.match(page('wleft=1;color:red'), /--fr-left:264px/, 'a width that is not a number is not written into the page');
});

test('the frame sample and the frame rules in app.css use the same class names', () => {
  const used = new Set([...page('tabs=3').matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)).filter(c => /^fr(-|$)/.test(c)));
  const defined = new Set([...css.matchAll(/\.(fr(?:-[a-z0-9]+)*)(?![\w-])/g)].map(m => m[1]));
  assert.ok(defined.size >= 15);
  for (const c of used) assert.ok(defined.has(c), `the sample uses .${c}, which app.css does not define`);
  for (const c of defined) assert.ok(used.has(c), `app.css defines .${c}, which the sample does not show`);
});
