#!/usr/bin/env node
// A walk through the frame, done by a script: what each phase's by-hand list asks for, with the page
// served as shots.js serves it and Wargaming's API answered from here, so no application ID, no game
// and no network are needed.
//
//   node tools/ui/walk.js            every step
//   node tools/ui/walk.js restart    the steps with "restart" in their name
//   node tools/ui/walk.js --list     the step names
//   node tools/ui/walk.js --out dir  also saves a picture of where each step ended
//
// Each step starts from a freshly opened page with nothing stored. Exits with 1 when a step does not
// hold, or the page logs an error. Needs Playwright, like shots.js.
'use strict';

const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const os = require('os');
const path = require('path');
const { serve, bridge, campaign } = require('./shots');
const { SHIPS, WG_HOST, world: wgWorld, api } = require('./wg');
const { backup } = require('../../src/main/backup');
const { zipWith } = require('../../test/zipfile');
const { leftAt, retimed } = require('../../test/replayfile');

const ROOT = path.join(__dirname, '..', '..');
const SAMPLE = JSON.parse(fs.readFileSync(path.join(ROOT, 'replay', 'sample.json'), 'utf8'));
const NAMES = ['Alpha', 'Bravo', 'Charlie'].concat(Array.from({ length: 13 }, (_, i) => 'Player_' + String(i + 1).padStart(2, '0')));
const ACCOUNTS = new Map(NAMES.map((nick, i) => [1001 + i, Object.assign({ nick, battles: 100 + i * 10 }, i === 3 || i === 4 ? { fleet: SHIPS.slice(10, 14) } : {})]));      // Player_01 and Player_02 have four ships in common
const idOf = nick => [...ACCOUNTS].find(([, a]) => a.nick.toLowerCase() === String(nick).toLowerCase());

/* ---------- reading the page ---------- */
const tabs = page => page.$$eval('#fr-open .fr-tab', els => els.map(e => (e.getAttribute('aria-selected') === 'true' ? '*' : '') + e.querySelector('.nm').textContent));
const showing = page => page.$eval('.fr-strip .fr-tab[aria-selected="true"]', e => e.dataset.v);
// a player's name is in the rail; a battle's in the bar across its tab, or in the middle of the Battles tab; a player's still loading in the middle
const title = page => page.evaluate(() => { const h = document.querySelector('#fr-left:not([hidden]) h1') || document.querySelector('#fr-head:not([hidden]) h1') || document.querySelector('#app h1'); return h ? h.textContent : ''; });
const loaded = (page, nick) => page.waitForFunction(n => { const h = document.querySelector('#fr-left:not([hidden]) h1'); return h && h.textContent.includes(n) && document.querySelector('[data-act="tab"]'); }, nick);
const side = page => page.evaluate(() => { const s = document.querySelector('#fr-side'); return s.hidden ? '' : s.querySelector('h2').textContent; });
const current = (page, act) => page.$eval(`#app tr[data-act="${act}"][aria-current="true"]`, e => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
const tabOf = id => `#fr-open .fr-tab[data-v="${id}"]`;
const pin = id => `#fr-pins .fr-tab[data-v="${id}"]`;
const find = async (page, text) => { await page.keyboard.press('Control+k'); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
const player = async (page, nick) => { await find(page, nick); await loaded(page, nick); };
// A battle that has just finished: the watcher's message, with the analysis answered by the sample battle.
const finished = (page, recorder) => page.evaluate(([sample, name]) => {
  const a = JSON.parse(sample);
  a.id = 'walk|' + name; a.file = `walk-${name}.wowsreplay`;
  a.players.find(p => p.e === a.meta.me).name = name;
  window.rpAnalyze = async () => a;
  window.walkNew({ name: a.file, rel: a.file, mtime: Date.now(), size: 5000 });
}, [JSON.stringify(SAMPLE), recorder]);
// Copies of the sample battle under other ids stand for other battles (marked "another battle" below): they get the game's
// number of a battle of their own, and so does the sample, which has none (format 3), or rpStore takes them for replays of
// one battle (rpTwin).
const battle = async page => { await page.setInputFiles('#rp-file', path.join(ROOT, 'replay', 'sample.json')); await page.locator('[data-act="rp-btab"][data-v="score"]').first().waitFor(); };
// A battle being played, as the game's tempArenaInfo.json gives it: Alpha with seven allies against eight. It
// stays the battle being played after a reload, as the file stays in the game's folder.
const LINEUP = { at: 0, date: '06.06.2026 19:58:00', map: '20_NE_two_brothers', mode: 'pvp', me: 'Alpha',
  players: NAMES.map((name, i) => ({ name, ship: SHIPS[(1001 + i) % 50], rel: i === 0 ? 0 : i < 8 ? 1 : 2 })) };        // the ship each one's ship stats name (wg.js)
const playing = async (page, a) => { await page.waitForFunction(() => !!window.walkArena); await page.evaluate(x => { sessionStorage.setItem('walkArena', JSON.stringify(x)); window.walkArena(x); }, a); };
const sideIn = (k, sel) => `.sp-side[data-side="${k}"] ${sel}`;
const sideNames = page => page.$$eval('.sp-nm h2', h => h.map(e => e.textContent));
const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); };
const ok = (yes, what) => { if (!yes) throw new Error(what); };

// The copy of what is stored is the app's own (src/main/backup.js), in a folder of its own for each step (world.copy).
const copied = page => page.evaluate(async () => { clearTimeout(BK.timer); BK.timer = 0; await bkFlush(); return [BK.bad, (await BK.box.list()).map(x => x.key).sort()]; });
const started = page => page.waitForFunction(() => typeof RP !== 'undefined' && RP.ready && FR.ready);
// What Chromium does to a database it finds damaged, done while no page of the app is open; hurt is what else goes wrong meanwhile.
const wiped = async (page, hurt, meanwhile) => {
  const home = page.url();
  await page.goto(new URL('/app.css', home).href);
  await page.evaluate(() => new Promise((res, rej) => { const rq = indexedDB.deleteDatabase('decklog'); rq.onsuccess = res; rq.onerror = rq.onblocked = () => rej(new Error('not deleted')); }));
  if (hurt) await hurt();
  await page.goto(home);
  if (meanwhile) await meanwhile();
  await started(page);
};
const noticed = page => page.evaluate(() => { const p = document.querySelector('#bk-note p'); return p ? p.textContent : BK.whole.lost ? 'to be said on Home: ' + JSON.stringify(BK.whole.lost) : ''; });
const fileOf = (world, key) => { const h = Buffer.from(key).toString('hex'), f = fs.readdirSync(world.copy).filter(x => x.startsWith(h + '.') || x.startsWith(h + '-')); if (f.length !== 1) throw new Error(`${f.length} files of ${key}`); return path.join(world.copy, f[0]); };
// The copy's folder gone for a while, with a file in its place; answers what puts it back.
const blocked = world => { fs.renameSync(world.copy, world.copy + '-away'); fs.writeFileSync(world.copy, 'a file in its place'); return () => { fs.unlinkSync(world.copy); fs.renameSync(world.copy + '-away', world.copy); }; };
// What is in the database, past the app, and writing to it as only damage does: [key, value], a value left out is deleted, null is how a damaged one reads.
const inDb = page => page.evaluate(() => new Promise((res, rej) => { const rq = indexedDB.open('decklog'); rq.onsuccess = () => { const t = rq.result.transaction('kv'), s = t.objectStore('kv'), k = s.getAllKeys(), v = s.getAll(); t.oncomplete = () => { rq.result.close(); res(k.result.map((x, i) => [x, v.result[i]])); }; t.onabort = () => rej(t.error); }; }));
const byHand = (page, pairs, only) => page.evaluate(([list, only]) => new Promise((res, rej) => { const rq = indexedDB.open('decklog'); rq.onsuccess = () => { const t = rq.result.transaction('kv', 'readwrite'), s = t.objectStore('kv'); if (only) s.clear(); for (const p of list) if (p.length > 1) s.put(p[1], p[0]); else s.delete(p[0]); t.oncomplete = () => { rq.result.close(); res(); }; t.onabort = () => rej(t.error); }; }), [pairs, !!only]);
// As page.waitForFunction, for a question answered by a promise: that one takes the promise itself for a yes.
const holds = async (page, fn) => { for (let left = 100; !(await page.evaluate(fn)); left--) { if (!left) throw new Error('never came true: ' + String(fn).slice(0, 120)); await new Promise(r => setTimeout(r, 100)); } };
// A note typed is stored 300 ms after the last key (mtSaveNote); this waits until it is.
const noted = page => page.waitForFunction(() => !MT.typed.size);
// Try again, where the battle list or a battle could not be read. The button is gone already when a read of the app's own came first.
const retried = page => page.evaluate(() => { const b = document.querySelector('#app [data-act="rp-retry"]'); if (b) b.click(); });
const restarted = async page => { await page.reload(); await started(page); };
// The database changed while no page of the app is open, as a power cut leaves it, and the app started on it. Under a running
// app its catch-up (bkCatch, 4 s after a start) would now and then write what was put there over the copy. hurt: what else
// goes wrong meanwhile.
const leftAs = async (page, pairs, only, hurt) => { const home = page.url(); await page.goto(new URL('/app.css', home).href); await byHand(page, pairs, only); if (hurt) hurt(); await page.goto(home); await started(page); };

/* ---------- the steps ---------- */
const STEPS = [
  ['two players loading at once', async (page, world) => {
    world.slow.add(idOf('Alpha')[0]);
    await find(page, 'Alpha');
    await page.locator(tabOf('p:na:1001')).waitFor();
    await player(page, 'Bravo');                                   // opened while Alpha is still on its way
    same(await tabs(page), ['Alpha', '*Bravo'], 'tabs with the second player open');
    await page.waitForTimeout(1800);                               // Alpha's answer arrives now
    same(await title(page), '[WALK]Bravo', 'the tab showing when the slow answer came');
    await page.locator(tabOf('p:na:1001')).click();
    await loaded(page, 'Alpha');
    same(await page.$eval('.rl-stats dd', e => e.textContent.trim()), '100', 'Alpha\'s battles in Alpha\'s tab');
    await page.locator(tabOf('p:na:1002')).click();
    same(await page.$eval('.rl-stats dd', e => e.textContent.trim()), '110', 'Bravo\'s battles in Bravo\'s tab');
  }],
  ['a battle finishing while a player tab shows', async (page, world) => {
    await player(page, 'Alpha'); await player(page, 'Bravo');
    await page.locator(tabOf('p:na:1001')).click(); await loaded(page, 'Alpha');
    await page.clock.install();
    const before = world.asked.filter(x => x === 'account/info 1002').length;
    await finished(page, 'Bravo');
    await page.locator(pin('battles') + ' .n').waitFor();
    same(await page.$eval(pin('battles') + ' .n', e => e.textContent), '1', 'the Battles count');
    same([await showing(page), await title(page)], ['p:na:1001', '[WALK]Alpha'], 'the tab showing after the battle was added');
    await page.clock.fastForward(50000);                           // Wargaming has caught up: the recorder's tab refreshes where it is
    await page.waitForTimeout(600);
    same(world.asked.filter(x => x === 'account/info 1002').length, before + 1, 'refreshes of the player who recorded it');
    same(world.asked.filter(x => x === 'account/info 1001').length, 1, 'refreshes of the other player');
    same([await showing(page), await tabs(page)], ['p:na:1001', ['*Alpha', 'Bravo']], 'tabs after the refresh');
  }],
  ['closing tabs', async page => {
    await player(page, 'Alpha'); await player(page, 'Bravo'); await player(page, 'Charlie');
    await page.locator(tabOf('p:na:1002')).click();
    await page.locator(tabOf('p:na:1002') + ' .fr-x').click();
    same(await tabs(page), ['Alpha', '*Charlie'], 'the tab to the right shows');
    await page.keyboard.press('Control+w');
    same(await tabs(page), ['*Alpha'], 'then the one to the left');
    await page.locator(tabOf('p:na:1001')).click({ button: 'middle' });
    same([await tabs(page), await showing(page)], [[], 'home'], 'the last player closed leaves Home');
    await page.keyboard.press('Control+w');
    same(await showing(page), 'home', 'a pinned tab does not close');
  }],
  ['restart brings the tabs back', async page => {
    await player(page, 'Alpha'); await battle(page);
    await page.locator('[data-act="rp-btab"][data-v="replay"]').first().click();
    await player(page, 'Bravo');
    same(await tabs(page), ['Alpha', 'Two Brothers', '*Bravo'], 'tabs before the restart');
    await page.reload();
    await loaded(page, 'Bravo');
    same(await tabs(page), ['Alpha', 'Two Brothers', '*Bravo'], 'tabs after the restart');
    await page.locator('#fr-open .fr-tab', { hasText: 'Two Brothers' }).click();
    await page.locator('[data-act="rp-btab"][data-v="replay"][aria-current="page"]').first().waitFor();       // on the screen it was left on
    await page.locator(tabOf('p:na:1001')).click();
    await loaded(page, 'Alpha');
    await page.keyboard.press('Control+,');
    await page.locator('#s-start button[data-v="home"]').click();
    await page.locator('#s-save').click();
    await page.reload();
    await page.locator('[data-act="open"]').first().waitFor();                                                 // Home's list of players opened before
    same([await tabs(page), await showing(page)], [[], 'home'], 'with "Home only" chosen');
  }],
  ['a player that does not load keeps its tab', async (page, world) => {
    world.broken.add(idOf('Charlie')[0]);
    await find(page, 'Charlie');
    await page.locator('[data-act="refresh"]', { hasText: 'Try again' }).waitFor();
    same([await tabs(page), await page.locator('.banner.err').count()], [['*Charlie'], 1], 'the tab and its error');
    await player(page, 'Alpha');
    same(await page.locator('.banner.err').count(), 0, 'no error in the other player\'s tab');
    world.broken.clear();
    await page.locator(tabOf('p:na:1003')).click();                 // going back to it tries again
    await loaded(page, 'Charlie');
    same(await page.locator('.banner.err').count(), 0, 'the error once it loaded');
    await find(page, 'Nobody_Here');
    await page.locator('#suggest .hint', { hasText: 'No player with that name' }).waitFor();
    same(await tabs(page), ['*Charlie', 'Alpha'], 'a name nobody has opens no tab');
  }],
  ['twelve tabs at most', async page => {
    for (let i = 1; i <= 13; i++) await player(page, 'Player_' + String(i).padStart(2, '0'));
    const open = await tabs(page);
    same([open.length, open[0], open[11]], [12, 'Player_02', '*Player_13'], 'the tab shown longest ago made room');
    same(await page.evaluate(() => { const s = document.querySelector('.fr-strip'); return s.scrollWidth <= s.clientWidth + 1 && s.getBoundingClientRect().height < 45; }), true, 'the strip stays on one line');
  }],
  ['shortcuts', async page => {
    await player(page, 'Alpha'); await player(page, 'Bravo');
    const go = async (keys, want) => { await page.keyboard.press(keys); same(await showing(page), want, keys); };
    await go('Control+1', 'home'); await go('Control+2', 'battles'); await go('Control+3', 'match'); await go('Control+4', 'p:na:1001'); await go('Control+9', 'p:na:1002');
    await go('Control+Tab', 'home'); await go('Control+Shift+Tab', 'p:na:1002');
    await page.keyboard.press('Control+k');
    same(await page.evaluate(() => document.activeElement.id), 'q', 'Ctrl K puts the cursor in the find box');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+,');
    same(await page.$eval('#settings', d => d.open), true, 'Ctrl comma opens Settings');
    await page.keyboard.press('Control+2');
    same(await showing(page), 'p:na:1002', 'no tab changes behind Settings');
    await page.keyboard.press('Control+,');
    same(await page.$eval('#settings', d => d.open), false, 'Ctrl comma closes Settings');
  }],
  ['the strip and the panes by keyboard, and a tab dragged', async page => {
    await player(page, 'Alpha'); await player(page, 'Bravo'); await player(page, 'Charlie');
    same(await page.$$eval('.fr-strip .fr-tab[tabindex="0"]', t => t.map(e => e.dataset.v)), ['p:na:1003'], 'one stop for Tab in the strip: the tab showing');
    await page.keyboard.press('Control+Shift+PageUp'); await page.keyboard.press('Control+Shift+PageUp');
    same(await tabs(page), ['*Charlie', 'Alpha', 'Bravo'], 'Ctrl Shift Page Up moves the tab showing to the left');
    await page.keyboard.press('Control+Shift+PageUp');
    same(await tabs(page), ['*Charlie', 'Alpha', 'Bravo'], 'and no further than the first');
    await page.keyboard.press('Control+PageDown');
    same(await showing(page), 'p:na:1001', 'Ctrl Page Down shows the next tab');
    await page.keyboard.press('Control+PageUp');
    const at = () => page.evaluate(() => { const f = document.activeElement; return f.matches('.fr-tab') ? 'tab ' + f.dataset.v : f.closest('#fr-left') === f ? 'left' : f.closest('#fr-side') === f ? 'side' : f.closest('#fr-main') && f.matches('tr[aria-current="true"]') ? 'row ' + f.dataset.v : f.id || f.tagName; });
    await page.locator('[data-act="tab"][data-v="ships"]').click();
    const pick = await page.$eval('#app tr[data-act="ship"][aria-current="true"]', e => e.dataset.v);
    const keys = [];
    for (let i = 0; i < 5; i++) { await page.keyboard.press('F6'); keys.push(await at()); }
    await page.keyboard.press('Shift+F6'); keys.push(await at());
    same(keys, ['row ' + pick, 'side', 'tab p:na:1003', 'left', 'row ' + pick, 'left'], 'from the rail, F6 goes round the ship picked, the inspector, the strip and the rail, Shift F6 back');
    await page.keyboard.press('Shift+F6');
    await page.keyboard.press('End'); same(await at(), 'tab p:na:1002', 'End: the last tab');
    await page.keyboard.press('Home'); same(await at(), 'tab home', 'Home: the first');
    const box = async id => { const b = await page.locator(tabOf(id)).boundingBox(); return [b.x, b.y + b.height / 2, b.width]; };
    const [bx, by] = await box('p:na:1002'), [cx, , cw] = await box('p:na:1003');
    await page.mouse.move(bx + 20, by); await page.mouse.down();
    await page.mouse.move(bx - 30, by, { steps: 4 }); await page.mouse.move(cx + cw / 4, by, { steps: 6 });
    same(await page.$$eval('#fr-open .fr-drop', t => t.map(e => e.dataset.v)), ['p:na:1003'], 'the mark where it will land');
    await page.mouse.up();
    same([await tabs(page), await page.$$eval('#fr-open .fr-drop, #fr-open .fr-dragged', t => t.length)], [['Bravo', '*Charlie', 'Alpha'], 0], 'Bravo dragged to the front, Charlie still showing');
    await page.reload(); await page.locator(tabOf('p:na:1002')).waitFor();
    same(await tabs(page), ['Bravo', '*Charlie', 'Alpha'], 'and so after a restart');
    await battle(page);
    await page.evaluate(() => document.activeElement.blur());
    const round = [];
    for (let i = 0; i < 5; i++) { await page.keyboard.press('F6'); round.push(await page.evaluate(() => { const f = document.activeElement; return f.matches('.fr-tab') ? 'tab' : f.id || (f.closest('#fr-main') ? 'main ' + f.tagName : f.tagName); })); }
    same(round, ['tab', 'fr-head', 'main TR', 'fr-side', 'tab'], 'in a battle: the strip, the bar, the player picked and the inspector');
    await page.keyboard.press('Control+Backslash'); await page.locator(sideIn('b', '#rv-map')).waitFor();
    const two = [];
    for (let i = 0; i < 4; i++) { await page.keyboard.press('F6'); two.push(await page.evaluate(() => { const f = document.activeElement; return f.matches('.fr-tab') ? 'tab' : f.closest('.sp-side') ? 'side ' + f.closest('.sp-side').dataset.side + ' ' + f.tagName : f.id || f.tagName; })); }
    same(two, ['tab', 'side a TR', 'side b DIV', 'tab'], 'side by side: each side in turn');
  }],
  ['a tab comes back as it was left', async page => {
    await battle(page);
    await page.locator('[data-act="rp-btab"][data-v="compare"]').first().click();
    await page.$eval('#fr-main', el => { el.scrollTop = 400; });
    const picked = await page.$eval('#rp-b', el => { el.selectedIndex = (el.selectedIndex + 3) % el.options.length; el.dispatchEvent(new Event('change', { bubbles: true })); return el.value; });
    await page.$eval('#fr-main', el => { el.scrollTop = 400; });
    await page.locator(pin('battles')).click();
    await page.locator('#fr-left .bl-row').first().waitFor();
    same(await page.$eval('#fr-main', el => el.scrollTop), 0, 'the Battles tab starts at its top');
    await page.locator('#fr-left .bl-row').first().dblclick();         // a double click opens the battle's own tab
    await page.waitForFunction(() => document.querySelector('#fr-open .fr-tab[aria-selected="true"]'));
    await page.locator('#rp-b').waitFor();
    same([await page.$eval('#rp-b', el => el.value), await page.$eval('#fr-main', el => el.scrollTop)], [picked, 400], 'the player picked and the place in the pane');
    same(await tabs(page), ['*Two Brothers'], 'the battle has one tab however often it is opened');
  }],
  ['the sample player', async page => {
    await battle(page);
    await page.evaluate(() => window.loadDemo());
    same([await tabs(page), await page.locator('#fr-status', { hasText: 'Sample data' }).count()], [['Two Brothers', '*Sample_Captain'], 1], 'the sample in a tab of its own');
    await page.reload();
    await page.locator('#fr-open .fr-tab').first().waitFor();
    same(await tabs(page), ['Two Brothers'], 'the sample is not kept for the next start');
    await page.evaluate(() => window.loadDemo());
    await player(page, 'Alpha');
    same([await tabs(page), await page.locator('#fr-status', { hasText: 'Sample data' }).count()], [['Two Brothers', '*Alpha'], 0], 'a real player closes the sample');
    same(await page.$eval(tabOf('p:na:1001') + ' .fr-sq', e => !!e.getAttribute('style')), true, 'the real averages are back: the tab has its rating colour');
    await page.evaluate(() => window.loadDemo());
    await page.locator(tabOf('p:na:1001')).click();                 // going to a real player's tab ends it too
    await loaded(page, 'Alpha');
    // The tab is drawn at once and the sample ends after it (demoEnd reads the real averages back), so the ratings come a moment later.
    await page.waitForFunction(() => document.querySelector('.chip:not(.none)'), null, { timeout: 5000 }).catch(() => {});
    same([await tabs(page), await page.locator('#fr-status', { hasText: 'Sample data' }).count(), await page.locator('.chip:not(.none)').count() > 0], [['Two Brothers', '*Alpha'], 0, true], 'back on the real player, rated against the real averages');
  }],
  ['the inspector follows the pick', async page => {
    await page.evaluate(() => window.loadDemo());
    await page.locator('[data-act="tab"][data-v="ships"]').click();
    const rows = await page.$$eval('#ships tr.row .nm', els => els.map(e => e.textContent));
    same([(await side(page)).endsWith(rows[0]), (await current(page, 'ship')).includes(rows[0])], [true, true], 'the first ship is picked until another is');
    await page.locator('#ships tr.row').first().focus();
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
    same([(await side(page)).endsWith(rows[2]), (await current(page, 'ship')).includes(rows[2]), await page.evaluate(() => document.activeElement.dataset.v === document.querySelector('#ships tr[aria-current="true"]').dataset.v)], [true, true, true], 'two rows down: the third ship, with the focus');
    await page.locator('#fr-side [data-act="sd-x"]').click();
    same([await side(page), await page.evaluate(() => document.activeElement.getAttribute('aria-current'))], ['', 'true'], 'closed, and the keyboard back on the row');
    await page.keyboard.press('ArrowUp');
    same((await side(page)).endsWith(rows[1]), true, 'a pick opens it again');
    await page.locator(pin('battles')).click();
    await page.locator('#fr-open .fr-tab').first().click();
    same([(await side(page)).endsWith(rows[1]), (await current(page, 'ship')).includes(rows[1])], [true, true], 'the tab comes back with its pick');
    await page.locator('[data-act="tab"][data-v="overview"]').click();
    await page.locator('#app [data-act="ov-pick"][data-v="r:8"]').click();
    same(await side(page), 'Tier VIII', 'a tier picked in Overview');
    await page.locator('#fr-side [data-act="ov-ships"]').click();
    same([await page.$eval('[data-act="tab"][aria-current="page"]', e => e.dataset.v), await page.$eval('#f-tier', e => e.value), [...new Set(await page.$$eval('#ships tr.row .tier', els => els.map(e => e.textContent)))]], ['ships', '8', ['VIII']], 'Show these in Ships');
    await page.locator('[data-act="tab"][data-v="session"]').click();
    const second = await page.$$eval('#app tr[data-act="sess-pick"] .nm', els => els[1].textContent);
    await page.locator('#app tr[data-act="sess-pick"]').nth(1).click();
    same((await side(page)).endsWith(second), true, 'a ship picked in Session');
    await page.locator('#fr-side [data-act="pl-ship"]').click();
    same([await page.$eval('#f-tier', e => e.value), (await current(page, 'ship')).includes(second), (await side(page)).endsWith(second)], ['', true, true], 'Open in Ships: the filter that hid it is cleared');
  }],
  ['from a ship to its battles', async page => {
    await battle(page);
    await page.locator(pin('home')).click();
    await page.locator('[data-act="open-rp"]').first().click();
    await page.locator('[data-act="tab"][data-v="ships"]').click();
    await page.locator('#fr-side [data-act="pl-battles"]').click();
    await page.locator('#fr-left .bl-row').first().waitFor();
    same([await showing(page), await page.$eval('#rp-q', e => e.value), await page.locator('#fr-left .bl-row').count()], ['battles', 'ship:hsiang ship:yang player:recorder', 1], 'the Battles list, searched for the ship and the player');
  }],
  ['a battle picked in the list', async page => {
    await battle(page);
    await page.locator('#fr-open .fr-tab .fr-x').first().click();
    await page.locator(pin('battles')).click();
    const row = page.locator('#fr-left .bl-row').first(), opener = '#app [data-act="rp-tabopen"]';
    const picked = async () => [await showing(page), await tabs(page), await row.getAttribute('aria-current'), await page.locator(opener).count()];
    await row.waitFor();
    same(await picked(), ['battles', [], 'false', 0], 'nothing picked: the overview in the middle');
    await row.click();
    await page.locator(opener).waitFor();
    same([await picked(), (await title(page)).includes('Two Brothers')], [['battles', [], 'true', 1], true], 'picked: the battle in the middle, with no tab of its own');
    await page.locator('[data-act="rp-tab"][data-v="ships"]').click();
    await page.locator('#app [data-act="sh-pick"]').first().waitFor();
    await page.locator('[data-act="rp-tab"][data-v="list"]').click();
    await page.locator(opener).waitFor();
    await page.locator(pin('home')).click();
    await page.locator(pin('battles')).click();
    await page.locator(opener).waitFor();
    same(await picked(), ['battles', [], 'true', 1], 'still picked after Ships, and after Home');
    await page.locator(opener).click();
    await page.locator('#fr-head [data-act="rp-btab"]').first().waitFor();          // the battle's own tab, with its bar
    same([(await showing(page)) === 'battles', await tabs(page)], [false, ['*Two Brothers']], 'Open in a tab');
    await page.locator(pin('battles')).click();
    await page.locator(opener).waitFor();
    await page.locator('#app [data-act="rp-unpick"]').click();
    same(await picked(), ['battles', ['Two Brothers'], 'false', 0], '✕ goes back to the overview');
    await page.locator('[data-act="rp-tab"][data-v="ships"]').click();
    await page.locator('#app [data-act="sh-pick"]').first().click();
    await page.locator('#fr-side [data-act="sh-battle"]').first().click();
    await page.locator(opener).waitFor();
    same([await picked(), await page.$eval('[data-act="rp-tab"][aria-current="page"]', e => e.dataset.v)], [['battles', ['Two Brothers'], 'true', 1], 'list'], 'a battle under Who sailed it picks it in the list');
    await row.click({ button: 'right' });
    await page.locator('[data-act="lib-del"]').click();
    await page.waitForFunction(() => !document.querySelector('#fr-left .bl-row'));
    same([await showing(page), await tabs(page), await page.locator(opener).count()], ['battles', [], 0], 'Remove from Library: no pick and no tab left');
  }],
  ['the scoreboard picks a player for the inspector', async page => {
    await battle(page);
    const rows = page.locator('#app tr[data-act="in-open"]'), shown = () => page.$eval('#fr-side .in-pl', e => e.dataset.e).catch(() => '');
    const me = await page.$eval('#app tr.in-row.self', e => e.dataset.v);
    same([await shown(), await page.$eval('#app tr[data-act="in-open"][aria-current="true"]', e => e.dataset.v)], [me, me], 'the recording player until another is picked');
    const second = await rows.nth(1).getAttribute('data-v'), third = await rows.nth(2).getAttribute('data-v');
    await rows.nth(1).click();
    same([await shown(), await page.$eval('#app tr[data-act="in-open"][aria-current="true"]', e => e.dataset.v)], [second, second], 'a row picked: that player');
    await page.keyboard.press('ArrowDown');
    same([await shown(), await page.evaluate(() => document.activeElement.dataset.v)], [third, third], '↓ moves the pick and the focus');
    await page.locator('#app [data-act="in-panel"][data-v="chat"]').click();
    same(await side(page), 'Game chat', 'Chat in the inspector');
    await page.locator('#fr-side [data-act="in-x"]').click();
    same(await shown(), third, '✕ on the chat: the player again');
    await page.locator('#fr-side [data-act="in-x"]').click();
    same(await side(page), '', '✕ on the player: the inspector closes');
    await rows.nth(0).click();
    same(await shown(), await rows.nth(0).getAttribute('data-v'), 'a pick opens it again');
  }],
  ['Compare shows one section at a time', async page => {
    await battle(page);
    await page.locator('#fr-head [data-act="rp-btab"][data-v="compare"]').click();
    const ab = async () => [await page.$eval('#rp-a', e => e.value), await page.$eval('#rp-b', e => e.value)];
    same([await side(page), await page.locator('#app .rp-map').count()], ['Positioning', 1], 'Positioning first, with its map');
    await page.locator('#app [data-act="rp-sec"][data-v="aim"]').click();
    same([await side(page), await page.locator('#app .scats').count(), await page.locator('#app .rp-map').count()], ['Aim', 1, 0], 'Aim: its own figures, and no map');
    const [a, b] = await ab();
    await page.locator('#fr-left [data-act="rp-swap"]').click();
    same(await ab(), [b, a], 'Swap A and B');
    const other = await page.$$eval('#fr-left .cmp-p', (els, x) => els.map(e => e.dataset.v).find(v => !x.includes(v)), [a, b]);
    await page.locator(`#fr-left .cmp-p[data-v="${other}"]`).click();
    same(await ab(), [b, other], 'a player in the list becomes B');
    await page.locator('#fr-side [data-act="rp-sec"][data-v="review"]').click();
    const salvo = () => page.$eval('#fr-side .rv-sub', e => e.textContent);
    const first = await salvo();
    await page.locator('#app [data-act="rv-step"][data-v="1"]').click();
    same([await side(page), (await salvo()) !== first], ['Salvo review', true], 'opened from the glance; the next salvo’s figures in the inspector');
    await page.locator('#app [data-act="rv-map"]').click();
    same([await side(page), await page.locator('#app .rp-map').count()], ['Positioning', 1], 'Show this moment on the map');
    await page.locator('#app [data-act="rp-sec"][data-v="angle"]').click();
    await page.locator(pin('home')).click();
    await page.locator('#fr-open .fr-tab').first().click();
    same(await side(page), 'Angling', 'the battle’s tab comes back on its section');
  }],
  ['Trends targets: one typed in, copied, kept after a restart and taken back', async page => {
    await battle(page);
    await page.locator(pin('battles')).click();
    await page.locator('[data-act="rp-tab"][data-v="trends"]').click();
    await page.locator('[data-act="rp-tview"][data-v="targets"]').click();
    await page.locator('#tg-table').waitFor();
    const goal = () => page.$eval('#tg-table [data-act="tg-edit"][data-v="frags"]', e => e.textContent);
    const kills = () => page.$eval('#tg-table tbody tr:nth-child(2) td:last-child .tg-v', e => e.className);     // Kills / survival, in the All column
    same([await goal(), await kills()], ['≥ 1.00', 'tg-v tg-hit'], 'the default target for kills, met');
    await page.locator('#tg-table [data-act="tg-edit"][data-v="frags"]').click();
    same([await side(page), await page.evaluate(() => document.activeElement.id)], ['Targets', 'tg-in-frags'], 'picking a target opens the inspector on it');
    await page.keyboard.type('8');
    await page.keyboard.press('Tab');
    same([await goal(), await kills(), await page.$eval('#tg-from-frags', e => e.textContent), await page.evaluate(() => document.activeElement.id)],
      ['≥ 8.00', 'tg-v tg-miss', 'Set here', 'tg-in-winRate'], 'typed in: the table follows and the focus moves on');
    await page.evaluate(() => { window.walkClip = ''; navigator.clipboard.writeText = async t => { window.walkClip = t; }; });
    await page.locator('#fr-left [data-act="tg-copy"][data-v="md"]').click();
    same((await page.evaluate(() => window.walkClip)).split('\n').slice(0, 3).map(l => l.split(' | ').slice(0, 2).join(' | ')), ['| Measure | Target', '| --- | ---', '| PR (damage / kills / wins) | ≥ 1,600'], 'Copy as Markdown');
    await page.reload();
    await page.locator(pin('battles')).click();
    await page.locator('#tg-table').waitFor();
    same([await goal(), await side(page)], ['≥ 8.00', ''], 'after a restart: the target kept, the inspector shut');
    await page.locator('#fr-left [data-act="tg-edit"]').click();
    await page.locator('#fr-side [data-act="tg-unset"][data-v="frags"]').click();
    same([await goal(), await page.$eval('#tg-from-frags', e => e.textContent), await page.locator('#fr-side [data-act="tg-unset"][data-v="frags"]').isHidden()], ['≥ 1.00', 'From Deck Log', true], '↺ goes back to the wider target');
  }],
  ['Targets & compare says what can be chance, and what else changed between two builds', async page => {
    await battle(page);
    await page.locator(pin('battles')).click();
    await page.locator('[data-act="rp-tab"][data-v="trends"]').click();
    await page.locator('[data-act="rp-tview"][data-v="targets"]').click();
    await page.locator('#tg-table').waitFor();
    same(await page.$$eval('#app .tg-say p', p => p.map(e => e.textContent)), ['All against Today. Too few battles to tell a difference from chance: it takes 5 in each column.'], 'one battle: nothing to tell');
    same([await page.locator('#tg-table .tg-r').count(), await page.locator('#tg-table .tg-d').count()], [0, 0], 'one battle: no range and no mark');
    await campaign(page);
    await page.locator('#rp-ts').selectOption({ index: 1 });                                          // one ship: its battles are split by upgrade
    await page.locator('#tg-table .tg-d').first().waitFor();
    const said = () => page.$eval('#app .tg-say p', e => e.textContent), marks = () => page.$$eval('#tg-table tbody tr', trs => trs.filter(tr => tr.querySelector('.tg-d')).map(tr => tr.querySelector('th').firstChild.textContent));
    const first = await said(), compact = await marks();
    for (const part of [/^\w+ slot 3 against \w+ slot 3\. \d+ of 27 measures differ by more than chance can explain: .*Accuracy [+−]1\d\.\d points/, /More than slot 3 changed between them: also slot 1 \(CCM1 in 80% against MWM1 in 100%\)/, /the captain skill Gm Shell Reload\. Its battles all came later,/]) if (!part.test(first)) throw new Error(`${part} is not in: ${first}`);
    same(compact.filter(l => !/^Accuracy|^Citadels/.test(l)), [], 'only what was planted is marked');
    same(await page.$$eval('#tg-table tbody tr:first-child td', tds => tds.slice(1, 3).map(td => /^[\d,]+–[\d,]+$/.test(td.querySelector('.tg-r').textContent))), [true, true], 'PR has its range in both columns');
    await page.locator('#fr-left [data-act="tg-rows"][data-v="full"]').click();
    await page.locator('#tg-table .tg-g').first().waitFor();
    same(await said(), first, 'the verdict does not hang on the rows shown');
    if (!(await marks()).includes('Accuracy')) throw new Error('Accuracy is not marked: ' + await marks());
    await page.evaluate(() => { window.walkClip = ''; navigator.clipboard.writeText = async t => { window.walkClip = t; }; });
    await page.locator('#fr-left [data-act="tg-copy"][data-v="md"]').click();
    const copied = (await page.evaluate(() => window.walkClip)).split('\n').slice(-2);
    if (!/^\| Differs from \w+ slot 3 by more than chance \|.*Accuracy/.test(copied[0]) || !/^\| Also changed \|.*slot 1, 1 captain skill, later battles/.test(copied[1])) throw new Error('the copied table leaves it out: ' + copied.join('\n'));
    await page.locator('#tg-skill, #tg-by').first().selectOption('skill');
    await page.waitForFunction(() => /^With(out)? Gm Shell Reload against/.test((document.querySelector('#app .tg-say p') || {}).textContent || ''));
  }],
  ['one upgrade one day and another the next: Targets marks nothing until enough days are known', async page => {
    await battle(page);
    await page.locator(pin('battles')).click();
    await page.locator('[data-act="rp-tab"][data-v="trends"]').click();
    await page.locator('[data-act="rp-tview"][data-v="targets"]').click();
    await page.locator('#tg-table').waitFor();
    await campaign(page);
    // keep: how many of the made-up battles stay, five a day. The first day has one upgrade in slot 3, the second another, and hits far more
    const days = keep => page.evaluate(n => {
      RP.list = RP.list.filter(r => /^made\|/.test(r.id) && +r.id.slice(5) < n);
      for (const r of RP.list) { const i = +r.id.slice(5), t = RP.trends.get(r.id), late = i >= 5 && i < 10; t.up = [t.up[0], t.up[1], i >= 10 ? '' : late ? 'PCM028_FireControl_Mod_I_US' : 'PCM006_MainGun_Mod_II']; if (late) t.hits = t.shells - i; }
      render();
    }, keep);
    const all = JSON.stringify(await page.evaluate(() => RP.list));
    const pair = () => page.$$eval('#app .tg-say p', ps => ps.map(p => p.textContent).find(t => /^(FCM1U slot 3 against MGM2|MGM2 slot 3 against FCM1U)/.test(t)) || ps.map(p => p.textContent).join(' / '));
    await days(10);
    await page.locator('#rp-ts').selectOption({ index: 1 });
    await page.waitForFunction(() => /Too few days/.test((document.querySelector('#app .tg-say') || {}).textContent || ''));
    same(await pair(), (await pair()).split('.')[0] + '. Too few days to tell a difference from chance: the battles of one day are alike, and it takes more days of play to know how much.', 'two days');
    same([await page.locator('#tg-table .tg-r').count(), await page.locator('#tg-table .tg-d').count()], [0, 0], 'two days: no range and no mark');
    if (!/against \w+ slot 3, too few days to tell$/.test(await page.$eval('#tg-table tbody tr:first-child td:nth-child(4) .tg-v', e => e.title))) throw new Error('the figure does not say why');
    await page.evaluate(list => { RP.list = JSON.parse(list); }, all);
    await days(60);                                                                                  // the same two columns, and ten more days with the slot empty
    await page.locator('#tg-table .tg-r').first().waitFor();
    if (/Too few days/.test(await page.$eval('#app .tg-say', e => e.textContent))) throw new Error('the other days are not counted');
  }],
  ['a battle with no result counts the same on every screen, also one an older Deck Log saved', async page => {
    await battle(page);                                                                              // won with 190,064 damage and 7 kills
    await page.evaluate(async () => {
      const a = JSON.parse(JSON.stringify(await DB.get('rp:sample'))), me = a.players.find(p => p.e === a.meta.me);
      Object.assign(a, { id: 'walk|left', file: 'left.wowsreplay', deaths: [] }); Object.assign(a.meta, { result: 'draw', winner: -2, damage: 20000, hasResults: false, arena: 'walk-left' });      // sunk and left, as format 3 wrote it
      RP.list.find(x => x.id === 'sample').arena = 'walk-sample';                                    // another battle
      me.died = a.meta.start + 300; delete me.res;
      await rpStore(a);
      const r = RP.list.find(x => x.id === a.id), old = async (k, o) => DB.set(k + a.id, Object.assign(await DB.get(k + a.id), o));
      delete r.kills; Object.assign(r, { x: 1, result: 'draw' });
      await old('rp:tr:', { v: 5, result: 'draw' }); await old('rp:sh:', { v: 2 });
      LIB.ses.ids = RP.list.map(x => x.id); libSaveSes();
      await DB.set('rp:index', RP.list);
    });
    await page.reload();
    const stats = sel => page.$$eval(sel + ' > div', els => Object.fromEntries(els.map(e => [e.querySelector('dt').textContent, e.querySelector('dd').textContent.trim()])));
    const until = (sel, text) => page.waitForFunction(([q, t]) => [...document.querySelectorAll(q)].some(e => e.textContent.includes(t)), [sel, text]);
    await page.locator(pin('battles')).click();
    await page.locator('[data-act="rp-tab"][data-v="session"]').click();
    await until('#app .pl-note', '1 battle has no result');                                          // the entry is built again from its summary
    const S = await stats('#app .pl-stats');
    same([S.Battles, S['Won–lost, 68%'], S['Avg frags'], S['PR, Super unicum'], await page.$eval('#app .pl-t tbody tr td:nth-child(6)', e => e.textContent)], ['2', '1–0', '3.50', '3734', '3,734'], 'the session');
    await page.locator(pin('home')).click();
    await page.locator('.ho-ses .ho-figs').waitFor();
    same([await page.$$eval('.ho-ses .ho-figs > div', l => l.find(e => e.querySelector('span').textContent === 'PR').querySelector('b').textContent.trim()), await page.$eval('.ho-byship tbody tr td:nth-child(6)', e => e.textContent)], ['3,734', '3,734'], 'Home’s session');
    await page.locator(pin('battles')).click();
    await page.locator('[data-act="rp-tab"][data-v="list"]').click();
    await page.locator('#rp-sum').waitFor();
    const O = await stats('#rp-sum');
    same([O.Battles, O.Won, O.PR], ['2', '68%', '3,734'], 'the overview');
    await page.locator('[data-act="rp-tab"][data-v="ships"]').click();
    await page.locator('#app tr[data-act="sh-pick"]').first().waitFor();
    same(await page.evaluate(() => shipTable([...SH.recs.values()], { me: true }).map(x => [x.n, x.win, x.dmg])), [[2, 67.5, 105032]], 'Ships, the recorder’s own');
    await page.locator('[data-act="rp-tab"][data-v="trends"]').click();
    await until('#app .pl-sub', '1 battle has no result');
    same(await page.$$eval('#app .tr-t', t => [...t[0].querySelectorAll('tbody tr:last-child td')].slice(1, 3).map(e => e.textContent)), ['2', '67.5%'], 'Trends');
    await page.locator('[data-act="rp-tview"][data-v="targets"]').click();
    await page.locator('#tg-table').waitFor();
    same(await page.$eval('#tg-table tbody tr:first-child td:last-child .tg-v', e => e.textContent), '3,734', 'Targets');
    await page.evaluate(() => openReplayPlayer(RP.list[0].name));
    await until('#app .pl-note', 'Counted from the 2 Random battles');
    same([await page.$eval('#fr-left', e => /3,734/.test(e.textContent) && /67\.50%/.test(e.textContent)), await page.evaluate(() => state.player.left.open)], [true, 1], 'the card counted from replays');
    // its Session and its day in Trends name the results: one won, one with none, never two won
    await page.evaluate(() => { state.snaps = [{ t: Date.now() - DAY, v: SNAP_V, tot: Z(), ships: {} }]; state.sess = null; render(); });
    same(await page.$eval('#fr-left [data-act="tab"][data-v="session"] .n', e => e.textContent), '1–0', 'the rail');
    await page.locator('#fr-left [data-act="tab"][data-v="session"]').click();
    await until('#app h2', 'This session');
    same([await page.$eval('#app h2', e => e.textContent), (await stats('#app .pl-stats'))['Wins and losses'], (await stats('#app .pl-stats'))['Win rate']], ['This session: 1 win, 0 losses, 1 with no result', '1–0', '67.5%'], 'its Session');
    same([(await stats('#app .pl-stats')).PR, await page.$eval('#fr-side .sd-chip .chip', e => e.textContent)], ['3,734', '3,734'], 'its PR, and the ship’s');
    await until('#app .pl-note', '1 battle has no result');
    same(await page.$eval('#fr-side', e => /2 of the 2 battles · 1 won, 1 with no result/.test(e.textContent)), true, 'the ship in its inspector');
    await page.locator('#fr-left [data-act="tab"][data-v="recent"]').click();
    await until('#fr-side', 'won');
    same(await page.$eval('#fr-side', e => /2 battles, 1 won, 1 with no result/.test(e.textContent)), true, 'the day in Trends');
  }],
  ['MC counts a battle left early, by an estimate, and says so on every screen', async page => {
    await battle(page);
    // the sample with an MC of its own, the same battle sunk and left after five minutes (as an older list had it), and one in a ship without averages
    const est = await page.evaluate(async () => {
      const a = await DB.get('rp:sample'), me = a.players.find(p => p.e === a.meta.me);
      const left = (id, f) => { const b = JSON.parse(JSON.stringify(a)), p = b.players.find(x => x.e === b.meta.me); Object.assign(b, { id, file: id + '.wowsreplay', deaths: [] }); Object.assign(b.meta, { result: null, winner: -2, damage: 20000, hasResults: false, ended: null, arena: id }); p.died = b.meta.start + 300; delete p.res; if (f) f(b, p); return b; };
      RP.list.find(x => x.id === 'sample').arena = 'walk-sample';                                    // another battle
      await rpStore(left('walk|left')); await rpStore(left('walk|new', (b, p) => { p.ship = 12345; }));
      Object.assign(RP.list.find(x => x.id === 'sample'), { mi: [0, 0, 2000], mx: null });            // an MC of its own: 2,000 whatever the averages
      const r = RP.list.find(x => x.id === 'walk|left'), was = libMc(r).mce;
      delete r.mx; r.x = 2;
      LIB.ses.ids = RP.list.map(x => x.id); libSaveSes();
      await DB.set('rp:index', RP.list);
      return was;
    });
    if (!(est > 0 && est < 900)) throw new Error('the estimate for 20,000 damage, no kill and five minutes: ' + est);
    await page.reload(); await started(page);
    const mean = Math.round((2000 + est) / 2), big = '~' + mean.toLocaleString('en-US'), small = '~' + mean;
    const until = (sel, text) => page.waitForFunction(([q, t]) => [...document.querySelectorAll(q)].some(e => e.textContent.includes(t)), [sel, text]);
    const says = '1 of the 2 battles in MC has no full results', out = '1 battle is not in MC';
    const figure = sel => page.$$eval(sel + ' > div', els => (els.find(e => /^MC/.test(e.querySelector('dt').textContent)) || els[0]).querySelector('dd').textContent.trim());
    await page.locator(pin('battles')).click();
    await until('#rp-sum-n', says); await until('#rp-sum-n', out);                                     // worked out again from its summary
    same(await figure('#rp-sum'), big, 'the overview');
    await page.locator('#rp-q').fill('mc>=1000');
    await page.waitForFunction(() => document.querySelector('#rp-sum-n').textContent === '');
    same(await figure('#rp-sum'), '2,000', 'the overview of the battles found');
    await page.locator('#rp-q').fill('');
    await page.locator('[data-act="rp-tab"][data-v="session"]').click();
    await until('#app .pl-note', says);
    same([await figure('#app .pl-stats'), await page.$$eval('#app .pl-t tbody tr', l => l.map(e => e.lastElementChild.textContent))], [small, [small, '-']], 'the session and its ships');
    same((await page.evaluate(() => toCsv(libSessionTable(sessionStats(libSessionItems(), state.expected))))).split('\r\n').slice(0, 2).map(l => l.split(',').slice(-2).join()), ['MC,MC estimated for', mean + ',1'], 'the copied table');
    await page.locator(pin('home')).click();
    await until('.ho-ses .ho-q', says);
    same([await page.$$eval('.ho-ses .ho-figs > div', l => l[l.length - 1].querySelector('b').textContent), await page.$eval('.ho-byship tbody tr', e => e.lastElementChild.textContent)], [big, small], 'Home’s session');
    await until('.ho-career .rl-sub', '2 recorded battles, 1 estimated');
    await page.evaluate(() => openReplayPlayer(RP.list[0].name));
    await until('#fr-left .rl-sub', 'Mean of 2 recorded battles, 1 estimated');
    same(await page.$$eval('#fr-left .rl-v', l => l[2].textContent), big, 'the rail');
    await page.locator('#fr-left [data-act="tab"][data-v="overview"]').click();
    await until('.pl-about p', says);
    await page.locator('#fr-left [data-act="tab"][data-v="ships"]').click();
    await until('#fr-side', 'over 2 recorded battles, 1 estimated');
  }],
  ['the Scoreboard rates each player by their own damage, kills and result, whoever recorded the battle', async page => {
    const a = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'test', 'replays', 'random-15.11.json.gz')))), m = a.meta, me = a.players.find(p => p.e === m.me);
    const ex = new Map(a.players.map((p, i) => [p.ship, [30000 + 5000 * (i % 7), 0.5 + 0.1 * (i % 5), 0.47 + 0.01 * (i % 6)]]));
    // by the definition, from what the replay itself recorded: kills from the kill feed, the winner as the battle announced it
    const part = (x, floor) => Math.max(0, (x - floor) / (1 - floor)), sank = e => a.deaths.filter(d => d[2] === e).length;
    const want = Object.fromEntries(a.players.map(p => { const [d, f, w] = ex.get(p.ship); return [p.e, 700 * part(p.res.dmg / d, 0.4) + 300 * part(sank(p.e) / f, 0.1) + 150 * part((p.team === m.bw ? 1 : 0) / w, 0.7)]; }));
    await page.click(pin('battles'));
    const got = await page.evaluate(async ([a, ex]) => {
      state.expected = new Map(ex); await rpStore(a, {}); await rpOpenId(a.id, 'score');
      const prs = b => Object.fromEntries(inData(rpHydrate(b)).rows.map(x => [x.p.e, x.v.pr])), foe = a.players.find(p => p.team !== a.meta.myTeam);
      const theirs = Object.assign({}, a, { meta: Object.assign({}, a.meta, { me: foe.e, myTeam: foe.team, result: a.meta.result === 'win' ? 'loss' : 'win' }) });      // the same battle, recorded by an enemy
      const draw = Object.assign({}, a, { meta: Object.assign({}, a.meta, { winner: -1, result: 'draw' }) });
      return { ours: prs(a), theirs: prs(theirs), wins: inData(rpHydrate(draw)).rows.map(x => x.pr.parts[2].pts), list: libPr(RP.list.find(r => r.id === a.id)) };
    }, [a, [...ex]]);
    const near = (x, y) => Object.keys(y).every(k => Math.abs(x[k] - y[k]) < 1e-6) && Object.keys(x).length === 24;
    same([near(got.ours, want), near(got.theirs, want), new Set(got.wins).size, got.wins[0], Math.abs(got.list - want[me.e]) < 1e-6], [true, true, 1, 0, true], 'by the definition, from our side and from theirs, no one in a draw, and in the list');
    await page.locator('.in-sb tr.in-row').first().waitFor();
    const shown = await page.evaluate(() => { const i = [...document.querySelectorAll('.in-sb thead th')].findIndex(t => t.dataset.col === 'pr'); return Object.fromEntries([...document.querySelectorAll('.in-sb tr.in-row')].map(r => [r.dataset.e, +r.children[i].textContent.replace(/\D/g, '')])); });
    same(shown, Object.fromEntries(Object.entries(want).map(([e, v]) => [e, Math.round(v)])), 'on the Scoreboard');
  }],
  // A battle keeps what its MC is worked out from (libExtra), and every screen works it out with the averages of now
  // (libMc, mcKept), the Scoreboard too (inData): one battle, one MC, also when the averages change.
  ['a battle has one MC on every screen, also when the averages change', async page => {
    const a = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'test', 'replays', 'random-15.11.json.gz'))));
    await page.click(pin('battles'));
    await page.evaluate(async a => {
      const me = a.players.find(p => p.e === a.meta.me);
      window.walkAvg = f => { const m = new Map(state.expected || []); for (const p of a.players) m.set(p.ship, [60000, 0.7, 0.5]); m.set(me.ship, [60000 * f, 0.7 * f, 0.5]); state.expected = m; render(); };
      walkAvg(1);
      await rpStore(a, {});
      LIB.ses.ids = [a.id]; libSaveSes();
      await rpOpenId(a.id, 'score');
    }, a);
    const figure = sel => page.$$eval(sel + ' > div', els => { const e = els.find(x => /^MC/.test(x.querySelector('dt').textContent)); return e ? e.querySelector('dd').textContent.trim() : null; });
    const board = () => page.evaluate(me => { const i = [...document.querySelectorAll('.in-sb thead th')].findIndex(t => t.dataset.col === 'mc'), r = document.querySelector(`.in-sb tr.in-row[data-e="${me}"]`);
      return i >= 0 && r ? r.children[i].textContent.trim() : null; }, a.meta.me);
    const seen = [];
    for (const f of [1, 0.93, 1.1]) {
      await page.evaluate(f => walkAvg(f), f);
      await page.waitForFunction(() => document.querySelector('.in-sb tr.in-row'));
      const sb = await board(), kept = await page.evaluate(id => { const v = libMc(RP.list.find(x => x.id === id)).mc; return v != null ? int(v) : null; }, a.id);
      const exact = await page.evaluate(id => libMc(RP.list.find(x => x.id === id)).mc === inData(RP.cur).by.get(RP.cur.raw.meta.me).mc.total, a.id);
      await page.locator(pin('battles')).click();
      await page.locator('[data-act="rp-tab"][data-v="list"]').click();
      await page.waitForFunction(() => document.querySelector('#rp-sum'));
      const list = await figure('#rp-sum');
      await page.locator('[data-act="rp-tab"][data-v="session"]').click();
      await page.waitForFunction(() => document.querySelector('#app .pl-stats'));
      const ses = await figure('#app .pl-stats');
      const n = t => (t == null ? null : t.replace(/,/g, ''));                                       // the Scoreboard and Session write no thousands separator
      same([n(sb), n(list), n(ses), exact], [n(kept), n(kept), n(kept), true], `the Scoreboard, the list, Session and the sums with the averages times ${f}`);
      seen.push(sb);
      await page.evaluate(id => frShow(tabId('battle', id)), a.id);
    }
    if (new Set(seen).size !== 3 || seen.some(x => !/^[\d,]+$/.test(x))) throw new Error('the MC follows the averages: ' + seen.join(', '));
  }],
  ['a full disk: nothing half saved, the status bar says so, and a note is stored once there is room', async page => {
    await battle(page);
    // As a full disk does it: the write's request succeeds and its transaction is then taken back. (Chromium
    // takes a smaller quota from the DevTools protocol but never fails a write over it.)
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...a) {
        const rq = put.apply(this, a), t = this.transaction;
        if (window.walkFull) rq.addEventListener('success', () => { Object.defineProperty(t, 'error', { value: new DOMException('full', window.walkFull) }); try { t.abort(); } catch (e) { /* taken back already */ } });
        return rq;
      };
    });
    const room = why => page.evaluate(w => { window.walkFull = w; }, why);
    const warned = () => page.$$eval('#fr-status .fr-bad', e => e.map(x => x.textContent).join());
    const stored = () => page.evaluate(() => new Promise(res => { const rq = indexedDB.open('decklog', 1); rq.onsuccess = () => { const s = rq.result.transaction('kv').objectStore('kv'), k = s.getAllKeys(), x = s.get('rp:index'), n = s.get('notes'), o = s.get('rp:sample');
      n.transaction.oncomplete = () => { rq.result.close(); res({ battles: k.result.filter(q => /^rp:(sample|walk)/.test(q)).sort(), parts: k.result.filter(q => /^rp:\w+:/.test(q)).length, list: x.result.map(r => r.id), damage: o.result.meta.damage, note: n.result || null }); }; }; }));
    const whole = { battles: ['rp:sample'], parts: 4, list: ['sample'], damage: SAMPLE.meta.damage, note: null };
    same([await warned(), await stored()], ['', whole], 'before: one battle and its four records');
    await room('QuotaExceededError');
    await page.evaluate(() => { LS.set('auto', true); RP.desk.auto = true; });
    await page.locator(pin('battles')).click();
    await page.evaluate(sample => { const a = JSON.parse(sample); a.meta.damage = 1; window.walkAgain = rpStore(a).then(() => 'stored', e => e.message); }, JSON.stringify(SAMPLE));
    same(await page.evaluate(() => window.walkAgain), 'The battle was analysed but not saved, because there is no room left on the disk. Free some space, then analyse it again.', 'analysed again');
    same([await page.evaluate(() => RP.list.map(r => [r.id, r.damage])), await stored()], [[['sample', SAMPLE.meta.damage]], whole], 'the old summary and list entry stay');
    await finished(page, 'Bravo');
    await page.waitForFunction(() => RP.errors.length === 1 && !RP.pending);
    same([await page.evaluate(() => [RP.list.map(r => r.id), RP.desk.stop, RP.desk.queued.size]), await warned(), await stored()], [[['sample'], false, 0], 'Not saved: the disk is full', whole], 'a new battle: not in the list, nothing of it stored');
    await page.locator(pin('home')).click();
    same(await warned(), 'Not saved: the disk is full', 'said on every tab');
    await page.evaluate(() => DB.again());
    same(await warned(), 'Not saved: the disk is full', 'still said with nothing to try again');
    await page.evaluate(() => mtSaveNote('Charlie', 'good captain'));
    await page.waitForTimeout(500);
    await page.evaluate(() => DB.again());
    same([await warned(), (await stored()).note], ['Not saved: the disk is full', null], 'a note, still without room');
    await room('');
    await page.evaluate(() => DB.again());                                                           // what the timer does every half minute
    same([await warned(), Object.values((await stored()).note)], ['', ['good captain']], 'room again: the note is stored and the warning goes');
    await finished(page, 'Bravo');
    await page.waitForFunction(() => RP.list.length === 2 && !RP.pending);
    await room('DataError');                                                                         // the other way a full disk shows
    await page.evaluate(() => libRemove('walk|Bravo'));
    await page.waitForFunction(() => DB.problem === 'other');
    same([await warned(), (await stored()).battles, await page.evaluate(() => [RP.list.map(r => r.id).sort(), RP.desk.dismissed.has('walk-Bravo.wowsreplay')]), await page.$eval('#in-toast', e => e.textContent)],
      ['Not saved', ['rp:sample', 'rp:walk|Bravo'], [['sample', 'walk|Bravo'], false], 'Not removed, because writing to the disk failed (it may be full)'], 'a removal that could not be stored takes nothing away, and says so');
    await page.reload();
    await page.waitForFunction(() => typeof RP !== 'undefined' && RP.ready);
    same([(await stored()).battles, await page.evaluate(() => [RP.list.length, Object.values(MT.notes)])], [['rp:sample', 'rp:walk|Bravo'], [2, ['good captain']]], 'and after a restart');
  }],
  ['a read that fails: said on screen, nothing taken for empty, nothing written over what is stored', async page => {
    await battle(page);
    await page.evaluate(() => { RP.desk.auto = true; });
    await finished(page, 'Bravo');
    await page.waitForFunction(() => RP.list.length === 2 && !RP.pending);
    await page.evaluate(async () => {
      rpDismiss('removed.wowsreplay', true); mtSaveNote('Charlie', 'good captain'); await new Promise(r => setTimeout(r, 600));
    });
    // Keys starting with one of walkBad fail as a failing disk does it: the request errors and its transaction is taken back.
    await page.addInitScript(() => {
      const bad = () => JSON.parse(sessionStorage.getItem('walkBad') || '[]');
      for (const name of ['get', 'getAll']) {
        const real = IDBObjectStore.prototype[name];
        IDBObjectStore.prototype[name] = function (...a) {
          const rq = real.apply(this, a), key = typeof a[0] === 'string' ? a[0] : a[0].lower, n = +sessionStorage.getItem('walkTimes');
          if (bad().some(b => key.startsWith(b)) && n > 0) { sessionStorage.setItem('walkTimes', n - 1); this.transaction.abort(); }
          return rq;
        };
      }
    });
    const fail = (keys, times = 1e6) => page.evaluate(([k, n]) => { sessionStorage.setItem('walkBad', JSON.stringify(k)); sessionStorage.setItem('walkTimes', n); }, [keys, times]);
    const restart = async () => { await page.reload(); await page.waitForFunction(() => typeof RP !== 'undefined' && RP.ready && FR.ready); };
    const warned = () => page.$$eval('#fr-status .fr-bad', e => e.map(x => x.textContent).join());
    const stored = () => page.evaluate(() => new Promise(res => { const rq = indexedDB.open('decklog', 1); rq.onsuccess = () => { const out = {}, c = rq.result.transaction('kv').objectStore('kv').openCursor(); c.onsuccess = () => { const x = c.result; if (x) { out[x.key] = x.value; x.continue(); } else { rq.result.close(); res(out); } }; }; }));
    const kept = async () => { const s = await stored(); return [s['rp:index'].map(r => r.id).sort(), Object.values(s.notes), s['rp:dismissed'], Object.keys(s).filter(k => /^rp:(sample|walk)/.test(k)).length]; };
    const all = [['sample', 'walk|Bravo'], ['good captain'], ['removed.wowsreplay'], 2];
    same(await kept(), all, 'before');

    await fail(['rp:index'], 2);                                   // a hiccup: the third try reads it
    await restart();
    same([await page.evaluate(() => RP.list.length), await warned()], [2, ''], 'two failed tries are not noticed');

    const open = (await tabs(page)).map(t => t.replace('*', ''));
    await fail(['rp:index', 'rp:dismissed', 'notes']);
    await restart();
    await page.waitForFunction(() => DB.problem === 'read');
    await page.locator(pin('battles')).click();
    same([await page.$eval('#rp-unread h2', e => e.textContent), await warned(), /analysed/.test(await page.$eval('#fr-status', e => e.textContent))], ['Your saved battles could not be read', 'Saved data not read', false], 'the Battles tab and the status bar');
    await finished(page, 'Charlie');                               // each of these used to write its own little list over the stored one
    await page.evaluate(() => { rpDismiss('another.wowsreplay', true); mtSaveNote('Delta', 'written meanwhile'); return rpForget('gone'); });
    await page.evaluate(sample => { const a = JSON.parse(sample); a.id = 'walk|Echo'; return rpStore(a).then(() => 'stored', e => e.message); }, JSON.stringify(SAMPLE)).then(x => same(x, 'reading from the disk failed', 'a battle added by hand'));
    await page.waitForTimeout(1500);
    same([await page.evaluate(() => [RP.list.length, RP.pending]), await kept()], [[0, 0], all], 'all of it still stored');
    await page.locator(pin('home')).click();
    await page.locator('#rp-unread').waitFor();
    await page.evaluate(() => { openSettings(); });
    await page.locator('#s-clear').click();
    await page.locator('#s-clear').click();
    await page.waitForFunction(() => document.querySelector('#s-clear').textContent === 'Could not clear');
    same(await kept(), all, 'nor is it cleared while the notes are not read');
    await page.locator('#s-close').click();

    await fail([]);                                                // the disk answers again
    await retried(page);
    await page.waitForFunction(() => RP.list.length === 2);
    same(await page.locator('#rp-unread').count(), 0, 'Try again brings the battles back');
    await page.evaluate(() => mtKeep());                            // what its timer does every 15 seconds
    same(Object.values((await stored()).notes).sort(), ['good captain', 'written meanwhile'], 'the note written meanwhile joins the others');
    await finished(page, 'Charlie');
    await page.waitForFunction(() => RP.list.length === 3 && !RP.pending);
    same([(await kept())[0], await tabs(page)], [['sample', 'walk|Bravo', 'walk|Charlie'], open], 'a battle joins the list, and the tabs are as they were');

    await page.evaluate(async () => { for (const p of ['rp:tr:', 'rp:sh:', 'rp:hm:']) await DB.save((await DB.range(p)).map(([k]) => [k, undefined])); });      // the views make these again from the battles
    await page.waitForTimeout(300);
    await fail(['rp:sample']);                                     // one battle whose summary cannot be read, and there is no copy of it
    await page.evaluate(() => bkClear());
    await restart();
    await page.locator(pin('battles')).click();
    for (const v of ['ships', 'maps', 'trends']) { await page.locator(`#fr-left [data-act="rp-tab"][data-v="${v}"]`).click(); await page.waitForFunction(() => !SH.job && !HM.job && !rpTrendJob); }
    const recs = Object.keys(await stored()).filter(k => /^rp:(tr|sh|hm):/.test(k) && k.endsWith(':sample'));
    same(recs, [], 'no empty record is kept for it');
    await page.locator('#fr-left [data-act="rp-tab"][data-v="list"]').click();
    await page.evaluate(() => rpPick('sample'));
    await page.locator('#app', { hasText: 'could not be read from this computer' }).waitFor();
    same([await page.evaluate(() => RP.list.length), (await kept())[0].length], [3, 3], 'its row stays');
    await fail([]);
    await retried(page);
    await page.locator('#app .bt-top').waitFor();
  }],
  ['a note typed while the notes cannot be read: kept, also by a restart, and joined with the others', async page => {
    await playing(page, LINEUP);
    const [first, second] = LINEUP.players.filter(p => p.rel === 2).map(p => p.name), pick = async name => { await page.locator('#app tr[data-act="mt-pick"] .chip').first().waitFor(); await page.locator('#app .pl-count .spin').waitFor({ state: 'detached' }); await page.locator(`#app tr[data-act="mt-pick"][data-v="${name}"]`).click(); await page.locator(`#mt-note[data-v="${name}"]`).waitFor(); };
    const stored = () => page.evaluate(async () => { const n = (await DB.peek('notes')) || {}; return Object.keys(n).sort().map(k => n[k]); });
    await page.evaluate(([a, b]) => { mtSaveNote(a, 'good captain'); mtSaveNote(b, 'rams'); }, [first, second]);
    await page.waitForFunction(() => !MT.typed.size);
    same(await stored(), ['good captain', 'rams'], 'before');
    await page.addInitScript(() => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (k) { const rq = get.call(this, k); if (k === 'notes' && sessionStorage.getItem('walkBad')) this.transaction.abort(); return rq; };
    });
    const bad = on => page.evaluate(v => (v ? sessionStorage.setItem('walkBad', '1') : sessionStorage.removeItem('walkBad')), on);
    await bad(true);
    await page.reload(); await started(page);
    await page.locator(pin('match')).click(); await pick(first);
    same([await page.$eval('#mt-note', e => e.value), await page.$eval('#mt-unread', e => e.textContent)], ['', 'Your notes could not be read from this computer. What you write here is kept and joins them once they can.'], 'the note box');
    await page.locator('#mt-note').fill('goes left');             // and the app closed at once
    await page.reload(); await started(page);
    await page.locator(pin('match')).click(); await pick(first);
    same(await page.$eval('#mt-note', e => e.value), 'goes left', 'after a restart, the notes still not read');
    await page.locator('#mt-note').fill('goes left, late');
    await bad(false);
    await page.evaluate(() => mtKeep());                            // what its timer does every 15 seconds
    same([await stored(), await page.$eval('#mt-note', e => e.value)], [['good captain / goes left, late', 'rams'], 'good captain / goes left, late'], 'once they can be read');
    await pick(second);                                             // straight from the box: the click picks the row
    same([await page.locator('#mt-unread').count(), await page.locator(`#app tr[data-v="${first}"] .mt-tag`).count()], [0, 1], 'nothing more to say, and the note is marked in the table');
    await page.locator('#mt-note').fill('');
    await page.waitForFunction(() => !MT.typed.size);
    same(await stored(), ['good captain / goes left, late'], 'a note emptied is gone');
    await pick(first);
    same(await page.locator(`#app tr[data-v="${second}"] .mt-tag`).count(), 0, 'nor is it marked');
    await page.reload(); await started(page);
    same([await stored(), await page.evaluate(() => [Object.values(MT.notes), LS.get('noteEdits', null)])], [['good captain / goes left, late'], [['good captain / goes left, late'], []]], 'and after a restart');
  }],
  ['a battle stored while the disk is busy and a view of all battles is drawn keeps its records', async page => {
    await battle(page);
    await page.locator(pin('battles')).click();
    const parts = id => page.evaluate(async k => { const [t, s, h] = [await DB.peek('rp:tr:' + k), await DB.peek('rp:sh:' + k), await DB.peek('rp:hm:' + k)]; return [!!t && !t.none && t.damage > 0, !!s && s.ps.length, !!h && h.ps.length]; }, id);
    const whole = await parts('sample');
    same([whole[0], whole[1] > 0, whole[2] > 0], [true, true, true], 'the records of a battle');
    for (const [view, id] of [['trends', 'walk|1'], ['ships', 'walk|2'], ['maps', 'walk|3']]) {
      await page.locator(`[data-act="rp-tab"][data-v="${view}"]`).click();
      await page.waitForFunction(() => !rpTrendsNeedWork() || !shNeedWork() || !hmNeedWork());
      const was = await page.evaluate(async ([sample, name]) => {
        const a = JSON.parse(sample); a.id = name; a.file = name + '.wowsreplay'; a.meta.arena = name; RP.list.find(x => x.id === 'sample').arena = 'walk-sample';      // another battle
        for (let i = 0; i < 40; i++) DB.set('walk:' + i % 4, 'x'.repeat(2e6));       // writes waiting
        const done = rpStore(a); let early = null;
        while (!RP.list.some(r => r.id === name)) await new Promise(r => setTimeout(r, 1));
        render(); early = (await DB.peek('rp:' + name)) === undefined;                // the list has the battle, the disk does not
        await done; await Promise.all([rpTrendsPrepare(), shPrepare(), hmPrepare()]);
        return early;
      }, [JSON.stringify(SAMPLE), id]);
      same([was, await parts(id)], [true, whole], view + ': drawn before the battle was on the disk, and its records');
    }
    // a record left empty by an older Deck Log is made again, and one of a battle that has nothing to add up is not made over and over
    await page.evaluate(async () => { await DB.put('rp:tr:walk|1', { v: TREND_V, none: true }); await DB.put('rp:sh:walk|1', { v: SH_V, ps: [] }); await DB.put('rp:hm:walk|1', { v: HM_V, ps: [] }); for (let i = 0; i < 4; i++) await DB.del('walk:' + i); });
    await page.reload(); await started(page);
    await page.evaluate(() => Promise.all([rpTrendsPrepare(), shPrepare(), hmPrepare()]));
    same(await parts('walk|1'), whole, 'the empty records of an older Deck Log');
    const again = await page.evaluate(async () => {
      RP.trends.set('walk|1', { v: TREND_V, none: 1 }); SH.recs.set('walk|1', { v: SH_V, ps: [], none: 1 }); HM.recs.set('walk|1', { v: HM_V, ps: [], none: 1 });
      return [rpTrendsNeedWork(), shNeedWork(), hmNeedWork()];
    });
    same(again, [false, false, false], 'a battle with nothing to add up');
  }],
  ['an answer without ships is no reading: the card stays, and the session counts from the last good one', async (page, world) => {
    const a = Object.assign({}, world.accounts.get(1001));
    world.accounts = new Map([...world.accounts, [1001, a]]); world.bare = new Set();
    const load = () => page.evaluate(() => { const p = state.player; return openPlayer(p.region, p.id, p.nick, true); });
    const kept = () => page.evaluate(async () => (await DB.peek('snaps:na:1001')).map(s => s.tot[0]));
    const session = () => page.$eval('#app .pl-stats dd', e => e.textContent);
    await player(page, 'Alpha');
    a.battles += 5; await load();
    await page.locator('[data-act="tab"][data-v="session"]').first().click();
    same([await session(), await kept()], ['5', [100, 105]], 'a session of five battles');
    world.bare.add(1001); a.battles += 3; await load();
    same([await session(), await kept(), await page.evaluate(() => [state.player.ships.length > 0, explain(state.error)])], ['5', [100, 105], [true, 'Wargaming sent this player’s totals without their ships, so nothing was updated. Try again in a minute.']], 'no ships: what was known stays, with the reason');
    if (!/without their ships/.test(await page.evaluate(() => document.body.textContent))) throw new Error('the reason is not on screen');
    world.bare.delete(1001); await load();
    same([await session(), await kept(), await page.evaluate(() => state.error)], ['8', [100, 105, 108], null], 'the next good answer');
    // what an older Deck Log kept of such an answer
    await page.evaluate(async () => { const l = await DB.read('snaps:na:1001'); l.splice(1, 0, { t: l[0].t + 1, v: 3, tot: [0, 0, 0, 0, 0, 0], ships: {} }); await DB.set('snaps:na:1001', l); });
    a.battles += 1; await load();
    same([await session(), await kept()], ['9', [100, 105, 108, 109]], 'a snapshot of nothing from before');
    await page.evaluate(() => { clearTimeout(BK.timer); });
    // an account that has no battles has no session, and a first look at one without ships says why
    world.bare.add(1002); await find(page, 'Bravo');
    await page.waitForFunction(() => /without their ships/.test(document.body.textContent) && !state.loading);
  }],
  ['Trends and Targets add up one kind of battle until another is picked', async page => {
    await battle(page);
    await page.locator(pin('battles')).click();
    await page.locator('[data-act="rp-tab"][data-v="trends"]').click();
    await page.waitForFunction(() => RP.trends && !rpTrendsNeedWork());
    same(await page.locator('#rp-tk').count(), 0, 'one kind of battle: nothing to pick');
    await campaign(page);
    await page.evaluate(() => { for (const r of RP.list) { const i = +r.id.slice(5); if (/^made/.test(r.id) && i % 5 === 0) RP.trends.get(r.id).mode = 'cooperative'; } render(); });
    const sub = () => page.$eval('#app .bl-mh span', e => e.textContent), model = () => page.evaluate(() => [RP.tv.recs.length, RP.tv.left]);
    same(await page.$$eval('#rp-tk option', o => o.map(e => e.textContent)), ['Random battles (49)', 'Co-op battles (12)', 'Every kind of battle'], 'the kinds');
    same([/ · 49 Random battles/.test(await sub()), await model()], [true, [49, 12]], 'at first the kind played most: ' + await sub());
    if (!/12 battles of other kinds are left out/.test(await page.$eval('#app', e => e.textContent))) throw new Error('Trends does not say what is left out');
    await page.locator('[data-act="rp-tview"][data-v="targets"]').click(); await page.locator('#tg-table').waitFor();
    same([/ · 49 Random battles/.test(await sub()), await model()], [true, [49, 12]], 'Targets: ' + await sub());
    await page.locator('#rp-tk').selectOption('cooperative');
    same([/ · 12 Co-op battles/.test(await sub()), await model()], [true, [12, 49]], 'Co-op: ' + await sub());
    await page.locator('#rp-tk').selectOption('all');
    same([/ · 61 battles/.test(await sub()), await model()], [true, [61, 0]], 'every kind: ' + await sub());
    // every kind, and the later build played in another kind of battle: that is named
    await page.evaluate(() => { for (const r of RP.list) { const t = RP.trends.get(r.id); t.mode = /FireControl/.test((t.up || [])[2]) ? 'cooperative' : 'pvp'; } });
    await page.locator('#rp-ts').selectOption({ index: 1 });
    await page.waitForFunction(() => /slot 3 against/.test((document.querySelector('#app .tg-say p') || {}).textContent || ''));
    const said = await page.$eval('#app .tg-say p', e => e.textContent);
    if (!/also the kind of battle \((Co-op in 100% against Random in 100%|Random in 100% against Co-op in 100%)\)/.test(said)) throw new Error('the kind of battle is not named: ' + said);
  }],
  ['the signs on the card: only where a difference is larger than chance', async (page, world) => {
    const today = Date.UTC(2026, 11, 20, 15), a = Object.assign({}, world.accounts.get(1001), { last: today / 1000 - 3600, kills: 0.5 });
    world.accounts = new Map([...world.accounts, [1001, a]]);
    await page.clock.setFixedTime(new Date(today));
    // 40 days of two battles each, ending in today's totals; from the fifth day before the end four times the damage
    await page.evaluate(([now, t, n]) => {
      const days = [], s = now.slice();
      for (let i = 0; i <= n; i++) {
        days.unshift({ date: new Date(t - i * 864e5).toISOString().slice(0, 10).replace(/-/g, ''), s: s.slice() });
        [2, i % 2 ? 2 : 0, 2 * (i < 5 ? 160000 : 30000 + (i * 7 % 5) * 5000), i % 3, 3000, i % 2].forEach((v, k) => { s[k] -= v; });
      }
      return DB.set('hist:na:1001', { own: true, days, spans: [[days[0].date, days[n].date]] });
    }, [[a.battles, Math.round(a.battles * 0.55), a.battles * 60000, Math.round(a.battles * 0.5), a.battles * 1500, Math.round(a.battles * 0.4)], today, 40]);
    await player(page, 'Alpha'); await page.locator('[data-act="tab"][data-v="recent"]').first().click();
    const row = page.locator('#app table tr', { hasText: 'Last 7 days' }).first(); await row.waitFor();
    const marks = await row.locator('.chg').evaluateAll(l => l.map(e => [e.textContent.slice(0, 1), e.className, e.title.replace(/^.*?(The|Too)/, '$1')]));
    same(marks.filter(m => m[0] === '▲'), [['▲', 'chg up', 'The difference is larger than chance explains.']], 'marked: the damage');
    same([marks.length > 1, marks.filter(m => m[0] !== '▲').every(m => /^[+−]/.test(m[0]) && m[1] === 'chg' && m[2] === 'The difference can be chance.')], [true, true], 'the others show the difference only: ' + JSON.stringify(marks));
    await page.locator('[data-act="tab"][data-v="overview"]').first().click();
    same(await page.$$eval('.pl-box .chg, .sd-kv .chg', l => l.map(e => e.textContent.slice(0, 1) === '▲')).then(l => l.filter(Boolean).length), 1, 'the week on the Overview says the same');
  }],
  ['a lost database: filled again from the copy, and the app says so until it is told OK', async (page, world) => {
    await battle(page);
    for (const who of ['Bravo', 'Charlie']) { await page.evaluate(() => { RP.desk.auto = true; }); await finished(page, who); await page.waitForFunction(w => RP.list.some(r => r.id === 'walk|' + w) && !RP.pending, who); }
    await player(page, 'Alpha');
    await holds(page, () => DB.keys().then(k => k.some(x => x.startsWith('hist:')) && k.some(x => x.startsWith('snaps:'))));
    await page.evaluate(async () => { mtSaveNote('Charlie', 'good captain'); await DB.set('dr:sample', { ships: [], seen: ['na:1'] }); await new Promise(r => setTimeout(r, 500)); });
    same((await copied(page))[1].includes('rp:walk|Charlie'), true, 'a battle in the copy');
    await page.evaluate(() => libRemove('walk|Charlie'));
    await holds(page, () => DB.keys().then(k => !k.includes('rp:walk|Charlie')));
    const id = idOf('Alpha')[0], want = ['dr:sample', `hist:na:${id}`, 'notes', 'rp:dismissed', 'rp:index', 'rp:sample', 'rp:walk|Bravo', `snaps:na:${id}`];
    same(await copied(page), ['', want], 'the copy holds what cannot be had again, and not the battle removed');
    const read = () => page.evaluate(async ks => { const out = []; for (const k of ks) out.push(await DB.peek(k)); return out; }, want), before = await read();
    same([await noticed(page), await page.locator('#fr-status .fr-bad').count()], ['', 0], 'nothing to say before');

    const open = await tabs(page);
    world.lag = 600;
    await wiped(page, null, async () => {                          // what was opened now used to be closed again at the end of the start
      await page.locator('#app h2', { hasText: 'Putting your saved data back' }).waitFor();
      const at = await page.locator(pin('battles')).boundingBox();
      await page.mouse.click(at.x + 5, at.y + 5); await page.keyboard.press('Control+k'); await page.keyboard.type('Bravo'); await page.keyboard.press('Control+,');
      same(await page.evaluate(() => [FR.ready, FR.strip.on, document.querySelector('#q').value, document.querySelector('#settings').open]), [false, 'home', '', false], 'no input while it is filled');
    });
    world.lag = 0;
    same(await tabs(page), open, 'the tabs as they were');
    same(await read(), before, 'every record as it was');
    await page.locator(pin('home')).click();
    same(await noticed(page), 'Deck Log’s saved data was lost and has been put back. The database on this computer was damaged or missing, so it was filled again from the copy Deck Log keeps: 2 battles, with your notes, daily totals, session snapshots, the averages behind DR and which battles you had removed.', 'on Home');
    await page.locator(pin('battles')).click();
    same([!!(await noticed(page)), await page.$eval('#fr-status .fr-bad', e => e.textContent), await page.locator('#fr-left .bl-row').count()], [true, 'Saved data was put back', 2], 'in Battles and in the status bar, with the rows');
    await page.evaluate(() => rpPick('walk|Bravo'));
    await page.locator('#app .bt-top').waitFor();
    await page.locator('#fr-left [data-act="rp-tab"][data-v="ships"]').click();
    await page.waitForFunction(() => !SH.job && document.querySelector('#app tr[data-act="sh-pick"]'));
    await page.reload(); await started(page);
    await page.locator(pin('home')).click();
    same(!!(await noticed(page)), true, 'still there after a restart');
    await page.locator('#bk-note [data-act="bk-ok"]').click();
    same([await page.locator('#bk-note').count(), await page.locator('#fr-status .fr-bad').count()], [0, 0], 'gone with OK');
    await holds(page, () => DB.peek('whole').then(w => !w.lost));
    await page.reload(); await started(page);
    same([await noticed(page), await page.evaluate(() => RP.list.map(r => r.id).sort())], ['', ['sample', 'walk|Bravo']], 'and for good');

    await wiped(page, () => fs.writeFileSync(fileOf(world, 'rp:index'), 'damaged'));
    await page.waitForFunction(() => !BK.whole.join);
    same([await page.evaluate(() => RP.list.map(r => r.id).sort()), await page.evaluate(() => RP.list.every(r => r.damage > 0 && r.x))], [['sample', 'walk|Bravo'], true], 'the list damaged in the copy: made again from the battles');

    await copied(page);
    await wiped(page, () => { for (const k of ['rp:walk|Bravo', 'notes']) fs.writeFileSync(fileOf(world, k), 'damaged'); });
    await page.locator(pin('home')).click();
    same([await page.evaluate(() => RP.list.map(r => r.id)), /1 battle, with .* 1 battle could not be put back; .* Damaged in the copy too, so gone: your notes\.$/.test(await noticed(page))], [['sample'], true], 'what is damaged there too is named, and has no row');
  }],
  ['a lost database without a copy to fill it: said, and nothing is written while the copy cannot be read', async (page, world) => {
    await page.addInitScript(() => { const real = Object.getOwnPropertyDescriptor(IDBVersionChangeEvent.prototype, 'dataLoss').get; Object.defineProperty(IDBVersionChangeEvent.prototype, 'dataLoss', { get() { return sessionStorage.getItem('walkLoss') || real.call(this); } }); });
    await battle(page);
    await copied(page);
    await page.evaluate(() => sessionStorage.setItem('walkLoss', 'total'));
    await wiped(page, () => fs.rmSync(world.copy, { recursive: true }));
    await page.locator(pin('home')).click();
    same([/damaged and is gone.* there was no copy of it yet/.test(await noticed(page)), await page.$eval('#fr-status .fr-bad', e => e.textContent)], [true, 'Saved data was lost'], 'no copy yet');
    await page.evaluate(() => sessionStorage.removeItem('walkLoss'));
    await page.locator('#bk-note [data-act="bk-ok"]').click();

    await battle(page);
    await page.evaluate(() => mtSaveNote('Charlie', 'good captain')); await noted(page);
    await copied(page);
    let back;
    await wiped(page, () => { back = blocked(world); });
    await page.locator(pin('battles')).click();
    same(await page.$eval('#rp-unread h2', e => e.textContent), 'Your saved battles could not be read', 'the copy cannot be read');
    await page.evaluate(sample => { const a = JSON.parse(sample); a.id = 'walk|Echo'; return rpStore(a).then(() => 'stored', e => e.message); }, JSON.stringify(SAMPLE)).then(x => same(x, 'reading from the disk failed', 'a battle meanwhile is not stored'));
    back();
    await retried(page);
    await page.waitForFunction(() => RP.list.length === 1);
    same([await page.locator('#rp-unread').count(), !!(await noticed(page)), Object.values(await page.evaluate(() => DB.peek('notes')))], [0, true, ['good captain']], 'Try again fills it');
  }],
  ['the copy: a battle that cannot be read comes from it, the app says when it cannot be written, and Clear saved stats empties it', async (page, world) => {
    await battle(page);
    await page.evaluate(async () => { mtSaveNote('Charlie', 'good captain'); await DB.set('dr:sample', { ships: [], seen: ['na:1'] }); await new Promise(r => setTimeout(r, 500)); });
    await copied(page);
    await page.addInitScript(() => {          // a value that cannot be read until it is written again, as a missing file beside the database does it
      const { get, put } = IDBObjectStore.prototype, bad = () => JSON.parse(sessionStorage.getItem('walkBad') || '[]');
      IDBObjectStore.prototype.get = function (k) { const rq = get.call(this, k); if (bad().includes(k)) this.transaction.abort(); return rq; };
      IDBObjectStore.prototype.put = function (v, k) { sessionStorage.setItem('walkBad', JSON.stringify(bad().filter(x => x !== k))); return put.call(this, v, k); };
    });
    const bad = keys => page.evaluate(k => sessionStorage.setItem('walkBad', JSON.stringify(k)), keys);
    world.busy = ['notes', 'dr:sample'];                            // these two cannot be read from the copy either, for now
    await bad(['rp:sample', 'notes', 'dr:sample']);
    await page.reload(); await started(page);
    await page.locator(pin('battles')).click();
    await page.evaluate(() => rpPick('sample'));
    await page.locator('#app .bt-top').waitFor();
    await page.waitForFunction(() => !JSON.parse(sessionStorage.getItem('walkBad')).includes('rp:sample'));
    await bad([]);                                                 // the others can be read again, but the app has not read them: making the copy must not count as that
    await page.evaluate(() => bkCatch());
    same([await page.evaluate(async () => [DB.problem, await DB.set('notes', { x: 1 }), await DB.set('dr:sample', {})]), Object.values(await page.evaluate(() => DB.peek('notes')))], [['read', false, false], ['good captain']], 'what the app has not read is still not written over');
    world.busy = '';
    await bad(['notes', 'dr:sample', 'rp:index']);
    await restarted(page);
    same([await page.evaluate(async () => [DB.problem, RP.list.length, Object.values(await DB.get('notes')), (await DB.get('dr:sample')).seen]), await noticed(page)], [['', 1, ['good captain'], ['na:1']], ''], 'the list, the notes and the sample come from the copy too');
    await bad([]);
    await restarted(page);

    world.full = true;                                             // the copy cannot be written
    await page.evaluate(() => mtSaveNote('Delta', 'second note')); await noted(page);
    await page.evaluate(() => bkFlush());
    same(await page.$eval('#fr-status .fr-bad', e => e.textContent), 'No copy written', 'in the status bar');
    await page.keyboard.press('Control+,');
    await page.locator('#s-copy', { hasText: 'The last try failed: there is no room left on the disk.' }).waitFor();
    world.full = false;
    same([(await copied(page))[0], await page.locator('#fr-status .fr-bad').count()], ['', 0], 'written at the next try');
    await page.locator('#s-clear').click();
    await page.locator('#s-clear').click();
    await page.locator('#s-clear', { hasText: 'Cleared' }).waitFor();
    await page.locator('#s-close').click();
    const left = (await copied(page))[1];
    same([left.includes('rp:sample'), left.includes('rp:index'), left.includes('notes')], [false, false, true], 'after Clear only the notes are in the copy');
    await page.reload(); await started(page);
    same([await page.evaluate(() => RP.list.length), await noticed(page)], [0, ''], 'cleared is not lost');
    await wiped(page);
    same([await page.evaluate(() => RP.list.length), Object.keys(await page.evaluate(() => DB.peek('notes'))).length], [0, 2], 'and nothing cleared comes back');
  }],
  ['a damaged value: it reads as nothing without an error, comes from the copy, and costs no battle, list or note', async (page, world) => {
    await battle(page);
    for (const who of ['Bravo', 'Charlie']) { await page.evaluate(() => { RP.desk.auto = true; }); await finished(page, who); await page.waitForFunction(w => RP.list.some(r => r.id === 'walk|' + w) && !RP.pending, who); }
    await page.evaluate(() => mtSaveNote('Charlie', 'good captain')); await noted(page);
    await copied(page);
    const rows = () => page.evaluate(() => RP.list.map(r => r.id).sort()), three = ['sample', 'walk|Bravo', 'walk|Charlie'], value = async k => ((await inDb(page)).find(x => x[0] === k) || [])[1];
    const notes = async () => Object.values((await page.evaluate(() => DB.get('notes'))) || {}), says = () => page.$$eval('#fr-status .fr-bad', e => e.map(x => x.textContent).join());
    const pick = async id => { await page.locator(pin('battles')).click(); await page.evaluate(x => { rpUnpick(); return rpPick(x); }, id); };

    await byHand(page, [['rp:walk|Bravo', null], ['rp:index', null], ['notes', null]]);
    await restarted(page);
    same([await rows(), await notes(), await noticed(page), await says()], [three, ['good captain'], '', ''], 'the list and the notes, as if nothing had been');
    await pick('walk|Bravo');
    await page.locator('#app .bt-top').waitFor();
    await holds(page, () => DB.peek('rp:walk|Bravo').then(a => !!a));
    same([await rows(), (await value('rp:index')).length, Object.values(await value('notes'))], [three, 3, ['good captain']], 'and whole again in the database');

    await restarted(page);
    await byHand(page, [['rp:walk|Bravo']]);                       // not damaged but gone, while the app runs: the copy is asked before its row goes
    await pick('walk|Bravo');
    await page.locator('#app .bt-top').waitFor();
    await holds(page, () => DB.peek('rp:walk|Bravo').then(a => !!a));
    same([await rows(), await noticed(page)], [three, ''], 'it is back');

    const bravo = await value('rp:walk|Bravo');
    await byHand(page, [['rp:walk|Bravo', null]]);
    fs.writeFileSync(fileOf(world, 'rp:walk|Bravo'), 'damaged');
    await restarted(page);
    await pick('walk|Bravo');
    await page.locator('#app', { hasText: 'could not be read from this computer' }).waitFor();
    same([await rows(), (await value('rp:index')).length], [three, 3], 'damaged in both: it says so and keeps its row');
    await byHand(page, [['rp:walk|Bravo', bravo]]);
    await retried(page);
    await page.locator('#app .bt-top').waitFor();
    await page.evaluate(() => { BK.want.set('rp:walk|Bravo', { gone: false }); }); await copied(page);

    await byHand(page, [['rp:index', null]]);
    fs.writeFileSync(fileOf(world, 'rp:index'), 'damaged');
    await restarted(page);
    await page.waitForFunction(() => !BK.whole.join && RP.list.length === 3);
    same([await rows(), await page.evaluate(() => RP.list.every(r => r.damage > 0 && r.x)), (await value('rp:index')).length], [three, true, 3], 'the list damaged in both: made again from the battles');
    await copied(page);

    await byHand(page, [['notes', null]]);
    fs.writeFileSync(fileOf(world, 'notes'), 'damaged');
    await restarted(page);
    await page.locator(pin('home')).click();
    await page.locator('#bk-note').waitFor();
    same([await noticed(page), await says(), await notes()], ['Some of Deck Log’s saved data was damaged. Damaged in the copy too, so gone: your notes.', 'Saved data was damaged', []], 'the notes damaged in both: said');
    await page.evaluate(() => mtSaveNote('Delta', 'a new one')); await noted(page);
    await copied(page);
    same(Object.values(await value('notes')), ['a new one'], 'and new ones are stored');
    await page.locator('#bk-note [data-act="bk-ok"]').click();

    await page.evaluate(() => { mtSaveNote('Echo', 'a second'); }); await noted(page);      // closed before the copy had it
    await byHand(page, [['notes', null]]);
    await restarted(page);
    same([await notes(), /The copy was a moment older, so the last change may be missing: your notes\.$/.test(await noticed(page))], [['a new one'], true], 'the copy a moment behind: said too');
    await page.locator('#bk-note [data-act="bk-ok"]').click();

    await restarted(page);
    await byHand(page, [['rp:walk|Bravo']]);
    fs.unlinkSync(fileOf(world, 'rp:walk|Bravo'));
    await pick('walk|Bravo');
    await page.locator('#in-toast', { hasText: 'is gone, so it was taken off your list' }).waitFor();
    same(await rows(), ['sample', 'walk|Charlie'], 'gone from both: only now its row goes, and the app says it');
  }],
  ['a database older than its copy, or with only a part of it: the copy fills it up and is not written over', async (page, world) => {
    await battle(page);
    const stored = async who => { await page.evaluate(() => { RP.desk.auto = true; }); await finished(page, who); await page.waitForFunction(w => RP.list.some(r => r.id === 'walk|' + w) && !RP.pending, who); };
    const rows = () => page.evaluate(() => RP.list.map(r => r.id).sort()), notes = async () => Object.values((await page.evaluate(() => DB.get('notes'))) || {}).sort();
    const records = async () => (await inDb(page)).map(x => x[0]).filter(k => /^rp:(sample|walk)/.test(k)).sort(), n = async () => new Map(await inDb(page)).get('mark').n;
    await stored('Bravo'); await stored('Charlie');
    await page.evaluate(() => mtSaveNote('Charlie', 'good captain')); await noted(page);
    await copied(page);
    const before = await inDb(page), open = await tabs(page);

    await stored('Delta');
    await page.evaluate(() => { mtSaveNote('Delta', 'rams'); return libRemove('walk|Bravo'); }); await noted(page);
    await copied(page);
    const at = await n();
    await leftAs(page, before, true);                              // what a power cut can leave: the database as it was before that
    await page.waitForFunction(() => !BK.whole.join && RP.list.length === 3);
    await holds(page, () => DB.keys().then(k => !k.includes('rp:walk|Bravo')));
    same([await rows(), await notes(), await records()], [['sample', 'walk|Charlie', 'walk|Delta'], ['good captain', 'rams'], ['rp:sample', 'rp:walk|Charlie', 'rp:walk|Delta']], 'the battle and the note are back, and the battle removed is not');
    same([(await n()) > at, await tabs(page)], [true, open], 'counting on from the copy, the tabs as they were');
    await page.locator(pin('home')).click();
    same([await noticed(page), await page.$eval('#fr-status .fr-bad', e => e.textContent)], ['Some of Deck Log’s saved data was lost and has been put back. The database on this computer did not have the last changes any more, as after a power cut, so they came from the copy Deck Log keeps: 1 battle, your notes and which battles you had removed.', 'Saved data was put back'], 'on Home');
    await page.locator('#bk-note [data-act="bk-ok"]').click();
    await page.evaluate(() => bkCatch());
    same((await copied(page))[1].filter(k => /^rp:(sample|walk)/.test(k)), ['rp:sample', 'rp:walk|Charlie', 'rp:walk|Delta'], 'the copy still has them');
    await restarted(page);
    same([await rows(), await noticed(page)], [['sample', 'walk|Charlie', 'walk|Delta'], ''], 'and nothing more to say at the next start');

    await page.locator('#fr-left [data-act="rp-tab"][data-v="ships"]').count() || await page.locator(pin('battles')).click();
    await page.locator('#fr-left [data-act="rp-tab"][data-v="ships"]').click();
    await page.waitForFunction(() => !SH.job && document.querySelector('#app tr[data-act="sh-pick"]'));
    await leftAs(page, [['rp:walk|Charlie'], ['rp:walk|Delta'], ['notes'], ['rp:tr:walk|Charlie', { stale: 1 }]]);      // only a part is there
    same(((await inDb(page)).find(x => x[0] === 'rp:tr:walk|Charlie') || [0, {}])[1].stale, undefined, 'what was worked out from the battle before is made again');
    same([await rows(), await records(), await notes()], [['sample', 'walk|Charlie', 'walk|Delta'], ['rp:sample', 'rp:walk|Charlie', 'rp:walk|Delta'], ['good captain', 'rams']], 'what was missing is back');
    await page.locator(pin('home')).click();
    same(/so they came from the copy Deck Log keeps: 2 battles and your notes\.$/.test(await noticed(page)), true, 'and said: ' + await noticed(page));
    await page.locator('#bk-note [data-act="bk-ok"]').click();

    await copied(page);                                            // while a file of the copy is replaced there are two of it
    await leftAs(page, [['rp:index']], false, () => fs.writeFileSync(fileOf(world, 'rp:index'), 'damaged'));      // the list gone, and its copy damaged
    await page.waitForFunction(() => !BK.whole.join && RP.list.length === 3);
    await copied(page);

    world.busy = 'notes';                                          // a file of the copy that cannot be read for now
    await leftAs(page, [['notes']]);
    same([await rows(), await page.evaluate(async () => [await DB.get('notes').then(() => 'read', e => e.code), DB.problem, await DB.set('notes', {})])], [['sample', 'walk|Charlie', 'walk|Delta'], ['UNREAD', 'read', false]], 'the app starts, and nothing is written over those notes');
    world.busy = '';
    same([await notes(), await page.evaluate(() => [DB.problem, BK.whole.later])], [['good captain', 'rams'], ['', []]], 'they are back once it can be read');

    await holds(page, () => DB.peek('notes').then(v => !!v));       // read from the copy first, and then written back
    const old = await inDb(page);
    await page.evaluate(() => mtSaveNote('Echo', 'late')); await noted(page); await stored('Foxtrot');
    await copied(page);
    world.busy = 'notes';
    await leftAs(page, old, true);
    same([await page.evaluate(() => DB.get('notes').then(() => 'read', e => e.code)), Object.values(new Map(await inDb(page)).get('notes')).length], ['UNREAD', 2], 'newer notes that cannot be read: the older ones do not stand in');
    world.busy = 'rp:index';
    await leftAs(page, old, true);
    await page.locator(pin('battles')).click();
    same([await page.$eval('#rp-unread h2', e => e.textContent), new Map(await inDb(page)).get('rp:index').length], ['Your saved battles could not be read', 3], 'a newer list that cannot be read: nothing is taken for the last word');
    world.busy = '';
    await retried(page);
    await page.waitForFunction(() => RP.list.length === 4);
    same([await rows(), await notes()], [['sample', 'walk|Charlie', 'walk|Delta', 'walk|Foxtrot'], ['good captain', 'late', 'rams']], 'Try again');
  }],
  ['closed before the copy was written: what was removed or cleared stays so, what was changed reaches it later', async (page, world) => {
    await battle(page);
    for (const who of ['Bravo', 'Charlie']) { await page.evaluate(() => { RP.desk.auto = true; }); await finished(page, who); await page.waitForFunction(w => RP.list.some(r => r.id === 'walk|' + w) && !RP.pending, who); }
    await page.evaluate(() => mtSaveNote('Charlie', 'good captain')); await noted(page);
    await copied(page);
    const rows = () => page.evaluate(() => RP.list.map(r => r.id).sort()), inCopy = async () => (await backup(world.copy).list()).map(x => x.key).filter(k => /^rp:(sample|walk)/.test(k)).sort();
    const kept = path.join(path.dirname(world.copy), path.basename(world.copy) + '-kept');
    await page.evaluate(() => { clearTimeout(BK.timer); BK.timer = 1; mtSaveNote('Delta', 'rams'); return libRemove('walk|Bravo'); }); await noted(page);
    same(await inCopy(), ['rp:sample', 'rp:walk|Bravo', 'rp:walk|Charlie'], 'the copy does not know yet');
    await restarted(page);
    same([await rows(), await noticed(page), await page.evaluate(() => [...BK.want.keys()].includes('rp:walk|Bravo'))], [['sample', 'walk|Charlie'], '', true], 'the battle removed does not come back, and nothing was lost');
    await copied(page);
    same([await inCopy(), Object.values(JSON.parse(await backup(world.copy).read('notes'))).sort(), await page.evaluate(() => BK.mark.due)], [['rp:sample', 'rp:walk|Charlie'], ['good captain', 'rams'], []], 'it goes from the copy, and the note reaches it');

    await page.addInitScript(() => { const get = IDBObjectStore.prototype.get; IDBObjectStore.prototype.get = function (k) { const rq = get.call(this, k); if (sessionStorage.getItem('walkBad') === k) this.transaction.abort(); return rq; }; });
    await page.evaluate(() => { clearTimeout(BK.timer); BK.timer = 1; mtSaveNote('Echo', 'the copy lacks this'); }); await noted(page);
    await page.evaluate(() => sessionStorage.setItem('walkBad', 'mark'));
    await restarted(page);                                          // nor can it be told that the copy is behind
    same(await page.evaluate(() => DB.get('notes').then(() => 'read', e => e.code)), 'UNREAD', 'the older notes of the copy do not stand in');
    await page.evaluate(() => sessionStorage.setItem('walkBad', 'notes'));
    await restarted(page);                                          // the copy is known to be behind, and stays so when they cannot be read for it
    same(await page.evaluate(async () => { const r = await DB.get('notes').then(() => 'read', e => e.code); await bkFlush(); return [r, BK.want.has('notes'), BK.mark.due.some(x => x[0] === 'notes')]; }), ['UNREAD', true, true], 'nor when only the notes cannot be read');
    await page.evaluate(() => sessionStorage.removeItem('walkBad'));
    same(Object.values(await page.evaluate(() => DB.get('notes'))).sort(), ['good captain', 'rams', 'the copy lacks this'], 'the notes once they can be read');
    await restarted(page);
    await copied(page);
    same(await page.evaluate(async () => {
      const real = IDBDatabase.prototype.transaction, out = []; IDBDatabase.prototype.transaction = function (...a) { if (a[1] === 'readwrite') out.push((a[2] || {}).durability || 'default'); return real.apply(this, a); };
      await DB.set('notes', MT.notes); await DB.put('player:x', 1); await DB.del('player:x'); IDBDatabase.prototype.transaction = real; return out;
    }), ['strict', 'default', 'default'], 'what cannot be had again is stored when it is on the disk, the rest need not wait');

    fs.cpSync(world.copy, kept, { recursive: true });
    await page.evaluate(() => { openSettings(); });
    await page.locator('#s-clear').click();
    await page.locator('#s-clear').click();
    await page.locator('#s-clear', { hasText: 'Cleared' }).waitFor();
    fs.rmSync(world.copy, { recursive: true }); fs.renameSync(kept, world.copy);      // closed before the copy was emptied
    await restarted(page);
    same([await rows(), await noticed(page)], [[], ''], 'what was cleared does not come back');
    await page.waitForFunction(() => !BK.want.size, null, { timeout: 15000 });
    same(await inCopy(), [], 'and the copy is emptied after all');
  }],
  ['a battle removed while battles are analysed again stays removed, also after a restart', async (page, world) => {
    const files = ['A', 'B', 'C'].map(n => `walk-${n}.wowsreplay`);
    world.folder = files.map(name => ({ name, rel: name, mtime: Date.now() - 2 * 864e5, size: 5000, bytes: Buffer.alloc(2048) }));      // older than what a start takes by itself
    await page.evaluate(async ([sample, files]) => {
      const make = (file, v) => { const a = JSON.parse(sample); a.id = 'walk|' + file.slice(5, 6); a.file = file; a.v = v; a.meta.arena = a.id; return a; };      // another battle
      for (const f of files) await rpStore(make(f, 8));                                           // analysed by an older engine
      window.walkSeen = []; window.walkLet = {};
      window.rpAnalyze = async f => { window.walkSeen.push(f.name); await new Promise(r => { window.walkLet[f.name] = r; }); return make(f.name, RP_ENGINE); };
      await rpDeskRefresh();
      window.walkJob = rpDeskUpgrade();
    }, [JSON.stringify(SAMPLE), files]);
    await page.waitForFunction(() => window.walkLet['walk-A.wowsreplay']);
    await page.evaluate(async () => { await libRemove('walk|A'); await libRemove('walk|B'); });     // one being analysed, one waiting its turn
    await page.evaluate(() => window.walkLet['walk-A.wowsreplay']());
    await page.waitForFunction(() => window.walkLet['walk-C.wowsreplay']);
    await page.evaluate(() => { window.walkLet['walk-C.wowsreplay'](); return window.walkJob; });
    const now = () => page.evaluate(async () => [RP.list.map(r => [r.id, r.v]), (await DB.keys()).filter(bkBattle).sort(), ((await DB.peek('rp:dismissed')) || []).sort(), rpDeskWaiting().map(f => f.name)]);
    const want = [[['walk|C', await page.evaluate(() => RP_ENGINE)]], ['rp:walk|C'], ['walk-A.wowsreplay', 'walk-B.wowsreplay'], []];      // analysed again by this engine
    same([await now(), await page.evaluate(() => window.walkSeen)], [want, ['walk-A.wowsreplay', 'walk-C.wowsreplay']], 'neither comes back, both stay marked as removed, and the one waiting is not analysed');
    same(await page.evaluate(async sample => {                       // removed in the moment it is stored, one added by hand
      const a = JSON.parse(sample), real = DB.save; a.id = 'walk|D'; a.file = 'walk-D.wowsreplay'; a.meta.arena = a.id;     // another battle
      DB.save = pairs => { const r = real(pairs); if (pairs.some(([k]) => k === 'rp:walk|D')) { DB.save = real; libRemove('walk|D'); } return r; };
      return [await rpStore(a, { hand: true }), RP.desk.dismissed.has(a.file)];
    }, JSON.stringify(SAMPLE)), [false, true], 'removed as it is stored: not counted as stored, and still marked as removed');
    want[2].push('walk-D.wowsreplay');
    same(await now(), want, 'and nothing of it is left');
    await restarted(page);
    await page.waitForFunction(() => RP.desk.ready && RP.desk.files.length === 3);
    same([await now(), await noticed(page)], [want, ''], 'and after a restart');
  }],
  ['Clear saved stats while battles are stored: none from before comes back, also after a restart', async (page, world) => {
    world.folder = ['A', 'B', 'N'].map(n => ({ name: `walk-${n}.wowsreplay`, rel: `walk-${n}.wowsreplay`, mtime: Date.now() - 2 * 864e5, size: 5000, bytes: Buffer.alloc(2048) }));
    await page.evaluate(async sample => {
      const make = window.walkMake = (n, v) => { const a = JSON.parse(sample); a.id = 'walk|' + n; a.file = `walk-${n}.wowsreplay`; a.v = v; a.meta.arena = a.id; return a; };      // another battle
      for (const n of ['A', 'B']) await rpStore(make(n, 8));
      window.walkSeen = []; window.walkLet = {}; RP.desk.auto = true;
      window.rpAnalyze = async f => { const n = f.name.slice(5, 6); window.walkSeen.push(n); await new Promise(r => { window.walkLet[n] = r; }); return make(n, RP_ENGINE); };
      const real = mtNotes; window.walkHold = new Promise(r => { window.walkGo = r; });
      window.mtNotes = async () => { await window.walkHold; window.mtNotes = real; return real(); };          // Clear is held before it empties the database
      await rpDeskRefresh();
      window.walkJob = rpDeskUpgrade();
    }, JSON.stringify(SAMPLE));
    await page.waitForFunction(() => window.walkLet.A);
    await page.evaluate(() => openSettings());
    await page.locator('#s-clear').click();
    await page.locator('#s-clear').click();
    await page.evaluate(async () => {
      window.walkOld = rpStore(window.walkMake('X', RP_ENGINE));                                 // stored as Clear is pressed
      window.walkLet.A();                                                                        // the battle being analysed again is done
      window.walkNew({ name: 'walk-N.wowsreplay', rel: 'walk-N.wowsreplay', mtime: Date.now(), size: 5000 });     // and a battle ends
      await new Promise(r => setTimeout(r, 300));                                                // each is ready to be written (about 20 ms)
      window.walkGo();
    });
    await page.locator('#s-clear', { hasText: 'Cleared' }).waitFor();
    await page.waitForFunction(() => window.walkLet.N);
    await page.evaluate(() => window.walkLet.N());
    await page.waitForFunction(() => !RP.pending && !RP.desk.queued.size && !RP.halt);
    const now = () => page.evaluate(async () => [RP.list.map(r => r.id), ((await DB.peek('rp:index')) || []).map(r => r.id), (await DB.keys()).filter(bkBattle).sort()]);
    const inCopy = async () => (await backup(world.copy).list()).map(x => x.key).filter(k => /^rp:walk/.test(k)).sort();
    same([await now(), await page.evaluate(async () => [await window.walkOld, window.walkSeen])], [[['walk|N'], ['walk|N'], ['rp:walk|N']], [false, ['A', 'N']]],
      'what was being stored is not, the rest of the older battles are not analysed, and the battle that ended is stored after');
    // now with the database emptied already, and the copy slow to follow
    world.lag = 400;
    await page.locator('#s-clear').click();
    await page.locator('#s-clear').click();
    await page.waitForFunction(() => RP.era === 2 && !!RP.halt);                               // a boolean: a promise would be waited for
    await page.evaluate(() => { window.walkLate = rpStore(window.walkMake('Y', RP_ENGINE)); });
    const late = await page.evaluate(() => window.walkLate);
    world.lag = 0;
    same([await now(), late], [[['walk|Y'], ['walk|Y'], ['rp:walk|Y']], true], 'a battle stored while Clear finishes waits for it, and is not joined by the old list');
    await copied(page);
    same(await inCopy(), ['rp:walk|Y'], 'nor in the copy');
    await restarted(page);
    same([await now(), await noticed(page)], [[['walk|Y'], ['walk|Y'], ['rp:walk|Y']], ''], 'and after a restart');
    // a battle read after the database is emptied and before the copy is: it is not taken back from the copy (DB.spare), which
    // waits here for its work in hand (BK.job)
    await page.evaluate(() => { BK.job = new Promise(r => { window.walkFree = r; }); openSettings(); });
    await page.locator('#s-clear').click();
    await page.locator('#s-clear').click();
    await page.waitForFunction(() => RP.era === 1 && !!RP.halt && !!window.walkFree);
    const back = await page.evaluate(async () => { const v = await DB.get('rp:walk|Y'); await new Promise(r => setTimeout(r, 300)); return [v === undefined, (await DB.peek('rp:walk|Y')) === undefined]; });
    await page.evaluate(() => window.walkFree());
    await page.waitForFunction(() => !RP.halt);
    same([back, await now()], [[true, true], [[], [], []]], 'a battle read while the copy is still being emptied stays cleared');
    await restarted(page);
    same([await now(), await noticed(page)], [[[], [], []], ''], 'also after a restart');
  }],
  ['saves in a row: a value tried again never lands on a newer one', async page => {
    await battle(page);
    await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.walkPut = on => { IDBObjectStore.prototype.put = on ? put : function () { throw new DOMException('refused', 'QuotaExceededError'); }; }; });
    const disk = () => page.evaluate(async () => Object.fromEntries((await DB.range('')).filter(([k]) => /^walk|^rp:index$/.test(k)).map(([k, v]) => [k, k === 'rp:index' ? v.map(r => r.id).sort() : v])));
    for (const wait of [0, 1, 3]) {
      same(await page.evaluate(async ([sample, wait]) => {
        walkPut(false);
        for (const k of ['walk:a', 'walk:b']) await DB.set(k, 'old'); await DB.set('rp:index', RP.list);
        walkPut(true);
        const a = JSON.parse(sample); a.id = 'walk|' + wait; a.file = a.id; a.meta.arena = a.id;
        const own = RP.list.find(x => x.id === 'sample'); if (own) own.arena = 'walk-sample';                       // another battle
        const retry = DB.again(); if (wait) await new Promise(r => setTimeout(r, wait));
        const b = DB.set('walk:b', 'new'); await Promise.all([rpStore(a), retry, b]);
        return [RP.list.length, DB.problem];
      }, [JSON.stringify(SAMPLE), wait]), [2 + [0, 1, 3].indexOf(wait), ''], `stored ${wait} ms into the retry`);
      same(await disk(), { 'rp:index': ['sample', 'walk|0', 'walk|1', 'walk|3'].slice(0, 2 + [0, 1, 3].indexOf(wait)), 'walk:a': 'old', 'walk:b': 'new' }, `on the disk, ${wait} ms`);
    }
    same(await page.evaluate(async () => { walkPut(false); await DB.set('walk:a', 'older'); await DB.set('rp:index', RP.list); walkPut(true); await Promise.all([DB.again(), DB.clear()]); return DB.keys(); }), ['mark', 'whole'], 'cleared while a retry runs: nothing comes back');
  }],
  ['the first start with tabs, and a start without an application ID', async page => {
    await player(page, 'Alpha');
    await page.keyboard.press('Control+w');
    await page.evaluate(() => localStorage.removeItem('decklog:tabs'));       // as an install from before the tabs: a last player, no stored strip
    await page.reload();
    await loaded(page, 'Alpha');
    same(await tabs(page), ['*Alpha'], 'the player that used to load by itself has a tab');
    await page.evaluate(() => { sessionStorage.setItem('walkNoId', '1'); localStorage.removeItem('decklog:appId'); });
    await page.reload();
    await page.locator('.banner.err', { hasText: 'application ID' }).waitFor();
    same([await tabs(page), await title(page), await page.locator('[data-act="tab"]').count() > 0], [['*Alpha'], '[WALK]Alpha', true], 'the saved stats show under the reason');
    await page.keyboard.press('Control+,');
    await page.locator('#s-app').fill('1'.repeat(32));
    await page.keyboard.press('Enter');                             // Enter in the field saves
    await page.locator('.banner.err').waitFor({ state: 'detached' });
    await page.locator('#status', { hasText: 'Updated just now' }).waitFor();
    same(await tabs(page), ['*Alpha'], 'the same tab, loaded with the new ID');
  }],
  ['the find box', async (page, world) => {
    await battle(page);
    await page.keyboard.press('Control+k'); await page.keyboard.type('alp');
    await page.locator('#suggest button[data-act="pick"]').waitFor();
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');             // down into the list, and open what is there
    await loaded(page, 'Alpha');
    same([await page.$eval('#q', e => e.value), await page.$eval('#suggest', e => e.hidden)], ['', true], 'the box once something was opened');
    await page.keyboard.press('Control+k'); await page.keyboard.type('two b');
    await page.locator('#suggest button[data-act="rp-open"]').click();
    await page.locator('#fr-open .fr-tab[aria-selected="true"]', { hasText: 'Two Brothers' }).waitFor();
    await page.keyboard.press('Control+k'); await page.keyboard.type('recorder');
    await page.locator('#suggest button[data-act="open-rp"]').click();
    await loaded(page, 'Recorder');
    same(await tabs(page), ['Two Brothers', 'Alpha', '*Recorder'], 'a battle, a player from Wargaming and one counted from replays');
    same(world.asked.filter(x => x.startsWith('account/list')), ['account/list alp'], 'what Wargaming was asked for names');
  }],
  ['Settings', async (page, world) => {
    await page.keyboard.press('Control+,');
    same(await page.evaluate(() => [document.activeElement.id, document.querySelector('#s-app').type]), ['s-app', 'password'], 'the application ID field at first');
    await page.locator('#s-show').click();
    same(await page.$eval('#s-app', e => e.type), 'text', 'after Show');
    await page.locator('#s-region button[data-v="eu"]').click(); await page.locator('#s-theme button[data-v="light"]').click();
    same(await page.$eval('#fr-set', e => e.textContent), 'NA · Settings', 'nothing changes before Save');
    await page.locator('#s-save').click();
    await page.locator('#fr-set', { hasText: 'EU' }).waitFor();
    same(await page.evaluate(() => document.documentElement.dataset.theme), 'light', 'the colours chosen');
    await page.keyboard.press('Control+,');
    await page.locator('#s-region button[data-v="asia"]').click(); await page.locator('#s-close').click();
    await page.reload();
    await page.locator('#fr-set', { hasText: 'EU' }).waitFor();                           // Cancel dropped Asia; EU and the colours were kept
    same(await page.evaluate(() => document.documentElement.dataset.theme), 'light', 'the colours after a restart');
    await player(page, 'Alpha');
    same([...world.hosts], ['api.worldofwarships.eu'], 'the server asked');
    same(await showing(page), 'p:eu:1001', 'the player\'s tab');
  }],
  ['Match picks a player for the inspector and keeps a note', async (page, world) => {
    await playing(page, LINEUP);
    await page.locator(pin('match') + ' .fr-live').waitFor();                     // the Match tab says a battle is on
    await page.locator(pin('match')).click();
    await page.locator('#app tr[data-act="mt-pick"] .chip').first().waitFor();
    await page.locator('#app .pl-count .spin').waitFor({ state: 'detached' });     // everyone's figures in
    same(await side(page), 'Alpha', 'the inspector before a pick: you');
    same(world.asked.filter(x => x.startsWith('account/list')).length, 1, 'one look-up for the whole line-up');
    const rows = await page.$$eval('#app tr[data-act="mt-pick"]', r => r.map(e => e.dataset.v)), [a, b] = rows.slice(9, 11);      // two enemies, one under the other
    await page.locator(`#app tr[data-act="mt-pick"][data-v="${a}"]`).click();
    same([await side(page), await page.$eval('#app tr[data-act="mt-pick"][aria-current="true"]', e => e.dataset.v)], [a, a], 'a pick');
    await page.keyboard.press('ArrowDown');
    same(await side(page), b, 'down a row: the next one in the table');
    await page.locator('#mt-note').fill('Pushes the flank early.');
    await page.keyboard.press('Control+w');                                       // typed in the box, the tab shortcuts are not
    same(await page.$eval('#mt-note', e => e.value), 'Pushes the flank early.', 'the note while it is written');
    await page.keyboard.press('Escape');
    await page.locator(`#app tr[data-v="${b}"] .mt-tag`).waitFor();               // marked in the table once the box is left
    await page.locator('#fr-side [data-act="mt-x"]').click();
    same(await side(page), '', 'after ✕');
    await page.locator('#app tr[data-act="mt-pick"][data-v="Bravo"]').click();
    same(await side(page), 'Bravo', 'the next pick opens it again');
    await page.waitForTimeout(400);                                               // the note is written a moment after the last key
    await page.reload();
    await page.locator(pin('match')).click();
    await page.locator(`#app tr[data-act="mt-pick"][data-v="${b}"]`).click();
    same(await page.$eval('#mt-note', e => e.value), 'Pushes the flank early.', 'the note after a restart');
    await page.locator('#app tr[data-act="mt-pick"][data-v="Charlie"]').dblclick();
    await loaded(page, 'Charlie');
    same(await tabs(page), ['*Charlie'], 'a double click opens the player in a tab');
  }],
  ['Match rates each player by the averages in their ship and over the whole account, never by a battle', async (page, world) => {
    world.accounts = new Map([...world.accounts].map(([id, a]) => [id, Object.assign({}, a, { fleet: SHIPS.slice(30, 36) })]));      // everyone has played six ships more than the one they are in
    await playing(page, LINEUP);
    await page.locator(pin('match')).click();
    await page.locator('#app .pl-count .spin').waitFor({ state: 'detached' });
    await page.waitForFunction(() => MT.rows.size && [...MT.rows.values()].every(r => r.done));
    // PR written out from what Wargaming answered: a player's average battle in the ship against that of all players, and over the account every ship's battles together
    const want = await page.evaluate(() => {
      state.expected = new Map([...MT.rows.values()].flatMap(r => r.items).map((x, i) => [x.id, [40000 + 9000 * (i % 5), 0.6 + 0.1 * (i % 4), 0.48 + 0.01 * (i % 3)]])); state.extra = new Map();
      for (const r of MT.rows.values()) { r.acctPr = prOf(r.items); r.shipPr = prOf([r.mine]); }
      render();
      const part = (x, floor) => Math.max(0, (x - floor) / (1 - floor));
      const pr = l => { const t = [0, 0, 0], due = [0, 0, 0]; for (const { id, s } of l) { const e = state.expected.get(id); [2, 3, 1].forEach((k, j) => { t[j] += s[k]; due[j] += e[j] * s[0]; }); } return Math.round(700 * part(t[0] / due[0], 0.4) + 300 * part(t[1] / due[1], 0.1) + 150 * part(t[2] / due[2], 0.7)); };
      const ship = new Map(MT.arena.players.map(p => [p.name, p.ship]));
      return Object.fromEntries([...MT.rows].map(([n, r]) => [n, { ship: pr(r.items.filter(x => x.id === ship.get(n))), acct: pr(r.items), b: r.items.length }]));
    });
    const cells = () => page.$$eval('#app tr[data-act="mt-pick"]', l => Object.fromEntries(l.map(r => [r.dataset.v, +r.querySelectorAll('.chip')[0].textContent.replace(/\D/g, '')])));
    const pick = k => Object.fromEntries(Object.entries(want).map(([n, w]) => [n, w[k]])), sorted = o => Object.entries(o).sort();
    if (Object.keys(want).length !== LINEUP.players.length || Object.values(want).some(w => w.b < 6) || Object.values(want).every(w => w.ship === w.acct)) throw new Error('the line-up tells nothing: ' + JSON.stringify(want));
    await page.locator('[data-act="mt-scope"][data-v="ship"]').click();
    same(sorted(await cells()), sorted(pick('ship')), 'in the ship they are in');
    await page.locator('[data-act="mt-scope"][data-v="acct"]').click();
    same(sorted(await cells()), sorted(pick('acct')), 'whole accounts');
    await page.locator('#app tr[data-act="mt-pick"][data-v="Player_09"]').click();
    same(await page.$$eval('#fr-side .chip, #fr-side .rl-n', l => l.map(e => e.textContent.replace(/\D/g, ''))).then(l => [l.includes(String(want.Player_09.ship)), l.includes(String(want.Player_09.acct))]), [true, true], 'the inspector has both');
  }],
  ['Home is about the newest recorder, or the name in Settings', async (page, world) => {
    same(await page.locator('#app .ho-welcome').count(), 1, 'Home with no battle analysed');
    await finished(page, 'Bravo');
    await page.locator('#app .ho-career .ho-sub', { hasText: 'Bravo' }).waitFor();
    await page.locator('#app .ho-career .rl-rate').first().waitFor();
    same(await page.$$eval('#app .ho-latest tr.row', r => r.length), 1, 'Bravo’s latest battles');
    same(await page.locator('#app .ho-ses .ho-none').count(), 1, 'a session without the battle, which was played before the app opened');
    same(world.asked.filter(x => x.startsWith('account/info')), ['account/info 1002'], 'Wargaming asked for Bravo');
    await page.locator('#app .ho-latest tr.row').click();
    await page.locator('#fr-head:not([hidden]) h1').waitFor();
    same(await tabs(page), ['*Two Brothers'], 'a latest battle opens in its tab');
    await page.locator(pin('home')).click();
    await page.keyboard.press('Control+,');
    same(await page.$eval('#s-home', e => [e.value, e.placeholder]), ['', 'Bravo, from the newest replay'], 'the Settings field at first');
    await page.locator('#s-home').fill('charlie');
    await page.keyboard.press('Enter');
    await page.locator('#app .ho-career .ho-sub', { hasText: 'Charlie' }).waitFor();
    same(await page.locator('#app .ho-latest').count(), 0, 'no battles recorded by Charlie');
    await playing(page, LINEUP);
    await page.locator('#app .ho-match .ho-team').first().waitFor();
    await page.locator('#app .ho-match .ho-team .chip').first().waitFor();        // each team's average PR once the line-up is loaded
    await page.reload();
    await page.locator('#app .ho-career .ho-sub', { hasText: 'Charlie' }).waitFor();          // the name is kept
  }],
  ['the daily history is Deck Log’s own: each day played on its day, kept and never written over', async (page, world) => {
    const a = Object.assign({}, world.accounts.get(1001)), utc = (d, h) => Date.UTC(2026, 11, d, h), s = n => [n, Math.round(n * 0.55), n * 60000, n, n * 1500, Math.round(n * 0.4)];
    world.accounts = new Map([...world.accounts, [1001, a]]);
    const today = d => page.clock.setFixedTime(new Date(utc(d, 15))), play = (n, d, h) => { a.battles += n; a.last = utc(d, h) / 1000; };
    const load = () => page.evaluate(() => { const p = state.player; return openPlayer(p.region, p.id, p.nick, true); });
    const days = () => page.$$eval('#app .days .day:not([disabled])', e => e.map(x => x.getAttribute('aria-label').replace(/^\w+, /, '')));
    const kept = () => page.evaluate(async () => (await DB.read('hist:na:1001')).days.map(d => d.date.slice(6) + ':' + d.s[0]).join(' '));
    const empty = () => page.$eval('#app .empty p', e => e.textContent);
    a.last = utc(9, 20) / 1000; await today(10);
    await player(page, 'Alpha'); await page.locator('[data-act="tab"][data-v="recent"]').first().click();
    same((await empty()).startsWith('No Random battles since Dec 9, 2026, the first day Deck Log has totals for.'), true, 'what the first look says: ' + await empty());
    play(12, 10, 14); await load();
    same(await days(), ['Dec 10, 12 battles'], 'the first battles seen');
    play(8, 12, 20); await today(14); await load();
    same(await days(), ['Dec 10, 12 battles', 'Dec 12, 8 battles'], 'battles played two days before Deck Log looked again');
    await page.reload(); await loaded(page, 'Alpha'); await page.locator('#app .days').waitFor();
    same([await days(), await kept()], [['Dec 10, 12 battles', 'Dec 12, 8 battles'], '09:100 10:112 12:120'], 'after a restart');
    a.battles = 115; await load();
    same(await kept(), '09:100 10:112 12:120', 'what is kept after an older answer');
    a.battles = 120;
    await page.evaluate(() => { const get = IDBObjectStore.prototype.get; window.walkGet = get; IDBObjectStore.prototype.get = function (k) { const rq = get.call(this, k); if (String(k).startsWith('hist:')) this.transaction.abort(); return rq; }; });
    play(5, 14, 9); await load();
    same((await empty()).startsWith('The daily totals kept for this player could not be read'), true, 'what a failed read says: ' + await empty());
    await page.evaluate(() => { IDBObjectStore.prototype.get = window.walkGet; });
    same(await kept(), '09:100 10:112 12:120', 'what is kept after a failed read');
    await load();
    same(await kept(), '09:100 10:112 12:120 14:125', 'and once it can be read again');
    // an account Deck Log has snapshots of, from before it kept a history: one of them of an empty answer
    await page.evaluate(list => DB.del('hist:na:1001').then(() => DB.set('snaps:na:1001', list)), [[3, 60], [5, 75], [6, 0], [7, 90]].map(([d, n]) => ({ t: utc(d, 12), v: 3, tot: s(n), ships: {} })));
    await load();
    same(await kept(), '03:60 05:75 07:90 14:125', 'the history begun from the snapshots');
  }],
  ['Home’s account is looked at on every start, and its four weeks come from whichever knows more', async (page, world) => {
    const a = Object.assign({}, world.accounts.get(1001)), day = Date.parse(SAMPLE.meta.date) + 86400000;
    world.accounts = new Map([...world.accounts, [1001, a]]); a.last = day / 1000 - 3600;
    await page.clock.setFixedTime(new Date(day));
    await finished(page, 'Alpha');
    await page.locator('#app .ho-trend .ho-sub', { hasText: 'from the analysed replays' }).waitFor();          // the totals say nothing yet about the day before
    await page.locator(pin('battles')).click();
    const asked = () => world.asked.filter(x => x === 'account/info 1001').length, before = asked();
    a.battles += 9; a.last = day / 1000 + 3 * 86400 - 3600; await page.clock.setFixedTime(new Date(day + 3 * 86400000));
    await page.reload();
    await holds(page, async () => typeof DB !== 'undefined' && ((await DB.read('hist:na:1001')) || { days: [] }).days.length === 2);
    same([await showing(page), asked()], ['battles', before + 1], 'a start on the Battles tab');
    await page.locator(pin('home')).click();
    await page.locator('#app .ho-trend .ho-sub', { hasText: 'Random battles, by day (UTC), since' }).waitFor();
    await player(page, 'Alpha'); await page.locator('[data-act="tab"][data-v="recent"]').first().click();
    same(await page.$eval('#app [data-act="tsrc"][aria-pressed="true"]', e => e.textContent), 'Saved daily totals', 'the source of Trends while none is chosen');
  }],
  ['two players side by side', async page => {
    await player(page, 'Player_01');
    await page.keyboard.press('Control+Backslash');
    await page.locator('li.hint', { hasText: 'Find a player to set beside Player_01' }).waitFor();
    same(await tabs(page), ['*Player_01'], 'one player: the find box, for someone to set beside them');
    await page.keyboard.press('Escape');
    await player(page, 'Player_02');
    await page.locator('#fr-two').click();
    await page.locator(sideIn('b', '.rl-rate')).first().waitFor();
    same([await tabs(page), await sideNames(page), await page.$eval('#fr-two', b => b.getAttribute('aria-pressed'))], [['*Player_02 | Player_01'], ['[WALK]Player_02', '[WALK]Player_01'], 'true'], 'the second player with the first beside them, in one tab');
    for (const k of ['a', 'b']) await page.locator(sideIn(k, '[data-act="tab"][data-v="ships"]')).click();
    const picked = k => page.$eval(sideIn(k, '#ships tr.row[aria-current="true"]'), e => e.dataset.v).catch(() => ''), [s1, s2] = [String(SHIPS[11]), String(SHIPS[12])];
    await page.locator(sideIn('a', `#ships tr.row[data-v="${s1}"]`)).click();
    same([await picked('a'), await picked('b'), await page.locator('.sp-pick', { hasText: 'Picked in both lists' }).count()], [s1, s1, 1], 'linked: the ship picked on both sides, compared under them');
    await page.locator('[data-act="sp-link"]').click();
    await page.locator(sideIn('b', `#ships tr.row[data-v="${s2}"]`)).click();
    same([await picked('a'), await picked('b')], [s1, s2], 'unlinked: each side keeps its own');
    await page.locator('[data-act="sp-swap"]').click();
    same([await tabs(page), await sideNames(page), await picked('a'), await picked('b')], [['*Player_01 | Player_02'], ['[WALK]Player_01', '[WALK]Player_02'], s2, s1], 'Swap sides');
    await page.reload();
    await page.locator(sideIn('b', '.rl-rate')).first().waitFor();
    same([await tabs(page), await sideNames(page), await page.$$eval('.sp-nav [aria-current="page"]', b => b.map(e => e.dataset.v))], [['*Player_01 | Player_02'], ['[WALK]Player_01', '[WALK]Player_02'], ['ships', 'ships']], 'after a restart');
    await page.locator('[data-act="sp-close"]').click();
    await loaded(page, 'Player_01');
    same([await tabs(page), await page.locator('.sp').count()], [['*Player_01', 'Player_02'], 0], 'Close split: a tab each again');
    await page.locator(tabOf('p:na:1005')).click();
    await loaded(page, 'Player_02');
  }],
  ['Compare with a player, from the rail', async page => {
    await player(page, 'Alpha');
    await page.locator('#fr-left .rl-two').click();
    await page.locator('li.hint', { hasText: 'Find a player to set beside Alpha' }).waitFor();
    same(await page.evaluate(() => document.activeElement.id), 'q', 'the find box, with the cursor in it');
    await page.keyboard.type('Bravo'); await page.keyboard.press('Enter');
    await page.locator(sideIn('b', '.rl-rate')).first().waitFor();
    same([await tabs(page), await sideNames(page)], [['*Alpha | Bravo'], ['[WALK]Alpha', '[WALK]Bravo']], 'the player found, set beside Alpha');
    await page.locator('[data-act="sp-close"]').click();
    await page.locator('#fr-left .rl-two').click();
    await page.locator('.sp-side[data-side="b"] .rl-rate').first().waitFor();
    same(await tabs(page), ['*Alpha | Bravo'], 'with another player open, the button joins them at once');
    await page.locator('[data-act="sp-close"]').click();
    await page.locator(tabOf('p:na:1002') + ' .fr-x').click();
    await page.locator('#fr-left .rl-two').click();
    await page.keyboard.press('Escape');
    await player(page, 'Charlie');
    same(await tabs(page), ['Alpha', '*Charlie'], 'Escape: the next player opened gets a tab of their own');
  }],
  ['Change puts another open player on one side', async page => {
    await player(page, 'Alpha'); await player(page, 'Bravo'); await player(page, 'Charlie');
    await page.keyboard.press('Control+Backslash');
    await page.locator(sideIn('b', '.rl-rate')).first().waitFor();
    same(await tabs(page), ['Alpha', '*Charlie | Bravo'], 'Charlie with the player shown before them');
    await page.locator(sideIn('b', '.sp-chg')).selectOption({ label: 'Alpha' });
    await page.locator(sideIn('b', '.sp-nm h2'), { hasText: 'Alpha' }).waitFor();
    same([await tabs(page), await sideNames(page)], [['Bravo', '*Charlie | Alpha'], ['[WALK]Charlie', '[WALK]Alpha']], 'Alpha on the right, and Bravo in Alpha\'s place');
    await page.locator(sideIn('a', '.sp-nm h2')).click();
    await page.keyboard.press('Control+w');
    same([await tabs(page), await showing(page)], [['*Bravo'], 'p:na:1002'], 'Ctrl W closes both sides');
  }],
  ['two views of a battle', async page => {
    await battle(page);
    await page.keyboard.press('Control+Backslash');
    await page.locator(sideIn('b', '#rv-map')).waitFor();
    const views = () => page.$$eval('.sp-side [data-act="rp-btab"][aria-current="page"]', b => b.map(e => e.dataset.v));
    same([await tabs(page), await views()], [['*Two Brothers 2 views'], ['score', 'replay']], 'the Scoreboard with the Replay beside it');
    const enemy = page.locator(sideIn('a', 'tr.in-row.enemy')).nth(2), e = await enemy.getAttribute('data-v');
    await enemy.locator('td').first().click();
    await page.locator(sideIn('b', '.rv-ring')).waitFor();
    same((await enemy.innerText()).includes(await page.$eval('.sp-said b', b => b.textContent)), true, 'the bar names the player picked');
    await page.locator(sideIn('b', '[data-act="rp-btab"][data-v="score"]')).click();
    same([await views(), await page.$eval(sideIn('b', 'tr.in-row[aria-current="true"]'), r => r.dataset.v)], [['replay', 'score'], e], 'the same view on both sides: they change places, with the pick');
    await page.locator('[data-act="sp-link"]').click();
    await page.locator(sideIn('b', 'tr.in-row.ally td')).first().click();
    same([await page.locator('.sp-said', { hasText: 'Each side keeps its own' }).count(), await page.locator('.rv-ring').count()], [1, 0], 'unlinked: no ring on the map');
    await page.locator('[data-act="sp-swap"]').click();
    same(await views(), ['score', 'replay'], 'Swap sides');
    await page.reload();
    await page.locator(sideIn('b', '#rv-map')).waitFor();
    same([await tabs(page), await views()], [['*Two Brothers 2 views'], ['score', 'replay']], 'after a restart');
    await page.keyboard.press('Control+Backslash');
    await page.locator('#fr-head:not([hidden]) [data-act="rp-btab"][data-v="score"][aria-current="page"]').waitFor();
    same(await tabs(page), ['*Two Brothers'], 'Ctrl \\ again: one view, the left one');
  }],
  // The worker, Python and a real battle, with the parser data of two patches earlier given out as this battle's
  // (world.defs): as it would be had the parser project published the wrong file.
  ['a battle the parser data does not fit waits, and is read once there is corrected data', async (page, world) => {
    const bytes = fs.readFileSync(path.join(ROOT, 'test', 'replays', 'random-15.11.wowsreplay')), file = name => ({ name, rel: name, mtime: Date.now() - 2 * 864e5, size: bytes.length, bytes });      // older than what a start takes by itself
    const zip = v => fs.readFileSync(path.join(ROOT, 'replay', 'defs', v + '.zip')), index = JSON.parse(fs.readFileSync(path.join(ROOT, 'replay', 'defs', 'index.json'), 'utf8')), sha = b => crypto.createHash('sha256').update(b).digest('hex');
    const faulty = zip('15_9_0'), right = zip('15_11_0'), told = [];
    world.defs = { zip: faulty };
    await page.context().route('**/replay/defs/15_11_0.zip', r => r.fulfill({ contentType: 'application/zip', body: world.defs.zip }));
    await page.context().route('**/replay/defs/index.json*', r => {
      const q = new URL(r.request().url()).searchParams;
      if (q.has('bad')) told.push(q.get('bad'));
      if (q.get('recheck') === 'now' && world.defs.next) world.defs.zip = world.defs.next;                 // Check for new ones
      r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...index, files: { ...index.files, '15_11_0': sha(world.defs.zip) }, checked: true }) });
    });
    const idle = () => page.waitForFunction(() => RP.ready && FR.ready && !RP.pending && !RP.desk.queued.size, null, { timeout: 60000 });
    const bar = () => page.$eval('#fr-status', e => e.textContent), held = () => page.$eval('#rp-held', e => e.textContent).catch(() => '');
    const list = () => page.evaluate(async () => [RP.list.length, ((await DB.get('rp:index')) || []).length, RP.errors.length]);
    world.folder = [file('one.wowsreplay')];
    await page.click(pin('battles'));
    await page.evaluate(f => window.walkNew(f), { name: 'one.wowsreplay', rel: 'one.wowsreplay', mtime: Date.now(), size: 5000 });
    await page.locator('#rp-held').waitFor({ timeout: 60000 });
    await idle();
    same(await list(), [0, 0, 0], 'battles, stored battles and errors after a battle with nobody in it');
    same(told[0], `15_11_0:${sha(faulty)}`, 'the file the app is told of');
    if (!/^1 battle waits for parser data that can read it \(game 15\.11\.0\)/.test(await held())) throw new Error('the Battles tab says: ' + await held());
    if (!/1 battle waiting for parser data/.test(await bar())) throw new Error('the status bar says: ' + await bar());
    // still so after a restart, where it is tried again
    const before = told.length;
    await page.reload(); await started(page);
    await page.waitForFunction(() => RP.desk.ready && RP.desk.files.length);
    for (let i = 0; told.length === before && i < 300; i++) await page.waitForTimeout(100);
    await idle();
    if (told.length === before) throw new Error('it was not tried again at the start');
    same(await list(), [0, 0, 0], 'the same after a restart');
    if (!/1 battle waiting for parser data/.test(await bar())) throw new Error('after a restart the status bar says: ' + await bar());
    // Settings finds the corrected data, and the battle that waited is read
    world.defs.next = right;
    await page.keyboard.press('Control+,');
    await page.waitForFunction(() => /up to game/.test(document.querySelector('#s-defs').textContent));
    await page.click('#s-defs-btn');
    await page.waitForFunction(() => /· 1 corrected$/.test(document.querySelector('#s-defs').textContent));
    await page.click('#s-close');
    await page.waitForFunction(() => RP.list.length === 1, null, { timeout: 60000 });
    await idle();
    same(await list(), [1, 1, 0], 'battles once there is corrected data');
    if (/waiting for parser data/.test(await bar())) throw new Error('the status bar still says: ' + await bar());
    same(await page.evaluate(() => [RP.list[0].ship > 0, RP.desk.held.size, localStorage.getItem('decklog:rpHeld')]), [true, 0, '[]'], 'what is left of the wait');
    // a battle an older Deck Log stored with nobody in it is analysed again
    await page.evaluate(async () => { const a = await DB.get('rp:' + RP.list[0].id); a.players = []; a.meta.me = null; Object.assign(RP.list[0], { ship: 0, shipName: '', name: '' }); await DB.save([['rp:' + a.id, a], ['rp:index', RP.list]]); });
    await page.reload(); await started(page);
    await page.waitForFunction(() => RP.list.length === 1 && RP.list[0].ship > 0, null, { timeout: 60000 });
    await idle();
    same(await page.evaluate(async () => { const a = await DB.get('rp:' + RP.list[0].id); return [RP.list.length, a.players.length]; }), [1, 24], 'the battle that was stored empty');
    // with corrected data there too a battle that cannot be read is an error, and does not wait
    world.folder = [...world.folder, { ...file('hurt.wowsreplay'), bytes: Buffer.concat([bytes.subarray(0, bytes.length >> 1), Buffer.alloc(bytes.length >> 1)]) }];
    await page.evaluate(f => window.walkNew(f), { name: 'hurt.wowsreplay', rel: 'hurt.wowsreplay', mtime: Date.now(), size: 5000 });
    await page.waitForFunction(() => RP.errors.length === 1, null, { timeout: 60000 });
    await idle();
    same(await page.evaluate(() => [RP.list.length, RP.desk.held.size]), [1, 0], 'a damaged replay');
  }],
  // The worker and a real battle again, read first with parser data that has two result names swapped: the same length, and
  // figures the replay keeps no record of (spotting and potential damage), so nothing refuses it and they come out swapped.
  // Each battle says which file read it (meta.defs).
  ['a battle read with parser data that is corrected later is read again', async (page, world) => {
    const bytes = fs.readFileSync(path.join(ROOT, 'test', 'replays', 'random-15.11.wowsreplay')), sha = b => crypto.createHash('sha256').update(b).digest('hex');
    const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'replay', 'defs', 'index.json'), 'utf8')), right = fs.readFileSync(path.join(ROOT, 'replay', 'defs', '15_11_0.zip'));
    const swapped = zipWith(right, 'constants.py', t => t.replace("'scouting_damage', ", "'x_x', ").replace("'agro_art', ", "'scouting_damage', ").replace("'x_x', ", "'agro_art', "));
    const short = zipWith(right, 'constants.py', t => t.replace("'first_plane_items_spotted_by_plane', ", '')), told = [];
    const want = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'test', 'replays', 'random-15.11.json.gz')))), spot = want.players.find(p => p.e === want.meta.me).res.spot;
    world.defs = { zip: swapped };
    await page.context().route('**/replay/defs/15_11_0.zip', r => r.fulfill({ contentType: 'application/zip', body: world.defs.zip }));
    await page.context().route('**/replay/defs/index.json*', r => {
      const q = new URL(r.request().url()).searchParams;
      if (q.has('bad')) told.push(q.get('bad'));
      if (q.get('recheck') === 'now' && world.defs.next) { world.defs.zip = world.defs.next; world.defs.next = null; }        // Check for new ones
      r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...index, files: { ...index.files, '15_11_0': sha(world.defs.zip) }, checked: true }) });
    });
    const idle = () => page.waitForFunction(() => RP.ready && FR.ready && !RP.pending && !RP.desk.queued.size, null, { timeout: 60000 });
    const now = () => page.evaluate(async () => { const e = RP.list[0] || {}, a = e.id && await DB.get('rp:' + e.id), me = a && a.players.find(p => p.e === a.meta.me);
      return [RP.list.length, e.damage, me ? me.res.spot : null, e.defs, (a || { meta: {} }).meta.defs, e.rd || ''] });
    const check = async () => {
      await page.keyboard.press('Control+,');
      await page.waitForFunction(() => /up to game/.test(document.querySelector('#s-defs').textContent));
      await page.click('#s-defs-btn');
      await page.waitForFunction(() => /· 1 corrected$/.test(document.querySelector('#s-defs').textContent));
      await page.click('#s-close');
    };
    world.folder = [{ name: 'one.wowsreplay', rel: 'one.wowsreplay', mtime: Date.now() - 2 * 864e5, size: bytes.length, bytes }];
    await page.click(pin('battles'));
    await page.evaluate(f => window.walkNew(f), { name: 'one.wowsreplay', rel: 'one.wowsreplay', mtime: Date.now(), size: 5000 });
    await page.waitForFunction(() => RP.list.length === 1, null, { timeout: 60000 });
    await idle();
    const by = z => `15_11_0:${sha(z)}`;
    const bad = (await now())[2];
    ok(bad > spot, `spotting damage ${bad} where it is ${spot}`);
    same(await now(), [1, 58913, bad, by(swapped), by(swapped), ''], 'read with the faulty file: the spotting damage is the potential damage, and it says which file');
    // the corrected file does not fit either: the battle keeps what it had and is not tried with that file again
    world.defs.next = short;
    const was = told.length;
    await check();
    for (let i = 0; told.length === was && i < 600; i++) await page.waitForTimeout(100);
    await idle();
    same(told.slice(was), [by(short)], 'the app is told which file did not fit');
    same(await now(), [1, 58913, bad, by(swapped), by(swapped), by(short)], 'a correction that does not fit');
    const before = told.length;
    await page.reload(); await started(page);
    await page.waitForFunction(() => RP.desk.ready && RP.desk.files.length);
    await page.waitForTimeout(1500); await idle();
    same([told.length - before, await now()], [0, [1, 58913, bad, by(swapped), by(swapped), by(short)]], 'not tried again with that file after a restart');
    // and with a file that is right it is read again, as it should be
    world.defs.next = right;
    await check();
    await page.waitForFunction(d => RP.list.length === 1 && RP.list[0].defs === d, by(right), { timeout: 60000 });
    await idle();
    same(await now(), [1, 58913, spot, by(right), by(right), ''], 'read again with the corrected file');
    await page.reload(); await started(page);
    await page.waitForFunction(() => RP.desk.ready && RP.desk.files.length);
    await idle();
    same([await page.evaluate(() => rpDeskOutdated().length), await now()], [0, [1, 58913, spot, by(right), by(right), '']], 'nothing left to read again after a restart');
  }],
  // Parser data published again for a game version with names swapped that the replay keeps a record of: the battles of that
  // version are read again, the engine refuses the file (check_evidence), and they keep what they had. A reading that the
  // engine lets through but that disagrees with the replay more than the stored one does (readingKeep) does not replace it
  // either; one that agrees better does. The battle says so in the Battles tab.
  ['a battle read again keeps what it had when its replay does not bear out the new figures', async (page, world) => {
    const bytes = fs.readFileSync(path.join(ROOT, 'test', 'replays', 'random-15.11.wowsreplay')), sha = b => crypto.createHash('sha256').update(b).digest('hex');
    const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'replay', 'defs', 'index.json'), 'utf8')), right = fs.readFileSync(path.join(ROOT, 'replay', 'defs', '15_11_0.zip'));
    const swapped = zipWith(right, 'constants.py', t => t.replace("'ships_killed', ", "'x_x', ").replace("'team_ships_killed', ", "'ships_killed', ").replace("'x_x', ", "'team_ships_killed', "));
    const told = [], by = z => `15_11_0:${sha(z)}`;
    world.defs = { zip: right };
    await page.context().route('**/replay/defs/15_11_0.zip', r => r.fulfill({ contentType: 'application/zip', body: world.defs.zip }));
    await page.context().route('**/replay/defs/index.json*', r => {
      const q = new URL(r.request().url()).searchParams;
      if (q.has('bad')) told.push(q.get('bad'));
      if (q.get('recheck') === 'now' && world.defs.next) { world.defs.zip = world.defs.next; world.defs.next = null; }
      r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...index, files: { ...index.files, '15_11_0': sha(world.defs.zip) }, checked: true }) });
    });
    const idle = () => page.waitForFunction(() => RP.ready && FR.ready && !RP.pending && !RP.desk.queued.size, null, { timeout: 60000 });
    const now = () => page.evaluate(async () => { const e = RP.list[0] || {}, a = e.id && await DB.get('rp:' + e.id);
      return [RP.list.length, a ? a.players.reduce((t, p) => t + (p.res ? p.res.kills : 0), 0) : null, e.rd || '', e.redo || 0, RP.errors.slice()]; });
    world.folder = [{ name: 'one.wowsreplay', rel: 'one.wowsreplay', mtime: Date.now() - 2 * 864e5, size: bytes.length, bytes }];
    await page.click(pin('battles'));
    await page.evaluate(f => window.walkNew(f), { name: 'one.wowsreplay', rel: 'one.wowsreplay', mtime: Date.now(), size: 5000 });
    await page.waitForFunction(() => RP.list.length === 1, null, { timeout: 60000 });
    await idle();
    const [, kills] = await now();
    ok(kills > 10, `${kills} kills in the battle`);
    // the reviewer's case: the file published again with the kills swapped for the team's; Settings fetches it
    world.defs.next = swapped;
    await page.keyboard.press('Control+,');
    await page.waitForFunction(() => /up to game/.test(document.querySelector('#s-defs').textContent));
    await page.click('#s-defs-btn');
    for (let i = 0; !told.length && i < 600; i++) await page.waitForTimeout(100);
    await page.click('#s-close');
    await idle();
    same([told, await now()], [[by(swapped)], [1, kills, by(swapped), 0, []]], 'refused by the engine: it keeps its kills, and is not tried with that file again');
    // a reading the engine lets through, with one player's kills fewer than the kill feed shows (rpAnalyze answered here)
    world.defs.zip = right;
    await page.evaluate(async () => {
      const e = RP.list[0], a = await DB.get('rp:' + e.id), who = a.players.find(p => p.res && p.res.kills > 0);
      window.walkReal = a; window.walkWho = who.e;
      window.rpAnalyze = async () => Object.assign(JSON.parse(JSON.stringify(a)), { players: a.players.map(p => (p.e === who.e ? Object.assign({}, p, { res: Object.assign({}, p.res, { kills: 0 }) }) : p)) });
      e.v = RP_ENGINE - 1; e.redo = 0; await DB.set('rp:index', RP.list);           // as if an older engine had read it
      await rpDeskUpgrade();
    });
    await idle();
    const said = 'A battle read again would have changed the kills of a player, which its replay does not bear out, so it keeps what it had.';
    same(await now(), [1, kills, by(right), await page.evaluate(() => RP_ENGINE), [said]], 'the stored reading stays, is not read again by this engine with this file, and the Battles tab says why');
    ok(await page.locator('#rp-status .rp-err', { hasText: 'its replay does not bear out' }).count() === 1, 'shown in the Battles tab');
    // the other way round: the stored reading is the one the replay does not bear out, and the new one corrects it
    await page.evaluate(async () => {
      const e = RP.list[0], a = window.walkReal;
      await DB.set('rp:' + e.id, Object.assign({}, a, { players: a.players.map(p => (p.e === window.walkWho ? Object.assign({}, p, { res: Object.assign({}, p.res, { kills: 0 }) }) : p)) }));
      window.rpAnalyze = async () => JSON.parse(JSON.stringify(a));
      e.v = RP_ENGINE - 1; e.redo = 0; await DB.set('rp:index', RP.list);
      await rpDeskUpgrade();
    });
    await idle();
    same((await now()).slice(0, 4), [1, kills, '', 0], 'a correction takes the place of the stored reading');
  }],
  // The game writes a replay when its recorder leaves before the end, and adds the results to the same file when the battle
  // ends (leftAt makes both out of a whole battle). The battle is read again when main announces the file again, and at a start
  // when it changed while Deck Log was closed; while its replay is as it was read, it is not.
  ['a battle left before the end is read again when the game adds its result', async (page, world) => {
    const { early, later } = leftAt(fs.readFileSync(path.join(ROOT, 'test', 'replays', 'random-15.11.wowsreplay')), 300);
    const put = bytes => { const f = { name: 'left.wowsreplay', rel: 'left.wowsreplay', mtime: Date.now(), size: bytes.length }; world.folder = [{ ...f, bytes }]; return f; };
    const idle = () => page.waitForFunction(() => RP.ready && FR.ready && !RP.pending && !RP.desk.queued.size, null, { timeout: 60000 });
    const now = () => page.evaluate(async () => { const e = RP.list[0] || {}, a = e.id && await DB.get('rp:' + e.id);
      return [RP.list.length, e.result || null, e.fz || 0, !!(a && a.meta.hasResults), e.result ? e.damage : null]; });
    const restart = async () => { await page.reload(); await started(page); await page.waitForFunction(() => RP.desk.ready && RP.desk.files.length); await page.waitForTimeout(1500); await idle(); };
    await page.click(pin('battles'));
    await page.evaluate(f => window.walkNew(f), put(early));
    await page.waitForFunction(() => RP.list.length === 1, null, { timeout: 60000 });
    await idle();
    same(await now(), [1, null, early.length, false, null], 'read when its recorder left: no result');
    await restart();
    same([await page.evaluate(() => rpDeskOutdated().length), await now()], [0, [1, null, early.length, false, null]], 'not read again while its replay is as it was');
    // a change that cannot be read: the battle keeps what it had, and is not tried again until the file changes again
    const bad = Buffer.concat([early.subarray(0, 2000), Buffer.alloc(3000)]);
    await page.evaluate(f => window.walkNew(f), put(bad));
    await page.waitForFunction(() => RP.list[0].fz === 5000, null, { timeout: 60000 });
    await idle();
    same([await now(), await page.evaluate(() => RP.errors.length)], [[1, null, bad.length, false, null], 1], 'a damaged file: kept as it was, and said');
    await restart();
    same([await page.evaluate(() => rpDeskOutdated().length), await now()], [0, [1, null, bad.length, false, null]], 'not tried again after a restart');
    // the game adds the results while Deck Log runs, and main announces the file again
    await page.evaluate(f => window.walkNew(f), put(later));
    await page.waitForFunction(() => RP.list.length === 1 && RP.list[0].result, null, { timeout: 60000 });
    await idle();
    same([await now(), /^Result read for a battle you left before the end: /.test(await page.evaluate(() => RP.desk.note))], [[1, 'win', later.length, true, 58913], true], 'read again with its result, in the place of the first');
    // one an older Deck Log read without its result (and without the size it read), whose replay got it while Deck Log was closed
    // (stored in the place of the one with its result, which a reading without it does not take otherwise: readingKeep)
    await page.evaluate(async b => {
      const bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0)), a = await rpAnalyze({ name: 'left.wowsreplay', arrayBuffer: async () => bytes.buffer });
      await rpStore(a, {}).then(() => { throw new Error('stored over the reading with its result'); }, e => { if (!e.kept) throw e; });
      RP.list = RP.list.filter(x => x.id !== a.id);
      await rpStore(a, {});
    }, early.toString('base64'));
    same(await now(), [1, null, 0, false, null], 'as an older Deck Log stored it');
    world.folder[0].mtime = Date.now() - 2 * 864e5;                    // Deck Log was closed for two days: not one of the newest of a start
    await restart();
    await page.waitForFunction(() => RP.list.length === 1 && RP.list[0].result, null, { timeout: 60000 });
    await idle();
    same(await now(), [1, 'win', later.length, true, 58913], 'read again at the start');
    await restart();
    same(await page.evaluate(() => rpDeskOutdated().length), 0, 'nothing left to read again after a restart');
    // one an older Deck Log stored with its result: there is nothing to look for
    await page.evaluate(async b => { const bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0)); await rpStore(await rpAnalyze({ name: 'left.wowsreplay', arrayBuffer: async () => bytes.buffer }), {}); }, later.toString('base64'));
    await restart();
    same([await page.evaluate(() => rpDeskOutdated().length), await now()], [0, [1, 'win', 0, true, 58913]], 'a battle with its result is not read again');
  }],
  // When the player rejoins a battle they were disconnected from, the game writes a second replay of it, with its own date
  // (retimed). It is one battle, the replay with the result: in either order, after a restart and when it is removed; and a
  // pair an older Deck Log stored as two battles becomes one at a start (rpJoinOld). Two battles stay two.
  ['a battle rejoined after a disconnect is one battle', async (page, world) => {
    const read = n => fs.readFileSync(path.join(ROOT, 'test', 'replays', n + '.wowsreplay'));
    const F = { 'first.wowsreplay': leftAt(read('random-15.11'), 300).early, 'second.wowsreplay': retimed(read('random-15.11'), '01.01.2026 12:10:00'), 'coop.wowsreplay': read('coop-left-15.11'),
      'third.wowsreplay': retimed(read('random-15.11'), '01.01.2026 12:30:00'), 'fourth.wowsreplay': retimed(leftAt(read('random-15.11'), 300).early, '01.01.2026 12:40:00') };
    const b64 = n => F[n].toString('base64');
    const sum = () => page.evaluate(() => { window.walkSum = async (n, b) => { const bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0)); return rpAnalyze({ name: n, size: bytes.length, arrayBuffer: async () => bytes.buffer }); }; });
    const tabbed = id => page.evaluate(i => !!tabHost(FR.strip, tabId('battle', i)), id);
    const file = n => ({ name: n, rel: n, mtime: Date.now(), size: F[n].length }), put = (...ns) => { world.folder = ns.map(n => ({ ...file(n), bytes: F[n] })); };
    const idle = () => page.waitForFunction(() => RP.ready && FR.ready && !RP.pending && !RP.desk.queued.size, null, { timeout: 60000 });
    const add = async (n, rows) => { await page.evaluate(f => window.walkNew(f), file(n)); await page.waitForFunction(([f, k]) => RP.list.length === k && RP.list.some(x => rpFiles(x).includes(f)), [n, rows], { timeout: 60000 }); await idle(); };
    const now = () => page.evaluate(() => [RP.list.map(x => [x.file, x.result || null, (x.also || []).join()]).sort(), rpDeskWaiting().length, rpDeskOutdated().length]);
    const restart = async () => { await page.reload(); await started(page); await page.waitForFunction(() => RP.desk.ready); await page.waitForTimeout(1500); await idle(); };
    const gone = id => page.evaluate(async i => (await Promise.all(['rp:', 'rp:tr:', 'rp:ros:', 'rp:sh:', 'rp:hm:'].map(k => DB.get(k + i)))).every(v => v === undefined), id);
    const one = [[['coop.wowsreplay', null, ''], ['second.wowsreplay', 'win', 'first.wowsreplay']], 0, 0];
    put('first.wowsreplay', 'second.wowsreplay', 'coop.wowsreplay');
    await page.click(pin('battles'));
    await add('coop.wowsreplay', 1);
    await add('first.wowsreplay', 2);
    const firstId = await page.evaluate(() => RP.list.find(x => x.file === 'first.wowsreplay').id);
    await page.evaluate(async id => { await rpOpenId(id, 'score'); frShow('battles'); await rpPick(id); }, firstId);
    same([await tabbed(firstId), await page.evaluate(() => RP.pick)], [true, firstId], 'the first replay open in a tab and picked in the list');
    await add('second.wowsreplay', 2);
    same([await now(), await gone(firstId), /^Another replay of a battle you rejoined/.test(await page.evaluate(() => RP.desk.note)), await tabbed(firstId), await page.evaluate(id => RP.pick === id, firstId)],
      [one, true, true, false, false], 'the second replay takes the place of the first, which leaves with its records, its tab and its pick');
    // the same players in another battle, as the game numbers it, stay another battle
    await sum();
    const thirdId = await page.evaluate(async b => { const a = await walkSum('third.wowsreplay', b); a.meta.arena = '7'; await rpStore(a, {}); return a.id; }, b64('third.wowsreplay'));
    same((await now())[0].length, 3, 'another battle with the same players is another row');
    // a later replay of it with no result: the battle keeps the earlier, which has the result
    await page.evaluate(async b => { const a = await walkSum('fourth.wowsreplay', b); a.meta.arena = '7'; await rpStore(a, {}); }, b64('fourth.wowsreplay'));
    same((await now())[0].filter(r => r[0] === 'third.wowsreplay'), [['third.wowsreplay', 'win', 'fourth.wowsreplay']], 'a later replay with no result is counted with the one that has it');
    await page.evaluate(async id => { await libRemove(id); rpDismiss('third.wowsreplay', false); rpDismiss('fourth.wowsreplay', false); }, thirdId);
    await restart();
    same(await now(), one, 'one battle after a restart, and the other replay is not waiting');
    // removed: both replays stay removed
    const keep = () => page.evaluate(() => RP.list.find(x => x.file === 'second.wowsreplay').id), back = () => page.evaluate(() => { rpDismiss('first.wowsreplay', false); rpDismiss('second.wowsreplay', false); });
    await page.evaluate(id => libRemove(id), await keep());
    await idle();
    same([await now(), await page.evaluate(() => ['first.wowsreplay', 'second.wowsreplay'].every(f => RP.desk.dismissed.has(f)))], [[[['coop.wowsreplay', null, '']], 0, 0], true], 'removed with both its replays');
    // the other way round: the replay with the result comes first, and the one without is not stored
    await back();
    await add('second.wowsreplay', 2);
    await page.evaluate(f => window.walkNew(f), file('first.wowsreplay'));
    await page.waitForFunction(() => RP.list.some(x => (x.also || []).includes('first.wowsreplay')), null, { timeout: 60000 });
    await idle();
    same(await now(), one, 'the replay without the result, coming second, is counted with the first');
    await page.evaluate(async b => { RP.errors = []; const bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0)); await rpAddFiles([{ name: 'first.wowsreplay', size: bytes.length, arrayBuffer: async () => bytes.buffer }]); }, b64('first.wowsreplay'));
    await idle();
    same([await now(), await page.evaluate(() => RP.errors.some(e => /another replay of a battle already in the list/.test(e)))], [one, true], 'added by hand, the other replay says so and is counted with the battle');
    // a pair an older Deck Log stored as two battles, without the battle's number, whose replays are gone
    await page.evaluate(id => libRemove(id), await keep());
    await idle(); await back();
    // and a third, made another battle by one ship that differs, which stays another
    await sum();
    await page.evaluate(async ([b1, b2, b3]) => {
      const a = await walkSum('first.wowsreplay', b1), b = await walkSum('second.wowsreplay', b2), c = await walkSum('third.wowsreplay', b3);
      a.meta.arena = '1'; b.meta.arena = '2'; c.meta.arena = '3';
      await rpStore(a, {}); await rpStore(b, {}); await rpStore(c, {});
      for (const x of RP.list) {
        delete x.arena; const s = await DB.get('rp:' + x.id); delete s.meta.arena;
        if (x.file === 'third.wowsreplay') s.players[1].ship += 1;
        await DB.set('rp:' + x.id, s);
      }
      await DB.set('rp:index', RP.list); LS.set('rpJoined', 0);
    }, [b64('first.wowsreplay'), b64('second.wowsreplay'), b64('third.wowsreplay')]);
    put('coop.wowsreplay');
    const old = [one[0].concat([['third.wowsreplay', 'win', '']]).sort(), 0, 0];
    same((await now())[0].length, 4, 'stored as two battles, and a third');
    await restart();
    same([await now(), await gone(firstId), await page.evaluate(() => LS.get('rpJoined', 0))], [old, true, 1], 'made one at the start, and the third stays');
    await restart();
    same(await now(), old, 'and stays one');
  }],
  ['Clear saved stats', async page => {
    await player(page, 'Alpha'); await battle(page);
    await page.keyboard.press('Control+,');
    await page.locator('#s-clear').click();
    await page.locator('#s-clear').click();
    await page.locator('#s-clear', { hasText: 'Cleared' }).waitFor();
    await page.locator('#s-close').click();
    same([await tabs(page), await showing(page), await page.locator('#fr-pins .fr-tab').count(), await page.locator(pin('battles') + ' .n').count()], [[], 'home', 3, 0], 'after Clear');
    await page.reload();
    await page.locator(pin('home')).waitFor();
    same(await tabs(page), [], 'and after the next start');
  }],
];

async function main() {
  const args = process.argv.slice(2), at = args.indexOf('--out'), out = at < 0 ? '' : path.resolve(args.splice(at, 2)[1] || '.');
  if (args.includes('--list')) { console.log(STEPS.map(s => s[0]).join('\n')); return 0; }
  const steps = STEPS.filter(s => s[0].includes(args[0] || ''));
  if (!steps.length) throw new Error(`no step has "${args[0]}" in its name; --list shows them`);
  if (out) fs.mkdirSync(out, { recursive: true });
  let chromium;
  try { ({ chromium } = require('playwright')); }
  catch (e) { throw new Error('Playwright is not installed. Run: npm install --no-save playwright && npx playwright install chromium'); }

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'decklog-walk-'));
  fs.writeFileSync(path.join(userData, 'expected.json'), JSON.stringify({ time: Math.round(Date.now() / 1000),
    data: Object.fromEntries(SHIPS.concat(SAMPLE.players.find(p => p.e === SAMPLE.meta.me).ship).map(s => [s, { average_damage_dealt: 50000, average_frags: 0.8, win_rate: 50 }])) }));
  const server = await serve(userData), base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  let failed = 0;
  try {
    for (const [name, step] of steps) {
      const context = await browser.newContext({ viewport: { width: 1320, height: 900 }, locale: 'en-US' });
      const page = await context.newPage(), world = wgWorld({ accounts: ACCOUNTS }), heard = [];
      page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) heard.push('console: ' + m.text()); });
      page.on('pageerror', e => heard.push('error: ' + e.message));
      page.setDefaultTimeout(10000);
      world.copy = path.join(userData, 'copy-' + steps.findIndex(s => s[0] === name));
      const box = backup(world.copy);
      await page.exposeFunction('walkCopy', async (op, ...args) => { if (world.lag) await new Promise(r => setTimeout(r, world.lag)); if (op === 'read' && [].concat(world.busy).includes(args[0])) throw new Error('in use'); if (op === 'put' && world.full) throw new Error('ENOSPC: no space left on device'); return box[op](...args); });
      await page.exposeFunction('walkFolder', () => (world.folder || []).map(({ bytes, ...f }) => f));                     // the replays in the folder, if the step has some
      await page.exposeFunction('walkFile', rel => { const f = (world.folder || []).find(x => x.rel === rel); return f ? f.bytes.toString('base64') : ''; });
      await context.route(WG_HOST, api(world));
      await page.addInitScript(bridge, { folder: 'C:\\Games\\World_of_Warships\\replays', version: 'walk' });
      await page.addInitScript(() => {
        const desk = window.decklogDesktop;
        desk.onNewReplay = fn => { window.walkNew = fn; };
        desk.onArena = fn => { window.walkArena = fn; };
        desk.arena = async () => JSON.parse(sessionStorage.getItem('walkArena') || 'null');
        desk.listReplays = () => window.walkFolder();
        desk.readReplay = async rel => { const b = await window.walkFile(rel); return b ? Uint8Array.from(atob(b), c => c.charCodeAt(0)) : new Uint8Array(2048); };
        desk.backup = Object.fromEntries(['list', 'read', 'put', 'drop', 'clear'].map(op => [op, (...args) => window.walkCopy(op, ...args)]));
        if (!sessionStorage.getItem('walkNoId') && !localStorage.getItem('decklog:appId')) localStorage.setItem('decklog:appId', JSON.stringify('0'.repeat(32)));
      });
      let why = '';
      try {
        await page.goto(base + '/');
        await page.locator(pin('home')).waitFor();
        await started(page);
        await step(page, world);
        if (heard.length) why = heard.join('; ');
        else if (world.gone.length) why = `asked Wargaming for ${world.gone[0]}, which it does not have`;
      } catch (e) { why = String(e.message).split('\n')[0]; }
      if (out) await page.screenshot({ path: path.join(out, name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png') }).catch(() => {});
      console.log(`${why ? 'FAILED' : 'ok    '}  ${name}${why ? '\n        ' + why : ''}`);
      if (why) failed++;
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
  return failed ? 1 : 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; }, e => { console.error(e.message); process.exitCode = 2; });
module.exports = { STEPS: STEPS.map(s => s[0]) };
