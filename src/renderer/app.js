/* =====================================================================
   Deck Log - a personal World of Warships stat tracker.
   Talks straight to Wargaming's public API; nothing sits in between,
   which is why it is quick. Personal Rating uses the formula and expected
   values published by WoWS Numbers (wows-numbers.com), which the desktop
   shell downloads. Loaded after calc.js and before replays.js; the three
   files share one global scope.
   ===================================================================== */
'use strict';

const REGIONS = {
  na:   { label: 'NA',   host: 'api.worldofwarships.com' },
  eu:   { label: 'EU',   host: 'api.worldofwarships.eu' },
  asia: { label: 'Asia', host: 'api.worldofwarships.asia' },
};
const TYPES = { Destroyer: 'DD', Cruiser: 'CA', Battleship: 'BB', AirCarrier: 'CV', Submarine: 'SS' };
const TYPE_NAMES = { DD: 'Destroyers', CA: 'Cruisers', BB: 'Battleships', CV: 'Carriers', SS: 'Submarines' };
const TYPE_ORDER = ['DD', 'CA', 'BB', 'CV', 'SS'];
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', '★'];
const MODES = { all: 'All', solo: 'Solo', div: 'Division' };
const TABS = { overview: 'Overview', ships: 'Ships', recent: 'Recent days', session: 'Session' };

const INFO_FIELDS = ['account_id', 'nickname', 'created_at', 'last_battle_time', 'hidden_profile', 'stats_updated_at']
  .concat(['battles', 'wins', 'damage_dealt', 'frags', 'xp', 'survived_battles', 'max_damage_dealt', 'max_damage_dealt_ship_id',
    'max_frags_battle', 'max_frags_ship_id', 'max_xp', 'max_xp_ship_id', 'max_planes_killed', 'max_planes_killed_ship_id']
    .map(f => 'statistics.pvp.' + f)).join(',');
const SHIP_FIELDS = ['ship_id', 'last_battle_time']
  .concat(CORE.concat(['planes_killed', 'max_damage_dealt', 'max_frags_battle', 'max_xp',
    'main_battery.hits', 'main_battery.shots', 'torpedoes.hits', 'torpedoes.shots']).map(f => 'pvp.' + f))
  .concat(...['pvp_solo', 'pvp_div2', 'pvp_div3'].map(m => CORE.map(f => m + '.' + f))).join(',');

/* ---------- small helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const int = n => Math.round(n).toLocaleString('en-US');
const dec = (n, d = 2) => n.toFixed(d);
const pct = (n, d = 1) => n.toFixed(d) + '%';
const dash = '–';

function prChip(pr) {
  if (pr == null) return `<span class="chip none">${dash}</span>`;
  const b = PR_BANDS[bandOf(pr)];
  return `<span class="chip" style="--c:${b.c};--ink:${b.ink}" title="${b.name}">${int(pr)}</span>`;
}
function wrCell(wr) {
  if (wr == null) return dash;
  const b = PR_BANDS[wrBand(wr)];
  return `<span class="dot" style="--c:${b.c}" title="${b.name}"></span>${pct(wr)}`;
}
function ago(sec) {
  if (!sec) return 'never';
  const d = Date.now() - sec * 1000;
  if (d < 90e3) return 'just now';
  if (d < HOUR) return Math.round(d / 60e3) + ' min ago';
  if (d < 2 * DAY) return Math.round(d / HOUR) + ' h ago';
  if (d < 60 * DAY) return Math.round(d / DAY) + ' days ago';
  return new Date(sec * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}
const clock = ms => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/* ---------- storage: small settings in localStorage, bulk data in IndexedDB ---------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem('decklog:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('decklog:' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};
const DB = (() => {
  const mem = new Map();
  let opening;
  function open() {
    if (!opening) {
      opening = new Promise(res => {
        try {
          const rq = indexedDB.open('decklog', 1);
          rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
          rq.onsuccess = () => res(rq.result);
          rq.onerror = rq.onblocked = () => res(null);
        } catch (e) { res(null); }
      });
    }
    return opening;
  }
  function tx(mode, fn) {
    return open().then(db => new Promise(res => {
      if (!db) return res(undefined);
      try {
        const rq = fn(db.transaction('kv', mode).objectStore('kv'));
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => res(undefined);
      } catch (e) { res(undefined); }
    }));
  }
  return {
    async get(k) { if (mem.has(k)) return mem.get(k); const v = await tx('readonly', s => s.get(k)); if (v !== undefined) mem.set(k, v); return v; },
    async read(k) { return mem.has(k) ? mem.get(k) : tx('readonly', s => s.get(k)); },      // without keeping it in memory
    async put(k, v) {                    // for large values: stored, not kept in memory
      if (!(await open())) { mem.set(k, v); return; }
      mem.delete(k); await tx('readwrite', s => s.put(v, k));
    },
    async range(prefix) {                // [key, value] for every key starting with prefix, in one read, not kept in memory
      const db = await open();
      if (!db) return [...mem].filter(([k]) => k.startsWith(prefix));
      return new Promise(res => {
        try {
          const st = db.transaction('kv', 'readonly').objectStore('kv'), r = IDBKeyRange.bound(prefix, prefix + '\uffff');
          const keys = st.getAllKeys(r), vals = st.getAll(r);
          vals.onsuccess = () => res(keys.result.map((k, i) => [k, vals.result[i]]));
          keys.onerror = vals.onerror = () => res([]);
        } catch (e) { res([]); }
      });
    },
    async set(k, v) { mem.set(k, v); await tx('readwrite', s => s.put(v, k)); },
    async del(k) { mem.delete(k); await tx('readwrite', s => s.delete(k)); },
    async clear() { mem.clear(); await tx('readwrite', s => s.clear()); },
  };
})();

/* ---------- state ---------- */
const state = {
  appId: LS.get('appId', ''),
  theme: LS.get('theme', 'auto'),
  region: LS.get('region', 'na'),
  view: 'stats',         // 'stats' or 'replays'
  mode: 'all',
  tab: LS.get('tab', 'overview'),
  auto: LS.get('auto', false),
  ships: new Map(),      // ship_id -> {n, t, y, c}
  shipsAt: 0,
  expected: null,        // Map ship_id -> [dmg, frags, winrate 0..1]
  expectedAt: null,
  player: null,
  stale: false,
  loading: false,
  error: null,
  demo: false,
  snaps: [],
  baseT: null,
  sort: { k: 'b', d: -1 },
  filter: { q: '', type: '', tier: '', min: 1 },
  open: null,
  dayPick: null,
  ms: null,
};
if (!REGIONS[state.region]) state.region = 'na';
if (!TABS[state.tab]) state.tab = 'overview';

class AppError extends Error {
  constructor(code, detail) { super(code); this.code = code; this.detail = detail; }
}

/* ---------- Wargaming API ---------- */
// Standalone application IDs are limited to 10 requests a second per IP, so
// everything goes through one queue that starts at most ~8 a second.
const queue = [];
let active = 0, lastStart = 0, pumpTimer = null;
function schedule(fn) { return new Promise((res, rej) => { queue.push({ fn, res, rej }); pump(); }); }
function pump() {
  if (active >= 6 || !queue.length) return;
  const wait = lastStart + 125 - performance.now();
  if (wait > 0) { if (!pumpTimer) pumpTimer = setTimeout(() => { pumpTimer = null; pump(); }, wait); return; }
  const job = queue.shift();
  active++; lastStart = performance.now();
  job.fn().then(job.res, job.rej).finally(() => { active--; pump(); });
  pump();
}
const DESK = window.decklogDesktop;     // the desktop shell's bridge (preload.js)
let apiOverride = '';                    // set only when the shell runs with DECKLOG_TEST_API
function apiBase(region) { return apiOverride || 'https://' + REGIONS[region].host; }
async function wg(path, params, region) {
  if (!state.appId) throw new AppError('NO_APP_ID');
  const qs = new URLSearchParams(Object.assign({ application_id: state.appId }, params));
  const url = `${apiBase(region || state.region)}/wows/${path}/?${qs}`;
  for (let attempt = 0; ; attempt++) {
    let json;
    try {
      const r = await schedule(() => fetch(url));
      json = await r.json();
    } catch (e) {
      if (attempt < 1) { await sleep(400); continue; }
      throw new AppError('NETWORK', e && e.message);
    }
    if (json && json.status === 'ok') return json;
    const err = (json && json.error) || {};
    const msg = err.message || 'API_ERROR';
    if ((msg === 'REQUEST_LIMIT_EXCEEDED' || msg === 'SOURCE_NOT_AVAILABLE') && attempt < 3) { await sleep(600 * (attempt + 1)); continue; }
    if ((msg === 'INVALID_FIELDS' || err.field === 'fields') && params && params.fields) {   // fall back to the full payload
      const p = Object.assign({}, params); delete p.fields;
      return wg(path, p, region);
    }
    throw new AppError(msg, err);
  }
}
function explain(e) {
  const c = e && e.code;
  if (c === 'NO_APP_ID') return 'Add your Wargaming application ID in Settings to load players.';
  if (c === 'INVALID_APPLICATION_ID') return 'Wargaming rejected the application ID. Check it in Settings.';
  if (c === 'INVALID_IP_ADDRESS') return 'This application ID is the Server type, which only answers fixed IP addresses. Create a Mobile-type application and use its ID instead.';
  if (c === 'APPLICATION_IS_BLOCKED') return 'Wargaming has blocked this application ID. Create a new one in the Developer Room.';
  if (c === 'REQUEST_LIMIT_EXCEEDED') return 'Wargaming is rate-limiting requests right now. Wait a few seconds and refresh.';
  if (c === 'SOURCE_NOT_AVAILABLE') return 'Wargaming’s API is not responding right now. Try again in a minute.';
  if (c === 'NETWORK') return 'Could not reach Wargaming’s API. Check the internet connection.';
  if (c === 'NOT_FOUND') return 'No player with that name on this server.';
  if (c === 'NOT_ENOUGH_SEARCH_LENGTH') return 'Type at least 3 characters to search.';
  return 'Wargaming returned an error' + (c ? ` (${c})` : '') + '.';
}

/* ---------- ship encyclopedia (names, tiers, classes), cached on the device ---------- */
async function bootShips(region) {
  const c = await DB.get('enc:' + region);
  if (c && c.ships) { state.ships = new Map(c.ships); state.shipsAt = c.at; } else { state.ships = new Map(); state.shipsAt = 0; }
}
let shipsJob = null;
function refreshShips(region) {
  if (shipsJob) return shipsJob;
  shipsJob = (async () => {
    const fields = 'name,tier,type,nation';
    const out = new Map();
    const take = r => { for (const [id, s] of Object.entries(r.data || {})) if (s) out.set(+id, { n: s.name, t: s.tier, y: TYPES[s.type] || '?', c: s.nation }); };
    const first = await wg('encyclopedia/ships', { fields, limit: 100, page_no: 1 }, region);
    take(first);
    const pages = first.meta && first.meta.page_total;
    if (pages > 1) {
      const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => wg('encyclopedia/ships', { fields, limit: 100, page_no: i + 2 }, region)));
      rest.forEach(take);
    } else if (!pages) {
      for (let p = 2, last = first; last.meta && last.meta.count >= 100 && p < 40; p++) { last = await wg('encyclopedia/ships', { fields, limit: 100, page_no: p }, region); take(last); }
    }
    if (out.size && region === state.region) { state.ships = out; state.shipsAt = Date.now(); }
    if (out.size) await DB.set('enc:' + region, { at: Date.now(), ships: [...out] });
  })().finally(() => { shipsJob = null; });
  return shipsJob;
}
const shipInfo = id => state.ships.get(id) || { n: 'Ship ' + id, t: 0, y: '?', c: '' };

/* ---------- expected values for Personal Rating ---------- */
async function loadExpected() {
  const cached = await DB.get('expected');
  if (cached && !state.demo) { state.expected = parseExpected(cached); state.expectedAt = cached.time || null; }
  try {
    const r = await fetch('data/expected.json', { cache: 'no-cache' });
    if (!r.ok) return;
    const raw = await r.json();
    const m = parseExpected(raw);
    if (m.size > 50 && !state.demo) {
      const changed = !state.expected || state.expectedAt !== (raw.time || null);
      state.expected = m; state.expectedAt = raw.time || null;
      DB.set('expected', raw);
      if (changed && state.player) render();
    }
  } catch (e) { /* PR stays unavailable until the shell has downloaded the averages */ }
}
function prOf(items) { return prFrom(state.expected, items); }

/* ---------- loading a player ---------- */
async function fetchPlayer(region, id) {
  const t0 = performance.now();
  const dates = Array.from({ length: 27 }, (_, i) => ymd(-(i + 1)));
  const chunks = [dates.slice(0, 10), dates.slice(10, 20), dates.slice(20)];
  const soft = p => p.catch(() => null);
  const [info, stats, clan, ...days] = await Promise.all([
    wg('account/info', { account_id: id, fields: INFO_FIELDS }, region),
    wg('ships/stats', { account_id: id, extra: 'pvp_solo,pvp_div2,pvp_div3', fields: SHIP_FIELDS }, region),
    soft(wg('clans/accountinfo', { account_id: id, extra: 'clan' }, region)),
    ...chunks.map(c => soft(wg('account/statsbydate', { account_id: id, dates: c.join(',') }, region))),
  ]);
  const a = info.data && info.data[id];
  if (!a) throw new AppError('NOT_FOUND');
  const pvp = (a.statistics && a.statistics.pvp) || null;
  const ships = [];
  for (const s of (stats.data && stats.data[id]) || []) {
    const p = s.pvp || {};
    if (!p.battles) continue;
    const mb = p.main_battery || {}, tp = p.torpedoes || {};
    ships.push({
      id: s.ship_id, last: s.last_battle_time || 0,
      all: core(p), solo: core(s.pvp_solo), div: add(core(s.pvp_div2), core(s.pvp_div3)),
      x: [p.planes_killed || 0, p.max_damage_dealt || 0, p.max_frags_battle || 0, p.max_xp || 0, mb.hits || 0, mb.shots || 0, tp.hits || 0, tp.shots || 0],
    });
  }
  const c = clan && clan.data && clan.data[id] && clan.data[id].clan;
  const rec = pvp ? [
    ['Most damage', pvp.max_damage_dealt, pvp.max_damage_dealt_ship_id],
    ['Most kills', pvp.max_frags_battle, pvp.max_frags_ship_id],
    ['Most base XP', pvp.max_xp, pvp.max_xp_ship_id],
    ['Most planes shot down', pvp.max_planes_killed, pvp.max_planes_killed_ship_id],
  ].filter(r => r[1]) : [];
  return {
    region, id, nick: a.nickname, clan: c && c.tag ? { tag: c.tag, name: c.name } : null,
    created: a.created_at || 0, last: a.last_battle_time || 0,
    hidden: !!a.hidden_profile || !pvp,
    totals: core(pvp), records: rec, ships, days: normDays(days, id),
    at: Date.now(), ms: Math.round(performance.now() - t0),
  };
}

let loadSeq = 0;
async function openPlayer(region, id, nick, quiet) {
  const seq = ++loadSeq;
  if (!quiet) state.view = 'stats';
  const sameShip = !state.demo && state.player && !state.player.pending && state.player.id === id && state.player.region === region;
  if (state.demo) { state.demo = false; state.expected = null; state.player = null; await bootShips(region); loadExpected(); }
  if (region !== state.region) { state.region = region; LS.set('region', region); $('#region').value = region; await bootShips(region); }
  state.error = null;
  if (!sameShip) {
    state.open = null; state.dayPick = null; state.baseT = null; state.snaps = [];
    const cached = await DB.get(`player:${region}:${id}`);
    if (seq !== loadSeq) return;
    if (cached) { state.player = cached; state.stale = true; state.snaps = (await DB.get(`snaps:${region}:${id}`)) || []; }
    else { state.player = { region, id, nick, pending: true }; }
  }
  state.loading = true;
  if (!quiet || !sameShip) render(); else renderStatus();
  try {
    const needShips = !state.ships.size ? refreshShips(region).catch(() => null) : null;
    const [p] = await Promise.all([fetchPlayer(region, id), needShips]);
    if (seq !== loadSeq) return;
    state.player = p; state.stale = false; state.ms = p.ms;
    DB.set(`player:${region}:${id}`, p);
    remember(p);
    await recordSnapshot(p);
    const unknown = p.ships.some(s => !state.ships.has(s.id));
    if ((unknown && Date.now() - state.shipsAt > HOUR) || Date.now() - state.shipsAt > 7 * DAY) refreshShips(region).then(() => { if (seq === loadSeq) render(); }, () => {});
  } catch (e) {
    if (seq !== loadSeq) return;
    state.error = e;
    if (state.player && state.player.pending) state.player = null;
  }
  state.loading = false;
  if (!(quiet && state.view === 'replays')) render();
}
function remember(p) {
  const list = LS.get('recent', []).filter(r => !(r.id === p.id && r.region === p.region));
  list.unshift({ region: p.region, id: p.id, nick: p.nick, tag: p.clan ? p.clan.tag : '' });
  LS.set('recent', list.slice(0, 8));
}
async function openByName(region, name) {
  const known = LS.get('recent', []).find(r => r.region === region && r.nick.toLowerCase() === name.toLowerCase());
  if (known) return openPlayer(region, known.id, known.nick);
  state.error = null; state.loading = true; state.player = { region, nick: name, pending: true }; render();
  try {
    const r = await wg('account/list', { search: name, type: 'exact' }, region);
    const hit = r.data && r.data[0];
    if (!hit) throw new AppError('NOT_FOUND');
    return openPlayer(region, hit.account_id, hit.nickname);
  } catch (e) { state.loading = false; state.error = e; state.player = null; render(); }
}

/* ---------- session tracking: local snapshots of per-ship totals ---------- */
async function recordSnapshot(p) {
  if (p.hidden) { state.snaps = []; return; }
  const key = `snaps:${p.region}:${p.id}`;
  let list = (await DB.get(key)) || [];
  const tot = p.ships.reduce((t, s) => add(t, s.all), Z());
  const last = list[list.length - 1];
  if (!last || last.tot[0] !== tot[0]) {
    const ships = {};
    for (const s of p.ships) ships[s.id] = s.all;
    list.push({ t: p.at, tot, ships });
    if (list.length > 60) {         // keep the newest 40, then one a day
      const old = list.slice(0, -40), keep = [];
      let day = '';
      for (const s of old) { const d = new Date(s.t).toDateString(); if (d !== day) { keep.push(s); day = d; } }
      list = keep.slice(-80).concat(list.slice(-40));
    }
    await DB.set(key, list);
  }
  state.snaps = list;
}
function sessionBases(p) {       // earlier snapshots that differ from what is on screen
  const tot = p.ships.reduce((t, s) => t + s.all[0], 0);
  return state.snaps.filter(s => s.tot[0] < tot);
}

/* ---------- rendering ---------- */
const app = $('#app');
function modeShips(p) { return p.ships.filter(s => s[state.mode][0] > 0).map(s => ({ id: s.id, s: s[state.mode], src: s })); }

function render() {
  document.querySelectorAll('.nav button').forEach(b => { if (b.dataset.v === state.view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#search').hidden = state.view === 'replays';
  if (state.view === 'replays') {
    $('#banner').innerHTML = ''; renderFoot();
    document.title = RP.cur ? `${RP.cur.raw.meta.mapName} replay - Deck Log` : 'Replays - Deck Log';
    RP.charts = {};
    app.innerHTML = rpView();
    rpStatus();
    return;
  }
  renderBanner(); renderFoot();
  const p = state.player;
  document.title = p && p.nick && !p.pending ? `${p.nick} - Deck Log` : 'Deck Log';
  if (!p) { app.innerHTML = emptyView(); return; }
  if (p.pending) { app.innerHTML = state.error ? '' : `<div class="who"><div><h1>${esc(p.nick || 'Loading')}</h1><p class="who-meta"><span><i class="spin"></i>Loading from Wargaming</span></p></div></div>`; return; }
  const items = p.hidden ? [] : modeShips(p);
  const tot = items.reduce((t, it) => add(t, it.s), Z());
  const d = derive(tot);
  const pr = prOf(items);
  let h = `<div class="who"><div>
    <h1>${p.clan ? `<span class="tag" title="${esc(p.clan.name)}">[${esc(p.clan.tag)}]</span>` : ''}${esc(p.nick)}</h1>
    <p class="who-meta" id="status"></p></div>
    ${state.demo ? '' : '<button class="btn" data-act="refresh">Refresh</button>'}</div>`;
  if (p.hidden) {
    h += `<div class="empty"><h2>Stats are hidden</h2><p>${esc(p.nick)} has set their profile to private, so Wargaming does not share their battle stats.</p></div>`;
    app.innerHTML = h; renderStatus(); return;
  }
  h += prView(pr);
  h += `<div class="stats">
    ${stat(int(d.b || 0), 'Battles')}
    ${stat(d.b ? pct(d.wr, 2) : dash, 'Win rate', d.b ? PR_BANDS[wrBand(d.wr)] : null)}
    ${stat(d.b ? int(d.dmg) : dash, 'Avg damage')}
    ${stat(d.b ? dec(d.fr) : dash, 'Avg kills')}
    ${stat(d.b && d.kd != null ? dec(d.kd) : dash, 'Kills per death')}
    ${stat(d.b ? pct(d.sv) : dash, 'Survived')}
  </div>
  <div class="modeline"><span>Random battles</span><div class="seg" role="group" aria-label="Battle grouping">
    ${Object.entries(MODES).map(([k, v]) => `<button data-act="mode" data-v="${k}" aria-pressed="${state.mode === k}">${v}</button>`).join('')}</div></div>
  <div class="bar"><div class="tabs" role="tablist">
    ${Object.entries(TABS).map(([k, v]) => `<button class="tab" role="tab" data-act="tab" data-v="${k}" aria-selected="${state.tab === k}">${v}</button>`).join('')}</div></div>
  <div id="tab"></div>`;
  app.innerHTML = h;
  renderStatus();
  renderTab();
}
function stat(v, label, band) {
  return `<div class="stat"><b>${v}${band ? `<i class="dot" style="--c:${band.c}" title="${band.name}"></i>` : ''}</b><span>${label}</span></div>`;
}
function renderStatus() {
  const el = $('#status'), p = state.player;
  if (!el || !p) return;
  const bits = [];
  if (state.loading) bits.push(`<span><i class="spin"></i>${state.stale ? 'Showing saved stats, refreshing' : 'Refreshing'}</span>`);
  else bits.push(`<span>Updated ${ago(p.at / 1000)}</span>`);
  if (p.last) bits.push(`<span>Last battle ${ago(p.last)}</span>`);
  bits.push(`<span>${REGIONS[p.region].label} server</span>`);
  el.innerHTML = bits.join('');
}
function renderBanner() {
  const el = $('#banner');
  let h = '';
  if (state.demo) h += `<div class="banner"><p><b>Sample data.</b> These numbers are made up so you can look around.</p><button class="btn" data-act="settings">Add your application ID</button></div>`;
  if (state.error) h += `<div class="banner err"><p>${esc(explain(state.error))}</p>${['NO_APP_ID', 'INVALID_APPLICATION_ID', 'INVALID_IP_ADDRESS', 'APPLICATION_IS_BLOCKED'].includes(state.error.code) ? '<button class="btn" data-act="settings">Open Settings</button>' : ''}</div>`;
  el.innerHTML = h;
}
function prView(pr) {
  if (pr == null) {
    return `<p class="pr-none">${state.expected ? 'Personal Rating needs at least one battle in a ship with known server averages.' : 'Personal Rating is waiting for its server averages from WoWS Numbers. They download when Deck Log starts; check the connection and reopen it.'}</p>`;
  }
  const i = bandOf(pr), b = PR_BANDS[i], next = PR_BANDS[i + 1];
  const hi = next ? next.min : 3000;
  const pos = (i + Math.min(1, (pr - b.min) / (hi - b.min))) / 8 * 100;
  return `<div class="pr">
    <div class="pr-head"><span class="pr-val">${int(pr)}</span><span class="pr-unit">PR</span><span class="pr-band">${b.name}</span>
      ${next ? `<span class="pr-next">${int(Math.ceil(next.min - pr))} to ${next.name.toLowerCase()}</span>` : ''}</div>
    <div class="pr-scale" role="img" aria-label="Personal Rating ${int(pr)}, ${b.name}">
      ${PR_BANDS.map((x, j) => `<div class="pr-seg${j === i ? ' on' : ''}" style="--c:${x.c}"></div>`).join('')}
      <div class="pr-pointer" style="left:${pos.toFixed(2)}%"></div></div>
    <div class="pr-ticks" aria-hidden="true">${PR_BANDS.slice(1).map((x, j) => `<span style="left:${(j + 1) * 12.5}%">${x.min}</span>`).join('')}</div>
  </div>`;
}
function emptyView() {
  if (state.loading) return '';
  const recent = LS.get('recent', []);
  if (!state.appId) {
    return `<section class="empty"><h2>Three steps to your own stats</h2>
      <p>Deck Log reads straight from Wargaming’s public API, so it needs a free application ID. It takes about two minutes.</p>
      <ol><li>Sign in at <a href="https://developers.wargaming.net/applications/" target="_blank" rel="noopener">developers.wargaming.net</a> with your Wargaming account.</li>
      <li>Add an application and choose the <b>Mobile</b> type. The Server type only works from fixed IP addresses.</li>
      <li>Copy the application ID into Settings here. It is saved on this computer only.</li></ol>
      <div class="acts"><button class="btn primary" data-act="settings">Open Settings</button><button class="btn" data-act="demo">Look around with sample data</button></div></section>`;
  }
  return `<section class="empty"><h2>Find a player</h2><p>Type at least three letters of a name above. The last player you open loads automatically next time.</p>
    ${recent.length ? `<p style="margin-bottom:4px">Opened before</p><div class="recent">${recent.map(r => `<button class="btn" data-act="open" data-region="${r.region}" data-id="${r.id}" data-nick="${esc(r.nick)}">${r.tag ? '[' + esc(r.tag) + '] ' : ''}${esc(r.nick)}</button>`).join('')}</div>` : ''}</section>`;
}

function renderTab() {
  const el = $('#tab'), p = state.player;
  if (!el || !p) return;
  if (state.tab === 'ships') { el.innerHTML = shipsShell(); renderShipRows(); }
  else if (state.tab === 'recent') el.innerHTML = recentView(p);
  else if (state.tab === 'session') el.innerHTML = sessionView(p);
  else el.innerHTML = overviewView(p);
}

/* ----- overview ----- */
function groupTable(title, groups, total) {
  const rows = groups.filter(g => g.s[0] > 0).map(g => {
    const d = derive(g.s);
    return `<tr><td>${g.label}<span class="share" title="${pct(d.b / total * 100)} of battles"><i style="width:${(d.b / total * 100).toFixed(1)}%"></i></span></td>
      <td>${int(d.b)}</td><td>${wrCell(d.wr)}</td><td>${int(d.dmg)}</td><td class="wide">${dec(d.fr)}</td><td class="wide">${pct(d.sv)}</td><td>${prChip(prOf(g.items))}</td></tr>`;
  }).join('');
  return `<section class="panel"><h2>${title}</h2><table><thead><tr><th></th><th>Battles</th><th>Win rate</th><th>Damage</th><th class="wide">Kills</th><th class="wide">Survived</th><th>PR</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}
function overviewView(p) {
  const items = modeShips(p);
  if (!items.length) return `<div class="empty"><p>No ${state.mode === 'all' ? '' : MODES[state.mode].toLowerCase() + ' '}Random battles on record.</p></div>`;
  const total = items.reduce((t, it) => t + it.s[0], 0);
  const by = (keyFn) => { const m = new Map(); for (const it of items) { const k = keyFn(shipInfo(it.id)); if (!m.has(k)) m.set(k, { s: Z(), items: [] }); const g = m.get(k); add(g.s, it.s); g.items.push(it); } return m; };
  const types = by(i => i.y), tiers = by(i => i.t);
  const typeRows = TYPE_ORDER.concat('?').filter(k => types.has(k)).map(k => Object.assign({ label: TYPE_NAMES[k] || 'Unlisted ships' }, types.get(k)));
  const tierRows = [...tiers.keys()].sort((a, b) => b - a).map(k => Object.assign({ label: k ? (k === 11 ? 'Superships' : 'Tier ' + ROMAN[k]) : 'Unlisted ships' }, tiers.get(k)));
  let h = groupTable('By ship class', typeRows, total) + groupTable('By tier', tierRows, total);
  if (p.records.length || p.created) {
    h += `<section class="panel"><h2>Records</h2><dl class="records">${p.records.map(r => `<div><dt>${r[0]}</dt><dd>${int(r[1])}${r[2] ? ` <small>in ${esc(shipInfo(r[2]).n)}</small>` : ''}</dd></div>`).join('')}
      ${p.created ? `<div><dt>Account created</dt><dd>${new Date(p.created * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}</dd></div>` : ''}</dl></section>`;
  }
  return h;
}

/* ----- ships ----- */
const SORTS = {
  name: it => shipInfo(it.id).n.toLowerCase(), tier: it => shipInfo(it.id).t, b: it => it.d.b, wr: it => it.d.wr,
  dmg: it => it.d.dmg, fr: it => it.d.fr, sv: it => it.d.sv, xp: it => it.d.xp, pr: it => it.pr == null ? -1 : it.pr, last: it => it.src.last,
};
function shipsShell() {
  const f = state.filter;
  const opt = (v, l, cur) => `<option value="${v}"${String(cur) === String(v) ? ' selected' : ''}>${l}</option>`;
  const th = (k, l, cls) => `<th${cls ? ` class="${cls}"` : ''}><button data-act="sort" data-v="${k}">${l}</button></th>`;
  return `<div class="filters">
    <input class="ctl" id="f-q" type="search" placeholder="Filter by ship name" value="${esc(f.q)}" aria-label="Filter by ship name" autocomplete="off">
    <select class="ctl" id="f-type" aria-label="Ship class">${opt('', 'All classes', f.type)}${TYPE_ORDER.map(t => opt(t, TYPE_NAMES[t], f.type)).join('')}</select>
    <select class="ctl" id="f-tier" aria-label="Tier">${opt('', 'All tiers', f.tier)}${[11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(t => opt(t, t === 11 ? 'Superships' : 'Tier ' + ROMAN[t], f.tier)).join('')}</select>
    <select class="ctl" id="f-min" aria-label="Minimum battles">${[[1, 'Any battles'], [10, '10+ battles'], [50, '50+ battles'], [100, '100+ battles']].map(o => opt(o[0], o[1], f.min)).join('')}</select>
  </div>
  <p class="count" id="count"></p>
  <table id="ships" class="stack"><thead><tr>${th('name', 'Ship')}${th('b', 'Battles')}${th('wr', 'Win rate')}${th('dmg', 'Damage')}${th('fr', 'Kills', 'wide')}${th('sv', 'Survived', 'wide')}${th('xp', 'XP', 'wide')}${th('last', 'Last battle', 'wide')}${th('pr', 'PR')}</tr></thead><tbody></tbody></table>`;
}
function renderShipRows() {
  const p = state.player, tb = $('#ships tbody');
  if (!tb) return;
  const f = state.filter, q = f.q.trim().toLowerCase();
  let rows = modeShips(p).map(it => Object.assign(it, { d: derive(it.s), pr: prOf([it]) })).filter(it => {
    const i = shipInfo(it.id);
    return it.d.b >= f.min && (!f.type || i.y === f.type) && (!f.tier || i.t === +f.tier) && (!q || i.n.toLowerCase().includes(q));
  });
  const get = SORTS[state.sort.k] || SORTS.b, dir = state.sort.d;
  rows.sort((a, b) => { const x = get(a), y = get(b); return x < y ? -dir : x > y ? dir : b.d.b - a.d.b; });
  document.querySelectorAll('#ships th button').forEach(b => {
    if (b.dataset.v === state.sort.k) b.setAttribute('aria-sort', dir < 0 ? 'descending' : 'ascending'); else b.removeAttribute('aria-sort');
  });
  $('#count').textContent = rows.length ? `${rows.length} ship${rows.length === 1 ? '' : 's'}. Click a row for the full breakdown.` : 'No ships match these filters.';
  tb.innerHTML = rows.map(it => {
    const i = shipInfo(it.id), d = it.d, open = state.open === it.id;
    return `<tr class="row${open ? ' open' : ''}" data-act="ship" data-v="${it.id}" tabindex="0" aria-expanded="${open}">
      <td class="ship"><span class="shipline"><span class="tier">${ROMAN[i.t] || '?'}</span><span class="cls">${i.y}</span><span class="nm">${esc(i.n)}</span></span></td>
      <td>${int(d.b)}</td><td>${wrCell(d.wr)}</td><td>${int(d.dmg)}</td><td class="wide">${dec(d.fr)}</td><td class="wide">${pct(d.sv)}</td><td class="wide">${int(d.xp)}</td><td class="wide">${ago(it.src.last)}</td><td>${prChip(it.pr)}</td></tr>${open ? shipDetail(it) : ''}`;
  }).join('');
}
function shipDetail(it) {
  const d = it.d, s = it.src, x = s.x, e = state.expected && state.expected.get(it.id), i = shipInfo(it.id);
  const vs = (mine, avg, fmt) => avg ? ` <small>server ${fmt(avg)}, ${mine >= avg ? '+' : ''}${Math.round((mine / avg - 1) * 100)}%</small>` : '';
  const sub2 = (label, st) => { const m = derive(st); return m.b ? `<div><dt>${label}</dt><dd>${pct(m.wr)} <small>over ${int(m.b)}</small></dd></div>` : ''; };
  const cell = (l, v) => `<div><dt>${l}</dt><dd>${v}</dd></div>`;
  return `<tr class="detail"><td colspan="9"><dl class="dgrid">
    ${cell('Win rate', pct(d.wr, 2) + (e ? ` <small>server ${pct(e[2] * 100)}, ${d.wr >= e[2] * 100 ? '+' : ''}${dec(d.wr - e[2] * 100, 1)} pts</small>` : ''))}
    ${cell('Avg damage', int(d.dmg) + (e ? vs(d.dmg, e[0], int) : ''))}
    ${cell('Avg kills', dec(d.fr) + (e ? vs(d.fr, e[1], v => dec(v)) : ''))}
    ${cell('Avg base XP', int(d.xp))}
    ${cell('Survived', pct(d.sv))}
    ${cell('Kills per death', d.kd != null ? dec(d.kd) : dash)}
    ${state.mode === 'all' ? cell('Most damage', int(x[1])) + cell('Most kills', int(x[2])) + cell('Most base XP', int(x[3]))
      + (x[5] ? cell('Main battery hits', pct(x[4] / x[5] * 100)) : '') + (x[7] ? cell('Torpedo hits', pct(x[6] / x[7] * 100)) : '')
      + (x[0] ? cell('Planes per battle', dec(x[0] / s.all[0])) : '') + sub2('Solo win rate', s.solo) + sub2('Division win rate', s.div) : ''}
    ${cell('Last battle', ago(s.last))}
    ${i.c ? cell('Nation', esc(i.c.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).replace(/^(Usa|Uk|Ussr)$/, m => m.toUpperCase()))) : ''}
  </dl></td></tr>`;
}

/* ----- recent days (Wargaming keeps daily account totals for about four weeks) ----- */
function recentView(p) {
  const m = recentModel(p);
  if (!m.days.length) {
    return `<div class="empty"><p>Wargaming returned no daily history for this account, which usually means no Random battles in the last four weeks. The Session tab tracks battles from the moment you open Deck Log.</p></div>`;
  }
  const window_ = Array.from({ length: 27 }, (_, i) => ymd(i - 26));
  const max = Math.max(1, ...[...m.acts.values()].map(s => s[0]));
  const pick = state.dayPick && m.acts.has(state.dayPick) ? state.dayPick : [...m.acts.keys()].sort().pop();
  const readout = date => { if (!date) return 'No battles in this window.'; const d = derive(m.acts.get(date)); return `<b>${ymdLabel(date, true)}</b>: ${int(d.b)} battle${d.b === 1 ? '' : 's'}, ${pct(d.wr)} wins, ${int(d.dmg)} avg damage, ${dec(d.fr)} kills`; };
  const bars = window_.map(date => {
    const s = m.acts.get(date);
    return s ? `<button class="day" data-act="day" data-v="${date}" aria-pressed="${date === pick}" aria-label="${ymdLabel(date, true)}, ${s[0]} battles"><i style="height:${Math.max(4, s[0] / max * 100).toFixed(1)}%"></i></button>`
      : `<button class="day" disabled aria-hidden="true" tabindex="-1"></button>`;
  }).join('');
  const prow = x => { const d = derive(x.s); return `<tr><td>${x.label}</td><td>${int(d.b || 0)}</td><td>${d.b ? wrCell(d.wr) : dash}</td><td>${d.b ? int(d.dmg) : dash}</td><td>${d.b ? dec(d.fr) : dash}</td><td class="wide">${d.b ? int(d.xp) : dash}</td><td class="wide">${d.b ? pct(d.sv) : dash}</td></tr>`; };
  const drows = [...m.acts.keys()].sort().reverse().map(date => prow({ label: ymdLabel(date, true), s: m.acts.get(date) })).join('');
  const head = first => `<thead><tr><th>${first}</th><th>Battles</th><th>Win rate</th><th>Damage</th><th>Kills</th><th class="wide">XP</th><th class="wide">Survived</th></tr></thead>`;
  return `<section class="panel"><h2>Battles per day</h2><p class="sub">Random battles, all groupings, by Wargaming’s calendar day (UTC). Highest day: ${int(max)}.</p>
      <p class="readout" id="readout">${readout(pick)}</p>
      <div class="days">${bars}</div>
      <div class="axis"><span>${ymdLabel(window_[0])}</span><span>${ymdLabel(window_[13])}</span><span>Today</span></div></section>
    <section class="panel"><h2>Totals</h2><table>${head('Period')}<tbody>${m.periods.map(prow).join('')}</tbody></table></section>
    ${drows ? `<section class="panel"><h2>Day by day</h2><table>${head('Day')}<tbody>${drows}</tbody></table></section>` : ''}`;
}

/* ----- session ----- */
function sessionView(p) {
  const bases = sessionBases(p);
  const auto = `<label class="check"><input type="checkbox" id="auto"${state.auto ? ' checked' : ''}> Refresh every 2 minutes while Deck Log is open</label>`;
  if (!bases.length) {
    return `<div class="empty"><h2>Tracking starts now</h2><p>Deck Log saved your totals on this device a moment ago. Play some battles, then press Refresh: every ship you took out shows up here with its own win rate, damage and PR.</p>${auto}</div>`;
  }
  const base = bases.find(b => b.t === state.baseT) || defaultBase(bases, p.at);
  const rows = [];
  for (const s of p.ships) {
    const d = sub(s.all, base.ships[s.id]);
    if (d[0] > 0) rows.push({ id: s.id, s: d, d: derive(d) });
  }
  rows.sort((a, b) => b.d.b - a.d.b);
  const tot = rows.reduce((t, r) => add(t, r.s), Z()), d = derive(tot), pr = prOf(rows);
  const nowB = p.ships.reduce((t, s) => t + s.all[0], 0);
  const opts = bases.slice().reverse().map(b => `<option value="${b.t}"${b.t === base.t ? ' selected' : ''}>${clock(b.t)} (${int(nowB - b.tot[0])} battle${nowB - b.tot[0] === 1 ? '' : 's'} ago)</option>`).join('');
  return `<div class="sessline"><label for="base">Count battles since</label><select class="ctl" id="base">${opts}</select></div>
    <div class="stats">
      ${stat(int(d.b || 0), 'Battles')}
      ${stat(d.b ? `${d.w}${dash}${d.b - d.w}` : dash, 'Wins and losses')}
      ${stat(d.b ? pct(d.wr) : dash, 'Win rate', d.b ? PR_BANDS[wrBand(d.wr)] : null)}
      ${stat(d.b ? int(d.dmg) : dash, 'Avg damage')}
      ${stat(d.b ? dec(d.fr) : dash, 'Avg kills')}
      ${stat(pr != null ? int(pr) : dash, 'PR', pr != null ? PR_BANDS[bandOf(pr)] : null)}
    </div>
    <section class="panel"><table class="stack"><thead><tr><th>Ship</th><th>Battles</th><th>Win rate</th><th>Damage</th><th class="wide">Kills</th><th class="wide">XP</th><th>PR</th></tr></thead><tbody>
    ${rows.map(r => { const i = shipInfo(r.id); return `<tr><td class="ship"><span class="shipline"><span class="tier">${ROMAN[i.t] || '?'}</span><span class="cls">${i.y}</span><span class="nm">${esc(i.n)}</span></span></td>
      <td>${int(r.d.b)}</td><td>${wrCell(r.d.wr)}</td><td>${int(r.d.dmg)}</td><td class="wide">${dec(r.d.fr)}</td><td class="wide">${int(r.d.xp)}</td><td>${prChip(prOf([r]))}</td></tr>`; }).join('')}
    </tbody></table></section>
    <div class="sessline">${auto}</div>
    <p class="count">Sessions are counted on this device, from the totals saved each time you open or refresh this player. All Random battles, whatever the grouping above.</p>`;
}

/* ---------- sample data, so the page can be explored without an application ID ---------- */
function loadDemo() {
  let seed = 20261203;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const fleet = [['Yamato', 10, 'BB', 'japan'], ['Montana', 10, 'BB', 'usa'], ['Des Moines', 10, 'CA', 'usa'], ['Shimakaze', 10, 'DD', 'japan'], ['Gearing', 10, 'DD', 'usa'],
    ['Zao', 10, 'CA', 'japan'], ['Hindenburg', 10, 'CA', 'germany'], ['Midway', 10, 'CV', 'usa'], ['Iowa', 9, 'BB', 'usa'], ['Fletcher', 9, 'DD', 'usa'], ['Baltimore', 9, 'CA', 'usa'],
    ['North Carolina', 8, 'BB', 'usa'], ['Bismarck', 8, 'BB', 'germany'], ['Benson', 8, 'DD', 'usa'], ['Cleveland', 8, 'CA', 'usa'], ['Mogami', 8, 'CA', 'japan'], ['Lexington', 8, 'CV', 'usa'],
    ['Nagato', 7, 'BB', 'japan'], ['Mahan', 7, 'DD', 'usa'], ['Fiji', 7, 'CA', 'uk'], ['Fuso', 6, 'BB', 'japan'], ['Farragut', 6, 'DD', 'usa'], ['Leander', 6, 'CA', 'uk'],
    ['Kongo', 5, 'BB', 'japan'], ['Nicholas', 5, 'DD', 'usa'], ['U-69', 6, 'SS', 'germany'], ['Satsuma', 11, 'BB', 'japan']];
  const ships = new Map(), expected = new Map(), list = [], base = { ships: {}, tot: Z() };
  const skill = 1.18;
  fleet.forEach((f, k) => {
    const id = 4000000000 + k * 1048576, tier = f[1];
    ships.set(id, { n: f[0], t: tier, y: f[2], c: f[3] });
    const cls = { BB: 1.25, CA: 1, DD: 0.62, CV: 1.15, SS: 0.55 }[f[2]];
    const eD = Math.round(6200 * tier * cls * (0.9 + rnd() * 0.2)), eF = 0.55 + tier * 0.02 + rnd() * 0.15, eW = 0.49 + rnd() * 0.03;
    expected.set(id, [eD, eF, eW]);
    const b = Math.round(20 + rnd() * rnd() * 420), q = skill * (0.8 + rnd() * 0.45);
    const mk = n => { const w = Math.round(n * Math.min(0.78, eW * (0.92 + (q - 1) * 0.6))); return [n, w, Math.round(n * eD * q), Math.round(n * eF * q), Math.round(n * (900 + tier * 95) * (0.9 + q * 0.15)), Math.round(n * (0.28 + rnd() * 0.2))]; };
    const solo = mk(Math.round(b * 0.7)), div = mk(b - solo[0]), all = add(solo.slice(), div);
    const played = k < 5 ? 1 + Math.round(rnd() * 3) : 0, before = played ? sub(all, mk(played)) : all;
    base.ships[id] = before; add(base.tot, before);
    list.push({ id, last: Math.round(Date.now() / 1000 - (played ? rnd() * 3 : 2 + rnd() * 400) * 3600), all, solo, div,
      x: [f[2] === 'CV' ? b * 6 : Math.round(b * rnd() * 2), Math.round(eD * (3.2 + rnd())), 4 + Math.round(rnd() * 3), 2600 + tier * 180, Math.round(b * 28), Math.round(b * 95), f[2] === 'DD' ? b * 2 : 0, f[2] === 'DD' ? b * 22 : 0] });
  });
  const totals = list.reduce((t, s) => add(t, s.all), Z());
  const days = []; let run = sub(totals, [9, 5, 9 * 81000, 9, 9 * 1900, 4]);
  for (let i = 1; i <= 26; i++) {
    days.unshift({ date: ymd(-i), s: run.slice() });
    if (rnd() < 0.62) { const n = 1 + Math.round(rnd() * 11), w = Math.round(n * (0.42 + rnd() * 0.3)); run = sub(run, [n, w, n * Math.round(60000 + rnd() * 45000), Math.round(n * (0.7 + rnd() * 0.8)), n * 1800, Math.round(n * 0.4)]); }
  }
  const big = list.slice().sort((a, b) => b.x[1] - a.x[1])[0];
  state.demo = true; state.error = null; state.loading = false; state.stale = false;
  state.ships = ships; state.expected = expected;
  state.player = { region: 'na', id: 1, nick: 'Sample_Captain', clan: { tag: 'DEMO', name: 'Sample clan' }, created: 1503000000, last: Math.round(Date.now() / 1000 - 1500),
    hidden: false, totals, ships: list, days, at: Date.now(), ms: 0,
    records: [['Most damage', big.x[1], big.id], ['Most kills', 7, list[3].id], ['Most base XP', 4410, list[0].id], ['Most planes shot down', 41, list[7].id]] };
  state.snaps = [{ t: Date.now() - 2 * HOUR, tot: base.tot, ships: base.ships }];
  state.baseT = null; state.open = null; state.dayPick = null; state.ms = null;
  render(); renderFoot();
}

/* ---------- events ---------- */
function openSettings() {
  const d = $('#settings');
  $('#s-app').value = state.appId; $('#s-theme').value = state.theme; $('#s-clear').textContent = 'Clear saved stats';
  if (d.showModal) d.showModal(); else d.setAttribute('open', '');
}
function applyTheme() { if (state.theme === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', state.theme); }
function renderFoot() { $('#speed').textContent = state.ms ? `Last refresh took ${state.ms} ms.` : ''; }

document.addEventListener('click', e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v, p = state.player;
  if (act === 'settings') openSettings();
  else if (act === 'demo') { $('#settings').close && $('#settings').open && $('#settings').close(); loadDemo(); }
  else if (act === 'open') openPlayer(t.dataset.region, +t.dataset.id, t.dataset.nick);
  else if (act === 'refresh') { if (state.demo) return; if (p && !state.loading) openPlayer(p.region, p.id, p.nick); }
  else if (act === 'mode') { state.mode = v; state.open = null; render(); }
  else if (act === 'tab') { state.tab = v; LS.set('tab', v); document.querySelectorAll('.tab').forEach(b => b.setAttribute('aria-selected', b.dataset.v === v)); renderTab(); }
  else if (act === 'sort') { state.sort = state.sort.k === v ? { k: v, d: -state.sort.d } : { k: v, d: v === 'name' ? 1 : -1 }; renderShipRows(); }
  else if (act === 'ship') { state.open = state.open === +v ? null : +v; renderShipRows(); }
  else if (act === 'day') { state.dayPick = v; renderTab(); }
  else if (act === 'pick') { hideSuggest(); $('#q').value = ''; $('#q').blur(); openPlayer(state.region, +t.dataset.id, t.dataset.nick); }
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('tr.row')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('input', e => { if (e.target.id === 'f-q') { state.filter.q = e.target.value; renderShipRows(); } });
document.addEventListener('change', e => {
  const id = e.target.id, v = e.target.value;
  if (id === 'f-type') { state.filter.type = v; renderShipRows(); }
  else if (id === 'f-tier') { state.filter.tier = v; renderShipRows(); }
  else if (id === 'f-min') { state.filter.min = +v; renderShipRows(); }
  else if (id === 'base') { state.baseT = +v; renderTab(); }
  else if (id === 'auto') { state.auto = e.target.checked; LS.set('auto', state.auto); }
  else if (id === 'region') { state.region = v; LS.set('region', v); bootShips(v); hideSuggest(); }
});

/* search box */
const qEl = $('#q'), sugEl = $('#suggest');
let sugTimer = null, sugSeq = 0, sugList = [];
function hideSuggest() { sugEl.hidden = true; sugEl.innerHTML = ''; sugList = []; }
qEl.addEventListener('input', () => {
  clearTimeout(sugTimer);
  const q = qEl.value.trim();
  if (q.length < 3 || !state.appId) { hideSuggest(); return; }
  sugTimer = setTimeout(async () => {
    const seq = ++sugSeq;
    try {
      const r = await wg('account/list', { search: q, limit: 8 });
      if (seq !== sugSeq || qEl.value.trim() !== q) return;
      sugList = r.data || [];
      sugEl.innerHTML = sugList.length ? sugList.map(x => `<li><button type="button" data-act="pick" data-id="${x.account_id}" data-nick="${esc(x.nickname)}">${esc(x.nickname)}</button></li>`).join('') : `<li class="hint">No player starts with “${esc(q)}” on ${REGIONS[state.region].label}.</li>`;
      sugEl.hidden = false;
    } catch (err) { if (seq === sugSeq) { sugEl.innerHTML = `<li class="hint">${esc(explain(err))}</li>`; sugEl.hidden = false; } }
  }, 220);
});
qEl.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const q = qEl.value.trim();
  if (!q) return;
  if (!state.appId) { state.error = new AppError('NO_APP_ID'); renderBanner(); return; }
  const hit = sugList.find(x => x.nickname.toLowerCase() === q.toLowerCase()) || sugList[0] || null;
  hideSuggest(); qEl.value = ''; qEl.blur();
  (hit ? openPlayer(state.region, hit.account_id, hit.nickname) : openByName(state.region, q));
});
document.addEventListener('click', e => { if (!e.target.closest('#search')) hideSuggest(); });

/* settings dialog */
function saveSettings() {
  const had = state.appId;
  state.appId = $('#s-app').value.trim(); state.theme = $('#s-theme').value;
  LS.set('appId', state.appId); LS.set('theme', state.theme);
  applyTheme();
  const d = $('#settings'); if (d.close) d.close(); else d.removeAttribute('open');
  state.error = null;
  if (state.appId && state.appId !== had) {
    const last = LS.get('recent', [])[0], p = state.demo ? null : state.player;
    if (p && p.id) openPlayer(p.region, p.id, p.nick);
    else if (last) openPlayer(last.region, last.id, last.nick);
    else if (state.demo) { state.demo = false; state.player = null; state.expected = null; bootShips(state.region).then(() => { loadExpected(); render(); }); }
    else { state.player = null; render(); }
  } else render();
}
$('#s-save').addEventListener('click', saveSettings);
$('#s-app').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveSettings(); } });
$('#s-close').addEventListener('click', () => { const d = $('#settings'); if (d.close) d.close(); else d.removeAttribute('open'); });
$('#s-clear').addEventListener('click', async () => {
  await DB.clear();
  try { Object.keys(localStorage).filter(k => k.startsWith('decklog:') && k !== 'decklog:appId' && k !== 'decklog:theme').forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
  $('#s-clear').textContent = 'Cleared';
  state.player = null; state.snaps = []; state.demo = false; state.error = null; state.ships = new Map(); state.shipsAt = 0;
  state.expected = null; state.expectedAt = null;
  RP.list = []; RP.cur = null; RP.desk.dismissed = new Set(); RP.trends = null;
  render();
  loadExpected().then(render);
});


setInterval(() => {
  const p = state.player;
  if (state.auto && p && !p.pending && !state.demo && !state.loading && document.visibilityState === 'visible') openPlayer(p.region, p.id, p.nick, true);
}, 120e3);

/* ---------- start (after replays.js has loaded too) ---------- */
document.addEventListener('DOMContentLoaded', async function start() {
  applyTheme();
  $('#region').value = state.region;
  let desk = {};
  try { desk = await DESK.state(); } catch (e) { /* the replay folder stays unset */ }
  apiOverride = desk.apiBase || '';
  await bootShips(state.region);
  loadExpected();
  DESK.refreshExpected().then(r => { if (r && r.updated) loadExpected(); }, () => {});
  rpBoot().then(() => rpDeskBoot(desk));
  const last = LS.get('recent', [])[0];
  if (last && state.appId) openPlayer(last.region, last.id, last.nick);
  else render();
});
