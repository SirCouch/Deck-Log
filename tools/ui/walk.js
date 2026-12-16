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
const os = require('os');
const path = require('path');
const { serve, bridge } = require('./shots');
const { SHIPS, WG_HOST, world: wgWorld, api } = require('./wg');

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
  a.id = 'walk|' + name; a.file = 'walk.wowsreplay';
  a.players.find(p => p.e === a.meta.me).name = name;
  window.rpAnalyze = async () => a;
  window.walkNew({ name: 'walk.wowsreplay', rel: 'walk.wowsreplay', mtime: Date.now(), size: 5000 });
}, [JSON.stringify(SAMPLE), recorder]);
const battle = async page => { await page.setInputFiles('#rp-file', path.join(ROOT, 'replay', 'sample.json')); await page.locator('[data-act="rp-btab"][data-v="score"]').first().waitFor(); };
// A battle being played, as the game's tempArenaInfo.json gives it: Alpha with seven allies against eight. It
// stays the battle being played after a reload, as the file stays in the game's folder.
const LINEUP = { at: 0, date: '06.06.2026 19:58:00', map: '20_NE_two_brothers', mode: 'pvp', me: 'Alpha',
  players: NAMES.map((name, i) => ({ name, ship: SHIPS[(1001 + i) % 50], rel: i === 0 ? 0 : i < 8 ? 1 : 2 })) };        // the ship each one's ship stats name (wg.js)
const playing = (page, a) => page.evaluate(x => { sessionStorage.setItem('walkArena', JSON.stringify(x)); window.walkArena(x); }, a);
const sideIn = (k, sel) => `.sp-side[data-side="${k}"] ${sel}`;
const sideNames = page => page.$$eval('.sp-nm h2', h => h.map(e => e.textContent));
const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); };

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
  ['Clear saved stats', async page => {
    await player(page, 'Alpha'); await battle(page);
    await page.keyboard.press('Control+,');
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
    data: Object.fromEntries(SHIPS.map(s => [s, { average_damage_dealt: 50000, average_frags: 0.8, win_rate: 50 }])) }));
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
      await context.route(WG_HOST, api(world));
      await page.addInitScript(bridge, { folder: 'C:\\Games\\World_of_Warships\\replays', version: 'walk' });
      await page.addInitScript(() => {
        const desk = window.decklogDesktop;
        desk.onNewReplay = fn => { window.walkNew = fn; };
        desk.onArena = fn => { window.walkArena = fn; };
        desk.arena = async () => JSON.parse(sessionStorage.getItem('walkArena') || 'null');
        desk.readReplay = async () => new Uint8Array(2048);
        if (!sessionStorage.getItem('walkNoId') && !localStorage.getItem('decklog:appId')) localStorage.setItem('decklog:appId', JSON.stringify('0'.repeat(32)));
      });
      let why = '';
      try {
        await page.goto(base + '/');
        await page.locator(pin('home')).waitFor();
        await step(page, world);
        if (heard.length) why = heard.join('; ');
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
