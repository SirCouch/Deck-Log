/* =====================================================================
   Deck Log - a personal World of Warships stat tracker.
   Talks straight to Wargaming's public API; nothing sits in between,
   which is why it is quick. Personal Rating uses the formula and expected
   values published by WoWS Numbers (wows-numbers.com), which the desktop
   shell downloads. Loaded after calc.js and before frame.js and replays.js;
   the files share one global scope.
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
const TABS = { overview: 'Overview', ships: 'Ships', recent: 'Trends', session: 'Session' };

const INFO_FIELDS = ['account_id', 'nickname', 'created_at', 'last_battle_time', 'hidden_profile', 'stats_updated_at']
  .concat(['battles', 'wins', 'damage_dealt', 'frags', 'xp', 'survived_battles', 'max_damage_dealt', 'max_damage_dealt_ship_id',
    'max_frags_battle', 'max_frags_ship_id', 'max_xp', 'max_xp_ship_id', 'max_planes_killed', 'max_planes_killed_ship_id']
    .map(f => 'statistics.pvp.' + f)).join(',');
const SHIP_FIELDS = ['ship_id', 'last_battle_time']
  .concat(CORE.concat(['planes_killed', 'max_damage_dealt', 'max_frags_battle', 'max_xp',
    'main_battery.hits', 'main_battery.shots', 'torpedoes.hits', 'torpedoes.shots']).map(f => 'pvp.' + f))
  .concat(RATE.map(f => 'pvp.' + f))
  .concat(...['pvp_solo', 'pvp_div2', 'pvp_div3'].map(m => CORE.concat(RATE).map(f => m + '.' + f))).join(',');

/* ---------- small helpers ---------- */
// An element by selector. Side by side (split.js) shows two of most things: the side being worked on (LIVE)
// is looked in first, so the code that draws one side finds that side's elements by their ids as before.
let LIVE = null;
const $ = (s, r) => r ? r.querySelector(s) : (LIVE && LIVE.querySelector(s)) || document.querySelector(s);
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
// A write counts as done when its transaction completes: on a full disk each request succeeds and the
// transaction is then taken back. set, put, del and clear answer false when nothing was stored, and save says
// why. What set could not store waits in late and is tried again, so a note is not lost to a disk that was
// full for a while. Writes go one after the other (turn), so a value tried again never lands on a newer one.
// A read that fails is not "nothing stored": get, read and range throw (after three tries), and what is only
// ever added to (GROWS) is not written again until it has been read, or the little on screen would replace
// all of it. A value damaged on the disk reads as null, without an error: a power cut can leave the file of a large one full
// of zeros. The app never stores null, so that is a failed read too, one that trying again does not help.
// A database opened for the first time in a run goes through DB.fill before it is used, and what is stored or deleted is told
// to DB.onStored: the copy that is kept, and put back when the database was lost or has lost its last changes (backup.js).
// What cannot be read comes from that copy (DB.spare). Writes that change what the copy holds are flushed to the disk and
// carry the record DB.sign gives them, in the same step: how many changes there were, and which the copy does not have yet.
// DB.problem is '' or what is wrong: 'read', or why the last write failed. The status bar shows it.
const GROWS = /^(rp:index|rp:dismissed|notes|dr:sample)$|^(hist|snaps):/;
const DB = (() => {
  const mem = new Map(), late = new Map(), unread = new Set(), wrote = new Map();
  let opening, born = '', had = false, patient = true, timer = 0, wrong = '', wipes = 0, line = Promise.resolve();
  const times = k => wipes + ':' + (wrote.get(k) || 0);      // how often a key was written or deleted in this run
  const turn = fn => (line = line.then(fn, fn));
  function open() {
    if (!opening) {
      opening = new Promise(res => {
        try {
          const rq = indexedDB.open('decklog', 1);
          rq.onupgradeneeded = e => { born = e.dataLoss === 'total' ? 'damaged' : 'new'; rq.result.createObjectStore('kv'); };
          rq.onsuccess = () => { had = true; rq.result.onclose = () => { opening = null; }; res(rq.result); };      // closed from outside: opened again for the next call
          rq.onerror = rq.onblocked = () => res(null);
        } catch (e) { res(null); }
      }).then(async db => {
        if (db) try { await api.fill(db, born); born = ''; } catch (e) { db.close(); db = null; }        // not whole: as good as unread
        if (!db && had) opening = null;  // it did open in this run: it is tried again
        return db;
      });
    }
    return opening;
  }
  const unreadable = () => Object.assign(new Error('reading from the disk failed'), { code: 'UNREAD' });
  // One read: fn makes its requests and returns what collects their results. null when there is no storage at
  // all, so the app runs from memory. Once a read has failed for good the next ones are tried once each.
  async function look(fn) {
    for (let left = patient ? 2 : 0; ; left--) {
      try {
        const db = await open();
        if (!db && !had) { tell('open'); return null; }
        const v = await new Promise((res, rej) => {
          const t = db.transaction('kv', 'readonly'), got = fn(t.objectStore('kv'));
          t.oncomplete = () => res(got()); t.onabort = () => rej(t.error);
        });
        patient = true;
        return v;
      } catch (e) {
        if (left <= 0) { patient = false; throw unreadable(); }
        await new Promise(r => setTimeout(r, left === 2 ? 50 : 300));
      }
    }
  }
  async function fetchOne(k) {
    const was = times(k);
    let got = null, err = null, v;
    try { got = await look(s => { const rq = s.get(k); return () => [rq.result]; }); } catch (e) { err = e; }
    if (!got && !err) return undefined;      // no storage at all
    const how = err ? 'fails' : got[0] === null ? 'damaged' : got[0] === undefined ? 'gone' : '';
    if (!how) v = got[0];
    else {
      try { v = await api.spare(k, how); } catch (e) { err = err || unreadable(); }
      if (v !== undefined) { err = null; turn(() => (times(k) === was ? run(s => s.put(v, k)) : '')); }      // whole again, unless it was written or removed meanwhile
    }
    if (err) { if (GROWS.test(k)) { unread.add(k); show(); } throw err; }
    if (unread.delete(k)) show();
    return v;
  }
  // One transaction, all of it or nothing. -> '' once it is stored, else 'room' (the disk is full), 'open'
  // (there is no storage to write to: the app runs from memory) or 'other'. changed: [key, whether it is deleted] of what fn
  // writes, left out when it changes nothing; cleared: everything there was is deleted.
  function run(fn, changed, cleared) {
    return open().then(db => new Promise(res => {
      if (!db) return res(had ? 'other' : 'open');
      let t, why = null;
      const failed = e => res(e && e.name === 'QuotaExceededError' ? 'room' : 'other');
      try {
        const sign = changed ? api.sign(changed, cleared) : null;
        t = db.transaction('kv', 'readwrite', sign && (changed.length || cleared) ? { durability: 'strict' } : {});
        t.oncomplete = () => { if (cleared) wipes++; for (const [k] of changed || []) wrote.set(k, (wrote.get(k) || 0) + 1); if (sign) api.signed(sign); res(''); };
        t.onabort = () => failed(why || t.error);
        fn(t.objectStore('kv'));
        if (sign) t.objectStore('kv').put(sign, 'mark');
      } catch (e) { why = e; try { t.abort(); } catch (e2) { failed(e); } }
    }));
  }
  function show() {
    const now = unread.size ? 'read' : wrong;
    if (api.problem === now) return;
    api.problem = now;
    api.onProblem();
  }
  function tell(why) {                   // a write's problem stands until a write succeeds, a read's until the read does
    if (late.size && !timer) timer = setTimeout(again, 30000);
    wrong = why;
    show();
  }
  async function again() {               // one by one, so that a small value is stored where a large one does not fit
    clearTimeout(timer); timer = 0;
    if (!late.size) return;
    let why = '';
    for (const k of [...late.keys()]) {
      const w = await turn(async () => {
        if (!late.has(k)) return '';     // stored, replaced or cleared since
        const x = await run(s => s.put(late.get(k), k), [[k, false]]);
        if (!x) { late.delete(k); api.onStored(k); }
        return x;
      });
      if (w) why = w;
    }
    tell(late.size ? why || wrong : '');
  }
  const settle = async why => { if (!why && late.size) await again(); else tell(why); return why; };      // never inside a turn: again takes turns itself
  const api = {
    problem: '', onProblem() {}, onStored() {}, async fill() {}, async spare() {}, sign() { return null; }, signed() {}, again,
    note() { return turn(() => run(() => {}, [])); },      // the record of DB.sign as it is now, with no change
    async get(k) { if (mem.has(k)) return mem.get(k); const v = await fetchOne(k); if (v !== undefined) mem.set(k, v); return v; },
    async read(k) { return mem.has(k) ? mem.get(k) : fetchOne(k); },      // without keeping it in memory
    async peek(k) { const v = await look(s => { const rq = s.get(k); return () => rq.result; }); return v === null ? undefined : v; },      // what is on the disk. Says nothing about who has read it: a key that is unread stays so
    cached(k) { return api.get(k).catch(() => undefined); },              // a copy of what can be fetched again: one that cannot be read is as good as none
    // Several [key, value] in one step, an undefined value deleting its key: '' when all of it is stored,
    // else why none of it is. Not kept in memory.
    async save(pairs) {
      if (pairs.some(([k]) => unread.has(k))) return 'read';
      const why = await turn(async () => {
        const w = await run(s => { for (const [k, v] of pairs) if (v === undefined) s.delete(k); else s.put(v, k); }, pairs.map(([k, v]) => [k, v === undefined]));
        for (const [k, v] of pairs) { if (w === 'open' && v !== undefined) mem.set(k, v); else if (!w || w === 'open') { mem.delete(k); late.delete(k); } }
        if (!w) for (const [k, v] of pairs) api.onStored(k, v === undefined);
        return w;
      });
      await settle(why);
      return why === 'open' ? '' : why;  // kept for this run, which is all there is
    },
    async put(k, v) { return !(await api.save([[k, v]])); },               // for large values: stored, not kept in memory
    async range(prefix) {                // [key, value] for every key starting with prefix, in one read, not kept in memory
      const all = await look(s => {
        const r = IDBKeyRange.bound(prefix, prefix + '\uffff'), keys = s.getAllKeys(r), vals = s.getAll(r);
        return () => keys.result.map((k, i) => [k, vals.result[i]]);
      });
      return all ? all.filter(([, v]) => v !== null) : [...mem].filter(([k]) => k.startsWith(prefix));      // a damaged one (null) is as good as not there: these are made again from the battles
    },
    async set(k, v) {
      if (unread.has(k)) return false;
      mem.set(k, v);
      return !(await settle(await turn(async () => {
        const w = await run(s => s.put(v, k), [[k, false]]);
        if (!w) { late.delete(k); api.onStored(k); } else if (w !== 'open') late.set(k, v);
        return w;
      })));
    },
    async del(k) { return !(await settle(await turn(async () => { mem.delete(k); late.delete(k); const w = await run(s => s.delete(k), [[k, true]]); if (!w) api.onStored(k, true); return w; }))); },
    async keys() { return (await look(s => { const rq = s.getAllKeys(); return () => rq.result; })) || [...mem.keys()]; },
    async clear(keep = []) {
      const pairs = Array.isArray(keep) ? keep : [];
      const why = await turn(async () => {
        const w = await run(s => { s.clear(); for (const [k, v] of pairs) s.put(v, k); s.put({ at: Date.now(), join: false }, 'whole'); }, pairs.map(([k]) => [k, false]), true);      // empty because it was cleared, not lost
        if (!w || w === 'open') { mem.clear(); late.clear(); unread.clear(); for (const [k, v] of pairs) mem.set(k, v); }
        return w;
      });
      await settle(why);
      return !why || why === 'open';
    },
  };
  return api;
})();

const SAVE_WHY = { room: 'there is no room left on the disk', other: 'writing to the disk failed (it may be full)', read: 'what is stored already could not be read' };      // a full disk can come as room or as other

/* ---------- state ---------- */
const state = {
  appId: LS.get('appId', ''),
  theme: LS.get('theme', 'auto'),
  region: LS.get('region', 'na'),
  view: 'stats',         // 'stats', 'replays' or 'match': what the tab showing draws (set by frame.js)
  auto: LS.get('auto', false),
  ships: new Map(),      // ship_id -> {n, t, y, c}
  shipsAt: 0,
  expected: null,        // Map ship_id -> [dmg, frags, winrate 0..1]
  expectedAt: null,
  sample: new Map(),     // Map ship_id -> [accounts, battles, spotting, potential, objectives]: what Deck Rating's extra averages are made from
  seen: new Set(),       // 'region:account id' of every account already in the sample
  extra: new Map(),      // Map ship_id -> [spotting, potential, objectives] per battle, from the sample
  demo: false,           // the sample player is open: ships and expected are made up until its tab closes
  trendMetric: LS.get('trendMetric', 'wr'),
  trendRange: String(LS.get('trendRange', '27')),
  trendSrc: LS.get('trendSrc', ''),        // 'wg': the daily totals kept from Wargaming, 'rp': this player's own replays, '': whichever knows more (fullerModel)
  ctx: null,             // what the tab showing holds; the fields below read and write it
};
if (!REGIONS[state.region]) state.region = 'na';
// Every player tab has a context of its own: the player, how far its load has got, and what was picked
// on its screens. Home has one too, with no player in it. state.ctx is the one whose tab shows, and
// state.player, state.loading and the rest are that context's fields, so code that draws the tab showing
// reads them as before. Code that loads a player writes to the player's own context, which may not be
// the one showing by the time an answer arrives.
const CTX = ['player', 'stale', 'loading', 'error', 'snaps', 'baseT', 'open', 'dayPick', 'ovPick', 'sessPick', 'shut', 'sess', 'ms', 'mode', 'tab', 'sort', 'filter'];
function ctxNew(tab) {
  return {
    id: '', seq: 0,        // its tab, and a count of the loads started for it: an answer to an older load is dropped
    player: null, stale: false, loading: false, error: null,
    snaps: [], baseT: null,
    sess: null,            // { t: snapshot the session counts from, at: when it was started by hand }, or null for automatic
    ms: null,
    mode: 'all', tab: TABS[tab] ? tab : TABS[LS.get('tab')] ? LS.get('tab') : 'overview',
    sort: { k: 'b', d: -1 }, filter: { q: '', type: '', tier: '', min: 1 },
    open: null, dayPick: null, ovPick: null, sessPick: null,      // what is picked in Ships, Trends, Overview and Session: null for the first row
    shut: {},              // view -> true when its inspector was closed
  };
}
state.ctx = ctxNew();
for (const k of CTX) Object.defineProperty(state, k, { enumerable: true, get() { return state.ctx[k]; }, set(v) { state.ctx[k] = v; } });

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
  if (c === 'UNREAD') return 'Your saved battles could not be read from this computer. Restart Deck Log to try again.';
  if (c === 'NOT_FOUND') return 'No player with that name on this server.';
  if (c === 'NO_SHIPS') return 'Wargaming sent this player’s totals without their ships, so nothing was updated. Try again in a minute.';
  if (c === 'NO_REPLAYS') return 'No analysed Random battles recorded by that player. Analyse some of their replays in the Battles tab first.';
  if (c === 'NOT_ENOUGH_SEARCH_LENGTH') return 'Type at least 3 characters to search.';
  return 'Wargaming returned an error' + (c ? ` (${c})` : '') + '.';
}

/* ---------- ship encyclopedia (names, tiers, classes), cached on the device ---------- */
async function bootShips(region) {
  const c = await DB.cached('enc:' + region);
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
// Without an application ID there is no encyclopedia, so a ship met in a replay takes the name, tier
// and class the replay gave it.
let seenFor = null, seenShips = new Map();
function replayShip(id) {
  if (seenFor !== RP.list) { seenFor = RP.list; seenShips = new Map(RP.list.filter(r => r.ship).map(r => [r.ship, { n: r.shipName || 'Ship ' + r.ship, t: r.tier || 0, y: r.cls || '?', c: '' }])); }
  return seenShips.get(id);
}
const shipInfo = id => state.ships.get(id) || replayShip(id) || { n: 'Ship ' + id, t: 0, y: '?', c: '' };

/* ---------- expected values for Personal Rating ---------- */
async function loadExpected() {
  const cached = await DB.cached('expected');
  if (cached && !state.demo) { state.expected = parseExpected(cached); state.expectedAt = cached.time || null; state.expectedSha = cached.sha || null; }
  try {
    const r = await fetch('data/expected.json', { cache: 'no-cache' });
    if (!r.ok) return;
    const raw = await r.json();
    const m = parseExpected(raw);
    if (m.size > 50 && !state.demo) {
      const changed = !state.expected || state.expectedAt !== (raw.time || null) || state.expectedSha !== (raw.sha || null);
      state.expected = m; state.expectedAt = raw.time || null; state.expectedSha = raw.sha || null;
      DB.set('expected', raw);
      if (changed && FR.ready) render();                // PR and MC on every tab use them, Home's too
    }
  } catch (e) { /* PR stays unavailable until the shell has downloaded the averages */ }
}
const expectedStamp = () => (state.expectedAt > 0 ? ` (${new Date(state.expectedAt * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })}${state.expectedSha ? `, #${state.expectedSha.slice(0, 8)}` : ''})` : '');
function prOf(items) { return prFrom(state.expected, items); }
/* ---------- Deck Rating: its own averages, gathered from the accounts Deck Log looks up ---------- */
// Each account is counted once, the first time its ships are fetched (a player card or a Match line-up).
// Kept under dr:sample; nothing is sent anywhere.
async function loadSample() {
  const saved = await DB.get('dr:sample');
  if (!saved || !Array.isArray(saved.ships)) return;
  state.sample = new Map(saved.ships); state.seen = new Set(saved.seen || []); state.extra = sampleExpected(state.sample);
}
let sampleTimer = null;
function drLearn(region, id, ships) {
  const key = region + ':' + id;
  if (state.demo || !id || state.seen.has(key) || !ships.some(rateBattles)) return;
  state.seen.add(key); sampleAdd(state.sample, ships); state.extra = sampleExpected(state.sample);
  if (!sampleTimer) sampleTimer = setTimeout(() => { sampleTimer = null; DB.set('dr:sample', { ships: [...state.sample], seen: [...state.seen] }); }, 2000);
}
function drReset() {
  if (sampleTimer) { clearTimeout(sampleTimer); sampleTimer = null; }
  state.sample = new Map(); state.seen = new Set(); state.extra = new Map();
}
function drOf(items) { const d = drFrom(state.expected, state.extra, items); return d ? d.total : null; }
// Match Contribution on the stats page. Wargaming's API has nothing to work it out from (it needs a
// battle's whole results), so it is the mean over the Random battles this player recorded and Deck Log
// analysed: each battle's MC worked out with the averages of now from what its entry of the battle list keeps, or
// its estimate where the results are missing (libMc, mcSum). None of them when no battle has either.
function mcBattles(p) {
  const B = recentMine(p).filter(r => randomBattle(r.mode)).map(r => Object.assign(libBattle(r), libMc(r), { div: (r.div || []).length > 0 }));
  return mcSum(B).n ? B : [];
}
const mcOf = (B, items) => mcMean(B, state.mode, items ? new Set(items.map(it => it.id)) : null);
// A mean MC (mcSum's answer) as a figure, as a chip, the battles behind it, and what a screen says about those
// without full results, nothing when there are none. ~ marks a mean with estimated battles in it.
const mcNum = m => (m.mc != null ? (m.est ? '~' : '') + int(m.mc) : dash);
const mcOver = m => `${plural(m.n, 'recorded battle')}${m.est ? `, ${int(m.est)} estimated` : ''}`;
const mcChip = m => inChip(m.mc, m.est, m.mc != null ? `Mean of ${mcOver(m)}` : '');
function mcSay(m) {
  if (m.mc == null) return '';
  const est = m.est ? `${m.est === m.n ? (m.n === 1 ? 'The battle' : `All ${int(m.n)} battles`) : `${int(m.est)} of the ${int(m.n)} battles`} in MC ${m.est === 1 ? 'has' : 'have'} no full results, because the player left early or an older Deck Log read ${m.est === 1 ? 'it' : 'them'}. ${m.est === 1 ? 'Its' : 'Their'} MC is estimated from damage, kills and time alive; ~ marks a mean with such battles in it.` : '';
  const out = !m.out ? '' : LIB.job ? `${plural(m.out, 'battle')} ${m.out === 1 ? 'is' : 'are'} still being worked out for MC.` : `${plural(m.out, 'battle')} ${m.out === 1 ? 'is' : 'are'} not in MC, because the server averages for the ship are missing.`;
  return [est, out].filter(Boolean).join(' ');
}

/* ---------- loading a player ---------- */
async function fetchPlayer(region, id) {
  const t0 = performance.now();
  const [info, stats, clan] = await Promise.all([
    wg('account/info', { account_id: id, fields: INFO_FIELDS }, region),
    wg('ships/stats', { account_id: id, extra: 'pvp_solo,pvp_div2,pvp_div3', fields: SHIP_FIELDS }, region),
    wg('clans/accountinfo', { account_id: id, extra: 'clan' }, region).catch(() => null),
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
      r: { all: rate(p), solo: rate(s.pvp_solo), div: rate(s.pvp_div2).map((v, i) => v + rate(s.pvp_div3)[i]) },
      x: [p.planes_killed || 0, p.max_damage_dealt || 0, p.max_frags_battle || 0, p.max_xp || 0, mb.hits || 0, mb.shots || 0, tp.hits || 0, tp.shots || 0],
    });
  }
  // Now and then Wargaming answers with no ships at all. Kept, that would be a player who has played nothing.
  if (pvp && pvp.battles > 0 && !ships.length) throw new AppError('NO_SHIPS');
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
    totals: core(pvp), records: rec, ships, days: [],          // the days come from keepHistory
    at: Date.now(), ms: Math.round(performance.now() - t0),
  };
}

// A player loads into its own tab and context (frPlayer, frame.js), which need not be the tab showing:
// a second player can be opened while the first is still loading, and each answer lands where it belongs.
// quiet refreshes a player that has a tab, without bringing that tab forward.
const DEMO_KEY = 'demo';                // the sample player's tab
// The sample player brings made-up ships and averages, so it and a real player are never open together.
async function demoEnd() {
  if (!state.demo) return;
  state.demo = false; state.expected = null;
  frClose(tabId('player', DEMO_KEY));
  await bootShips(state.region);
  await loadExpected();
}
// What a load needs to know about its context: is this still the newest load for it and its tab still open,
// and a redraw that happens only while its tab is the one showing.
const loadOf = c => { const seq = ++c.seq; return { live: () => seq === c.seq && frHas(c), draw: () => { if (frOn(c)) render(); } }; };
async function openPlayer(region, id, nick, quiet) {
  if (state.demo) await demoEnd();
  const c = frPlayer(`${region}:${id}`, nick, quiet);
  if (!c) return;                          // quiet, and this player has no tab to refresh
  const { live, draw } = loadOf(c), fresh = !c.player || c.player.pending;
  if (!c.player) c.player = { region, id, nick, pending: true };
  c.error = null; c.loading = true;
  if (!quiet || fresh) draw(); else if (frOn(c)) renderStatus();
  if (region !== state.region) { state.region = region; LS.set('region', region); await bootShips(region); if (!live()) return; }
  if (fresh) {
    c.sess = LS.get(`sess:${region}:${id}`, null);
    const cached = await DB.cached(`player:${region}:${id}`);
    if (!live()) return;
    if (cached) {
      c.player = cached; c.stale = true; c.snaps = await snapsKept(region, id);
      if (!live()) return;
      frName(c); draw();
    }
  }
  try {
    const needShips = !state.ships.size ? refreshShips(region).catch(() => null) : null;
    const [p] = await Promise.all([fetchPlayer(region, id).then(keepHistory), needShips]);
    if (!live()) return;
    c.player = p; c.stale = false; c.ms = p.ms;
    if (!p.hidden) drLearn(region, id, p.ships.map(s => ({ id: s.id, s: s.all, r: s.r.all })));
    DB.set(`player:${region}:${id}`, p);
    remember(p);
    await recordSnapshot(c, p);
    if (!live()) return;
    const unknown = p.ships.some(s => !state.ships.has(s.id));
    if ((unknown && Date.now() - state.shipsAt > HOUR) || Date.now() - state.shipsAt > 7 * DAY) refreshShips(region).then(() => { if (live()) draw(); }, () => {});
  } catch (e) {
    if (!live()) return;
    c.error = e;                           // a player that never loaded keeps its tab, with the reason and a way to try again
  }
  c.loading = false;
  frName(c); draw();
}
/* ---------- a player counted from their own replays: no Wargaming request ---------- */
// The same card as fetchPlayer builds, from the Random battles this player recorded and Deck Log has
// analysed. It needs no application ID. Battles with no analysed replay are missing from it.
const replayNames = () => {          // who recorded the analysed replays, most battles first
  const m = new Map();
  for (const r of RP.list) if (r.name) { const k = r.name.toLowerCase(), g = m.get(k) || { nick: r.name, n: 0 }; g.n++; m.set(k, g); }
  return [...m.values()].sort((a, b) => b.n - a.n);
};
const reopenPlayer = (p, quiet) => p.replay ? openReplayPlayer(p.nick, quiet) : openPlayer(p.region, p.id, p.nick, quiet);
// The card itself, as Home uses it too: null when none of this player's Random battles is analysed.
async function replayPlayer(region, nick) {
  await rpBoot();
  for (let i = 0; i < 3 && rpTrendsNeedWork(); i++) await rpTrendsPrepare();
  const got = replayBattles(nick);
  if (!got.recs.length) return null;
  const newest = got.recs.reduce((a, b) => (a.date > b.date ? a : b));
  return Object.assign(replayCard(got.recs), {
    region, id: 'rp:' + String(nick).toLowerCase(), nick: newest.name || nick, replay: true, clan: newest.clan ? { tag: newest.clan, name: newest.clan } : null,
    created: 0, hidden: false, days: [], left: { other: got.other, open: got.open }, at: Date.now(), ms: 0,
  });
}
async function openReplayPlayer(nick, quiet) {
  if (state.demo) await demoEnd();
  const region = state.region, id = 'rp:' + String(nick).toLowerCase();
  const c = frPlayer(id, nick, quiet);
  if (!c) return;
  const { live, draw } = loadOf(c), fresh = !c.player || c.player.pending;
  if (!c.player) c.player = { region, id, nick, replay: true, pending: true };
  c.error = null; c.loading = true;
  if (!quiet || fresh) draw(); else if (frOn(c)) renderStatus();
  try {
    if (fresh) { c.sess = LS.get(`sess:${region}:${id}`, null); c.snaps = await snapsKept(region, id); }
    const p = await replayPlayer(region, nick);
    if (!live()) return;
    if (!p) throw new AppError('NO_REPLAYS');
    c.player = p; c.stale = false; c.ms = null;
    remember(p);
    await recordSnapshot(c, p);
    if (!live()) return;
  } catch (e) {
    if (!live()) return;
    c.error = e;
  }
  c.loading = false;
  frName(c); draw();
}
function remember(p) {
  const list = LS.get('recent', []).filter(r => !(r.id === p.id && r.region === p.region));
  list.unshift(Object.assign({ region: p.region, id: p.id, nick: p.nick, tag: p.clan ? p.clan.tag : '' }, p.replay ? { replay: true } : null));
  LS.set('recent', list.slice(0, 8));
}
// A name typed in full: looked up before any tab opens, so a name nobody has leaves no tab behind.
// What happens meanwhile, and what went wrong, is said under the find box.
async function openByName(region, name) {
  const known = LS.get('recent', []).find(r => !r.replay && r.region === region && r.nick.toLowerCase() === name.toLowerCase());
  if (known) { findDone(); return openPlayer(region, known.id, known.nick); }
  findSay(`<i class="spin"></i>Looking for ${esc(name)} on ${REGIONS[region].label}`);
  try {
    const r = await wg('account/list', { search: name, type: 'exact' }, region);
    const hit = r.data && r.data[0];
    if (!hit) throw new AppError('NOT_FOUND');
    findDone();
    return openPlayer(region, hit.account_id, hit.nickname);
  } catch (e) { findSay(esc(explain(e))); }
}

/* ---------- daily history, kept on this device ---------- */
// Wargaming says nothing about past days, so each load is a reading of the player's totals, added to the history
// kept for them (addReading), and the player then carries the whole history. The first time, it starts from the
// snapshots kept for sessions. A history that cannot be read is said so (unread) and not written to.
async function keepHistory(p) {
  if (p.hidden) return p;
  const key = `hist:${p.region}:${p.id}`;
  let h, own;
  try { h = await DB.read(key); } catch (e) { p.unread = true; return p; }
  own = !!(h && h.own);
  if (!own && p.ships.length) {
    try {
      const snaps = await DB.read(`snaps:${p.region}:${p.id}`);
      if (snaps) h = historyFromSnaps(h, snaps, sub(p.totals, p.ships.reduce((t, s) => add(t, s.all), Z())));
      own = true;
    } catch (e) { /* the next load tries again */ }
  }
  h = addReading(h, { s: p.totals, at: p.at, last: p.last * 1000 });
  if (h.days.length) await DB.put(key, Object.assign({ own }, h));
  p.days = h.days; p.spans = h.spans;
  return p;
}

/* ---------- session tracking: local snapshots of per-ship totals ---------- */
// A card counted from replays counts battles with no result since SNAP_V 2, and how many were won, lost and
// have none since 3. Its older totals are dropped: set against them, every such battle would look as if it
// had just been played.
const SNAP_V = 3;
const snapsKept = async (region, id) => { const list = (await DB.cached(`snaps:${region}:${id}`)) || []; return String(id).startsWith('rp:') ? list.filter(s => s.v === SNAP_V) : snapsGrow(list); };
async function recordSnapshot(c, p) {
  if (p.hidden) { c.snaps = []; return; }
  const key = `snaps:${p.region}:${p.id}`;
  let list = await snapsKept(p.region, p.id);
  const tot = p.ships.reduce((t, s) => add(t, s.all), Z());
  const last = list[list.length - 1];
  if (!p.replay && !(tot[0] >= (last ? last.tot[0] : 1))) { c.snaps = list; return; }            // a broken or an older answer (snapsGrow)
  if (!last || last.tot[0] !== tot[0]) {
    const ships = {};
    for (const s of p.ships) ships[s.id] = s.all;
    list.push({ t: p.at, v: SNAP_V, tot, ships });
    if (list.length > 60) {         // keep the newest 40, then one a day
      const old = list.slice(0, -40), keep = [];
      let day = '';
      for (const s of old) { const d = new Date(s.t).toDateString(); if (d !== day || (c.sess && s.t === c.sess.t)) { keep.push(s); day = d; } }
      list = keep.slice(-80).concat(list.slice(-40));
    }
    await DB.set(key, list);
  }
  c.snaps = list;
}
// A session started by hand counts from the totals on screen at that moment.
function startSession(p) {
  const tot = p.ships.reduce((t, s) => add(t, s.all), Z());
  if (!(tot[0] > 0)) return;
  let last = state.snaps[state.snaps.length - 1];
  if (!last || last.tot[0] !== tot[0]) {
    const ships = {};
    for (const s of p.ships) ships[s.id] = s.all;
    last = { t: Date.now(), v: SNAP_V, tot, ships };
    state.snaps = state.snaps.concat(last);
    if (!state.demo) DB.set(`snaps:${p.region}:${p.id}`, state.snaps);
  }
  state.sess = { t: last.t, at: Date.now() }; state.baseT = null;
  if (!state.demo) LS.set(`sess:${p.region}:${p.id}`, state.sess);
}
function sessionBases(p) {       // earlier snapshots that differ from what is on screen
  const tot = p.ships.reduce((t, s) => t + s.all[0], 0);
  return state.snaps.filter(s => s.tot[0] < tot);
}

/* ---------- rendering ---------- */
const APP = $('#app');
let app = APP;                           // where the view showing is drawn: #app, or one side of side by side (split.js)
function modeShips(p) { return p.ships.filter(s => s[state.mode][0] > 0).map(s => ({ id: s.id, s: s[state.mode], r: s.r ? s.r[state.mode] : null, src: s })); }
const TYPE_ONE = { DD: 'Destroyer', CA: 'Cruiser', BB: 'Battleship', CV: 'Aircraft carrier', SS: 'Submarine' };
const tierName = k => k ? (k === 11 ? 'Superships' : 'Tier ' + ROMAN[k]) : 'Unlisted ships';
const shipLine = (i, no) => `<span class="shipline">${no === 'tier' ? '' : `<span class="tier">${ROMAN[i.t] || '?'}</span>`}${no === 'cls' ? '' : `<span class="cls">${i.y}</span>`}<span class="nm">${esc(i.n)}</span></span>`;      // no: 'tier' or 'cls' to leave one out
const lossWord = n => `${int(n)} loss${n === 1 ? '' : 'es'}`;
const wonSay = d => `${int(d.w)} won${d.open ? `, ${int(d.open)} with no result` : ''}`;                // d from derive: the real results, never the part of a win an open battle counts as

// The tab strip and status bar first (frame.js), then the tab showing, then the frame puts the panes'
// scroll back where this tab had them.
function render() { frDraw(); renderView(); frAfter(); }
function renderView() {
  if (spShow()) { $('#banner').innerHTML = ''; renderFoot(); spDraw(); return; }      // two players, or two views of a battle (split.js)
  spDone();
  frPane('fr-head', '');                             // only a battle's tab has the bar across its panes
  if (state.view === 'match') { $('#banner').innerHTML = ''; renderFoot(); mtDraw(); return; }     // the battle, both teams, the player picked (match.js)
  if (state.view === 'replays') {
    $('#banner').innerHTML = ''; renderFoot();
    RP.charts = {};
    if (rpHost()) { libDraw(); rpStatus(); return; }     // the Battles tab: its list, its views and the battle picked (library.js)
    const wait = RP.cur ? '' : frWaiting();          // a battle tab whose battle is still being read
    document.title = RP.cur ? `${RP.cur.raw.meta.mapName} replay - Deck Log` : `${wait} - Deck Log`;
    if (wait) { frPanes(); app.innerHTML = rpOpening(wait, tabFind(FR.strip, FR.strip.on).key); }
    else {                                           // its name and views across the tab, then the view in the panes (replays.js)
      const v = rpBattle();
      frPanes({ head: v.head, headLabel: 'Battle', left: v.left ? `<div class="bt-pane">${v.left}</div>` : '', leftLabel: v.leftLabel, fit: true });
      rpSide(v);
      app.innerHTML = v.main;
    }
    rpStatus();
    return;
  }
  renderBanner(); renderFoot();
  if (FR.strip.on === 'home') { hoDraw(); return; }  // the account at a glance, or the welcome (home.js)
  const p = state.player;
  document.title = p && p.nick && !p.pending ? `${p.nick} - Deck Log` : 'Deck Log';
  if (!p || p.pending) { frPanes(); app.innerHTML = plWaiting(p); return; }
  if (!p.hidden && recentMine(p).length) libBackfill();      // list entries of an older LIB_V are made again from their summaries
  // a player's tab: the rail on the left, the view picked in the middle and its inspector on the right
  frPane('fr-left', plRail(p), 'Player');
  $('.fr-page').classList.add('fit');
  renderTab();
}
// A player whose first load has not finished: loading, or not loaded with a way to try again.
const plWaiting = p => !p ? '' : `<div class="who"><div><h1>${esc(p.nick || 'Loading')}</h1><p class="who-meta">${state.loading ? `<span><i class="spin"></i>${p.replay ? 'Reading your replays' : 'Loading from Wargaming'}</span>` : `<span>Not loaded</span><span>${p.replay ? 'From your replays' : REGIONS[p.region].label + ' server'}</span>`}</p></div>
  ${state.loading ? '' : '<button class="btn" data-act="refresh">Try again</button>'}</div>`;
// The rail again, for a change in how far a load has got. It is written only when it differs.
function renderStatus() {
  const p = state.player;
  if (spShow()) spHeads();                           // side by side: each side's heading has it
  else if (state.view === 'stats' && p && !p.pending) frPane('fr-left', plRail(p), 'Player');
}
function renderBanner() {
  const el = $('#banner');
  let h = '';
  if (state.demo && state.player) h += `<div class="banner"><p><b>Sample data.</b> These numbers are made up so you can look around.</p><button class="btn" data-act="settings">Add your application ID</button></div>`;
  if (state.error) h += `<div class="banner err"><p>${esc(explain(state.error))}</p>${['NO_APP_ID', 'INVALID_APPLICATION_ID', 'INVALID_IP_ADDRESS', 'APPLICATION_IS_BLOCKED'].includes(state.error.code) ? '<button class="btn" data-act="settings">Open Settings</button>' : ''}</div>`;
  el.innerHTML = h;
}
/* ----- the rail: who the player is, the grouping, the three ratings, the career figures, the views ----- */
const RATE_TITLE = {
  PR: 'Personal Rating',
  DR: 'Deck Rating: the player’s own performance first, win rate under a tenth of it',
  MC: 'Match Contribution: the mean over the Random battles this player recorded; ~ when some are estimated',
};
function plMeta(p) {
  const bits = [];
  if (state.loading) bits.push(`<span><i class="spin"></i>${p.replay ? 'Reading your replays' : state.stale ? 'Showing saved stats, refreshing' : 'Refreshing'}</span>`);
  else bits.push(`<span>Updated ${ago(p.at / 1000)}</span>`);
  if (p.last) bits.push(`<span>Last battle ${ago(p.last)}</span>`);
  bits.push(p.replay ? '<span>From your replays</span>' : `<span>${REGIONS[p.region].label} server</span>`);
  return bits.join('');
}
// One rating: its number and band, where it sits on the band scale, and a line under it. est: estimated battles are in it.
function rlRate(v, unit, sub, est) {
  if (v == null) return `<div class="rl-rate none"><div class="rl-top"><b class="rl-v">${dash}</b><span class="rl-u" title="${esc(RATE_TITLE[unit])}">${unit}</span></div><p class="rl-sub">${sub}</p></div>`;
  const i = bandOf(Math.max(0, v)), b = PR_BANDS[i];
  return `<div class="rl-rate"><div class="rl-top"><b class="rl-v">${est ? '~' : ''}${int(v)}</b><span class="rl-u" title="${esc(RATE_TITLE[unit])}">${unit}</span><span class="rl-band">${b.name}</span></div>
    <div class="rl-sc" role="img" aria-label="${esc(RATE_TITLE[unit].split(':')[0])} ${int(v)}, ${b.name}">${PR_BANDS.map((x, j) => `<i${j === i ? ' class="on"' : ''} style="--c:${x.c}"></i>`).join('')}<s style="left:${bandPos(v).toFixed(1)}%"></s></div>
    <p class="rl-sub">${sub}</p></div>`;
}
function plRail(p) {
  const who = `<div class="rl-who"><h1>${p.clan ? `<span class="tag" title="${esc(p.clan.name)}">[${esc(p.clan.tag)}]</span>` : ''}${esc(p.nick)}</h1><p class="rl-meta" id="status">${plMeta(p)}</p>`;
  const refresh = state.demo ? '' : '<button class="btn" data-act="refresh">Refresh</button>';
  if (p.hidden) return `<div class="rl">${who}</div><div class="rl-ctl">${refresh}</div></div>`;
  const F = plFigures(p), d = F.d;
  return `<div class="rl">${who}
    <p class="rl-line">${d.b ? `${plural(d.b, 'battle')} · ${pct(d.wr, 2)} won · ${int(d.dmg)} damage · ${dec(d.fr)} kills` : 'No Random battles on record'}</p></div>
    <div class="rl-ctl"><div class="seg" role="group" aria-label="Random battles, grouping">${Object.entries(MODES).map(([k, v]) => `<button data-act="mode" data-v="${k}" aria-pressed="${state.mode === k}">${v}</button>`).join('')}</div>${refresh}</div>
    <div class="rl-rates">${F.rates}</div>
    <dl class="rl-stats">${F.stats}</dl>
    <nav class="rl-nav" aria-label="Views">${F.nav}</nav>
    ${state.demo ? '' : '<button class="btn rl-two" type="button" data-act="fr-two" title="Side by side  Ctrl \\"><span class="fr-two" aria-hidden="true"><i></i><i></i></span>Compare with a player</button>'}</div>`;
}
// What the rail shows of a player, and the heading of a side of side by side (split.js): the three ratings,
// the career figures and the views, for the grouping picked.
function plFigures(p) {
  const items = modeShips(p), d = derive(items.reduce((t, it) => add(t, it.s), Z()));
  const pr = prOf(items), dr = drFrom(state.expected, state.extra, items), recorded = recentMine(p).length, mc = mcMean(mcBattles(p), state.mode);
  const none = state.expected ? 'Needs a battle in a ship with known server averages' : 'Waiting for the server averages from WoWS Numbers';
  const next = pr != null ? PR_BANDS[bandOf(pr) + 1] : null;
  const rates = rlRate(pr, 'PR', pr == null ? none : next ? `${int(Math.ceil(next.min - pr))} to ${next.name.toLowerCase()}` : 'The top band')
    + rlRate(dr ? dr.total : null, 'DR', dr ? dr.parts.map(x => `${esc(x.label)} ${int(x.pts)}`).join(' · ') : none)
    + rlRate(mc.mc, 'MC', mc.mc != null ? `Mean of ${mcOver(mc)}` : !recorded ? 'Counted from this player’s own replays'
      : mc.n === 0 && state.mode !== 'all' ? `No ${MODES[state.mode].toLowerCase()} battle among the replays has one` : 'None of the replays has one yet', mc.est);
  const st = (label, v, band) => `<div><dt>${label}</dt><dd>${v}${band ? `<i class="dot" style="--c:${band.c}" title="${band.name}"></i>` : ''}</dd></div>`;
  const S = sessionNow(p), sd = S && S.tot[0] ? derive(S.tot) : null;
  const count = { ships: int(items.length), session: sd ? `${int(sd.w)}${dash}${int(sd.l)}` : '' };
  return { d,
    rates,
    stats: `${st('Battles', int(d.b || 0))}${st('Win rate', d.b ? pct(d.wr, 2) : dash, d.b ? PR_BANDS[wrBand(d.wr)] : null)}${st('Avg damage', d.b ? int(d.dmg) : dash)}${st('Avg kills', d.b ? dec(d.fr) : dash)}${st('Kills per death', d.b && d.kd != null ? dec(d.kd) : dash)}${st('Survived', d.b ? pct(d.sv) : dash)}`,
    nav: Object.entries(TABS).map(([k, v]) => `<button data-act="tab" data-v="${k}"${state.tab === k ? ' aria-current="page"' : ''}>${v}${count[k] ? `<span class="n">${count[k]}</span>` : ''}</button>`).join('') };
}

/* ----- the view in the middle and its inspector ----- */
function renderTab() {
  const p = state.player;
  if (state.view !== 'stats' || !p || p.pending) return;
  if (p.hidden) app.innerHTML = `<div class="empty"><h2>Stats are hidden</h2><p>${esc(p.nick)} has set their profile to private, so Wargaming does not share their battle stats.</p></div>`;
  else if (state.tab === 'ships') { app.innerHTML = shipsShell(); renderShipRows(); return; }      // the rows draw the inspector
  else app.innerHTML = state.tab === 'recent' ? recentView(p) : state.tab === 'session' ? sessionView(p) : overviewView(p);
  plSideDraw();
}
// The inspector shows what is picked in the view: a ship, a class or tier, a day. Each view picks its
// first row until another is picked, and ✕ closes the inspector until a row is picked again.
const PL = { side: '' };        // what the inspector last showed, so another pick starts it at the top
function plSideDraw() {
  if (spShow()) { spPickDraw(); return; }            // side by side has no inspector: the bar under both sides shows the pick
  const p = state.player, open = state.view === 'stats' && p && !p.pending && !p.hidden && !state.shut[state.tab];
  const s = open ? (state.tab === 'ships' ? shipSide(p) : state.tab === 'recent' ? daySide(p) : state.tab === 'session' ? sessSide(p) : ovSide(p)) : null;
  const key = s ? `${state.ctx.id} ${state.tab} ${s.key}` : '';
  if (s && key !== PL.side) $('#fr-side').scrollTop = 0;
  PL.side = key;
  frPane('fr-side', s ? s.html : '', s ? s.label : '');
}
// A pick changes only the marks in the view, not the view itself, so the focus and scroll stay put.
function plMark(act, v) {
  app.querySelectorAll(`[data-act="${act}"]`).forEach(el => el.setAttribute(el.tagName === 'TR' ? 'aria-current' : 'aria-pressed', String(el.dataset.v === v)));
}
const sdHead = (title, sub, extra, x = 'sd-x') => `<div class="sd-head"><div class="sd-title"><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div>${extra || ''}<button class="sd-x" data-act="${x}" aria-label="Close the inspector" title="Close">✕</button></div>`;
const sdSec = (title, body) => body ? `<section class="sd-sec"><h3>${title}</h3>${body}</section>` : '';
const sdKv = rows => { rows = rows.filter(Boolean); return rows.length ? `<dl class="sd-kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''; };
const sdChip = (label, v, chip) => { const b = v != null ? PR_BANDS[bandOf(Math.max(0, v))] : null; return `<div class="sd-chip"><span class="sd-lbl">${label}</span>${(chip || prChip)(v)}${b ? `<small>${b.name}</small>` : ''}</div>`; };
const mcSide = m => sdChip('MC', m.mc, () => mcChip(m));
const sdActs = list => { list = list.filter(Boolean); return list.length ? `<div class="sd-acts">${list.join('')}</div>` : ''; };
const sdBars = rows => { const max = Math.max(1, ...rows.map(r => r[1])); return `<div class="sd-bars">${rows.map(([l, n, t]) => `<div title="${esc(t || '')}"><span>${l}</span><i><b style="width:${(n / max * 100).toFixed(1)}%"></b></i><em>${int(n)}</em></div>`).join('')}</div>`; };
// a figure against the server's average for it, with a bar that puts the average always at the same place
function sdVs(label, mine, avg, fmt, diff) {
  const bar = vsBar(mine, avg);
  if (!bar) return '';
  return `<div class="sd-vs"><div class="sd-vs-top"><span>${label}</span><b>${fmt(mine)}</b><span class="chg ${mine >= avg ? 'up' : 'down'}">${diff}</span></div>
    <div class="sd-vs-bar" title="Server average ${fmt(avg)}"><b style="width:${bar.mine.toFixed(1)}%"></b><s style="left:${bar.avg}%"></s></div></div>`;
}
const signed = (v, fmt) => (v >= 0 ? '+' : '−') + fmt(Math.abs(v));
// The difference from the battles before, under the figure: with an arrow when it is larger than chance explains (periodChanges).
const CH = { wr: v => dec(v, 1) + ' pts', sv: v => dec(v, 1) + ' pts', dmg: int, xp: int, fr: v => dec(v) };
const WAS = { wr: pct, sv: pct, dmg: int, xp: int, fr: v => dec(v) };
const chgMark = (c, k, before) => !c ? '' : `<small class="chg${c.dir ? c.dir > 0 ? ' up' : ' down' : ''}" title="${WAS[k](c.was)} ${before || 'before this period'}${c.usual != null ? ` (${WAS[k](c.usual)} usual in these ships)` : ''}. ${c.dir ? 'The difference is larger than chance explains' : c.blind ? 'Too few days of play to tell the difference from chance' : c.mixed ? 'The difference can be which ships were played' : 'The difference can be chance'}.">${c.dir ? c.dir > 0 ? '▲ ' : '▼ ' : ''}${c.diff >= 0 ? '+' : '−'}${CH[k](Math.abs(c.diff))}</small>`;
const thSort = (k, l, cls) => `<th${cls ? ` class="${cls}"` : ''}><button data-act="sort" data-v="${k}">${l}</button></th>`;

/* ----- overview: the battles by ship class and by tier ----- */
function ovGroups(p) {
  const items = modeShips(p), total = items.reduce((t, it) => t + it.s[0], 0);
  const by = keyFn => { const m = new Map(); for (const it of items) { const k = keyFn(shipInfo(it.id)); if (!m.has(k)) m.set(k, { s: Z(), items: [] }); const g = m.get(k); add(g.s, it.s); g.items.push(it); } return m; };
  const types = by(i => i.y), tiers = by(i => i.t);
  const typeRows = TYPE_ORDER.concat('?').filter(k => types.has(k)).map(k => Object.assign({ key: 't:' + k, label: TYPE_NAMES[k] || 'Unlisted ships' }, types.get(k)));
  const tierRows = [...tiers.keys()].sort((a, b) => b - a).map(k => Object.assign({ key: 'r:' + k, label: tierName(k) }, tiers.get(k)));
  const all = typeRows.concat(tierRows);
  return { total, typeRows, tierRows, pick: all.find(g => g.key === state.ovPick) || all[0] || null };
}
function ovTable(title, sub, groups, O, B) {
  const max = Math.max(1, ...groups.map(g => g.s[0]));
  const rows = groups.map(g => {
    const d = derive(g.s);
    return `<tr class="row" data-act="ov-pick" data-v="${g.key}" tabindex="0" aria-current="${g === O.pick}"><td>${g.label}</td>
      <td class="pl-sh"><span class="pl-share"><i style="width:${(d.b / max * 100).toFixed(1)}%"></i></span>${pct(d.b / O.total * 100)}</td>
      <td>${int(d.b)}</td><td>${wrCell(d.wr)}</td><td>${int(d.dmg)}</td><td class="nw">${dec(d.fr)}</td><td class="wd">${pct(d.sv)}</td><td>${prChip(prOf(g.items))}</td><td>${prChip(drOf(g.items))}</td>${B.length ? `<td>${mcChip(mcOf(B, g.items))}</td>` : ''}</tr>`;
  }).join('');
  return `<section class="pl-sec"><h2>${title}</h2>${sub ? `<p class="pl-sub">${sub}</p>` : ''}
    <table class="pl-t"><thead><tr><th>${title === 'By tier' ? 'Tier' : 'Class'}</th><th class="pl-sh">Share of battles</th><th>Battles</th><th>Win rate</th><th>Damage</th><th class="nw">Kills</th><th class="wd">Survived</th><th title="${esc(RATE_TITLE.PR)}">PR</th><th title="${esc(RATE_TITLE.DR)}">DR</th>${B.length ? `<th title="${esc(RATE_TITLE.MC)}">MC</th>` : ''}</tr></thead><tbody>${rows}</tbody></table></section>`;
}
// The last seven days against every battle before them, from the daily totals kept.
function weekBlock(p) {
  if (p.replay || !p.days || !p.days.length) return '';
  const m = recentModel(p), w = m.periods.find(x => x.days === 7);
  if (!w) return '';
  const d = derive(w.s), c = periodChanges(m)[m.periods.indexOf(w)];
  const body = d.b ? sdKv([['Battles', int(d.b)], ['Win rate', pct(d.wr) + chgMark(c.wr, 'wr')], ['Avg damage', int(d.dmg) + chgMark(c.dmg, 'dmg')], ['Avg kills', dec(d.fr) + chgMark(c.fr, 'fr')]])
    : '<p class="pl-note">No Random battles in the last seven days.</p>';
  return `<section class="pl-box"><h3>Last seven days against all battles before</h3>${body}<p class="pl-note">All groupings, from 10 battles in the week. ▲ and ▼ mark a difference larger than chance explains; a mark does not say why, as other ships count too.</p><button class="btn" data-act="tab" data-v="recent">Open Trends</button></section>`;
}
function aboutRatings(p, items) {
  const pr = prOf(items), d = drFrom(state.expected, state.extra, items), recorded = recentMine(p).length, B = mcBattles(p), mc = mcMean(B, state.mode);
  const prText = pr != null ? `Personal Rating sets damage, kills and wins in each ship against the server’s averages for that ship, from WoWS Numbers${expectedStamp()}, and adds the ships up by battles played.`
    : state.expected ? 'Personal Rating needs at least one battle in a ship with known server averages.' : 'Personal Rating is waiting for its server averages from WoWS Numbers. They download when Deck Log starts; check the connection and reopen it.';
  const drText = !d ? '' : 'Deck Rating puts the player’s own play first: win rate is under a tenth of it. ' + (d.parts.length > 3
    ? `Spotting, potential damage and objectives are set against averages from the ${plural(state.seen.size, 'account')} Deck Log has looked up; they are known for ${pct(d.cover * 100, 0)} of these battles and weigh in by that share.`
    : `Damage, kills and win rate only so far. Spotting, potential damage and objectives join in once Deck Log has seen a ship on five accounts; it has looked up ${plural(state.seen.size, 'account')}. Each Match line-up adds up to 24.`);
  const same = p.replay ? null : battleSum(B.filter(b => state.mode === 'all' || (state.mode === 'div') === b.div), state.expected).pr;      // PR covers the career, MC only these
  const mcText = mc.mc != null ? `Match Contribution is the mean of ${plural(mc.n, 'recorded Random battle')}, with no win or loss in it.${same ? ` PR over the same battles is ${int(same.pr)}.` : ''} ${mcSay(mc)}`
    : recorded ? 'Match Contribution needs a recorded Random battle in a ship with known server averages. None of this player’s analysed replays has one yet.'
    : 'Match Contribution is worked out from replays, which Wargaming does not share: it appears for a player whose own replays Deck Log has analysed.';
  return `<section class="pl-sec pl-about"><h2>About the ratings</h2><p><b>PR</b> ${prText}</p>${drText ? `<p><b>DR</b> ${drText}</p>` : ''}<p><b>MC</b> ${mcText}</p></section>`;
}
function overviewView(p) {
  const items = modeShips(p), note = p.replay ? replayNote(p) : '';
  if (!items.length) return note + `<div class="empty"><p>No ${state.mode === 'all' ? '' : MODES[state.mode].toLowerCase() + ' '}Random battles on record.</p></div>`;
  const O = ovGroups(p), B = mcBattles(p);
  let h = note + `<div class="wd-pair">${ovTable('By ship class', `Random battles, ${int(O.total)} in all · ↑ ↓ to move`, O.typeRows, O, B) + ovTable('By tier', '', O.tierRows, O, B)}</div>`;
  const records = p.records.length || p.created ? `<section class="pl-box"><h3>Records</h3><dl class="records">${p.records.map(r => `<div><dt>${r[0]}</dt><dd>${int(r[1])}${r[2] ? ` <small>in ${esc(shipInfo(r[2]).n)}</small>` : ''}</dd></div>`).join('')}
      ${p.created ? `<div><dt>Account created</dt><dd>${new Date(p.created * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}</dd></div>` : ''}</dl></section>` : '';
  const week = weekBlock(p);
  if (records || week) h += `<div class="pl-two">${records}${week}</div>`;
  return h + aboutRatings(p, items);
}
function replayNote(p) {
  return `<p class="pl-note pl-top">Counted from the ${plural(p.totals[0], 'Random battle')} among the replays ${esc(p.nick)} recorded and Deck Log has analysed, without asking Wargaming. Battles with no replay here are missing, and XP is left out.${p.left.other ? ` Not counted: ${plural(p.left.other, 'battle')} of other kinds.` : ''}${p.left.open ? ' ' + openSay(p.left.open) : ''}${state.ships.size ? '' : ' Ship names are the game’s own until an application ID is added in Settings.'}</p>`;
}
function ovSide(p) {
  const O = ovGroups(p), g = O.pick;
  if (!g) return null;
  const d = derive(g.s), isType = g.key[0] === 't', B = mcBattles(p);
  const ships = g.items.map(it => ({ it, d: derive(it.s) })).sort((a, b) => b.d.b - a.d.b);
  const split = new Map();
  for (const it of g.items) { const i = shipInfo(it.id), k = isType ? i.t : i.y; split.set(k, (split.get(k) || 0) + it.s[0]); }
  const parts = isType ? [...split.keys()].sort((a, b) => b - a).map(k => [k === 11 ? '★' : k ? ROMAN[k] : '?', split.get(k), tierName(k)])
    : TYPE_ORDER.concat('?').filter(k => split.has(k)).map(k => [k === '?' ? '?' : k, split.get(k), TYPE_NAMES[k] || 'Unlisted ships']);
  const SHOW = 12;
  const html = sdHead(esc(g.label), `${plural(d.b, 'battle')} · ${pct(d.b / O.total * 100)} of all · ${plural(ships.length, 'ship')}`)
    + `<div class="sd-chips">${sdChip('PR', prOf(g.items))}${sdChip('DR', drOf(g.items))}${B.length ? mcSide(mcOf(B, g.items)) : ''}</div>`
    + sdKv([['Win rate', wrCell(d.wr)], ['Avg damage', int(d.dmg)], ['Avg kills', dec(d.fr)], ['Survived', pct(d.sv)], ['Kills per death', d.kd != null ? dec(d.kd) : dash], !p.replay && ['Avg base XP', int(d.xp)]])
    + (parts.length > 1 ? sdSec(isType ? 'Battles by tier' : 'Battles by class', sdBars(parts)) : '')
    + sdSec(isType ? 'Ships in this class' : 'Ships at this tier', `<table class="sd-t"><thead><tr><th>Ship</th><th>Battles</th><th>Win rate</th><th>PR</th></tr></thead><tbody>${ships.slice(0, SHOW).map(x => `<tr class="row" data-act="pl-ship" data-v="${x.it.id}" tabindex="0" title="Open in Ships"><td class="ship">${shipLine(shipInfo(x.it.id), isType ? 'cls' : 'tier')}</td><td>${int(x.d.b)}</td><td>${wrCell(x.d.wr)}</td><td>${prChip(prOf([x.it]))}</td></tr>`).join('')}</tbody></table>${ships.length > SHOW ? `<p class="sd-note">And ${plural(ships.length - SHOW, 'more ship')}.</p>` : ''}`)
    + sdActs([`<button class="btn" data-act="ov-ships" data-v="${g.key}">Show these in Ships</button>`]);
  return { key: g.key, html, label: `${g.label}: inspector` };
}

/* ----- ships ----- */
const SORTS = {
  name: it => shipInfo(it.id).n.toLowerCase(), tier: it => shipInfo(it.id).t, b: it => it.d.b, wr: it => it.d.wr,
  dmg: it => it.d.dmg, fr: it => it.d.fr, sv: it => it.d.sv, xp: it => it.d.xp, pr: it => it.pr == null ? -1 : it.pr, dr: it => it.dr == null ? -1 : it.dr, mc: it => it.mc.mc == null ? -1 : it.mc.mc, last: it => it.src.last,
};
// The ships the filters let through, in the order picked, and the one the inspector shows.
function shipsList(p) {
  const f = state.filter, q = f.q.trim().toLowerCase(), B = mcBattles(p);
  const rows = modeShips(p).map(it => Object.assign(it, { d: derive(it.s), pr: prOf([it]), dr: drOf([it]), mc: mcOf(B, [it]) })).filter(it => {
    const i = shipInfo(it.id);
    return it.d.b >= f.min && (!f.type || i.y === f.type) && (!f.tier || i.t === +f.tier) && (!q || i.n.toLowerCase().includes(q));
  });
  const get = SORTS[state.sort.k] || SORTS.b, dir = state.sort.d;
  rows.sort((a, b) => { const x = get(a), y = get(b); return x < y ? -dir : x > y ? dir : b.d.b - a.d.b; });
  return { rows, B, pick: rows.find(it => it.id === state.open) || (spShow() && state.open != null ? null : rows[0]) || null };      // side by side: a ship the other player picked is not marked here when this one has none
}
function shipsShell() {
  const f = state.filter, p = state.player;
  const opt = (v, l, cur) => `<option value="${v}"${String(cur) === String(v) ? ' selected' : ''}>${l}</option>`;
  return `<div class="pl-bar">
    <input class="ctl" id="f-q" type="search" placeholder="Filter by ship name" value="${esc(f.q)}" aria-label="Filter by ship name" autocomplete="off">
    <div class="seg" role="group" aria-label="Ship class"><button data-act="f-type" data-v="" aria-pressed="${!f.type}">All</button>${TYPE_ORDER.map(t => `<button data-act="f-type" data-v="${t}" aria-pressed="${f.type === t}" title="${TYPE_NAMES[t]}">${t}</button>`).join('')}</div>
    <select class="ctl" id="f-tier" aria-label="Tier">${opt('', 'All tiers', f.tier)}${[11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(t => opt(t, tierName(t), f.tier)).join('')}</select>
    <select class="ctl" id="f-min" aria-label="Minimum battles">${[[1, 'Any battles'], [10, '10+ battles'], [50, '50+ battles'], [100, '100+ battles']].map(o => opt(o[0], o[1], f.min)).join('')}</select>
    <span class="pl-count" id="count"></span>
  </div>
  <table id="ships" class="pl-t"><thead><tr>${thSort('name', 'Ship')}${thSort('b', 'Battles')}${thSort('wr', 'Win rate')}${thSort('dmg', 'Damage')}${thSort('fr', 'Kills', 'nw')}${thSort('sv', 'Survived', 'wd')}${p.replay ? '' : thSort('xp', 'XP', 'wd')}${thSort('last', 'Last battle', 'wd')}${thSort('pr', 'PR')}${thSort('dr', 'DR')}${mcBattles(p).length ? thSort('mc', 'MC') : ''}</tr></thead><tbody></tbody></table>`;
}
function renderShipRows() {
  const p = state.player, tb = $('#ships tbody');
  if (!tb) return;
  const { rows, B, pick } = shipsList(p), dir = state.sort.d;
  app.querySelectorAll('#ships th button').forEach(b => {
    if (b.dataset.v === state.sort.k) b.setAttribute('aria-sort', dir < 0 ? 'descending' : 'ascending'); else b.removeAttribute('aria-sort');
  });
  $('#count').textContent = rows.length ? `${plural(rows.length, 'ship')} · ↑ ↓ to move` : 'No ships match these filters.';
  tb.innerHTML = rows.map(it => {
    const d = it.d;
    return `<tr class="row" data-act="ship" data-v="${it.id}" tabindex="0" aria-current="${it === pick}">
      <td class="ship">${shipLine(shipInfo(it.id))}</td>
      <td>${int(d.b)}</td><td>${wrCell(d.wr)}</td><td>${int(d.dmg)}</td><td class="nw">${dec(d.fr)}</td><td class="wd">${pct(d.sv)}</td>${p.replay ? '' : `<td class="wd">${int(d.xp)}</td>`}<td class="wd">${ago(it.src.last)}</td><td>${prChip(it.pr)}</td><td>${prChip(it.dr)}</td>${B.length ? `<td>${mcChip(it.mc)}</td>` : ''}</tr>`;
  }).join('');
  plSideDraw();
}
const nation = c => esc(c.replace(/_/g, ' ').replace(/\b\w/g, x => x.toUpperCase()).replace(/^(Usa|Uk|Ussr)$/, m => m.toUpperCase()));
const recordedIn = (p, id) => recentMine(p).some(r => r.ship === id);
function shipSide(p) {
  const it = shipsList(p).pick;
  if (!it) return null;
  const d = it.d, s = it.src, x = s.x, e = state.expected && state.expected.get(it.id), i = shipInfo(it.id), rp = !!p.replay;
  const dr = drFrom(state.expected, state.extra, [it]), B = mcBattles(p), mc = mcMean(B, state.mode, new Set([it.id]));
  const pctOff = (a, b) => signed(Math.round((a / b - 1) * 100), v => v + '%');
  const vs = e ? sdVs('Win rate', d.wr, e[2] * 100, v => pct(v), signed(d.wr - e[2] * 100, v => dec(v, 1) + ' pts'))
    + sdVs('Avg damage', d.dmg, e[0], int, pctOff(d.dmg, e[0])) + sdVs('Avg kills', d.fr, e[1], v => dec(v), pctOff(d.fr, e[1])) : '';
  const sub2 = (label, st) => { const m = derive(st); return m.b ? [label, `${pct(m.wr)} <small>over ${int(m.b)}</small>`] : null; };
  const all = state.mode === 'all';
  const html = sdHead(shipLine(i), `${TYPE_ONE[i.y] || 'Ship'} · ${plural(d.b, 'battle')} · last played ${ago(s.last)}`)
    + `<div class="sd-chips">${sdChip('PR', it.pr)}${sdChip('DR', dr ? dr.total : null)}${B.length ? mcSide(mc) : ''}</div>`
    + sdSec('Against the server', vs ? vs + '<p class="sd-key"><s></s>Server average for this ship, from WoWS Numbers</p>' : '')
    + sdSec('Deck Rating parts', dr ? sdKv(dr.parts.map(q => [esc(q.label), `${int(q.pts)} <small>average ${int(q.avg)}</small>`])) : '')
    + sdSec('In this ship', sdKv([
      !e && ['Win rate', pct(d.wr, 2)], !e && ['Avg damage', int(d.dmg)], !e && ['Avg kills', dec(d.fr)],
      !rp && ['Avg base XP', int(d.xp)], ['Survived', pct(d.sv)], ['Kills per death', d.kd != null ? dec(d.kd) : dash],
      all && ['Most damage', int(x[1])], all && ['Most kills', int(x[2])], all && !rp && ['Most base XP', int(x[3])],
      all && x[5] && ['Main battery hits', pct(x[4] / x[5] * 100)], all && x[7] && ['Torpedo hits', pct(x[6] / x[7] * 100)],
      all && x[0] && ['Planes per battle', dec(x[0] / s.all[0])], all && sub2('Solo win rate', s.solo), all && sub2('Division win rate', s.div),
      B.length && ['Match Contribution', mc.n ? `${mcNum(mc)} <small>over ${mcOver(mc)}</small>` : '<small>no recorded battle in this ship</small>'],
      i.c && ['Nation', nation(i.c)],
    ]))
    + sdActs([recordedIn(p, it.id) && `<button class="btn" data-act="pl-battles" data-v="${it.id}">Battles in this ship</button>`]);
  return { key: it.id, html, label: `${i.n}: inspector` };
}

/* ----- trend plot: each day's own value, a line pooled over the days up to each day, and a reference line.
   Shared with the replay Trends view. ----- */
const TRENDS = {};                      // chart id -> what the readout needs while the pointer moves
const tickNum = v => Math.abs(v) >= 10000 ? +(v / 1000).toFixed(1) + 'K' : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
const plural = (n, w) => `${int(n)} ${w}${n === 1 ? '' : 's'}`;
// What a screen says about the battles with no result among those it adds up (battleSum, winShare); nothing for none.
const openSay = n => (n ? `${plural(n, 'battle')} ${n === 1 ? 'has' : 'have'} no result: the replay was written when its recorder left the battle, and the game had not added the result to it when Deck Log read it. ${n === 1 ? 'It' : 'Each'} counts as ${pct(OPEN_WIN.sunk * 100, 0)} of a win if the ship was sunk, which is how often a sunk player’s team wins, and as half a win if not.` : '');
const metricSpan = (m, ref) => typeof m.span === 'function' ? m.span(ref || 0) : m.span;
// o: pts (trendSeries), dom (trendDomain), label, fmt (value -> text), short (for the line's end, defaults to fmt),
//    unit (after axis numbers), signs ([above, below] zero, or none), span (days in the line), ref ({ v, name } or none),
//    when ((key, long) -> date text), today (today's key)
function trendChart(id, o) { return trendDraw(id + spTag(), o); }      // side by side: the right side's chart has ids of its own
function trendDraw(id, o) {
  const { pts, dom } = o, N = pts.length, H = 240, L = 52, R = 58, T = 12, B = 26;
  const W = Math.round(o.width || Math.max(480, Math.min(1300, app.clientWidth || 640)));      // a first guess at the width it shows at; trendFit draws it again at the real one
  const X = i => N > 1 ? L + i / (N - 1) * (W - L - R) : (L + W - R) / 2;
  const Y = v => T + (1 - (v - dom.lo) / (dom.hi - dom.lo)) * (H - T - B);
  const f1 = n => n.toFixed(1), short = o.short || o.fmt;
  let grid = '';
  for (let k = 0; dom.lo + k * dom.step <= dom.hi + dom.step / 1e6; k++) {
    const v = Math.round((dom.lo + k * dom.step) / dom.step) * dom.step + 0, y = f1(Y(v));
    grid += `<line class="gl${o.signs && v === 0 ? ' zero' : ''}" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text class="tick" x="${L - 6}" y="${f1(Y(v) + 4)}" text-anchor="end">${o.signs && v > 0 ? '+' : ''}${tickNum(v)}${o.unit}</text>`;
  }
  for (const i of new Set([0, 0.25, 0.5, 0.75, 1].map(q => Math.round(q * (N - 1))))) {
    grid += `<text class="tick" x="${f1(X(i))}" y="${H - 7}" text-anchor="${i === 0 ? 'start' : i === N - 1 ? 'end' : 'middle'}">${esc(pts[i].key === o.today ? 'Today' : o.when(pts[i].key))}</text>`;
  }
  const dots = pts.map((p, i) => {                 // a day off the scale is a small arrow at the edge; the readout has its value
    const v = p.day.v, x = f1(X(i));
    if (v == null) return '';
    if (v > dom.hi) return `<path class="tdot" d="M${x} ${T - 2}l-4.5 7h9z"/>`;
    if (v < dom.lo) return `<path class="tdot" d="M${x} ${H - B + 2}l-4.5 -7h9z"/>`;
    return `<circle class="tdot" cx="${x}" cy="${f1(Y(v))}" r="4"/>`;
  }).join('');
  const ys = pts.map(p => p.roll.v == null ? null : Y(p.roll.v));
  let line = '', ends = '';
  ys.forEach((y, i) => {
    if (y == null) return;
    const before = i > 0 && ys[i - 1] != null, after = i < N - 1 && ys[i + 1] != null;
    line += (before ? 'L' : 'M') + f1(X(i)) + ' ' + f1(y);
    if (!before && !after) ends += `<circle class="tend" cx="${f1(X(i))}" cy="${f1(y)}" r="4"/>`;     // a lone day would not show as a line
  });
  const first = ys.findIndex(y => y != null), last = ys.length - 1 - ys.slice().reverse().findIndex(y => y != null);
  if (first >= 0) {
    if (ys[last - 1] != null) ends += `<circle class="tend" cx="${f1(X(last))}" cy="${f1(ys[last])}" r="4"/>`;
    ends += `<text class="tlab" x="${f1(X(last) + 8)}" y="${f1(ys[last] + 4)}">${esc(short(pts[last].roll.v))}</text>`;
  }
  const ref = o.ref && Number.isFinite(o.ref.v) ? o.ref : null;
  const day = k => k === o.today ? 'today' : 'on ' + o.when(k);
  const said = first >= 0 && last > first
    ? `Over ${o.span} days at a time, ${o.label.charAt(0).toLowerCase() + o.label.slice(1)} went from ${o.fmt(pts[first].roll.v)} ${day(pts[first].key)} to ${o.fmt(pts[last].roll.v)} ${day(pts[last].key)}${trendNote(pts, first, last, o.span, o)}.`
    : `Not enough battles yet to draw the ${o.span}-day line.`;
  const pick = first >= 0 ? last : Math.max(0, pts.map(p => p.day.v != null).lastIndexOf(true));
  TRENDS[id] = Object.assign({}, o, { xs: pts.map((p, i) => X(i)), ys, W, L, R, i: pick, ref });
  return `<p class="trend-said">${esc(said)}</p>
    <p class="legend"><span><i class="tk tk-roll"></i>${o.span} days up to each day</span><span><i class="tk tk-day"></i>Each day</span>${ref ? `<span><i class="tk tk-ref"></i>${esc(ref.name)}: ${esc(o.fmt(ref.v))}</span>` : ''}</p>
    <p class="readout" id="tr-${id}" aria-live="polite">${trendReadout(TRENDS[id], pick)}</p>
    <svg class="tc" data-trend="${id}" viewBox="0 0 ${W} ${H}" tabindex="0" role="img" aria-label="${esc(o.label + '. ' + said + ' Arrow keys move along the days.')}">${grid}
      ${ref ? `<line class="tref" x1="${L}" x2="${W - R}" y1="${f1(Y(ref.v))}" y2="${f1(Y(ref.v))}"/>` : ''}${dots}<path class="tline" d="${line}"/>${ends}
      <line class="cross" id="tx-${id}" x1="-10" x2="-10" y1="${T}" y2="${H - B}"/><circle class="tmark" id="tm-${id}" cx="-10" cy="-10" r="5"/>
      <rect class="hit" x="${L}" y="0" width="${W - L - R}" height="${H}"/></svg>`;
}
function trendReadout(c, i) {
  const p = c.pts[i], r = p.roll, d = p.day;
  const item = (cls, v, text) => `<span><i class="tk tk-${cls}"></i>${v != null ? `<b>${esc(c.fmt(v))}</b> ` : ''}${esc(text)}</span>`;
  return `<b>${esc(p.key === c.today ? 'Today' : c.when(p.key, true))}</b>`
    + item('roll', r.v, r.v != null ? `over ${c.span} days, ${plural(r.n, 'battle')}` : r.early ? `${c.span}-day line starts once there are ${c.span} days of history` : r.n ? `${c.span} days: too few to tell from ${plural(r.n, 'battle')}` : `no battles in ${c.span} days`)
    + item('day', d.v, d.v != null ? `that day, ${plural(d.n, 'battle')}` : d.n ? `that day: too few to tell from ${plural(d.n, 'battle')}` : 'no battles that day')
    + (c.ref ? item('ref', c.ref.v, c.ref.name.toLowerCase()) : '');
}
function trendPoint(svg, i) {
  const id = svg.dataset.trend, c = TRENDS[id], cross = $('#tx-' + id), mark = $('#tm-' + id), ro = $('#tr-' + id);
  if (!c || !cross || !mark || !ro) return;
  c.i = Math.max(0, Math.min(c.pts.length - 1, i));
  const x = c.xs[c.i].toFixed(1), y = c.ys[c.i];
  cross.setAttribute('x1', x); cross.setAttribute('x2', x);
  mark.setAttribute('cx', y == null ? -10 : x); mark.setAttribute('cy', y == null ? -10 : y.toFixed(1));
  ro.innerHTML = trendReadout(c, c.i);
}
function trendPointer(e) {
  const svg = e.target.closest && e.target.closest('svg.tc'), c = svg && TRENDS[svg.dataset.trend];
  if (!c) return;
  const box = svg.getBoundingClientRect(), x = (e.clientX - box.left) / box.width * c.W;
  trendPoint(svg, Math.round((x - c.L) / (c.W - c.L - c.R) * Math.max(1, c.pts.length - 1)));
}
document.addEventListener('pointermove', trendPointer);
document.addEventListener('pointerdown', trendPointer);
// A chart is drawn at the width it shows at, so its text keeps its size (svg.tc stops at 1300 px). The view
// is drawn before its inspector opens beside it, a split shares the page, and a window or a pane changes
// width, so each chart is watched and drawn again, from what TRENDS kept, once its width is not its own.
const trendSize = new ResizeObserver(es => requestAnimationFrame(() => es.forEach(e => trendFit(e.target))));
function trendFit(svg) {
  const id = svg.dataset.trend, c = TRENDS[id], w = Math.round(svg.getBoundingClientRect().width);
  if (!svg.isConnected) { trendSize.unobserve(svg); return; }
  if (!c || !w || Math.abs(Math.max(360, w) - c.W) <= 2) return;     // a chart narrower than 360 px is drawn at 360 and scaled, once
  const t = document.createElement('template'), had = document.activeElement === svg, i = c.i;
  const shown = svg.querySelector('.cross') && svg.querySelector('.cross').getAttribute('x1') !== '-10';
  t.innerHTML = trendDraw(id, Object.assign({}, c, { width: Math.max(360, w) }));   // svg.tc stops at 1300 px, so w does too
  const next = t.content.querySelector('svg.tc');
  trendSize.unobserve(svg);
  svg.replaceWith(next);                           // the readout and the legend stay; a mark showing goes back on the day picked
  if (shown) trendPoint(next, i); else TRENDS[id].i = i;
  if (had) next.focus({ preventScroll: true });
}
new MutationObserver(ms => {
  for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) (n.matches('svg.tc') ? [n] : n.querySelectorAll('svg.tc')).forEach(s => trendSize.observe(s));
}).observe(document.documentElement, { childList: true, subtree: true });

/* ----- recent days, from the daily totals kept (keepHistory) or from the player's replays ----- */
const PT_METRICS = {      // key in derive(): label, value text, line-end text, axis unit, smallest range shown, limits
  wr: { label: 'Win rate', fmt: v => pct(v), unit: '%', span: 8, floor: 0, ceil: 100 },
  dmg: { label: 'Avg damage', fmt: int, short: v => tickNum(Math.round(v)), unit: '', span: r => Math.max(2000, r * 0.12), floor: 0 },
  fr: { label: 'Avg kills', fmt: v => dec(v), unit: '', span: 0.3, floor: 0 },
  sv: { label: 'Survived', fmt: v => pct(v), unit: '%', span: 8, floor: 0, ceil: 100 },
  xp: { label: 'Avg base XP', fmt: int, unit: '', span: r => Math.max(100, r * 0.1), floor: 0 },
};
const PT_RANGES = { 27: '4 weeks', 90: '90 days', 180: '180 days', all: 'All saved' };
const ymdFull = s => ymdDate(s).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
// Days the trend plot and the day table cover: the chosen range, or back to the first saved day.
function recentDays(m) {
  if (!PT_RANGES[state.trendRange]) state.trendRange = '27';
  if (state.trendRange !== 'all') return +state.trendRange;
  return Math.max(27, Math.min(1500, Math.round((ymdDate(ymd(0)) - ymdDate(m.days[0].date)) / DAY)));
}
// The open player's Random battles among the analysed replays, for replayModel. Null while the
// replay records are still being read (the tab is drawn again when they are).
const recentMine = p => RP.list.filter(r => r.name && p.nick && r.name.toLowerCase() === p.nick.toLowerCase());
function recentReplays(p) {
  if (rpTrendsNeedWork()) { rpTrendsPrepare(); return null; }
  return replayBattles(p.nick);
}
function replayBattles(nick) {
  const out = { recs: [], other: 0, open: 0 };
  for (const r of recentMine({ nick })) {
    const t = RP.trends && RP.trends.get(r.id);
    if (!t || t.none) continue;
    if (t.mode !== 'pvp') { out.other++; continue; }
    if (!t.result) out.open++;                               // left before the end: it counts as winShare says
    out.recs.push({ date: r.date, name: r.name, ship: r.ship, clan: t.clan, div: t.div, result: t.result, damage: t.damage, kills: t.kills, survived: t.survived, shells: t.shells, hits: t.hits });
  }
  return out;
}
// The last four weeks from whichever knows more of their battles: the daily totals kept, which hold every battle
// but start the first time Deck Log loaded the player, or the player's own replays, which can reach back further.
// wait: the replay records are still being read (the view is drawn again when they are).
function fullerModel(p) {
  const m = recentModel(p), from = ymd(-26), n = x => [...x.acts].reduce((t, [d, s]) => t + (d >= from ? s[0] : 0), 0);
  if (!recentMine(p).length || (m.days.length && m.days[0].date < from && p.spans && p.spans.length === 1)) return { m };
  const got = recentReplays(p);
  if (!got) return { wait: true };
  const r = replayModel(got.recs);
  return n(r) > n(m) ? { m: r, got } : { m };
}
// Why no day can be shown, for a player loaded from Wargaming.
function noDays(p) {
  if (p.unread) return 'The daily totals kept for this player could not be read from this computer.';
  const first = p.days && p.days[0], gone = 'Wargaming no longer gives out a player’s past days';
  if (!first) return `No daily totals yet. ${gone}, so Deck Log notes the totals each time it loads the player.`;
  if (first.date < ymd(-26)) return 'No Random battles in the last four weeks.';
  return `No Random battles since ${ymdFull(first.date)}, the first day Deck Log has totals for. ${gone}, so the days before it are not known.`;
}
// What Trends counts: the daily totals kept, or the player's own replays. wait: as in fullerModel.
function trendModel(p) {
  const mine = recentMine(p).length;
  if (mine && !p.replay && !state.trendSrc) {          // not chosen: the fuller one
    const F = fullerModel(p);
    return { mine, fromReplays: !!F.got, got: F.got || null, wait: F.wait, m: F.m && F.m.days.length ? F.m : null };
  }
  const fromReplays = !!p.replay || (state.trendSrc === 'rp' && mine > 0);
  const got = fromReplays ? recentReplays(p) : null;
  if (fromReplays && !got) return { mine, fromReplays, wait: true };
  if (got && !got.recs.length) return { mine, fromReplays, got };
  const m = got ? replayModel(got.recs) : recentModel(p);
  return { mine, fromReplays, got, m: m.days.length ? m : null };
}
const trendKeys = m => Object.keys(PT_METRICS).filter(k => !(m.replay && k === 'xp'));
const PT_TITLE = { 27: 'four weeks', 90: '90 days', 180: '180 days', all: 'every saved day' };
// One figure over the days shown: each day's own value and the line pooled over span days.
function trendSet(p, m, N, key) {
  const M = PT_METRICS[key], span = trendSpan(N), keys = Array.from({ length: N + span - 1 }, (_, i) => ymd(i - (N + span - 2)));
  const pool = ks => { const s = Z(); for (const k of ks) { const x = m.acts.get(k); if (x) add(s, x); } return { n: s[0], v: s[0] ? derive(s)[key] : null }; };
  const pts = trendSeries(keys, span, pool, { known: keys.indexOf(m.days[0].date) + 1, min: 5 });        // the first saved day has totals but no battles of its own
  const career = derive(p.totals)[key], ref = Number.isFinite(career) ? career : null;
  return { M, pts, span, ref, dom: trendDomain(pts, ref, { minSpan: metricSpan(M, ref), floor: M.floor, ceil: M.ceil }) };
}
// The pooled line alone, small, for the cards under the chart.
function trendMini(S) {
  const { pts, dom } = S, W = 160, H = 40, N = pts.length;
  if (!dom) return `<svg class="pl-spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"></svg>`;
  const X = i => (N > 1 ? i / (N - 1) * W : W / 2).toFixed(1), Y = v => (3 + (1 - (Math.max(dom.lo, Math.min(dom.hi, v)) - dom.lo) / (dom.hi - dom.lo)) * (H - 6)).toFixed(1);
  let d = '', on = false;
  pts.forEach((x, i) => { const v = x.roll.v; if (v == null) { on = false; return; } d += (on ? 'L' : 'M') + X(i) + ' ' + Y(v); on = true; });
  const ref = S.ref != null ? `<line class="tref" vector-effect="non-scaling-stroke" x1="0" x2="${W}" y1="${Y(S.ref)}" y2="${Y(S.ref)}"/>` : '';
  return `<svg class="pl-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${ref}<path class="tline" vector-effect="non-scaling-stroke" d="${d}"/></svg>`;
}
function recentView(p) {
  const T = trendModel(p);
  const source = !T.mine || p.replay ? '' : `<div class="pl-bar"><label>Count battles from</label><div class="seg" role="group" aria-label="Where the battles come from">
      <button data-act="tsrc" data-v="wg" aria-pressed="${!T.fromReplays}">Saved daily totals</button><button data-act="tsrc" data-v="rp" aria-pressed="${T.fromReplays}">My replays</button></div></div>`;
  if (T.wait) return source + `<p class="pl-note pl-top"><i class="spin"></i>Reading the analysed replays</p>`;
  const got = T.got;
  const about = got && !p.replay ? `<p class="pl-note pl-top">Counted from the ${plural(got.recs.length, 'Random battle')} among the replays ${esc(p.nick)} recorded and Deck Log has analysed, without asking Wargaming. Battles with no replay here are missing, so these numbers match the Wargaming ones only when every battle was recorded and analysed. XP is left out: a replay has it only when you stayed for the results screen.${got.other ? ` Not counted: ${plural(got.other, 'battle')} of other kinds.` : ''}${got.open ? ' ' + openSay(got.open) : ''}</p>` : '';
  if (got && !got.recs.length) return source + about;
  const m = T.m;
  if (!m || (!m.replay && !m.acts.size)) return source + `<div class="empty"><p>${noDays(p)} The Session view counts the battles played from now on, ship by ship.</p></div>`;
  const N = recentDays(m), keys = trendKeys(m), key = keys.includes(state.trendMetric) ? state.trendMetric : 'wr', S = trendSet(p, m, N, key), refName = p.replay ? 'All replays' : 'Career';
  const chart = `<section class="pl-sec trend"><div class="pl-hrow"><h2>${S.M.label}, ${PT_TITLE[state.trendRange]}</h2>
      <div class="seg" role="group" aria-label="Stretch of days">${Object.entries(PT_RANGES).map(([k, x]) => `<button data-act="trange" data-v="${k}" aria-pressed="${k === state.trendRange}">${x}</button>`).join('')}</div></div>
    <p class="pl-sub">Random battles, all groupings, by calendar day (UTC). Each dot is one day; the line adds up the ${S.span} days up to each day, so one odd day moves it less. Days off the scale are arrows at the edge.${m.replay ? '' : ` Wargaming no longer gives out past days, so Deck Log works them out from the career totals it saves each time it loads this player; they start ${ymdFull(m.days[0].date)}. Battles it had not seen yet are all put on the day of the last one.`}</p>
    ${S.dom ? trendChart('pt', Object.assign({}, S.M, { pts: S.pts, dom: S.dom, span: S.span, ref: S.ref != null ? { v: S.ref, name: refName } : null, when: ymdLabel, today: ymd(0) })) : '<p class="pl-note">No battles in this stretch of days.</p>'}</section>`;
  // battles each day of the last four weeks: a day picked here is the one in the inspector
  const window_ = Array.from({ length: 27 }, (_, i) => ymd(i - 26)), max = Math.max(1, ...[...m.acts.values()].map(s => s[0])), pick = dayPicked(m);
  const bars = window_.map(date => {
    const s = m.acts.get(date);
    return s ? `<button class="day" data-act="day" data-v="${date}" aria-pressed="${date === pick}" aria-label="${ymdLabel(date, true)}, ${plural(s[0], 'battle')}"><i style="height:${Math.max(4, s[0] / max * 100).toFixed(1)}%"></i></button>`
      : `<button class="day" disabled aria-hidden="true" tabindex="-1"></button>`;
  }).join('');
  const perDay = `<section class="pl-sec"><h2 class="pl-h3">Battles per day</h2><p class="pl-sub">The last four weeks; the most in a day was ${int(max)}. Pick a day to set it beside the week and the ${refName.toLowerCase()} figures.</p>
      <div class="days">${bars}</div><div class="axis"><span>${ymdLabel(window_[0])}</span><span>${ymdLabel(window_[13])}</span><span>Today</span></div></section>`;
  const cards = keys.filter(k => k !== key).map(k => {
    const C = trendSet(p, m, N, k), last = C.pts.map(x => x.roll.v).filter(v => v != null).pop();
    return `<div class="pl-card"><div class="pl-card-top"><span>${C.M.label}</span><b>${last != null ? esc(C.M.fmt(last)) : dash}</b></div>${trendMini(C)}
      <p>${C.ref != null ? `${refName} ${esc(C.M.fmt(C.ref))}` : '&nbsp;'}</p><button class="btn" data-act="tmetric" data-v="${k}">Chart this</button></div>`;
  }).join('');
  const more = `<section class="pl-sec"><h2 class="pl-h3">Chart another figure</h2><p class="pl-sub">The ${S.span}-day line of each over the same days, ending at its latest value.</p><div class="pl-cards">${cards}</div></section>`;
  const prow = x => { const d = derive(x.s); return `<tr><td>${x.label}</td><td>${int(d.b || 0)}</td><td>${d.b ? wrCell(d.wr) : dash}</td><td>${d.b ? int(d.dmg) : dash}</td><td>${d.b ? dec(d.fr) : dash}</td><td class="wd">${d.b && !m.replay ? int(d.xp) : dash}</td><td>${d.b ? pct(d.sv) : dash}</td></tr>`; };
  const changes = periodChanges(m), perrow = (x, i) => {
    const d = derive(x.s), c = changes[i];
    if (!d.b) return prow(x);
    return `<tr><td>${x.label}</td><td>${int(d.b)}</td><td>${wrCell(d.wr)}${chgMark(c.wr, 'wr')}</td><td>${int(d.dmg)}${chgMark(c.dmg, 'dmg')}</td><td>${dec(d.fr)}${chgMark(c.fr, 'fr')}</td><td class="wd">${m.replay ? dash : int(d.xp) + chgMark(c.xp, 'xp')}</td><td>${pct(d.sv)}${chgMark(c.sv, 'sv')}</td></tr>`;
  };
  const longest = RECENT_PERIODS.filter(([n]) => !m.periods.some(x => x.days === n)).map(([, label]) => label.toLowerCase());
  const periods = `<section class="pl-sec"><h2 class="pl-h3">Periods</h2>
      <p class="pl-sub">Under each figure is its difference from all the ${m.replay ? 'replays' : 'battles'} before that period, from 10 battles on. <span class="chg up">▲</span> better and <span class="chg down">▼</span> worse mark a difference larger than chance explains, going by how much your days differ and by how many figures are compared here; one without a mark can be chance. A mark does not say why: other ships count too. Recent counts from the end of yesterday (UTC).</p>
      <table class="pl-t periods"><thead><tr><th>Period</th><th>Battles</th><th>Win rate</th><th>Damage</th><th>Kills</th><th class="wd">XP</th><th>Survived</th></tr></thead><tbody>${m.periods.map(perrow).join('')}</tbody></table>
      ${longest.length ? `<p class="pl-note">Not shown: ${longest.join(', ')}. A period shows ${m.replay ? 'once the replays reach back that far' : 'when Deck Log has the totals of the day it starts from'}.</p>` : ''}</section>`;
  return source + about + chart + perDay + more + periods;
}
// The day the inspector shows: the one picked, or the latest with battles.
const dayPicked = m => state.dayPick && m.acts.has(state.dayPick) ? state.dayPick : [...m.acts.keys()].sort().pop();
const ymdBack = (s, n) => new Date(ymdDate(s).getTime() - n * DAY).toISOString().slice(0, 10).replace(/-/g, '');
const dayName = s => s.slice(0, 4) === ymd(0).slice(0, 4) ? ymdLabel(s, true) : ymdFull(s);
function daySide(p) {
  const T = trendModel(p), m = T.m;
  if (!m) return null;
  const date = dayPicked(m);
  if (!date) return null;
  const dates = [...m.acts.keys()].sort(), at = dates.indexOf(date), s = m.acts.get(date), d = derive(s);
  const wk = Z(); for (let i = 0; i < 7; i++) { const x = m.acts.get(ymdBack(date, i)); if (x) add(wk, x); }
  const base = T.got ? [...m.acts.values()].reduce((t, x) => add(t, x), Z()) : p.totals, baseName = T.got ? 'All replays' : 'Career';
  const cols = [d, derive(wk), derive(base)];
  const row = (label, f) => `<tr><td>${label}</td>${cols.map(c => `<td>${c.b ? f(c) : dash}</td>`).join('')}</tr>`;
  const step = `<div class="sd-step"><button data-act="day-step" data-v="-1"${at > 0 ? '' : ' disabled'} aria-label="The day before with battles" title="Day before">‹</button><button data-act="day-step" data-v="1"${at < dates.length - 1 ? '' : ' disabled'} aria-label="The next day with battles" title="Next day">›</button></div>`;
  const since = ymd(-(recentDays(m) - 1)), days = dates.filter(x => x >= since).reverse();
  const html = sdHead(dayName(date), `${plural(d.b, 'battle')}, ${wonSay(d)}`, step)
    + `<table class="sd-t"><thead><tr><th></th><th>That day</th><th>7 days</th><th>${baseName}</th></tr></thead><tbody>
      ${row('Battles', c => int(c.b))}${row('Win rate', c => pct(c.wr))}${row('Avg damage', c => int(c.dmg))}${row('Avg kills', c => dec(c.fr))}${row('Survived', c => pct(c.sv))}${m.replay ? '' : row('Avg base XP', c => int(c.xp))}</tbody></table>
      <p class="sd-note">7 days: that day and the six before it.</p>`
    + sdSec('Day by day', `<table class="sd-t"><thead><tr><th>Day</th><th>Battles</th><th>Win rate</th><th>Damage</th><th>Kills</th></tr></thead><tbody>${days.map(x => { const e = derive(m.acts.get(x)); return `<tr class="row" data-act="day" data-v="${x}" tabindex="0" aria-current="${x === date}"><td>${x.slice(0, 4) === date.slice(0, 4) ? ymdLabel(x) : ymdFull(x)}</td><td>${int(e.b)}</td><td>${pct(e.wr)}</td><td>${int(e.dmg)}</td><td>${dec(e.fr)}</td></tr>`; }).join('')}</tbody></table>`);
  return { key: date, html, label: `${dayName(date)}: inspector` };
}
function plDayStep(n) {
  const p = state.player, T = p && trendModel(p);
  if (!T || !T.m) return;
  const dates = [...T.m.acts.keys()].sort(), to = dates[dates.indexOf(dayPicked(T.m)) + n];
  if (!to) return;
  state.dayPick = to; plMark('day', to); plSideDraw();
}

/* ----- session ----- */
// The session on screen: what it counts from and each ship's battles since. Null when there is nothing
// to count from yet; fresh when a session was started by hand and has no battles yet.
function sessionNow(p) {
  if (p.hidden) return null;
  const bases = sessionBases(p), manual = state.sess ? state.snaps.find(s => s.t === state.sess.t) : null;
  if (manual && !bases.includes(manual)) return { bases, manual, fresh: true, rows: [], tot: Z() };
  if (!bases.length) return null;
  const base = bases.find(b => b.t === state.baseT) || manual || defaultBase(bases, p.at), rows = [];
  for (const s of p.ships) {
    const d = sub(s.all, base.ships[s.id]);
    if (d[0] > 0) rows.push({ id: s.id, s: d, d: derive(d), src: s });
  }
  rows.sort((a, b) => b.d.b - a.d.b);
  return { bases, manual, base, rows, tot: rows.reduce((t, r) => add(t, r.s), Z()) };
}
// The session against everything before it, with the days known of this player to tell what can be chance,
// standardized against the player's own prior per-ship rates in the ships sailed during the session.
function sessionChange(p, base, tot, rows) {
  const got = p.replay ? recentReplays(p) : null, m = got ? replayModel(got.recs) : recentModel(p);
  const priorByShip = new Map();
  for (const s of p.ships || []) priorByShip.set(s.id, base && base.ships && base.ships[s.id] ? base.ships[s.id] : Z());
  const usual = shipUsual(rows, priorByShip);
  return periodChanges({ acts: m.acts, periods: [{ from: ymdBack(ymdAt(base.t), 1), s: tot, before: sub(p.totals, tot), usual }] }, 5)[0];
}
function sessionView(p) {
  const S = sessionNow(p);
  const auto = p.replay ? '' : `<label class="check"><input type="checkbox" id="auto"${state.auto ? ' checked' : ''}> Refresh every 2 minutes while Deck Log is open</label>`;
  if (S && S.fresh) {
    return `<div class="empty"><h2>New session</h2><p>Started ${clock(state.sess.at)}. No battles since then. ${p.replay ? 'They appear here as their replays are analysed.' : 'Play some, then press Refresh.'}</p>
      <div class="acts"><button class="btn" data-act="sess-auto">Go back to the earlier battles</button></div>${auto}</div>`;
  }
  if (!S) {
    return `<div class="empty"><h2>Tracking starts now</h2><p>Deck Log saved your totals on this device a moment ago. ${p.replay ? 'Play some battles: as each replay is analysed,' : 'Play some battles, then press Refresh:'} every ship you took out shows up here with its own win rate, damage and PR.</p>${auto}</div>`;
  }
  const { bases, manual, base, rows, tot } = S, d = derive(tot), pr = prOf(rows), pick = rows.find(r => r.id === state.sessPick) || rows[0];
  const c = sessionChange(p, base, tot, rows), nowB = p.ships.reduce((t, s) => t + s.all[0], 0);
  const opts = bases.slice().reverse().map(b => `<option value="${b.t}"${b.t === base.t ? ' selected' : ''}>${b === manual ? 'Session start, ' : ''}${clock(b.t)} (${plural(nowB - b.tot[0], 'battle')} ago)</option>`).join('');
  const cell = (label, v, extra) => `<div><dt>${label}</dt><dd>${v}${extra || ''}</dd></div>`;
  const band = pr != null ? PR_BANDS[bandOf(pr)] : null;
  const wk = !p.replay && p.days && p.days.length ? recentModel(p).periods.find(x => x.days === 7) : null;
  const cols = [['This session', tot], wk && ['Last seven days', wk.s], [p.replay ? 'All replays' : 'Career', p.totals]].filter(Boolean).map(([l, s]) => [l, derive(s)]);
  const brow = (label, f) => `<tr><td>${label}</td>${cols.map(([, x]) => `<td>${x.b ? f(x) : dash}</td>`).join('')}</tr>`;
  return `<div class="pl-bar"><label for="base">Count battles since</label><select class="ctl" id="base">${opts}</select>
      <button class="btn" data-act="sess-new">Start a new session</button>${manual ? '<button class="btn quiet" data-act="sess-auto">Automatic sessions</button>' : ''}</div>
    <section class="pl-sec"><h2>This session: ${plural(d.w, 'win')}, ${lossWord(d.l)}${d.open ? `, ${int(d.open)} with no result` : ''}</h2>
    <p class="pl-sub">${manual ? `You started this session ${clock(state.sess.at)}. It keeps counting until you start a new one.` : 'No session started by hand yet, so this one begins after your last break of four hours or more. Start a new session to count from zero.'}</p>
    <dl class="pl-stats">${cell('Battles', int(d.b))}${cell('Wins and losses', `${int(d.w)}${dash}${int(d.l)}`)}${cell('Win rate', pct(d.wr), chgMark(c.wr, 'wr', 'over the career'))}${cell('Avg damage', int(d.dmg), chgMark(c.dmg, 'dmg', 'over the career'))}${cell('Avg kills', dec(d.fr), chgMark(c.fr, 'fr', 'over the career'))}${cell('PR', pr != null ? int(pr) : dash, band ? `<i class="dot" style="--c:${band.c}" title="${band.name}"></i>` : '')}</dl>
    <p class="pl-note">Under a figure is its difference from the ${p.replay ? 'figures of all the replays' : 'career figures'} before this session, from five battles on. ▲ and ▼ mark one larger than chance explains; one without a mark can be chance. All Random battles, whatever the grouping picked.</p>${d.open ? `<p class="pl-note">${openSay(d.open)}</p>` : ''}</section>
    <section class="pl-sec"><h2 class="pl-h3">By ship</h2><p class="pl-sub">↑ ↓ to move</p><table class="pl-t"><thead><tr><th>Ship</th><th>Battles</th><th>Win rate</th><th>Damage</th><th>Kills</th>${p.replay ? '' : '<th class="wd">XP</th>'}<th>PR</th><th>DR</th></tr></thead><tbody>
    ${rows.map(r => `<tr class="row" data-act="sess-pick" data-v="${r.id}" tabindex="0" aria-current="${r === pick}"><td class="ship">${shipLine(shipInfo(r.id))}</td>
      <td>${int(r.d.b)}</td><td>${wrCell(r.d.wr)}</td><td>${int(r.d.dmg)}</td><td>${dec(r.d.fr)}</td>${p.replay ? '' : `<td class="wd">${int(r.d.xp)}</td>`}<td>${prChip(prOf([r]))}</td><td>${prChip(drOf([r]))}</td></tr>`).join('')}
    </tbody></table></section>
    <section class="pl-sec"><h2 class="pl-h3">Beside your usual</h2><table class="pl-t pl-beside"><thead><tr><th></th>${cols.map(([l]) => `<th>${l}</th>`).join('')}</tr></thead><tbody>
      ${brow('Battles', x => int(x.b))}${brow('Win rate', x => wrCell(x.wr))}${brow('Avg damage', x => int(x.dmg))}${brow('Avg kills', x => dec(x.fr))}</tbody></table></section>
    <div class="pl-bar">${auto}</div>
    <p class="pl-note">Sessions are counted on this device, from the totals saved each time you open or refresh this player.</p>`;
}
function sessSide(p) {
  const S = sessionNow(p);
  if (!S || !S.rows.length) return null;
  const at = Math.max(0, S.rows.findIndex(r => r.id === state.sessPick)), r = S.rows[at], i = shipInfo(r.id), d = r.d, all = S.tot[0], car = derive(r.src.all);
  const row = (label, f) => `<tr><td>${label}</td><td>${f(d)}</td><td>${car.b ? f(car) : dash}</td></tr>`;
  const html = sdHead(shipLine(i), `${TYPE_ONE[i.y] || 'Ship'} · ${int(d.b)} of the ${plural(all, 'battle')} · ${wonSay(d)}`)
    + `<div class="sd-chips">${sdChip('PR this session', prOf([r]))}${sdChip('DR this session', drOf([r]))}</div>`
    + sdSec('This session beside the ship’s career', `<table class="sd-t"><thead><tr><th></th><th>Session</th><th>Career</th></tr></thead><tbody>
      ${row('Win rate', x => pct(x.wr))}${row('Avg damage', x => int(x.dmg))}${row('Avg kills', x => dec(x.fr))}${row('Survived', x => pct(x.sv))}${p.replay ? '' : row('Avg base XP', x => int(x.xp))}</tbody></table>`)
    + sdSec('Share of the session', `<div class="sd-share"><i style="width:${(d.b / all * 100).toFixed(1)}%"></i></div><p class="sd-note">${esc(sessionShare(S.rows.map(x => ({ name: shipInfo(x.id).n, b: x.d.b })), at))}</p>`)
    + sdActs([`<button class="btn" data-act="pl-ship" data-v="${r.id}">Open in Ships</button>`, recordedIn(p, r.id) && `<button class="btn" data-act="pl-battles" data-v="${r.id}">Battles in this ship</button>`]);
  return { key: r.id, html, label: `${i.n}: inspector` };
}

/* ----- going from one view to another ----- */
// A ship from the Overview or Session inspector, picked in Ships; filters that would hide it are cleared.
function plShip(id) {
  const p = state.player, s = p && p.ships.find(x => x.id === id);
  if (!s) return;
  if (!(s[state.mode][0] > 0)) state.mode = 'all';
  const f = state.filter, i = shipInfo(id), q = f.q.trim().toLowerCase();
  if ((f.type && f.type !== i.y) || (f.tier && +f.tier !== i.t) || (q && !i.n.toLowerCase().includes(q)) || s[state.mode][0] < f.min) state.filter = { q: '', type: '', tier: '', min: 1 };
  state.open = id; state.shut.ships = false; state.tab = 'ships'; LS.set('tab', 'ships');
  frTop(); render();
  const row = $(`#ships tr[data-v="${id}"]`);
  if (row) { row.scrollIntoView({ block: 'center' }); row.focus({ preventScroll: true }); }
}
// A class or tier from the Overview inspector: Ships with only those.
function plShowIn(key) {
  const k = key.slice(2);
  state.filter = { q: '', type: key[0] === 't' ? k : '', tier: key[0] === 'r' ? k : '', min: 1 };
  state.open = null; state.shut.ships = false; state.tab = 'ships'; LS.set('tab', 'ships');
  frTop(); render();
}
// The analysed battles this player had in a ship, in the Battles list.
function plBattles(id) {
  const p = state.player;
  if (!p) return;
  RP.q = shipInfo(id).n.toLowerCase().split(/\s+/).filter(Boolean).map(w => 'ship:' + w).concat(p.nick ? ['player:' + p.nick.toLowerCase()] : []).join(' ');
  RP.tab = 'list';
  frShow('battles');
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
  state.demo = true;
  state.ships = ships; state.expected = expected;
  const c = frPlayer(DEMO_KEY, 'Sample_Captain');
  c.seq++; c.error = null; c.loading = false; c.stale = false;
  c.player = { region: 'na', id: 1, nick: 'Sample_Captain', clan: { tag: 'DEMO', name: 'Sample clan' }, created: 1503000000, last: Math.round(Date.now() / 1000 - 1500),
    hidden: false, totals, ships: list, days, at: Date.now(), ms: 0,
    records: [['Most damage', big.x[1], big.id], ['Most kills', 7, list[3].id], ['Most base XP', 4410, list[0].id], ['Most planes shot down', 41, list[7].id]] };
  c.snaps = [{ t: Date.now() - 2 * HOUR, tot: base.tot, ships: base.ships }];
  c.sess = null; c.baseT = null; c.open = null; c.dayPick = null; c.ovPick = null; c.sessPick = null; c.shut = {}; c.ms = null;
  frName(c); render(); renderFoot();
}

/* ---------- events ---------- */
function applyTheme() { if (state.theme === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', state.theme); }
function renderFoot() { $('#speed').textContent = state.ms ? `Last refresh took ${state.ms} ms.` : ''; }

document.addEventListener('click', e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v, p = state.player;
  if (act === 'settings') openSettings();
  else if (act === 'demo') loadDemo();
  else if (act === 'open') openPlayer(t.dataset.region, +t.dataset.id, t.dataset.nick);
  else if (act === 'open-rp') openReplayPlayer(t.dataset.nick);
  else if (act === 'refresh') { if (state.demo) return; if (p && !state.loading) reopenPlayer(p); }
  else if (act === 'mode') { state.mode = v; render(); }
  else if (act === 'tab') { if (!TABS[v]) return; state.tab = v; LS.set('tab', v); frTop(); render(); }
  else if (act === 'sort') { state.sort = state.sort.k === v ? { k: v, d: -state.sort.d } : { k: v, d: v === 'name' ? 1 : -1 }; renderShipRows(); }
  else if (act === 'f-type') { state.filter.type = v; plMark('f-type', v); renderShipRows(); }
  // a pick: the row is marked and the inspector shows it, the view itself is left as it is
  else if (act === 'ship') { state.open = +v; state.shut.ships = false; plMark(act, v); plSideDraw(); }
  else if (act === 'ov-pick') { state.ovPick = v; state.shut.overview = false; plMark(act, v); plSideDraw(); }
  else if (act === 'sess-pick') { state.sessPick = +v; state.shut.session = false; plMark(act, v); plSideDraw(); }
  else if (act === 'day') { state.dayPick = v; state.shut.recent = false; plMark(act, v); plSideDraw(); }
  else if (act === 'day-step') plDayStep(+v);
  else if (act === 'sd-x') {
    state.shut[state.tab] = true; plSideDraw();
    const back = $('#app [data-act][aria-current="true"], #app .day[aria-pressed="true"]');       // the keyboard goes back to what was picked
    if (back) back.focus({ preventScroll: true });
  }
  else if (act === 'pl-ship') plShip(+v);
  else if (act === 'ov-ships') plShowIn(v);
  else if (act === 'pl-battles') plBattles(+v);
  else if (act === 'tmetric') { state.trendMetric = v; LS.set('trendMetric', v); renderTab(); frTop(); }
  else if (act === 'tsrc') { state.trendSrc = v === 'rp' ? 'rp' : 'wg'; LS.set('trendSrc', state.trendSrc); state.dayPick = null; renderTab(); }
  else if (act === 'trange') { state.trendRange = v; LS.set('trendRange', v); renderTab(); }
  else if (act === 'sess-new') { if (p && !p.pending && !p.hidden) { startSession(p); state.sessPick = null; render(); } }
  else if (act === 'sess-auto') { state.sess = null; state.baseT = null; if (p && !state.demo) LS.set(`sess:${p.region}:${p.id}`, null); render(); }
});
// ↑ and ↓ move the pick along the rows of a view or of the inspector, across the tables of one view.
const PICKS = ['ship', 'ov-pick', 'sess-pick', 'day', 'sh-pick', 'in-open', 'bd-pick', 'mt-pick'];
document.addEventListener('keydown', e => {
  const el = e.target;
  if ((e.key === 'Enter' || e.key === ' ') && el.matches && el.matches('tr.row')) { e.preventDefault(); el.click(); }
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && el.matches && el.matches('tr.row') && PICKS.includes(el.dataset.act) && !e.altKey && !e.ctrlKey) {
    const pane = el.closest('.sp-body, .fr-main, .fr-side'), rows = pane ? [...pane.querySelectorAll(`tr.row[data-act="${el.dataset.act}"]`)] : [];
    const to = rows[rows.indexOf(el) + (e.key === 'ArrowDown' ? 1 : -1)];
    e.preventDefault();
    if (to) { to.focus(); to.click(); }
  }
  const c = el.matches && el.matches('svg.tc') && TRENDS[el.dataset.trend];
  const to = c && { ArrowLeft: c.i - 1, ArrowRight: c.i + 1, Home: 0, End: c.pts.length - 1 }[e.key];
  if (c && to != null) { e.preventDefault(); trendPoint(el, to); }        // only on a trend chart: anywhere else the key is left alone
});
document.addEventListener('input', e => { if (e.target.id === 'f-q') { state.filter.q = e.target.value; renderShipRows(); } });
document.addEventListener('change', e => {
  const id = e.target.id, v = e.target.value;
  if (id === 'f-tier') { state.filter.tier = v; renderShipRows(); }
  else if (id === 'f-min') { state.filter.min = +v; renderShipRows(); }
  else if (id === 'base') { state.baseT = +v; state.sessPick = null; render(); }
  else if (id === 'auto') { state.auto = e.target.checked; LS.set('auto', state.auto); }
});

setInterval(() => {
  const p = state.player;
  if (state.auto && p && !p.pending && !p.replay && !state.demo && !state.loading && document.visibilityState === 'visible') openPlayer(p.region, p.id, p.nick, true);
}, 120e3);

/* ---------- start (after replays.js has loaded too) ---------- */
document.addEventListener('DOMContentLoaded', async function start() {
  applyTheme();
  frDraw();                              // the pinned tabs at once; what was open comes back below, when storage has been read
  let desk = {};
  try { desk = await DESK.state(); } catch (e) { /* the replay folder stays unset */ }
  apiOverride = desk.apiBase || '';
  await bootShips(state.region);
  loadExpected();
  DESK.refreshExpected().then(r => { if (r && r.updated) loadExpected(); }, () => {});
  await loadSample().catch(() => {});
  await rpLoaded();                      // when it cannot be read the app starts all the same, and says so
  gnLoad();
  rpDeskBoot(desk);
  mtBoot().catch(() => {});
  frBoot(desk);
  hoWatch();
  bkJoin().then(() => setTimeout(bkCatch, 4000));
});
