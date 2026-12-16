// The screenshot tool (tools/ui): the stand-in for decklog://app answers as the app does, the still page
// that wears the frame's styles keeps to the content policy, and the frame in the app, the sample and
// app.css agree on class names and element ids.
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

// The app's own frame (index.html, frame.js) and the sample together use every frame class app.css
// defines, and no frame class that it does not define.
test('the frame, its sample and the frame rules in app.css use the same class names', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer');
  const classes = text => new Set([...text.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1].match(/(?<![\w-])fr(?:-[a-z0-9]+)*(?![\w-])/g) || []));
  const app = classes(fs.readFileSync(path.join(dir, 'index.html'), 'utf8') + fs.readFileSync(path.join(dir, 'frame.js'), 'utf8')), sample = classes(page('tabs=3'));
  const defined = new Set([...css.matchAll(/\.(fr(?:-[a-z0-9]+)*)(?![\w-])/g)].map(m => m[1]));
  assert.ok(defined.size >= 15);
  for (const c of ['fr', 'fr-strip', 'fr-pins', 'fr-open', 'fr-tab', 'fr-find', 'fr-set', 'fr-body', 'fr-panes', 'fr-main', 'fr-status']) assert.ok(app.has(c) && sample.has(c), `.${c} is in the app's frame and in the sample`);
  for (const c of new Set([...app, ...sample])) assert.ok(defined.has(c), `.${c} is used, and app.css does not define it`);
  for (const c of defined) assert.ok(app.has(c) || sample.has(c), `app.css defines .${c}, which neither the app nor the sample shows`);
});

test('frame.js only reaches for elements index.html has', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer'), html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), js = fs.readFileSync(path.join(dir, 'frame.js'), 'utf8');
  const ids = new Set([...js.matchAll(/\$\('#([\w-]+)/g)].map(m => m[1]).concat([...js.matchAll(/frPut\('([\w-]+)'/g)].map(m => m[1]), [...js.matchAll(/'(s-[a-z]+)':/g)].map(m => m[1])));
  assert.ok(ids.size >= 20, 'found the ids frame.js uses');
  for (const id of ids) assert.match(html, new RegExp(`\\sid="${id}"`), `#${id}`);
  assert.match(html, /<script src="app\.js" defer><\/script>\s*<script src="frame\.js" defer><\/script>\s*<script src="replays\.js" defer>/, 'frame.js loads after app.js and before the views');
});

test('every step of the walk has a name of its own', () => {
  const { STEPS } = require('../tools/ui/walk.js');
  assert.equal(new Set(STEPS).size, STEPS.length);
  assert.ok(STEPS.length >= 8);
});
