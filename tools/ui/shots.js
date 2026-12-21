#!/usr/bin/env node
// Pictures of every screen, for checking layout work by eye, and a few checks a person can miss.
//
//   node tools/ui/shots.js                      every screen at 1320x900 and 1000x640, dark and light
//   node tools/ui/shots.js --only battle        the screens with "battle" in their name
//   node tools/ui/shots.js --size 1000x640 --theme dark --scale 2 --out some/folder
//   node tools/ui/shots.js --list               the screen names
//
// The page is served from a local address the way the app serves it (the same routes, the same content
// policy, no World of Warships install), the bridge to the main process is replaced by a stand-in, and
// the page is driven with its own sample player and sample battle. The clock is held still, so two runs
// of the same page give the same pictures. Images go to tools/ui/out/<size>-<theme>/<screen>.png.
//
// Needs Playwright and its Chromium, which the app itself does not depend on:
//   npm install --no-save playwright && npx playwright install chromium
//
// Exits with 1 when a screen logs an error, fails a request, scrolls sideways, has a tab strip on more
// than one line, has a pane whose content is wider than the pane, or has text fainter than WCAG allows.
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { assetPath, TYPES, contentPolicy } = require('../../src/main/files');
const { SHIPS, WG_HOST, world, api, historyOf } = require('./wg');

const ROOT = path.join(__dirname, '..', '..');
const VERSION = require(path.join(ROOT, 'package.json')).version;
const SIZES = ['1320x900', '1000x640', '2560x1440'];   // the window as it first opens, the smallest it goes (main.js), and a large screen
const THEMES = ['dark', 'light'];
const NOW = '2026-06-06T20:00:00';                 // the page's clock, in the page's time zone
const FOLDER = 'C:\\Games\\World_of_Warships\\replays';

// A copy of the sample battle with a build for every ship, written into dir: six upgrades, 21 skill points
// in 7 skills from the class's grid, and the class's usual consumables. Made up, but shaped as a summary
// of format 7 holds them, so that Builds has something to lay out.
function sampleBuilds(dir) {
  const { SKILL_GRID } = require('../../src/renderer/skillgrid.js'), a = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
  const UP = ['PCM030_MainWeapon_Mod_I', 'PCM020_DamageControl_Mod_I', 'PCM013_MainGun_Mod_III', 'PCM035_SteeringGear_Mod_II', 'PCM072_AbilityWorktimeBoost_Mod_I', 'PCM015_FireControl_Mod_II'];
  const CN = { DD: { crashCrew: 3, smokeGenerator: 4, speedBoosters: 3 }, BB: { crashCrew: -1, regenCrew: 4, scout: 3 }, CA: { crashCrew: -1, regenCrew: 3, sonar: 3, rls: 2 }, CV: { crashCrew: -1, fighter: -1 }, SS: { crashCrew: -1, submarineLocator: 2 } };
  a.players.forEach((p, i) => {
    const grid = Object.entries(SKILL_GRID[p.cls] || {}), at = (cost, col) => (grid.find(([, g]) => g[0] === cost && g[1] === (col % 6) + 1) || [])[0];
    const sk = [at(1, i), at(2, i + 1), at(3, i), at(3, i + 3), at(4, i), at(4, i + 2), at(4, i + 4)].filter(Boolean);
    p.build = { up: UP.map((u, k) => k === 5 && i % 5 === 4 ? '' : u), sk, co: [], sg: [] };
    p.cn = CN[p.cls] || { crashCrew: -1 };
  });
  const file = path.join(dir, 'sample.json');
  fs.writeFileSync(file, JSON.stringify(a));
  return file;
}

// A battle being played for Match: the sample battle's line-up under other names, except the recording
// player and three others, who are then met before once the sample battle is in the list. Every player
// has a Wargaming account here (wg.js) with figures of their own; one hides their profile.
function sampleArena() {
  const a = JSON.parse(fs.readFileSync(SAMPLE, 'utf8')), m = a.meta, keep = new Set(['Opponent 2', 'Opponent 5', 'Teammate 6']);
  const TYPE = { DD: 'Destroyer', CA: 'Cruiser', BB: 'Battleship', CV: 'AirCarrier', SS: 'Submarine' };
  const list = a.players.filter(p => !p.bot).map((p, i) => ({ p, i, name: p.e === m.me || keep.has(p.name) ? p.name : (p.team === m.myTeam ? 'Ally_' : 'Foe_') + String(i + 1).padStart(2, '0') }));
  const fleet = [...new Set(a.players.map(p => p.ship))].slice(0, 10);          // ships everyone has played a little, so two players have some in common
  const accounts = new Map(list.map(({ p, i, name }) => [2001 + i, p.e === m.me              // the recording player: Home's account, with the daily totals of five weeks kept
    ? { nick: name, battles: 2400, wr: 0.56, dmg: 64000, kills: 0.9, ship: p.ship, fleet, last: Date.parse(NOW + '-04:00') / 1000 - 600 }
    : { nick: name, battles: 120 + (i * 53) % 400, wr: 0.44 + ((i * 7) % 17) / 100, dmg: 35000 + (i * 7919) % 60000, kills: 0.6 + ((i * 5) % 9) / 10, ship: p.ship, fleet: fleet.filter((x, k) => (k + i) % 3), hidden: i === 7 }]));
  const ships = new Map(a.players.map(p => [p.ship, { name: p.shipName, tier: p.tier, type: TYPE[p.cls] || 'Destroyer' }]));
  const arena = { at: Date.parse(NOW), date: '06.06.2026 19:58:00', map: m.map, mode: 'pvp', me: list.find(x => x.p.e === m.me).name,
    players: list.map(({ p, name }) => ({ name, ship: p.ship, rel: p.e === m.me ? 0 : p.team === m.myTeam ? 1 : 2 })) };
  const avg = { average_damage_dealt: 55000, average_frags: 0.85, win_rate: 50 };      // the page takes averages for more than 50 ships only
  const mine = [...accounts].find(([, x]) => x.last), today = new Date(NOW + '-04:00').toISOString().slice(0, 10).replace(/-/g, '');
  return { arena, accounts, ships, kept: { key: `hist:na:${mine[0]}`, value: historyOf(mine[1], today, 35) }, expected: Object.fromEntries(SHIPS.concat([...ships.keys()]).map(id => [id, avg])) };
}

/* ---------- the screens ---------- */
// Each flow starts from a freshly opened page with nothing stored; its steps run in order and each one
// ends in a picture. A step is what a person would do to get there.
const act = (name, v) => `[data-act="${name}"]${v == null ? '' : `[data-v="${v}"]`}`;
const on = (page, sel) => page.locator(sel).first();
const click = sel => page => on(page, sel).click();
const sample = async page => { await on(page, act('demo')).click(); await on(page, act('tab', 'ships')).waitFor(); };
// The sample battle goes in through "Add replay files", as a summary file, so that it is kept in the list
// the way an analysed replay is; "Open the sample battle" shows it without keeping it. It was analysed
// before builds were read, so the copy that goes in is given a made-up build for every ship (sampleBuilds).
let SAMPLE = path.join(ROOT, 'replay', 'sample.json');
const battle = async page => {
  await page.setInputFiles('#rp-file', SAMPLE);
  await on(page, act('rp-btab', 'score')).click();          // one file added: the app opens that battle
};
const tab = id => `[data-act="fr-show"][data-v="${id}"]`;
// Targets & compare with something to compare: 60 made-up battles in the sample battle's ship, five a day. From
// the eighth day slot 3 holds another upgrade and 12 points more of the shells hit; slot 1 was changed the
// day after. Call it on the Trends view; the battles live in the page's memory only.
const campaign = page => page.evaluate(() => {
  const r = RP.list.find(x => x.id === 'sample') || RP.list[0], T = RP.trends.get(r.id), from = new Date(r.date).getTime() - 14 * DAY;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, about = (v, by) => Math.max(0, Math.round(v * (1 + (rnd() + rnd() - 1) * by)));
  for (let i = 0; i < 60; i++) {
    const day = Math.floor(i / 5), late = day >= 7, d = new Date(from + day * DAY), id = 'made|' + i, alive = rnd() < 0.5, shells = about(140, 0.4), rate = (late ? 0.46 : 0.34) + (rnd() - 0.5) * 0.16, hits = Math.round(shells * rate);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${14 + i % 5}:10:00`, result = rnd() < 0.5 ? 'win' : 'loss', spread = v => Array.from({ length: 10 }, () => about(v, 0.9));
    RP.list.push(Object.assign({}, r, { id, date, result }));
    RP.trends.set(id, Object.assign({}, T, {
      result, survived: alive, alive: alive ? 1100 : about(700, 0.8), damage: about(82000, 0.9), kills: Math.floor(rnd() * 3), shells, hits, salvos: 40,
      up: [day >= 8 ? 'PCM039_CrashCrew_Mod_I' : 'PCM030_MainWeapon_Mod_I', 'PCM020_DamageControl_Mod_I', late ? 'PCM028_FireControl_Mod_I_US' : 'PCM006_MainGun_Mod_II'], sk: ['GmTurn', 'DefenceCritFireFlooding'].concat(late ? [] : ['GmShellReload']),
      rband: [30, 60, 40, 10].map((n, k) => { const ap = about(n, 0.5), he = about(n / 5, 0.8); return [ap, Math.round(ap * (rate + 0.15 - k * 0.1)), he, Math.round(he * (rate + 0.1 - k * 0.1))]; }),
      rib: [hits, about(hits * 0.42, 0.3), Math.floor(rnd() * 3), about(hits * 0.25, 0.3), about(hits * 0.2, 0.3)], vol: about(17, 0.5), t1st: about(110, 0.4), sh5: about(44, 0.5), idle: about(125, 0.8),
      lead: spread(60).map(x => x - 80), steady: spread(84), turn: spread(95), taken: [about(6, 1), about(3, 1), about(2, 1)], rdF: [about(7000, 1), about(42000, 0.6)], heals: [1 + Math.floor(rnd() * 3), 4],
    }));
  }
  render();
});
const lost = (page, what) => page.evaluate(w => { BK.whole.lost = Object.assign({ at: Date.now() }, w); render(); }, what);
// An MC made with estimates on every screen: 11 made-up battles beside the sample, five of them left early, in the page's memory only.
const early = page => page.evaluate(() => {
  const r = Object.assign(RP.list.find(x => x.id === 'sample'), { mi: [0, 0, 1843], mx: null });         // what MC is worked out from (libMc)
  for (let i = 0; i < 11; i++) RP.list.push(Object.assign({}, r, { id: 'made|' + i, mode: 'RandomBattle', mi: i % 2 ? null : [0, 0, 1200 + i * 90], mx: i % 2 ? { al: 180 + i * 40, mt: [] } : null },
    i % 2 ? { result: null, surv: false, damage: 31000, kills: 0 } : null));
  LIB.ses.ids = RP.list.map(x => x.id);
});
const FLOWS = [
  { at: '/', shots: [
    ['start', page => on(page, act('demo')).waitFor()],
    ['settings', async page => { await page.keyboard.press('Control+,'); await on(page, 'dialog#settings[open]').waitFor(); }],
  ] },
  { at: '/', shots: [
    ['player-overview', async page => { await sample(page); await on(page, act('tab', 'overview')).click(); }],
    ['player-overview-tier', click(act('ov-pick', 'r:8'))],
    ['player-ships', async page => { await on(page, act('tab', 'ships')).click(); await on(page, act('ship')).waitFor(); }],
    ['player-ship-pick', click(`#ships tr.row:nth-child(3)`)],
    ['player-ship-closed', click(act('sd-x'))],
    ['player-trends', click(act('tab', 'recent'))],
    ['player-trends-day', click('.days .day:not([disabled])')],
    ['player-session', click(act('tab', 'session'))],
    ['player-session-ship', click(`${act('sess-pick')}:nth-child(2)`)],
  ] },
  { at: '/', shots: [
    ['mc-battles', async page => { await battle(page); await early(page); await on(page, tab('battles')).click(); await page.evaluate(() => rpUnpick()); await on(page, '#rp-sum-n:not(:empty)').waitFor(); }],
    ['mc-session', async page => { await on(page, act('rp-tab', 'session')).click(); await on(page, '#app .lib-barrow').waitFor(); }],
    ['mc-home', async page => { await on(page, tab('home')).click(); await on(page, '.ho-career .rl-v').waitFor(); }],
    ['mc-player', async page => { await page.evaluate(() => openReplayPlayer(RP.list[0].name)); await on(page, '#fr-left .rl-v').waitFor(); await on(page, act('tab', 'overview')).click(); await on(page, '.pl-about').waitFor(); }],
    ['mc-player-ship', async page => { await on(page, act('tab', 'ships')).click(); await on(page, '#fr-side .sd-chips').waitFor(); }],
  ] },
  { at: '/', shots: [             // what the app says after its database was lost (backup.js)
    ['lost-home', async page => { await battle(page); await lost(page, { n: 291, missing: 2, back: ['dr:sample', 'hist:na:1', 'snaps:na:1'], gone: ['notes'] }); await on(page, tab('home')).click(); await on(page, '#bk-note').waitFor(); }],
    ['lost-battles', click(tab('battles'))],
    ['lost-part', async page => { await lost(page, { part: true, n: 3, missing: 0, back: ['notes', 'rp:dismissed'], gone: [], old: [] }); await on(page, '#bk-note').waitFor(); }],
    ['lost-damaged', async page => { await lost(page, { part: true, n: 0, missing: 0, back: [], gone: ['hist:na:1'], old: ['notes'] }); await on(page, '#bk-note').waitFor(); }],
    ['lost-no-copy', async page => { await lost(page, { none: true }); await on(page, '#bk-note').waitFor(); }],
    ['lost-settings', async page => {
      await page.evaluate(() => { BK.box = Object.assign({}, BK.box, { list: async () => Array.from({ length: 291 }, (_, i) => ({ key: 'rp:' + i, at: Date.now() })) }); });
      await page.keyboard.press('Control+,'); await page.locator('#s-copy', { hasText: '291 battles' }).scrollIntoViewIfNeeded();
    }],
  ] },
  { at: '/', shots: [
    ['battles-empty', click(tab('battles'))],
    ['battle-scoreboard', battle],
    ['battle-scoreboard-pick', click('#app tr.in-row.enemy')],
    ['battle-scoreboard-chat', click(act('in-panel', 'chat'))],
    ['battle-replay', async page => {
      await on(page, '#fr-side [data-act="in-x"]').click();          // the chat closed again, so later pictures show a player
      await on(page, act('rp-btab', 'replay')).click();
      await on(page, '#rp-scrub').evaluate(el => { el.value = String(Math.round(+el.min + (+el.max - +el.min) * 0.42)); el.dispatchEvent(new Event('input', { bubbles: true })); });
    }],
    ['battle-builds', click(act('rp-btab', 'builds'))],
    ['battle-builds-names', async page => { await on(page, '#app tr.bd-row.enemy').click(); await on(page, act('bd-names', '1')).click(); }],
    ['battle-armour', async page => { await on(page, act('bd-names', '0')).click(); await on(page, act('rp-btab', 'armor')).click(); }],
    ['battle-compare', click(act('rp-btab', 'compare'))],
    ['battle-compare-aim', click(`#app ${act('rp-sec', 'aim')}`)],
    ['battle-compare-review', click(`#app ${act('rp-sec', 'review')}`)],
    ['battle-compare-angling', click(`#app ${act('rp-sec', 'angle')}`)],
    ['battles-list', async page => { await on(page, tab('battles')).click(); await on(page, act('rp-tab', 'list')).click(); }],
    ['battles-picked', async page => { await on(page, '#fr-left .bl-row').click(); await on(page, act('rp-tabopen')).waitFor(); }],
    ['battles-ships', async page => { await on(page, act('rp-tab', 'ships')).click(); await on(page, act('sh-pick')).waitFor(); }],
    ['battles-ships-matrix', async page => { await on(page, act('sh-view', 'matrix')).click(); await on(page, act('sh-cls', 'DD')).click(); }],
    ['battles-maps', async page => { await on(page, act('rp-tab', 'maps')).click(); await on(page, '#hm-stage').waitFor(); }],
    ['battles-trends', click(act('rp-tab', 'trends'))],
    ['battles-targets', async page => { await on(page, act('rp-tview', 'targets')).click(); await on(page, '#tg-table').waitFor(); }],
    // every measure, and the inspector open on the PR target
    ['battles-targets-edit', async page => { await on(page, act('tg-rows', 'full')).click(); await on(page, `#app ${act('tg-edit', 'pr')}`).click(); await on(page, '#tg-in-pr').waitFor(); }],
    // the battle put in the session from its menu in the list
    ['battles-session', async page => {
      await on(page, act('rp-tab', 'list')).click();
      await on(page, '#fr-left .bl-row').click({ button: 'right' });
      await on(page, act('lib-sadd')).click();
      await on(page, act('rp-tab', 'session')).click();
    }],
    // Home with no application ID: the recording player, counted from the replay
    ['home-replays', async page => { await on(page, tab('home')).click(); await on(page, '.ho-career .rl-rate').waitFor(); }],
    // a second tab beside the battle's: the player who recorded it, counted from the replay alone
    ['tabs-replay-player', async page => { await on(page, tab('home')).click(); await on(page, act('open-rp')).click(); await on(page, act('tab', 'ships')).click(); await on(page, act('ship')).waitFor(); }],
    // that player's Session: the last two days of 60 made-up battles, every third of them left before the end
    ['replay-player-session', async page => {
      await campaign(page);
      await page.evaluate(() => {
        let i = 0;
        for (const [id, t] of RP.trends) if (id.startsWith('made|') && ++i % 3 === 0) Object.assign(t, { result: null, survived: false });
        const recs = replayBattles(state.player.nick).recs, days = [...new Set(recs.map(r => r.date.slice(0, 10)))].sort(), from = days[days.length - 2], was = replayCard(recs.filter(r => r.date < from));
        Object.assign(state.player, replayCard(recs)); state.sess = null;
        state.snaps = [{ t: Date.parse(from + 'T09:00:00'), v: SNAP_V, tot: was.totals, ships: Object.fromEntries(was.ships.map(s => [s.id, s.all])) }];
        render();
      });
      await on(page, act('tab', 'session')).click();
      await on(page, '#app .pl-stats').waitFor();
    }],
    ['find-box', async page => { await page.keyboard.press('Control+k'); await page.keyboard.type('e'); await on(page, '#suggest button').waitFor(); }],
  ] },
  // two builds of one ship over 60 made-up battles: the ranges, what differs by more than chance, and what else changed
  { at: '/', shots: [
    ['battles-targets-builds', async page => {
      await battle(page);
      await on(page, tab('battles')).click();
      await on(page, act('rp-tab', 'trends')).click();
      await on(page, act('rp-tview', 'targets')).click();
      await on(page, '#tg-table').waitFor();
      await campaign(page);
      await on(page, '#rp-ts').selectOption({ index: 1 });
      await on(page, '#tg-table .tg-d').waitFor();
    }],
    ['battles-targets-builds-full', click(act('tg-rows', 'full'))],
    // the later build played in another kind of battle: first every kind together, then the one played most
    ['battles-targets-kinds', async page => {
      await on(page, act('tg-rows', 'compact')).click();
      await page.evaluate(() => { for (const r of RP.list) { const t = RP.trends.get(r.id); t.mode = /FireControl/.test((t.up || [])[2]) ? 'cooperative' : 'pvp'; } RP.trend.kind = 'all'; render(); });
      await on(page, '#rp-tk').waitFor();
    }],
    ['battles-targets-kind', async page => { await on(page, '#rp-tk').selectOption('pvp'); await on(page, '#tg-table').waitFor(); }],
    ['battles-trends-kind', async page => { await on(page, act('rp-tview', 'plot')).click(); await on(page, '#rp-tk').waitFor(); }],
  ] },
  { at: '/', shots: [['match-none', click(tab('match'))]] },
  { at: '/', shots: [['waiting-battles', async page => {            // battles the parser data does not fit (rpHold)
    await on(page, tab('battles')).click();
    await page.evaluate(() => { RP.desk.files = ['a', 'b', 'c'].map(n => ({ name: n + '.wowsreplay', rel: n, mtime: 0, size: 5000 })); RP.desk.held = new Map(RP.desk.files.slice(0, 2).map(f => [f.name, '15.12.0'])); render(); });
    await on(page, '#rp-held').waitFor();
  }]] },
  { at: '/', shots: [                    // the stored list of battles cannot be read, then one battle cannot
    ['unread-home', async page => {
      await page.evaluate(() => { const real = IDBObjectStore.prototype.get; IDBObjectStore.prototype.get = function (k) { const rq = real.call(this, k); if (k === window.shotBad) this.transaction.abort(); return rq; }; });
      await page.evaluate(() => { window.shotBad = 'rp:index'; rpBooting = null; return DB.del('rp:index').then(rpLoaded).then(render); });
      await on(page, '#rp-unread').waitFor();
    }],
    ['unread-battles', async page => { await on(page, tab('battles')).click(); await on(page, '#rp-unread').waitFor(); }],
    ['unread-battle', async page => {
      await page.evaluate(() => { window.shotBad = 'rp:gone'; return rpLoaded().then(() => { RP.list = [Object.assign({}, { id: 'gone', file: 'gone.wowsreplay', v: RP_ENGINE, x: LIB_V, xe: true, date: '2026-06-06T19:58:00', mapName: 'Two Brothers', name: 'Recorder', shipName: 'Montana', cls: 'BB', tier: 10, damage: 91000, kills: 1, result: 'win', surv: true, mode: 'pvp', div: [] })]; render(); return rpPick('gone'); }); });
      await on(page, act('rp-retry')).waitFor();
    }],
  ] },
  // a battle being played, with Wargaming answered by wg.js; the sample battle in the list first, so some are met before
  { at: '/', wg: true, shots: [
    ['match', async page => {
      await page.setInputFiles('#rp-file', SAMPLE);
      await on(page, act('rp-btab', 'score')).waitFor();
      await on(page, tab('match')).click();
      await on(page, '#app tr[data-act="mt-pick"] .chip').waitFor();
    }],
    ['match-pick', async page => {
      await on(page, '#app tr[data-act="mt-pick"][data-v="Opponent 2"]').click();
      await on(page, '#mt-note').fill('Sits at the back of the map and trades at range.');
      await on(page, '#app').click({ position: { x: 4, y: 4 } });          // the box loses the focus: the note is kept and marked in the table
    }],
    ['match-account', click(act('mt-scope', 'acct'))],
    ['match-note-unread', page => page.evaluate(() => { MT.noted = false; render(); })],
    // Home: the recording player's account from Wargaming, the battle in the session, the line-up being played
    ['home', async page => {
      await on(page, tab('battles')).click();
      await on(page, '#fr-left .bl-row').click({ button: 'right' });
      await on(page, act('lib-sadd')).click();
      await on(page, tab('home')).click();
      await on(page, '.ho-trend svg.tc').waitFor();
      await on(page, '.ho-career .rl-rate').waitFor();
    }],
  ] },
  // side by side: two views of one battle; the pick on the left marked on the right
  { at: '/', shots: [
    ['split-battle', async page => { await battle(page); await page.keyboard.press('Control+\\'); await on(page, '.sp-side[data-side="b"] #rv-map').waitFor(); }],
    ['split-battle-pick', async page => { await on(page, '.sp-side[data-side="a"] tr.in-row.enemy td:first-child').click(); await on(page, '.sp-side[data-side="b"] .rv-ring').waitFor(); }],
    ['split-battle-builds', async page => { await on(page, `.sp-side[data-side="b"] ${act('rp-btab', 'builds')}`).click(); await on(page, '.sp-side[data-side="b"] tr.bd-row').waitFor(); }],
  ] },
  // two players from the battle being played, Wargaming answered by wg.js, joined with the strip's button
  { at: '/', wg: true, shots: [
    ['split-players', async page => {
      for (const name of ['Opponent 2', 'Teammate 6']) {
        await on(page, tab('match')).click();
        await on(page, `#app tr[data-act="mt-pick"][data-v="${name}"] .chip`).waitFor();
        await on(page, `#app tr[data-act="mt-pick"][data-v="${name}"]`).dblclick();
        await on(page, '.rl-rate').waitFor();
      }
      await on(page, '#fr-two').click();
      await on(page, '.sp-side[data-side="b"] .rl-rate').waitFor();
      for (const k of ['a', 'b']) await on(page, `.sp-side[data-side="${k}"] ${act('tab', 'ships')}`).click();
      await on(page, '.sp-pick:not([hidden])').waitFor();
    }],
    ['split-players-pick', async page => { await on(page, '.sp-side[data-side="b"] #ships tr.row:nth-child(2)').click(); }],
  ] },
];
const NAMES = FLOWS.flatMap(f => f.shots.map(s => s[0]));

/* ---------- the stand-in for decklog://app ---------- */
function serve(userData) {
  const dirs = { page: path.join(ROOT, 'src', 'renderer'), replay: path.join(ROOT, 'replay'), userData }, policy = contentPolicy('');
  const server = http.createServer((req, res) => {
    const send = (status, type, body, more) => { res.writeHead(status, Object.assign({ 'content-type': type, 'cache-control': 'no-cache' }, more)); res.end(body); };
    const json = v => send(200, TYPES['.json'], JSON.stringify(v));
    try {
      const url = new URL(req.url, 'http://local'), p = url.pathname;
      // what main.js answers when there is no World of Warships install
      if (p === '/game/names.json') return json({ found: false, names: {} });
      if (p === '/game/params.json' || /^\/game\/armor\/\d+\.json$/.test(p)) return json({ found: false });
      if (/^\/maps\/[\w-]+\.json$/.test(p)) return json({ found: false, size: null });
      const file = assetPath(p, dirs);
      if (!file || !fs.statSync(file).isFile()) throw new Error('missing');
      const ext = path.extname(file).toLowerCase();
      send(200, TYPES[ext] || 'application/octet-stream', fs.readFileSync(file), ext === '.html' ? { 'content-security-policy': policy } : {});
    } catch (e) { send(404, 'text/plain', 'Not found'); }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// window.decklogDesktop as preload.js gives it: a replay folder that is set and empty, and the battle being played
// when info.arena has one.
function bridge(info) {
  window.decklogDesktop = {
    state: async () => ({ folder: info.folder, auto: true, version: info.version, platform: 'win32', apiBase: '' }),
    chooseFolder: async () => ({ folder: info.folder, changed: false }),
    setAuto: async on => !!on,
    listReplays: async () => [],
    readReplay: async () => { throw new Error('That file is not in the replay folder.'); },
    refreshExpected: async () => ({ updated: false }),
    onNewReplay: () => {},
    arena: async () => info.arena || null,
    backup: { list: async () => [], read: async () => null, put: async () => {}, drop: async () => {}, clear: async () => {} },
    onArena: () => {},
  };
}

/* ---------- what a person can miss ---------- */
function measure() {
  const found = [], doc = document.documentElement;
  const scrolls = (c, top) => { for (let a = c.parentElement; a && a !== top; a = a.parentElement) if (getComputedStyle(a).overflowX !== 'visible') return true; return false; };
  const culprit = el => {       // the outermost element that sticks out past the right edge, outside any box that scrolls on its own
    const edge = el.getBoundingClientRect().right + 1;
    for (const c of el.querySelectorAll('*')) { const r = c.getBoundingClientRect(); if (r.width && r.right > edge && !scrolls(c, el)) return ` (${c.tagName.toLowerCase()}${c.id ? '#' + c.id : ''}${[...c.classList].map(k => '.' + k).join('')})`; }
    return '';
  };
  const over = (el, what) => { if (el.scrollWidth > el.clientWidth + 1) found.push(`${what} is ${el.scrollWidth - el.clientWidth}px wider than its room${culprit(el)}`); };
  if (doc.scrollWidth > window.innerWidth + 1) found.push(`the page scrolls sideways by ${doc.scrollWidth - window.innerWidth}px`);
  for (const strip of document.querySelectorAll('.fr-strip')) {
    const tops = new Set([...strip.querySelectorAll('.fr-tab')].map(t => Math.round(t.getBoundingClientRect().top))), box = strip.getBoundingClientRect();
    const out = [...strip.children].some(c => { const r = c.getBoundingClientRect(); return r.height > 0 && (r.top < box.top - 1 || r.bottom > box.bottom + 1); });      // the find list hangs below it and is not one of these
    if (tops.size > 1 || out) found.push('the tab strip is on more than one line');
    over(strip, 'the tab strip');
  }
  for (const [sel, what] of [['.fr-left', 'the left pane'], ['.fr-main', 'the middle pane'], ['.fr-side', 'the inspector'], ['.fr-status', 'the status bar']])
    for (const el of document.querySelectorAll(sel)) over(el, what);
  return found;
}

// Text fainter against what is painted behind it than WCAG's minimum: 4.5 to 1, or 3 to 1 for large text. What is
// behind is the text's own and its ancestors' backgrounds laid over each other, so text over a picture, a gradient or
// something placed over it from elsewhere in the page is not judged. Text in SVG and on disabled controls is left out.
function contrast() {
  const rgba = s => { const m = /rgba?\(([^)]+)\)/.exec(s || ''); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const over = (t, b) => [0, 1, 2].map(i => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
  const lum = c => { const f = v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + [...el.classList].slice(0, 2).map(k => '.' + k).join('');
  const found = new Map(), walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement, text = n.textContent.trim();
    if (!text || !el || el.closest('svg, :disabled, [aria-disabled="true"], dialog:not([open])') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const layers = [];
    let fade = 1, base = [255, 255, 255, 1], pictured = false;
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      fade *= +cs.opacity;
      if (cs.backgroundImage !== 'none') { pictured = true; break; }
      const c = rgba(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    if (pictured) continue;
    const back = layers.reverse().reduce((b, t) => over(t, b), base), cs = getComputedStyle(el), fg = rgba(cs.color);
    if (!fg) continue;
    const ink = over([fg[0], fg[1], fg[2], fg[3] * fade], back), got = ratio(ink, back);
    const px = parseFloat(cs.fontSize), big = px >= 24 || (px >= 18.66 && +cs.fontWeight >= 700), need = big ? 3 : 4.5;
    if (got >= need) continue;
    const key = `${name(el)} ${cs.color} on ${back.slice(0, 3).map(Math.round).join(',')}`;
    if (!found.has(key)) found.set(key, `${got.toFixed(2)}:1 ${key} "${text.slice(0, 40)}"`);
  }
  return [...found.values()];
}

/* ---------- the run ---------- */
function options(argv) {
  const o = { only: '', sizes: [], themes: [], scale: 1, out: path.join(__dirname, 'out'), list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--list') o.list = true;
    else if (a === '--only') o.only = next();
    else if (a === '--size') { const v = next(); if (!/^\d{3,4}x\d{3,4}$/.test(v)) throw new Error(`--size wants a width and a height, like ${SIZES[0]}`); o.sizes.push(v); }
    else if (a === '--theme') { const v = next(); if (!THEMES.includes(v)) throw new Error('--theme is dark or light'); o.themes.push(v); }
    else if (a === '--scale') { o.scale = +next(); if (!(o.scale >= 1 && o.scale <= 3)) throw new Error('--scale is 1, 2 or 3'); }
    else if (a === '--out') o.out = path.resolve(next());
    else throw new Error(`unknown option ${a}`);
  }
  if (!o.sizes.length) o.sizes = SIZES;
  if (!o.themes.length) o.themes = THEMES;
  return o;
}

async function main() {
  const o = options(process.argv.slice(2));
  if (o.list) { console.log(NAMES.join('\n')); return 0; }
  const flows = FLOWS.filter(f => f.shots.some(s => s[0].includes(o.only)));
  if (!flows.length) throw new Error(`no screen has "${o.only}" in its name; --list shows them`);
  let chromium;
  try { ({ chromium } = require('playwright')); }
  catch (e) { throw new Error('Playwright is not installed. Run: npm install --no-save playwright && npx playwright install chromium'); }

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'decklog-shots-'));
  SAMPLE = sampleBuilds(userData);
  const live = sampleArena();
  fs.writeFileSync(path.join(userData, 'expected.json'), JSON.stringify({ time: Math.round(Date.parse(NOW) / 1000), data: live.expected }));     // an install that has fetched its averages
  const server = await serve(userData), base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const problems = [];
  let taken = 0;
  try {
    for (const size of o.sizes) for (const theme of o.themes) {
      const [width, height] = size.split('x').map(Number), dir = path.join(o.out, `${size}-${theme}`);
      fs.mkdirSync(dir, { recursive: true });
      for (const flow of flows) {
        const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: o.scale, colorScheme: theme, locale: 'en-US', timezoneId: 'America/New_York' });
        const page = await context.newPage();
        let heard = [];
        page.on('console', m => { if (m.type() === 'error') heard.push('console: ' + m.text()); });
        page.on('pageerror', e => heard.push('error: ' + e.message));
        page.on('requestfailed', r => heard.push(`request failed: ${r.url().replace(base, '')}`));
        page.on('response', r => { if (r.status() >= 400) heard.push(`${r.status()}: ${r.url().replace(base, '')}`); });
        page.setDefaultTimeout(15000);
        await page.clock.setFixedTime(new Date(NOW));
        const wg = world({ accounts: live.accounts, ships: live.ships });
        if (flow.wg) {
          await context.route(WG_HOST, api(wg));
          await page.addInitScript(x => {          // in the database before the app opens it
            const rq = indexedDB.open('decklog', 1);
            rq.onupgradeneeded = () => rq.result.createObjectStore('kv').put(x.value, x.key);
            rq.onsuccess = () => rq.result.close();
          }, live.kept);
          await page.addInitScript(() => { if (!localStorage.getItem('decklog:appId')) localStorage.setItem('decklog:appId', JSON.stringify('0'.repeat(32))); });
        }
        await page.addInitScript(bridge, { folder: FOLDER, version: VERSION, arena: flow.wg ? live.arena : null });
        await page.goto(base + flow.at);
        for (const [name, step] of flow.shots) {
          const where = `${size} ${theme} ${name}`;
          try {
            if (step) await step(page);
            await page.evaluate(() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))));
            await page.waitForLoadState('networkidle');
            await page.waitForTimeout(250);
          } catch (e) { problems.push(`${where}: could not get there (${String(e.message).split('\n')[0]})`); break; }
          const lines = [...new Set(heard)].concat(await page.evaluate(measure));
          heard = [];
          if (!name.includes(o.only)) continue;          // a step on the way to a screen that was asked for
          for (const line of lines) problems.push(`${where}: ${line}`);
          for (const line of await page.evaluate(contrast)) problems.push(`${where}: faint text, ${line}`);
          await page.screenshot({ path: path.join(dir, name + '.png') });
          taken++;
        }
        for (const what of new Set(wg.gone)) problems.push(`${size} ${theme}: asked Wargaming for ${what}, which it does not have`);
        await context.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`${taken} pictures in ${path.relative(process.cwd(), o.out) || '.'}`);
  if (problems.length) console.log(`\n${problems.length} to look at:\n` + problems.map(p => '  ' + p).join('\n'));
  return problems.length ? 1 : 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; }, e => { console.error(e.message); process.exitCode = 2; });
module.exports = { SIZES, THEMES, NAMES, campaign, serve, bridge, measure, options };
