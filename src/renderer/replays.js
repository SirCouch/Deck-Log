/* =====================================================================
   Replays: battle analysis from .wowsreplay files.
   A web worker runs the Python engine (replay/worker.mjs); this file stores
   the summaries and draws the comparisons. Everything here describes only
   what the recording player's client saw.
   ===================================================================== */
'use strict';
const RP = { ready: false, list: [], cur: null, a: null, b: null, t: null, status: '', errors: [], pending: 0, charts: {}, rv: { who: 'a', filter: 'all', i: 0 }, shot: null, map: null, sight: true,
  playing: false, speed: +LS.get('rpSpeed', 10) || 10, shells: LS.get('rpShells', true), torps: LS.get('rpTorps', true),
  tab: LS.get('rpTab', 'list'), trend: { who: '', cls: '', ship: '', metric: LS.get('rpMetric', 'hitRate'), range: String(LS.get('rpRange', '30')) }, trendPrep: '',
  trends: null, trendMapsFor: null, trendBroken: '' };
const RP_ENGINE = 4;                   // summary format the engine writes now
const rpKnown = a => !!a && (a.v === 3 || a.v === RP_ENGINE);      // format 3 lacks only torpedoes and secondary-gun fire
const KM = 0.03;                       // world units -> km
const RANGES = [[0, 6], [6, 10], [10, 14], [14, 99]];
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
const clockOf = s => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const km = (v, d = 1) => v == null ? dash : v.toFixed(d) + ' km';
const share = (n, d) => d ? Math.round(n / d * 100) + '%' : dash;
const aspect = beta => { const a = Math.abs(beta); return a > 90 ? 180 - a : a; };   // 0 = bow or stern on, 90 = broadside
const turning = s => Math.abs(s.om) > 0.7 || Math.abs(s.rud) > 5;      // the target was manoeuvring when the guns fired
const gap = (x1, z1, x2, z2) => Math.hypot(x1 - x2, z1 - z2) * 30;     // metres between two world points
const insideTurn = s => {                                               // + = salvo centre fell on the inside of the target's turn
  const h = s.ahd * Math.PI / 180, stbd = ((s.lx - s.ax) * Math.cos(h) - (s.lz - s.az) * Math.sin(h)) * 30;
  return (s.om >= 0 ? 1 : -1) * stbd;
};
// The same travel model as the engine's predict_travel: speed in knots, turn in degrees a second.
function rpTravel(x, z, courseDeg, kn, acc, om, secs, step) {
  const pts = [[x, z]];
  let c = courseDeg * Math.PI / 180, t = 0;
  const w = om * Math.PI / 180, K = 2.6854 / 30;
  while (t < secs - 1e-9) {
    const h = Math.min(0.1, secs - t);
    if (t < 3) kn = Math.max(0, kn + acc * h);
    x += kn * K * Math.sin(c) * h; z += kn * K * Math.cos(c) * h; c += w * h; t += h;
    if (Math.round(t * 10) % Math.round(step * 10) === 0 || t >= secs - 1e-9) pts.push([x, z]);
  }
  return pts;
}
const pname = p => (p.clan ? `[${p.clan}] ` : '') + p.name;
const pship = p => `${ROMAN[p.tier] || ''} ${p.shipInfoName || p.shipName || 'Ship'}`.trim();
const rpShipName = r => (state.ships.get(r.ship) || {}).n || r.shipName || 'Ship ' + r.ship;      // a library entry's ship, Wargaming's name first

/* ---------- the game's replay folder, watched by the desktop shell ---------- */
// Files are matched by name, which the game builds from the battle's date, time, ship and map.
// queued: being analysed now. dismissed: removed from the library, so not imported again by itself.
RP.desk = { ready: false, folder: '', auto: true, files: [], note: '', queued: new Set(), dismissed: new Set(), stop: false };
async function rpDeskBoot(s) {
  if (RP.desk.ready) return;
  RP.desk.ready = true;
  RP.desk.folder = (s && s.folder) || '';
  if (s && s.auto !== undefined) RP.desk.auto = s.auto;
  RP.desk.dismissed = new Set((await DB.get('rp:dismissed')) || []);
  DESK.onNewReplay(entry => { if (RP.desk.auto) rpDeskImport([entry], true); else rpDeskRefresh(); });
  await rpDeskRefresh();
  const fresh = RP.desk.files.filter(f => Date.now() - f.mtime < DAY).slice(0, 3)       // battles finished while the app was closed
    .filter(f => !RP.desk.dismissed.has(f.name));
  if (RP.desk.auto && fresh.length) rpDeskImport(fresh, false);
  rpDeskUpgrade();
}
// Battles analysed by an older engine are analysed again when their replay file is still in the
// folder, so they gain what the engine has learned to record since. One that fails is not tried
// again for this engine version.
function rpDeskOutdated() {
  const old = new Set(RP.list.filter(x => (x.v || 0) < RP_ENGINE && x.redo !== RP_ENGINE).map(x => x.file));
  return RP.desk.files.filter(f => old.has(f.name) && !RP.desk.queued.has(f.name));
}
async function rpDeskUpgrade() {
  await rpBoot();
  const todo = rpDeskOutdated();
  if (!todo.length) return;
  RP.desk.note = `Analysing ${int(todo.length)} older battle${todo.length === 1 ? '' : 's'} again, for torpedo tracks and secondary guns.`;
  await rpDeskImport(todo, false, true);
  if (!rpDeskOutdated().length) { RP.desk.note = ''; rpShowProgress(); }
}
function rpDeskWaiting() {            // in the folder, not analysed, not being analysed, not removed by the user
  const known = new Set(RP.list.map(x => x.file)), d = RP.desk;
  return d.files.filter(f => !known.has(f.name) && !d.queued.has(f.name) && !d.dismissed.has(f.name));
}
function rpDismiss(file, gone) {
  if (!file || RP.desk.dismissed.has(file) === gone) return;
  if (gone) RP.desk.dismissed.add(file); else RP.desk.dismissed.delete(file);
  DB.set('rp:dismissed', [...RP.desk.dismissed].slice(-500));
}
async function rpDeskRefresh() {
  try { RP.desk.files = RP.desk.folder ? await DESK.listReplays() : []; } catch (e) { RP.desk.files = []; }
  if (state.view === 'replays' && !RP.cur) render();
}
async function rpDeskImport(entries, live, again) {            // again: battles already in the library, to be analysed afresh
  await rpBoot();
  const known = new Set(RP.list.map(x => x.file)), queued = RP.desk.queued;
  const todo = entries.filter(f => (again || !known.has(f.name)) && !queued.has(f.name));
  if (!todo.length) return;
  todo.forEach(f => queued.add(f.name));
  RP.errors = []; RP.pending += todo.length; RP.status = 'Starting'; rpShowProgress();
  for (const f of todo) {
    if (RP.desk.stop) { queued.delete(f.name); RP.pending--; continue; }       // Stop: the rest stay waiting in the folder
    try {
      const bytes = await DESK.readReplay(f.rel);
      const a = await rpAnalyze({ name: f.name, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
      await rpStore(a);
      if (live) RP.desk.note = `New battle analysed: ${a.meta.mapName}, ${rpDate(a.meta.date)}`;
    } catch (e) {
      RP.errors.push(`${f.name}: ${e.message}`);
      const was = again && RP.list.find(x => x.file === f.name);
      if (was) { was.redo = RP_ENGINE; await DB.set('rp:index', RP.list); }
    }
    queued.delete(f.name);
    RP.pending--; rpShowProgress();
  }
  if (!queued.size) RP.desk.stop = false;
  if (!RP.pending) RP.status = '';
  if (live) rpDeskRefresh();
  rpShowProgress();
  // a finished battle also means new stats: refresh the open player once Wargaming has caught up
  if (live && state.player && !state.player.pending && !state.demo) setTimeout(() => { const p = state.player; if (p && !p.pending && !state.loading) reopenPlayer(p, true); }, state.player.replay ? 0 : 45000);
}
// The library redraws as each battle is added, so the list and the folder bar's counts stay current.
function rpShowProgress() { if ((state.view === 'replays' && !RP.cur) || (state.view === 'stats' && !state.player && !state.loading)) render(); else rpStatus(); }
function rpDeskBar() {
  const d = RP.desk, known = new Set(RP.list.map(x => x.file)), waiting = rpDeskWaiting();
  if (!d.folder) {
    return `<div class="deskbar"><p><b>Replay folder</b> not set. Choose the replays folder inside your World of Warships install and new battles are analysed as they finish.</p>
      <p><button class="btn primary" data-act="rp-folder">Choose folder</button></p></div>`;
  }
  return `<div class="deskbar"><p><b>Replay folder</b> <span class="path">${esc(d.folder)}</span> <button class="btn quiet" data-act="rp-folder">Change</button></p>
    <p><label class="check"><input type="checkbox" id="rp-auto"${d.auto ? ' checked' : ''}> Analyse each new battle when it ends</label></p>
    <p>${int(d.files.length)} replay${d.files.length === 1 ? '' : 's'} in the folder, ${int(d.files.filter(f => known.has(f.name)).length)} analysed.
      ${d.queued.size ? `${int(d.queued.size)} being analysed. <button class="btn quiet" data-act="rp-stop"${d.stop ? ' disabled' : ''}>${d.stop ? 'Stopping after the current one' : 'Stop'}</button>`
        : `${waiting.length ? `<button class="btn" data-act="rp-import">Analyse the newest ${Math.min(10, waiting.length)}</button>` : ''}
      ${waiting.length > 10 ? `<button class="btn quiet" data-act="rp-import" data-v="all">Analyse all ${int(waiting.length)}</button>` : ''}`}</p>
    ${d.note ? `<p class="note">${esc(d.note)}</p>` : ''}</div>`;
}

let rpBooting = null;
function rpBoot() {
  return rpBooting || (rpBooting = (async () => {
    RP.list = (await DB.get('rp:index')) || [];
    // trend records used to sit inside the index; they have their own keys now, so the index stays small
    const inside = RP.list.filter(r => r.tr);
    for (const r of inside) { await DB.put('rp:tr:' + r.id, r.tr); delete r.tr; }
    if (inside.length) await DB.set('rp:index', RP.list);
    RP.ready = true;
  })());
}

/* ---------- the analysis worker ---------- */
let rpWorker = null, rpJobs = new Map(), rpSeq = 0;
function rpAnalyze(file) {
  return new Promise(async (resolve, reject) => {
    try {
      if (!rpWorker) {
        rpWorker = new Worker('replay/worker.mjs', { type: 'module' });
        rpWorker.onmessage = e => {
          const m = e.data;
          if (m.type === 'status') { RP.status = m.text; rpStatus(); return; }
          const job = rpJobs.get(m.id);
          if (!job) return;
          rpJobs.delete(m.id);
          if (m.type === 'done') job.resolve(JSON.parse(m.json)); else job.reject(new Error(m.error));
        };
        rpWorker.onerror = () => {
          for (const j of rpJobs.values()) j.reject(new Error('The replay analyzer could not start. Its files may be damaged or missing; reinstalling Deck Log restores them.'));
          rpJobs.clear(); rpWorker = null;
        };
      }
      const buffer = await file.arrayBuffer();
      const id = ++rpSeq;
      rpJobs.set(id, { resolve, reject });
      rpWorker.postMessage({ id, name: file.name, buffer }, [buffer]);
    } catch (e) { reject(e); }
  });
}
async function rpAddFiles(files) {
  const list = [...files].filter(f => /\.(wowsreplay|json)$/i.test(f.name));
  if (!list.length) { RP.errors = ['Choose files that end in .wowsreplay.']; rpStatus(); return; }
  RP.errors = []; RP.pending += list.length; RP.status = 'Starting'; rpStatus();
  let lastOk = null;
  for (const f of list) {
    try {
      let a;
      if (/\.json$/i.test(f.name)) {             // a summary written by the command-line engine
        a = JSON.parse(await f.text());
        if (!rpKnown(a) || !Array.isArray(a.players) || !a.meta) throw new Error('This is not a Deck Log replay summary from the current engine.');
      } else a = await rpAnalyze(f);
      await rpStore(a);
      lastOk = a;
    } catch (e) { RP.errors.push(`${f.name}: ${e.message}`); }
    RP.pending--; rpStatus();
  }
  if (!RP.pending) RP.status = '';
  if (state.player && state.player.replay && !state.player.pending) reopenPlayer(state.player, true);      // a card counted from replays gains the new battles
  if (list.length === 1 && lastOk) rpOpen(lastOk); else render();
}
async function rpStore(a) {
  const cur = rpHydrate(a), m = a.meta, me = cur.P.get(m.me);
  const aim = me ? rpAim(cur, me.e) : null, ang = me ? rpAngle(cur, me.e) : null;
  const entry = {
    id: a.id, file: a.file, v: a.v, date: m.date, mapName: m.mapName, ver: m.ver, result: m.result, damage: m.damage,
    name: me ? me.name : '', ship: me ? me.ship : 0, shipName: me ? me.shipName : '', cls: me ? me.cls : '', tier: me ? me.tier : 0,
    hit: aim && aim.shells ? aim.hitRate : null, lead: aim ? aim.lead : null, broad: ang && ang.n >= 5 ? ang.buckets[2] / ang.n * 100 : null,
  };
  const tr = await rpTrendFor(a);
  await DB.put('rp:' + a.id, a);                // about half a megabyte each: not kept in memory after a bulk import
  await DB.put('rp:tr:' + a.id, tr);
  if (RP.trends) RP.trends.set(a.id, tr);
  rpDismiss(a.file, false);                // added again by hand
  RP.list = [entry].concat(RP.list.filter(x => x.id !== a.id)).sort((x, y) => (x.date < y.date ? 1 : -1));
  await DB.set('rp:index', RP.list);
}
function rpHydrate(a) {
  const rows = (cols, data) => data.map(r => { const o = {}; for (let i = 0; i < cols.length; i++) o[cols[i]] = r[i]; return o; });
  const cur = { raw: a, S: rows(a.salvoCols, a.salvos), H: rows(a.hitCols, a.hits), P: new Map(a.players.map(p => [p.e, p])) };
  for (const p of a.players) { const s = state.ships.get(p.ship); if (s) p.shipInfoName = s.n; }
  // gunfire for the map, oldest first: main-battery salvos and bursts of secondary fire, each flying from o to l between t and t1
  cur.F = [];
  for (const s of cur.S) {
    if (s.sec || !(s.t1 > s.t) || s.t1 - s.t > 60 || s.lx == null) continue;
    let ox = s.ox, oz = s.oz;
    if (ox == null) { const q = rpPosAt(a.tracks[s.o] || [], s.t, 6); if (!q) continue; ox = q[0]; oz = q[1]; }      // format 3: only reviewed salvos say where they left
    cur.F.push({ t: s.t, t1: s.t1, o: s.o, ox, oz, lx: s.lx, lz: s.lz, sec: 0 });
  }
  for (const r of a.secFire || []) cur.F.push({ t: r[0], o: r[1], ox: r[3], oz: r[4], lx: r[5], lz: r[6], t1: r[7], sec: 1 });
  cur.F.sort((x, y) => x.t - y.t);
  cur.flight = cur.F.reduce((m, s) => Math.max(m, s.t1 - s.t), 0);
  // torpedo runs: p is [t, x, z, t, x, z, ...], kind 3 struck a ship, 2 ran into land, 0 ran out
  cur.T = (a.torps || []).map(r => ({ o: r[0], kind: r[1], p: r.slice(2), t0: r[2], t1: r[r.length - 3] }));
  return cur;
}
/* ---------- the battle map, from the game install ---------- */
// The desktop shell serves maps/<map>.png and .json from the World of Warships install. The image
// covers the battle area exactly, islands on a transparent sea, so its alpha channel is a land mask.
const rpMaps = new Map();
function rpLoadMap(key) {
  if (!key) return Promise.resolve(null);
  if (!rpMaps.has(key)) {
    const job = (async () => {
      const base = 'maps/' + encodeURIComponent(key), r = await fetch(base + '.json');
      const { found, size } = r.ok ? await r.json() : {};
      if (!found) return null;
      const img = new Image();
      img.src = base + '.png';
      await img.decode();
      const w = img.naturalWidth, h = img.naturalHeight, c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, w, h).data, mask = new Uint8Array(w * h);
      for (let i = 0; i < mask.length; i++) mask[i] = px[i * 4 + 3] > 127 ? 1 : 0;
      return { key, size: size > 0 ? size : null, href: base + '.png', w, h, mask };
    })().catch(() => null);
    rpMaps.set(key, job);
    job.then(v => { if (!v) rpMaps.delete(key); });      // try again next time, e.g. once the replay folder is set
  }
  return rpMaps.get(key);
}
// This replay's map, when the size of its battle area is known (from the game, or the engine's table).
const rpMapUsable = (mp, m) => mp && mp.key === m.map && (mp.size || m.sizeKnown) ? mp : null;
const rpMapOf = cur => rpMapUsable(RP.map, cur.raw.meta);
const rpSize = cur => { const mp = rpMapOf(cur); return (mp && mp.size) || cur.raw.meta.size; };
let rpOpenSeq = 0;
async function rpOpen(a) {
  const seq = ++rpOpenSeq, map = await rpLoadMap(a.meta && a.meta.map);
  if (seq !== rpOpenSeq) return;                             // another replay was opened meanwhile
  const cur = rpHydrate(a), m = a.meta;
  RP.playing = false; RP.cur = cur; RP.map = map; RP.a = m.me || (a.players[0] && a.players[0].e); RP.b = rpSuggest(cur, RP.a); RP.t = null;
  RP.rv = { who: 'a', filter: 'all', i: 0 }; RP.shot = null;
  state.view = 'replays'; render(); window.scrollTo(0, 0);
}
function rpSuggest(cur, a) {            // the strongest player in the same class, else the strongest overall
  const me = cur.P.get(a), others = cur.raw.players.filter(p => p.e !== a && !p.bot);
  const score = p => p.res ? p.res.dmg : sum(cur.S.filter(s => s.o === p.e && !s.sec), s => s.hits);
  const same = others.filter(p => me && p.cls === me.cls);
  const pool = (same.length ? same : others).slice().sort((x, y) => score(y) - score(x));
  return pool.length ? pool[0].e : a;
}

/* ---------- measures ---------- */
function rpPosAt(tr, t, gap) {
  const n = tr.length >> 2;
  if (!n) return null;
  let lo = 0, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tr[mid * 4] <= t) lo = mid; else hi = mid - 1; }
  let i = lo * 4;
  if (Math.abs(tr[i] - t) > gap) { if (lo + 1 < n && Math.abs(tr[i + 4] - t) <= gap) i += 4; else return null; }
  return [tr[i + 1], tr[i + 2], tr[i + 3]];
}
// The same, gliding between two fixes that follow each other, so ships move smoothly while the battle plays.
function rpPosLerp(tr, t, gap) {
  const n = tr.length >> 2;
  let lo = 0, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tr[mid * 4] <= t) lo = mid; else hi = mid - 1; }
  const i = lo * 4;
  if (n > 1 && lo + 1 < n && tr[i] <= t && tr[i + 4] - tr[i] <= 4.5) {
    const f = (t - tr[i]) / (tr[i + 4] - tr[i]), turn = (tr[i + 7] - tr[i + 3] + 540) % 360 - 180;
    return [tr[i + 1] + (tr[i + 5] - tr[i + 1]) * f, tr[i + 2] + (tr[i + 6] - tr[i + 2]) * f, tr[i + 3] + turn * f];
  }
  return rpPosAt(tr, t, gap);
}
function rpTeamStart(cur, team) {
  let x = 0, z = 0, n = 0;
  for (const p of cur.raw.players) { const tr = cur.raw.tracks[p.e]; if (p.team === team && tr && tr.length) { x += tr[1]; z += tr[2]; n++; } }
  return n ? [x / n, z / n] : null;
}
function rpPosition(cur, e, mp = rpMapOf(cur)) {
  const m = cur.raw.meta, p = cur.P.get(e), tr = cur.raw.tracks[e] || [];
  const foes = cur.raw.players.filter(q => q.team !== p.team).map(q => cur.raw.tracks[q.e] || []);
  const own = rpTeamStart(cur, p.team), opp = rpTeamStart(cur, cur.raw.players.find(q => q.team !== p.team) ? cur.raw.players.find(q => q.team !== p.team).team : -1);
  const ax = own && opp ? [opp[0] - own[0], opp[1] - own[1]] : null, axl = ax ? ax[0] * ax[0] + ax[1] * ax[1] : 0;
  const series = [], fwd = [], W = (mp && mp.size) || m.size;
  let sailed = 0, last = null, looked = 0, covered = 0;
  for (let i = 0; i < tr.length; i += 4) {
    const t = tr[i];
    if (t < m.start) continue;
    if (last && t - last[0] <= 6) sailed += Math.hypot(tr[i + 1] - last[1], tr[i + 2] - last[2]);
    last = [t, tr[i + 1], tr[i + 2]];
    if ((i >> 2) % 3) continue;
    let best = Infinity, near = null;
    for (const f of foes) { const q = rpPosAt(f, t, 4); if (q) { const d = Math.hypot(q[0] - tr[i + 1], q[1] - tr[i + 2]); if (d < best) { best = d; near = q; } } }
    if (best < Infinity) {
      series.push([t - m.start, best * KM]);
      if (mp) { looked++; if (landBetween(mp, W, [tr[i + 1], tr[i + 2]], near)) covered++; }
    }
    if (axl) fwd.push(((tr[i + 1] - own[0]) * ax[0] + (tr[i + 2] - own[1]) * ax[1]) / axl * 100);
  }
  const shots = cur.S.filter(s => s.o === e && !s.sec);
  return {
    series, enemy: series.length ? sum(series, s => s[1]) / series.length : null, closest: series.length ? Math.min(...series.map(s => s[1])) : null,
    sailed: sailed * KM, alive: (p.died != null ? p.died : m.end) - m.start, died: p.died != null,
    forward: fwd.length ? sum(fwd, x => x) / fwd.length : null, maxForward: fwd.length ? Math.max(...fwd) : null,
    firstShot: shots.length ? shots[0].t - m.start : null,
    cover: looked ? covered / looked * 100 : null, looked, covered,
  };
}
function rpAim(cur, e) {
  const S = cur.S.filter(s => s.o === e && !s.sec), p = cur.P.get(e);
  const shells = sum(S, s => s.n), hits = sum(S, s => s.hits);
  const T = S.filter(s => s.tg), moving = T.filter(s => s.tspd != null && s.tspd >= 20);
  const official = p && p.res && p.res.shots ? p.res : null;
  return {
    S, T, salvos: S.length, shells: official ? official.shots : shells,
    hitRate: official ? official.hits / official.shots * 100 : (shells ? hits / shells * 100 : null), official: !!official,
    range: median(T.map(s => s.rng / 1000)), lead: moving.length >= 5 ? median(moving.map(s => s.ahead)) : null, nMoving: moving.length,
    long: T.length >= 5 ? median(T.map(s => s.long)) : null, miss: T.length >= 5 ? median(T.map(s => s.miss)) : null,
    ...(() => {
      const R = T.filter(s => s.T != null), tn = R.filter(turning), st = R.filter(s => !turning(s)), ok = a => a.length >= 4;
      return {
        review: R, turnN: tn.length, reviewN: R.length,
        missSteady: ok(st) ? median(st.map(s => s.miss)) : null, missTurn: ok(tn) ? median(tn.map(s => s.miss)) : null,
        straightOff: ok(tn) ? median(tn.map(s => gap(s.slx, s.slz, s.ax, s.az))) : null, turnOff: ok(tn) ? median(tn.map(s => gap(s.tlx, s.tlz, s.ax, s.az))) : null,
        inside: ok(tn) ? median(tn.map(insideTurn)) : null,
      };
    })(),
    byRange: RANGES.map(([lo, hi]) => { const g = S.filter(s => s.rng / 1000 >= lo && s.rng / 1000 < hi); return { n: g.length, shells: sum(g, s => s.n), hits: sum(g, s => s.hits) }; }),
  };
}
function rpAngle(cur, e) {
  const H = cur.H.filter(h => h.v === e && !h.sec);
  const buckets = [0, 0, 0], sectors = new Array(12).fill(0);
  const ap = [0, 1, 2].map(() => ({ n: 0, dmg: 0, over: 0, bounce: 0 }));
  for (const h of H) {
    const a = aspect(h.beta), k = a < 30 ? 0 : a < 60 ? 1 : 2;
    buckets[k]++;
    sectors[Math.floor(((h.beta + 375) % 360) / 30)]++;
    if (h.ap) { const g = ap[k]; g.n++; if (h.r === 0 || h.r === 2) g.dmg++; else if (h.r === 4) g.over++; else g.bounce++; }
  }
  const inc = cur.S.filter(s => s.tg === e && !s.sec && s.beta != null), incB = [0, 0, 0];
  for (const s of inc) { const a = aspect(s.beta); incB[a < 30 ? 0 : a < 60 ? 1 : 2]++; }
  return { n: H.length, buckets, sectors, ap, apN: sum(ap, g => g.n), inc: inc.length, incB };
}

/* ---------- library ---------- */
function rpStatus() {
  const el = $('#rp-status');
  if (!el) return;
  el.innerHTML = (RP.pending ? `<p><i class="spin"></i>${esc(RP.status || 'Working')}${RP.pending > 1 ? `, ${RP.pending} files left` : ''}</p>` : '')
    + RP.errors.map(e => `<p class="rp-err">${esc(e)}</p>`).join('');
}
function rpLibrary() {
  const rows = RP.list.map(r => `<tr class="row" data-act="rp-open" data-v="${esc(r.id)}" tabindex="0">
      <td><b>${esc(r.mapName)}</b><br><small>${esc(rpDate(r.date))}</small></td>
      <td>${r.cls ? `<span class="cls">${r.cls}</span> ` : ''}${esc(rpShipName(r))}<br><small>${esc(r.name)}</small></td>
      <td>${r.result === 'win' ? 'Win' : r.result === 'loss' ? 'Loss' : r.result === 'draw' ? 'Draw' : dash}</td>
      <td>${r.damage != null ? int(r.damage) : dash}</td>
      <td class="wide">${r.hit != null ? pct(r.hit, 0) : dash}</td>
      <td class="wide">${r.lead != null ? rpSigned(r.lead, 'ahead', 'behind') : dash}</td>
      <td class="wide">${r.broad != null ? pct(r.broad, 0) : dash}</td>
      <td><button class="btn quiet" data-act="rp-del" data-v="${esc(r.id)}" aria-label="Remove ${esc(r.mapName)}">Remove</button></td></tr>`).join('');
  return `<section class="rp-head">${rpTop()}
      <p class="sub">The game saves a .wowsreplay file after every battle, in the replays folder of your World of Warships install. Add some here to compare how you and anyone else in the battle aimed, positioned and angled. Files are read on this computer and are not uploaded.</p>
      ${rpDeskBar()}
      <div class="drop" id="drop"><button class="btn" data-act="rp-add">Add replay files</button><span>or drop them anywhere on this window</span>
        <button class="btn" data-act="rp-sample">Open the sample battle</button></div>
      <div id="rp-status"></div></section>
    ${RP.list.length ? `<section class="panel"><table class="rp-lib"><thead><tr><th>Battle</th><th>Recorded by</th><th>Result</th><th>Damage</th><th class="wide">Shell hits</th><th class="wide">Lead</th><th class="wide">Hits taken broadside</th><th></th></tr></thead><tbody>${rows}</tbody></table></section>`
      : `<p class="count">No replays added yet.</p>`}`;
}
const rpDate = iso => { const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); };
const rpSigned = (v, pos, neg) => Math.abs(v) < 0.5 ? 'on centre' : `${int(Math.abs(v))} m ${v > 0 ? pos : neg}`;

/* ---------- trends: the recording player's battles over time ---------- */
// Every analysed battle keeps a small record of how the player who recorded it aimed, angled and
// positioned (calc.js trendStats lists the fields). The Trends view adds them up over periods.
const TREND_V = 4;                       // raise when rpTrendRecord changes; older records are rebuilt
function rpTrendRecord(cur, e, map) {
  const m = cur.raw.meta, p = cur.P.get(e), a = rpAim(cur, e), g = rpAngle(cur, e), pos = rpPosition(cur, e, map);
  const off = p.res && p.res.shots ? p.res : null, R = a.review;
  const nums = (list, f) => list.map(s => f(s)).filter(Number.isFinite).map(x => Math.round(x));
  return {
    v: TREND_V, map: m.map || '', mapped: !!map, mode: m.mode || '', div: p.div ? 1 : 0, clan: p.clan || '', kills: p.res ? p.res.kills : cur.raw.deaths.filter(d => d[2] === e).length,
    result: m.result || null, damage: m.damage != null ? m.damage : (p.res ? p.res.dmg : null), survived: p.died == null,
    salvos: a.salvos, shells: off ? off.shots : sum(a.S, s => s.n), hits: off ? off.hits : sum(a.S, s => s.hits),
    range: a.byRange.map(b => [b.shells, b.hits]),
    lead: nums(a.T.filter(s => s.tspd != null && s.tspd >= 20), s => s.ahead), miss: nums(a.T, s => s.miss),
    steady: nums(R.filter(s => !turning(s)), s => s.miss), turn: nums(R.filter(turning), s => s.miss), inside: nums(R.filter(turning), insideTurn),
    taken: g.buckets.slice(), ap: g.ap.map(x => [x.dmg, x.bounce, x.over]), inc: g.inc, incBroad: g.incB[2],
    near: Math.round(sum(pos.series, s => s[1]) * 10) / 10, nearN: pos.series.length, cover: pos.covered, coverN: pos.looked,
    push: pos.forward != null ? Math.round(pos.forward) : null,
  };
}
async function rpTrendFor(a) {               // never throws: a battle it cannot read is marked and left out
  try {
    const m = a.meta || {}, cur = rpHydrate(a), me = cur.P.get(m.me);
    return me ? rpTrendRecord(cur, me.e, rpMapUsable(await rpLoadMap(m.map), m)) : { v: TREND_V, none: true };
  } catch (e) { return { v: TREND_V, none: true }; }
}
// Trend records live under rp:tr:<id>, outside the index, and are read when Trends first opens. A
// battle gets a record built from its stored summary when it has none, an older one, or one made
// without the map (no game install found then) while the map can be found now. That last check runs
// again whenever the replay folder changes.
let rpTrendJob = null;
const rpTrendOk = r => { const t = RP.trends && RP.trends.get(r.id); return !!t && t.v === TREND_V; };
const rpTrendsNeedWork = () => !RP.trendBroken && (!RP.trends || RP.trendMapsFor !== RP.desk.folder || !RP.list.every(rpTrendOk));
function rpTrendsPrepare() {
  if (rpTrendJob) return rpTrendJob;
  RP.trendPrep = 'Loading the trends';
  rpTrendJob = (async () => {
    try {
      await rpBoot();
      if (!RP.trends) RP.trends = new Map((await DB.range('rp:tr:')).map(([k, v]) => [k.slice('rp:tr:'.length), v]));
      const recheck = RP.trendMapsFor !== RP.desk.folder, found = new Map();
      RP.trendMapsFor = RP.desk.folder;
      const hasMap = async key => { if (!found.has(key)) { const mp = await rpLoadMap(key); found.set(key, !!(mp && mp.size)); } return found.get(key); };
      const stale = [];
      for (const r of RP.list) {
        const t = RP.trends.get(r.id);
        if (!t || t.v !== TREND_V || (recheck && t.mapped === false && t.map && await hasMap(t.map))) stale.push(r);
      }
      for (let i = 0; i < stale.length; i++) {
        RP.trendPrep = `Adding ${int(stale.length - i)} battle${stale.length - i === 1 ? '' : 's'} to the trends`;
        const el = $('#rp-tprep'); if (el) el.textContent = RP.trendPrep;
        const a = await DB.read('rp:' + stale[i].id).catch(() => null);
        const rec = rpKnown(a) ? await rpTrendFor(a) : { v: TREND_V, none: true };
        RP.trends.set(stale[i].id, rec);
        await DB.put('rp:tr:' + stale[i].id, rec);
      }
    } catch (e) { RP.trendBroken = String((e && e.message) || e); }          // shown, not retried in a loop
  })().finally(() => {
    rpTrendJob = null; RP.trendPrep = '';
    if (state.view === 'replays' && !RP.cur && RP.tab === 'trends') render();
    else if (state.view === 'stats' && state.tab === 'recent' && (state.trendSrc === 'rp' || (state.player && state.player.replay))) renderTab();        // the player card's Trends tab reads them too
  });
  return rpTrendJob;
}
// key in trendStats: label, value text, line-end text, axis unit, smallest range shown, limits, and for
// signed measures the words for above / below zero
const rpShare = (label, span = 10) => ({ label, fmt: v => pct(v), unit: '%', span, floor: 0, ceil: 100 });
const rpMetres = label => ({ label, fmt: v => int(v) + ' m', unit: ' m', span: 40, floor: 0 });
const rpSignedMetric = (label, pos, neg, signs) => ({ label, fmt: v => rpSigned(v, pos, neg), short: v => (v > 0 ? '+' : '') + int(v) + ' m', unit: ' m', span: 40, signs });
const RP_TREND_METRICS = {
  hitRate: rpShare('Shell hit rate', 6),
  lead: rpSignedMetric('Salvo centre on moving targets', 'ahead', 'behind', ['ahead of the target', 'behind it']),
  miss: rpMetres('Typical distance from the target’s centre'),
  turning: rpMetres('Typical miss on turning targets'),
  inside: rpSignedMetric('Salvo centre against the target’s turn', 'inside', 'outside', ['inside the turn', 'outside it']),
  broad: rpShare('Hits taken broadside'),
  angled: rpShare('Hits taken angled'),
  apDamaging: rpShare('Armour-piercing hits taken that did damage'),
  cover: rpShare('Island between you and the nearest enemy'),
  near: { label: 'Distance to the nearest spotted enemy', fmt: v => km(v), unit: ' km', span: 2, floor: 0 },
  damage: { label: 'Damage', fmt: v => int(v), short: v => tickNum(Math.round(v)), unit: '', span: r => Math.max(5000, r * 0.15), floor: 0 },
  winRate: rpShare('Win rate'),
};
const RP_RANGES = { 30: '30 days', 90: '90 days', all: 'All' };
const rpTop = () => `<div class="rp-top"><h1>Replays</h1><div class="seg" role="group" aria-label="Replays view">
  <button data-act="rp-tab" data-v="list" aria-pressed="${RP.tab !== 'trends'}">Battles</button><button data-act="rp-tab" data-v="trends" aria-pressed="${RP.tab === 'trends'}">Trends</button></div></div>`;
function rpTrendsView() {
  if (rpTrendsNeedWork()) rpTrendsPrepare();
  const trOf = r => RP.trends && RP.trends.get(r.id);
  const t = RP.trend, usable = RP.list.filter(r => { const x = trOf(r); return x && x.v === TREND_V && !x.none && r.name; }), names = new Map();
  for (const r of usable) names.set(r.name, (names.get(r.name) || 0) + 1);
  const who = names.has(t.who) ? t.who : ([...names].sort((x, y) => y[1] - x[1])[0] || [''])[0];
  const mine = usable.filter(r => r.name === who), classes = TYPE_ORDER.filter(c => mine.some(r => r.cls === c));
  const cls = classes.includes(t.cls) ? t.cls : '', ofCls = mine.filter(r => !cls || r.cls === cls);
  const ships = [...new Map(ofCls.map(r => [String(r.ship), r])).values()].sort((x, y) => (y.tier - x.tier) || rpShipName(x).localeCompare(rpShipName(y)));
  const ship = ships.some(r => String(r.ship) === String(t.ship)) ? String(t.ship) : '';
  const recs = ofCls.filter(r => !ship || String(r.ship) === ship).map(r => Object.assign({ date: r.date }, trOf(r)));
  const opt = (v, l, cur) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(l)}</option>`;
  const head = `<section class="rp-head">${rpTop()}
    <p class="sub">How the battles you recorded add up over time: the same measures as each battle’s Aim, Salvo review, Angling and Positioning sections, for the player who recorded the replay. Analyse more replays under Battles to fill it in.</p>
    <div class="filters">
      ${names.size > 1 ? `<select class="ctl" id="rp-tw" aria-label="Player">${[...names.keys()].map(n => opt(n, n, who)).join('')}</select>` : ''}
      <select class="ctl" id="rp-tc" aria-label="Ship class">${opt('', 'All classes', cls)}${classes.map(c => opt(c, TYPE_NAMES[c], cls)).join('')}</select>
      <select class="ctl" id="rp-ts" aria-label="Ship">${opt('', 'All ships', ship)}${ships.map(r => opt(r.ship, `${ROMAN[r.tier] || ''} ${rpShipName(r)}`.trim(), ship)).join('')}</select>
    </div>
    <p class="count" id="rp-tprep">${esc(RP.trendPrep || (RP.trendBroken && 'The trends could not be loaded: ' + RP.trendBroken))}</p></section>`;
  if (!recs.length) return head + `<p class="count">${RP.trendPrep ? '' : 'No analysed battles yet. Analyse some replays under Battles first.'}</p>`;

  const now = Date.now(), P = trendPeriods(recs, now), v = (x, f) => x == null ? dash : f(x);
  const pc = x => v(x, y => pct(y, 0)), mt = x => v(x, y => int(y) + ' m');
  const tbl = (title, sub, cols) => `<section class="panel"><h2>${title}</h2>${sub ? `<p class="sub">${sub}</p>` : ''}<table>
    <thead><tr><th>Period</th>${cols.map(c => `<th${c[2] ? ' class="wide"' : ''}>${c[0]}</th>`).join('')}</tr></thead>
    <tbody>${P.map(p => `<tr><td>${p.label}</td>${cols.map(c => `<td${c[2] ? ' class="wide"' : ''}>${p.s.n ? c[1](p.s) : dash}</td>`).join('')}</tr>`).join('')}</tbody></table></section>`;

  // trend plot: one measure, each day and pooled over the days up to it, against every battle selected
  const key = RP_TREND_METRICS[t.metric] ? t.metric : 'hitRate', M = RP_TREND_METRICS[key];
  const byDay = trendByDay(recs), today = localDay(0, now), first = [...byDay.keys()].sort()[0] || today;
  const range = RP_RANGES[t.range] ? t.range : '30';
  const N = range === 'all' ? Math.max(30, Math.round((Date.parse(today + 'T12:00:00') - Date.parse(first + 'T12:00:00')) / DAY) + 1) : +range;
  const span = trendSpan(N), keys = Array.from({ length: N + span - 1 }, (_, i) => localDay(i - (N + span - 2), now));
  const pool = ks => { const list = ks.flatMap(k => byDay.get(k) || []); if (!list.length) return { n: 0, v: null }; const s = trendStats(list); return { n: s.n, v: s[key] }; };
  const pts = trendSeries(keys, span, pool, { min: 3 }), ref = P[P.length - 1].s[key];
  const dom = trendDomain(pts, ref, { minSpan: metricSpan(M, ref), floor: M.floor, ceil: M.ceil, zero: !!M.signs });
  const plot = `<section class="panel trend"><h2>Trend</h2>
    <p class="sub">Each dot is one day’s analysed battles. The line adds up the ${span} days up to each day, the same way as the tables below, so one odd day moves it less; it needs three battles, and typical values need five salvos. Days off the scale are arrows at the edge.</p>
    <div class="sessline"><select class="ctl" id="rp-tm" aria-label="Measure">${Object.entries(RP_TREND_METRICS).map(([k, m]) => opt(k, m.label, key)).join('')}</select>
      <div class="seg" role="group" aria-label="Days shown">${Object.entries(RP_RANGES).map(([k, l]) => `<button data-act="rp-trange" data-v="${k}" aria-pressed="${k === range}">${l}</button>`).join('')}</div></div>
    ${dom ? trendChart('rt', Object.assign({}, M, { pts, dom, span, ref: ref != null ? { v: ref, name: 'All analysed battles' } : null, when: dayLabel, today })) : `<p class="count">No battle in these ${int(N)} days has this measure.</p>`}
    ${dom && M.signs ? `<p class="count">Above zero is ${M.signs[0]}, below zero ${M.signs[1]}.</p>` : ''}</section>`;
  let h = head + plot
    + tbl('Battles', '', [['Battles', s => int(s.n)], ['Win rate', s => v(s.winRate, wrCell)], ['Avg damage', s => v(s.damage, int)], ['Survived', s => pc(s.survived)]])
    + tbl('Aim', 'Main battery. Typical values are the median over every salvo in the period, and need at least five salvos.', [
      ['Salvos', s => int(s.salvos)], ['Shell hits', s => pc(s.hitRate)],
      ['Centre on moving targets', s => v(s.lead, x => rpSigned(x, 'ahead', 'behind'))], ['From the target’s centre', s => mt(s.miss), true]])
    + tbl('Hit rate by range', 'Every main-battery salvo, by its range: to the ship it landed near, or to where it landed. These count the hits your client saw; the shell hits above come from the results screen.', RANGES.map(([lo, hi], i) => [hi > 50 ? `${lo} km and beyond` : `${lo} to ${hi} km`, s => s.range[i].shells ? `${share(s.range[i].hits, s.range[i].shells)} <small>of ${int(s.range[i].shells)}</small>` : dash]))
    + tbl('Turning targets', 'From the salvo review: salvos at targets that were turning when the guns fired, against targets holding a steady course.', [
      ['Salvos reviewed', s => int(s.reviewed)], ['At turning targets', s => pc(s.turnShare)],
      ['Miss, steady course', s => mt(s.steady)], ['Miss, turning', s => mt(s.turning)], ['Centre against the turn', s => v(s.inside, x => rpSigned(x, 'inside', 'outside')), true]])
    + tbl('Angling', 'Main-battery shells that hit you, by the direction they came from.', [
      ['Hits taken per battle', s => v(s.takenPer, x => dec(x, 1))], ['Angled, within 30°', s => pc(s.angled)], ['Broadside, 60° to 90°', s => pc(s.broad)],
      ['Enemy salvos fired while broadside', s => pc(s.incBroad), true], ['AP hits that did damage', s => pc(s.apDamaging), true]])
    + tbl('Positioning', '', [['Nearest spotted enemy', s => v(s.near, x => km(x))], ['Island between you and it', s => pc(s.cover)], ['Push toward the enemy spawn', s => pc(s.push)]]);

  const rows = [...trendDays(recs)].slice(0, 60).map(([d, s]) => `<tr><td>${dayLabel(d, true)}</td><td>${int(s.n)}</td><td>${pc(s.hitRate)}</td>
    <td>${v(s.lead, x => rpSigned(x, 'ahead', 'behind'))}</td><td class="wide">${mt(s.turning)}</td><td>${pc(s.broad)}</td><td class="wide">${pc(s.cover)}</td><td>${v(s.damage, int)}</td></tr>`).join('');
  h += `<section class="panel"><h2>Day by day</h2><table><thead><tr><th>Day</th><th>Battles</th><th>Shell hits</th><th>Centre on moving targets</th><th class="wide">Miss, turning</th><th>Hits taken broadside</th><th class="wide">Island cover</th><th>Avg damage</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  return h;
}

/* ---------- battle screen ---------- */
function rpView() {
  if (!RP.cur) return RP.tab === 'trends' ? rpTrendsView() : rpLibrary();
  const cur = RP.cur, m = cur.raw.meta, A = cur.P.get(RP.a), B = cur.P.get(RP.b);
  if (!A || !B) return rpLibrary();
  const opt = p => `<option value="${p.e}">${esc(pname(p))}, ${esc(pship(p))}${p.res ? ', ' + int(p.res.dmg) : ''}</option>`;
  const groups = sel => [['Recording player’s team', p => p.team === m.myTeam], ['Enemy team', p => p.team !== m.myTeam]]
    .map(([label, f]) => `<optgroup label="${label}">${cur.raw.players.filter(f).sort((x, y) => (y.res ? y.res.dmg : 0) - (x.res ? x.res.dmg : 0)).map(opt).join('')}</optgroup>`).join('')
    .replace(`value="${sel}"`, `value="${sel}" selected`);
  const head = `<p><button class="btn quiet" data-act="rp-back">All replays</button></p>
    <div class="who"><div><h1>${esc(m.mapName)}</h1>
      <p class="who-meta"><span>${esc(rpDate(m.date))}</span><span>${esc(m.mode === 'pvp' ? 'Random battle' : m.mode || 'Battle')}</span><span>Game ${esc(m.ver)}</span>${m.result ? `<span>${m.result === 'win' ? 'Won' : m.result === 'loss' ? 'Lost' : 'Drawn'} by the recording player</span>` : ''}</p></div></div>
    <div class="rp-pick">
      <label><span><i class="key ka"></i>Player A</span><select class="ctl" id="rp-a">${groups(RP.a)}</select></label>
      <label><span><i class="key kb"></i>Player B</span><select class="ctl" id="rp-b">${groups(RP.b)}</select></label>
    </div>
    <p class="count">A replay holds only what its recorder’s game client saw. Enemies vanish while unspotted, and shots are missing when the shooter was out of view.</p>`;
  return head + rpPositionSection(cur, A, B) + rpAimSection(cur, A, B) + rpReviewSection(cur, A, B) + rpAngleSection(cur, A, B) + rpScoreboard(cur);
}
const rpKey = (p, k) => `<i class="key ${k}"></i>${esc(p.name)}`;
function rpCompare(A, B, rows) {
  return `<table class="cmp"><thead><tr><th></th><th>${rpKey(A, 'ka')}</th><th>${rpKey(B, 'kb')}</th></tr></thead><tbody>${rows.filter(Boolean).map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</tbody></table>`;
}

/* positioning */
function rpPositionSection(cur, A, B) {
  const m = cur.raw.meta, pa = rpPosition(cur, A.e), pb = rpPosition(cur, B.e);
  const life = (p, x) => (x.died ? 'Sunk at ' : 'Survived, ') + clockOf(x.alive);
  const table = rpCompare(A, B, [
    ['Ship', esc(pship(A)), esc(pship(B))],
    ['Time in battle', life(A, pa), life(B, pb)],
    ['Average distance to nearest spotted enemy', km(pa.enemy), km(pb.enemy)],
    ['Closest approach to an enemy', km(pa.closest), km(pb.closest)],
    ...(rpMapOf(cur) ? [['Time with an island between it and the nearest spotted enemy', pa.cover != null ? pct(pa.cover, 0) : dash, pb.cover != null ? pct(pb.cover, 0) : dash]] : []),
    ['Average push toward the enemy spawn', pa.forward != null ? pct(pa.forward, 0) : dash, pb.forward != null ? pct(pb.forward, 0) : dash],
    ['Furthest push', pa.maxForward != null ? pct(pa.maxForward, 0) : dash, pb.maxForward != null ? pct(pb.maxForward, 0) : dash],
    ['Distance sailed', km(pa.sailed), km(pb.sailed)],
    ['First main-battery salvo', pa.firstShot != null ? clockOf(pa.firstShot) : dash, pb.firstShot != null ? clockOf(pb.firstShot) : dash],
  ]);
  const t = RP.t != null ? RP.t : m.end, mp = rpMapOf(cur);
  const fire = `<span><i class="lg shell"></i>Shells in flight (thin: secondary guns)</span><span><i class="lg torp"></i>Torpedo and its track</span><span><i class="lg boom"></i>Torpedo hit</span>
    <label class="check"><input type="checkbox" id="rp-shells"${RP.shells ? ' checked' : ''}> Shells</label><label class="check"><input type="checkbox" id="rp-torps"${RP.torps ? ' checked' : ''}> Torpedoes</label>`;
  const old = cur.raw.v < 4 ? ' This battle was analysed before torpedoes and secondary guns were recorded. Deck Log analyses such battles again by itself when their replay file is still in the replay folder; if this one’s file is elsewhere, add it again by hand.' : '';
  const sight = mp ? `<span><i class="lg sight"></i>Sightline from ${esc(A.name)} to an enemy</span><span><i class="lg sight blocked"></i>Island in the way</span>
    <label class="check"><input type="checkbox" id="rp-sight"${RP.sight ? ' checked' : ''}> Sightlines</label>` : '';
  const note = mp ? 'Islands come from your World of Warships install. A sightline counts as blocked when the straight line crosses land on the map; island height is not known, so a low rock counts the same as a mountain.'
    : 'Islands appear when the replay folder is inside a World of Warships install that has this map.';
  return `<section class="panel"><h2>Positioning</h2>
    <div class="rp-two"><div>
      ${rpMap(cur, A, B)}
      <div class="scrub"><button class="btn" type="button" id="rp-play" data-act="rp-play" aria-pressed="${RP.playing}">${RP.playing ? 'Pause' : 'Play'}</button>
        <select class="ctl" id="rp-speed" aria-label="Playback speed">${[5, 10, 20, 40].map(x => `<option value="${x}"${x === RP.speed ? ' selected' : ''}>${x}× speed</option>`).join('')}</select>
        <input type="range" id="rp-scrub" min="${Math.ceil(m.start)}" max="${Math.floor(m.end)}" step="2" value="${Math.round(t)}" aria-label="Battle time"><output id="rp-clock">${clockOf(t - m.start)}</output></div>
      <p class="legend"><span><i class="key ka"></i>${esc(A.name)}</span><span><i class="key kb"></i>${esc(B.name)}</span><span><i class="mk ally"></i>Same team as A</span><span><i class="mk foe"></i>Other team</span><span><i class="mk cap"></i>Capture area</span><span><i class="lg pr"></i>Next 20 s: curved if it keeps turning, dashed if it holds course</span>${sight}</p>
      <p class="legend">${fire}</p>
      <p class="count">Shells and torpedoes take the colour of A, of B, of A’s team (grey) or of the other team (red). A shell is drawn along the straight line from the gun to where the salvo landed, at an even pace; a torpedo follows the positions the replay recorded, and one whose end was not recorded is run out to its range.${old}</p>
      <p class="count">Push is how far along the line from the ship’s own spawn to the enemy spawn it sat: 0% at home, 100% at theirs. ${note}</p>
    </div><div>
      ${rpLine('dist', 'Distance to the nearest spotted enemy', 'km', [{ name: A.name, k: 'a', pts: pa.series }, { name: B.name, k: 'b', pts: pb.series }], m.end - m.start)}
      ${table}
    </div></div></section>`;
}
function rpMap(cur, A, B) {
  const m = cur.raw.meta, mp = rpMapOf(cur), W = rpSize(cur), X = x => ((x / W + 0.5) * 1000).toFixed(1), Y = z => ((0.5 - z / W) * 1000).toFixed(1);
  let g = '';
  for (let i = 1; i < 10; i++) g += `<line x1="${i * 100}" y1="0" x2="${i * 100}" y2="1000"/><line x1="0" y1="${i * 100}" x2="1000" y2="${i * 100}"/>`;
  let labels = '';
  for (let i = 0; i < 10; i++) labels += `<text x="${i * 100 + 50}" y="22" text-anchor="middle">${i + 1}</text><text x="10" y="${i * 100 + 56}">${'ABCDEFGHIJ'[i]}</text>`;
  const caps = cur.raw.caps.map(c => `<circle class="cap" cx="${X(c[0])}" cy="${Y(c[1])}" r="${(c[2] / W * 1000).toFixed(1)}"/>`).join('');
  const trail = (p, k) => {
    const tr = cur.raw.tracks[p.e] || [];
    let d = '', last = -99;
    for (let i = 0; i < tr.length; i += 4) { d += (tr[i] - last > 8 ? 'M' : 'L') + X(tr[i + 1]) + ' ' + Y(tr[i + 2]); last = tr[i]; }
    const s = tr.length ? `<circle class="start s${k}" cx="${X(tr[1])}" cy="${Y(tr[2])}" r="9"/>` : '';
    return `<path class="trail t${k}" d="${d}"/>${s}`;
  };
  return `<svg class="rp-map" viewBox="0 0 1000 1000" role="img" aria-label="Map of ${esc(m.mapName)} with the tracks of ${esc(A.name)} and ${esc(B.name)}">
    <rect class="sea" width="1000" height="1000"/>${mp ? `<image class="land" href="${mp.href}" width="1000" height="1000" preserveAspectRatio="none"/>` : ''}<g class="grid">${g}</g><g class="glab">${labels}</g>${caps}
    ${trail(B, 'b')}${trail(A, 'a')}<g id="rp-now">${rpNow(cur, A, B, RP.t != null ? RP.t : m.end)}</g></svg>`;
}
// Shells and torpedoes in the water at time t.
function rpFireNow(cur, A, B, t, X, Y) {
  const f1 = v => v.toFixed(1), side = o => o === A.e ? 'fa' : o === B.e ? 'fb' : (cur.P.get(o) || {}).team === A.team ? 'fal' : 'ffo';
  let h = '';
  if (RP.torps) for (const tp of cur.T) {
    if (tp.t0 > t) break;
    const p = tp.p, done = t >= tp.t1;
    if (t > tp.t1 + 4) continue;
    let d = 'M' + f1(X(p[1])) + ' ' + f1(Y(p[2])), x = p[1], z = p[2];
    for (let i = 3; i < p.length; i += 3) {
      const f = done || p[i] <= t ? 1 : (t - p[i - 3]) / (p[i] - p[i - 3]);
      x = p[i - 2] + (p[i + 1] - p[i - 2]) * f; z = p[i - 1] + (p[i + 2] - p[i - 1]) * f;
      d += 'L' + f1(X(x)) + ' ' + f1(Y(z));
      if (f < 1) break;
    }
    const c = side(tp.o), cx = f1(X(x)), cy = f1(Y(z));
    if (!done) h += `<path class="wake ${c}" d="${d}"/><circle class="torp ${c}" cx="${cx}" cy="${cy}" r="5"/>`;
    else if (tp.kind === 3) h += `<path class="boom ${c}" d="M${cx} ${cy}m-11 0h22m-11 -11v22m-8 -19l16 16m0 -16l-16 16"/>`;
  }
  if (RP.shells) {
    const F = cur.F, from = t - cur.flight - 2;
    let lo = 0, hi = F.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (F[mid].t < from) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < F.length && F[i].t <= t; i++) {
      const s = F[i], c = side(s.o), x0 = X(s.ox), y0 = Y(s.oz), x1 = X(s.lx), y1 = Y(s.lz);
      if (t > s.t1) {                                       // just landed: a ring that opens for two seconds
        if (!s.sec && t - s.t1 <= 2) h += `<circle class="splash ${c}" cx="${f1(x1)}" cy="${f1(y1)}" r="${f1(3 + (t - s.t1) * 5)}" opacity="${f1(1 - (t - s.t1) / 2)}"/>`;
        continue;
      }
      const len = Math.hypot(x1 - x0, y1 - y0) || 1, f = (t - s.t) / (s.t1 - s.t), g = Math.max(0, f - (s.sec ? 12 : 24) / len);
      h += `<path class="shell ${c}${s.sec ? ' sec' : ''}" d="M${f1(x0 + (x1 - x0) * g)} ${f1(y0 + (y1 - y0) * g)}L${f1(x0 + (x1 - x0) * f)} ${f1(y0 + (y1 - y0) * f)}"/>`;
    }
  }
  return h;
}
function rpNow(cur, A, B, t) {
  const W = rpSize(cur), X = x => (x / W + 0.5) * 1000, Y = z => (0.5 - z / W) * 1000, rpPosAt = rpPosLerp;      // ships glide between fixes here
  let h = '';
  const mp = rpMapOf(cur), me = RP.sight && mp && !(A.died != null && t > A.died) ? rpPosAt(cur.raw.tracks[A.e] || [], t, 6) : null;
  if (me) for (const p of cur.raw.players) {               // sightlines from A to every enemy whose position is known now
    if (p.team === A.team || (p.died != null && t > p.died)) continue;
    const q = rpPosAt(cur.raw.tracks[p.e] || [], t, 6);
    if (q) h += `<path class="sight${landBetween(mp, W, me, q) ? ' blocked' : ''}" d="M${X(me[0]).toFixed(1)} ${Y(me[1]).toFixed(1)}L${X(q[0]).toFixed(1)} ${Y(q[1]).toFixed(1)}"/>`;
  }
  for (const p of cur.raw.players) {
    if (p.e === A.e || p.e === B.e) continue;
    if (p.died != null && t > p.died) continue;
    const q = rpPosAt(cur.raw.tracks[p.e] || [], t, 6);
    if (!q) continue;
    const x = X(q[0]).toFixed(1), y = Y(q[1]).toFixed(1);
    h += p.team === A.team ? `<circle class="ally" cx="${x}" cy="${y}" r="7"><title>${esc(p.name)}, ${esc(pship(p))}</title></circle>`
      : `<rect class="foe" x="${(x - 6).toFixed(1)}" y="${(y - 6).toFixed(1)}" width="12" height="12" transform="rotate(45 ${x} ${y})"><title>${esc(p.name)}, ${esc(pship(p))}</title></rect>`;
  }
  h += rpFireNow(cur, A, B, t, X, Y);
  const shot = RP.shot;
  if (shot && Math.abs(t - shot.t) <= 2) h += `<path class="shotline" d="M${X(shot.ox).toFixed(1)} ${Y(shot.oz).toFixed(1)}L${X(shot.lx).toFixed(1)} ${Y(shot.lz).toFixed(1)}"/><circle class="shotend" cx="${X(shot.lx).toFixed(1)}" cy="${Y(shot.lz).toFixed(1)}" r="9"><title>Where the reviewed salvo landed</title></circle>`;
  for (const [p, k] of [[B, 'b'], [A, 'a']]) {       // where each ship is heading over the next 20 seconds
    if (p.died != null && t > p.died) continue;
    const tr = cur.raw.tracks[p.e] || [], now = rpPosAt(tr, t, 3), was = rpPosAt(tr, t - 4, 3);
    if (!now || !was) continue;
    const vx = (now[0] - was[0]) / 4, vz = (now[1] - was[1]) / 4, kn = Math.hypot(vx, vz) / (2.6854 / 30);
    if (kn < 3) continue;
    const om = ((now[2] - was[2] + 540) % 360 - 180) / 4, crs = Math.atan2(vx, vz) * 180 / Math.PI;
    const d = pts => pts.map((q, i) => (i ? 'L' : 'M') + X(q[0]).toFixed(1) + ' ' + Y(q[1]).toFixed(1)).join('');
    h += `<path class="pred p${k} straight" d="${d(rpTravel(now[0], now[1], crs, kn, 0, 0, 20, 20))}"/><path class="pred p${k}" d="${d(rpTravel(now[0], now[1], crs, kn, 0, om, 20, 1))}"/>`;
  }
  for (const [p, k] of [[B, 'b'], [A, 'a']]) {
    const tr = cur.raw.tracks[p.e] || [], dead = p.died != null && t > p.died;
    const q = rpPosAt(tr, dead ? p.died : t, dead ? 12 : 6);
    if (!q) continue;
    const x = X(q[0]).toFixed(1), y = Y(q[1]).toFixed(1);
    h += dead ? `<path class="sunk s${k}" d="M${x - 14} ${y - 14}l28 28m0 -28l-28 28"><title>${esc(p.name)} was sunk here</title></path>`
      : `<path class="ship s${k}" d="M0 -26L15 18L0 9L-15 18Z" transform="translate(${x} ${y}) rotate(${q[2]})"><title>${esc(p.name)}, ${esc(pship(p))}</title></path>`;
  }
  return h;
}

/* line chart with a crosshair readout */
function rpLine(id, title, unit, series, span) {
  const W = 520, H = 230, L = 40, Rr = 12, T = 12, Bm = 30;
  const all = series.flatMap(s => s.pts);
  if (!all.length) return `<div class="chart"><h3>${title}</h3><p class="count">No spotted enemies near either ship.</p></div>`;
  const ymax = Math.max(5, Math.ceil(Math.max(...all.map(p => p[1])) / 5) * 5), xmax = Math.max(60, span);
  const X = t => L + t / xmax * (W - L - Rr), Y = v => T + (1 - v / ymax) * (H - T - Bm);
  let grid = '';
  for (let v = 0; v <= ymax; v += ymax / 5) grid += `<line class="gl" x1="${L}" x2="${W - Rr}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
  for (let t = 0; t <= xmax; t += 300) grid += `<text class="tick" x="${X(t)}" y="${H - 8}" text-anchor="middle">${clockOf(t)}</text>`;
  const paths = series.map(s => {
    let d = '', last = -99;
    for (const p of s.pts) { d += (p[0] - last > 20 ? 'M' : 'L') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1); last = p[0]; }
    return `<path class="ln l${s.k}" d="${d}"/>`;
  }).join('');
  RP.charts[id] = { series, xmax, L, R: W - Rr, W, unit };
  return `<div class="chart"><h3>${title}</h3>
    <p class="legend">${series.map(s => `<span><i class="key k${s.k}"></i>${esc(s.name)}</span>`).join('')}<span class="unit">${unit}, by battle time</span></p>
    <p class="readout" id="ro-${id}">Move over the chart to read both ships at one moment.</p>
    <svg class="lc" data-chart="${id}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}">${grid}${paths}<line class="cross" id="cx-${id}" y1="${T}" y2="${H - Bm}" x1="-10" x2="-10"/><rect class="hit" x="${L}" y="${T}" width="${W - L - Rr}" height="${H - T - Bm}"/></svg></div>`;
}
function rpHover(svg, clientX) {
  const c = RP.charts[svg.dataset.chart];
  if (!c) return;
  const box = svg.getBoundingClientRect(), x = (clientX - box.left) / box.width * c.W;
  const t = Math.max(0, Math.min(c.xmax, (x - c.L) / (c.R - c.L) * c.xmax));
  const line = $('#cx-' + svg.dataset.chart), ro = $('#ro-' + svg.dataset.chart);
  const px = c.L + t / c.xmax * (c.R - c.L);
  line.setAttribute('x1', px); line.setAttribute('x2', px);
  ro.textContent = '';
  const time = document.createElement('b'); time.textContent = clockOf(t); ro.append(time);
  for (const s of c.series) {
    let best = null;
    for (const p of s.pts) if (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
    const span = document.createElement('span'), key = document.createElement('i');
    key.className = 'key k' + s.k;
    const val = document.createElement('b'); val.textContent = best && Math.abs(best[0] - t) <= 20 ? best[1].toFixed(1) + ' ' + c.unit : 'no enemy in view';
    span.append(key, val, ' ' + s.name); ro.append(span);
  }
}

/* aim */
function rpScatterLimit(a, b) {          // one scale for both players, tight enough to show the pattern
  const sets = [a.T, b.T].filter(t => t.length >= 4);
  if (!sets.length) return 300;
  const inside = (t, l) => t.filter(s => Math.abs(s.side) <= l && Math.abs(s.long) <= l).length >= t.length * 0.8;
  return [150, 300, 450, 900].find(l => sets.every(t => inside(t, l))) || 900;
}
function rpScatter(aim, k, name, start, lim) {
  const S = 300, C = S / 2, sc = (C - 6) / lim;
  const pts = aim.T.filter(s => Math.abs(s.side) <= lim && Math.abs(s.long) <= lim);
  const off = aim.T.length - pts.length;
  let rings = '';
  for (const r of [lim / 3, lim * 2 / 3, lim]) rings += `<circle class="gl" cx="${C}" cy="${C}" r="${(r * sc).toFixed(1)}"/><text class="tick" x="${(C + r * sc * 0.71 + 3).toFixed(1)}" y="${(C - r * sc * 0.71 - 2).toFixed(1)}">${Math.round(r)} m</text>`;
  const dots = pts.map(s => {
    const x = (C + s.side * sc).toFixed(1), y = (C - s.long * sc).toFixed(1);
    return `<g><circle class="hitarea" cx="${x}" cy="${y}" r="11"/><circle class="dot d${k}${s.hits ? '' : ' miss'}" cx="${x}" cy="${y}" r="4.5"/><title>At ${clockOf(s.t - start)}, ${(s.rng / 1000).toFixed(1)} km, ${s.hits} of ${s.n} shells hit. Landed ${rpSigned(s.long, 'long', 'short')}, ${rpSigned(s.side, 'right', 'left')}.</title></g>`;
  }).join('');
  return `<figure class="scat"><figcaption><i class="key k${k}"></i>${esc(name)}</figcaption>
    <svg viewBox="0 0 ${S} ${S}" role="img" aria-label="Where ${esc(name)}’s salvos landed around the target">${rings}
      <line class="ax" x1="${C}" y1="0" x2="${C}" y2="${S}"/><line class="ax" x1="0" y1="${C}" x2="${S}" y2="${C}"/>
      <text class="tick" x="${C - 5}" y="${S - 4}" text-anchor="end">short</text><text class="tick" x="${C - 5}" y="11" text-anchor="end">long</text>
      ${dots}<rect class="tgt" x="${C - 4}" y="${C - 4}" width="8" height="8"/></svg>
    <p class="count">${pts.length ? `${pts.length} salvo${pts.length === 1 ? '' : 's'}${off ? `, ${off} more landed over ${lim} m away` : ''}` : 'No salvos with a visible target.'}</p></figure>`;
}
function rpAimSection(cur, A, B) {
  const a = rpAim(cur, A.e), b = rpAim(cur, B.e), lim = rpScatterLimit(a, b);
  const mtr = v => v != null ? int(v) + ' m' : dash;
  const rate = x => x.hitRate != null ? pct(x.hitRate, 0) + (x.official ? '' : ' <small>seen</small>') : dash;
  const lead = x => x.lead != null ? rpSigned(x.lead, 'ahead', 'behind') : (x.nMoving ? `<small>only ${x.nMoving} salvos</small>` : dash);
  const rows = [
    ['Main-battery salvos seen', int(a.salvos), int(b.salvos)],
    ['Shells that hit a ship', rate(a), rate(b)],
    ['Typical firing range', km(a.range), km(b.range)],
    ['Salvo centre on moving targets', lead(a), lead(b)],
    ['Salvo centre in range', a.long != null ? rpSigned(a.long, 'long', 'short') : dash, b.long != null ? rpSigned(b.long, 'long', 'short') : dash],
    ['Typical distance from target centre', a.miss != null ? int(a.miss) + ' m' : dash, b.miss != null ? int(b.miss) + ' m' : dash],
    ['Salvos fired at a turning target', a.reviewN ? `${share(a.turnN, a.reviewN)} <small>${a.turnN}</small>` : dash, b.reviewN ? `${share(b.turnN, b.reviewN)} <small>${b.turnN}</small>` : dash],
    ['Typical miss, target on a steady course', mtr(a.missSteady), mtr(b.missSteady)],
    ['Typical miss, target turning', mtr(a.missTurn), mtr(b.missTurn)],
    ['Turning targets: a hold-course lead was off by', mtr(a.straightOff), mtr(b.straightOff)],
    ['Turning targets: a turn-aware lead was off by', mtr(a.turnOff), mtr(b.turnOff)],
    ['Turning targets: salvo centre fell', a.inside != null ? rpSigned(a.inside, 'inside the turn', 'outside the turn') : dash, b.inside != null ? rpSigned(b.inside, 'inside the turn', 'outside the turn') : dash],
  ].concat(RANGES.map(([lo, hi], i) => {
    const f = g => g.shells ? `${share(g.hits, g.shells)} <small>of ${int(g.shells)}</small>` : dash;
    return [`Hits at ${hi > 50 ? lo + ' km and beyond' : lo + ' to ' + hi + ' km'}`, f(a.byRange[i]), f(b.byRange[i])];
  }));
  const say = (p, x) => x.lead == null ? '' : `${esc(p.name)}’s salvos centre ${rpSigned(x.lead, 'ahead of', 'behind')} moving targets${Math.abs(x.lead) >= 60 ? (x.lead < 0 ? ', which points to too little lead' : ', which points to too much lead') : ''}.`;
  return `<section class="panel"><h2>Aim</h2>
    <p class="sub">Each dot is one main-battery salvo, placed where its shells landed relative to the ship they were aimed at, seen from the shooter. The square is the target’s centre. Filled dots hit at least once.</p>
    <div class="rp-two"><div class="scats">${rpScatter(a, 'a', A.name, cur.raw.meta.start, lim)}${rpScatter(b, 'b', B.name, cur.raw.meta.start, lim)}</div>
    <div>${rpCompare(A, B, rows)}<p class="count">${[say(A, a), say(B, b)].filter(Boolean).join(' ')} Ahead and behind are measured along the target’s course at the moment the shells arrived, for targets that were under way.</p></div></div></section>`;
}

/* salvo review: one salvo, with where the target was heading */
function rpReviewList(cur) {
  const e = RP.rv.who === 'b' ? RP.b : RP.a;
  let list = cur.S.filter(s => s.o === e && !s.sec && s.T != null);
  if (RP.rv.filter === 'turn') list = list.filter(turning);
  else if (RP.rv.filter === 'miss') list = list.filter(s => !s.hits);
  return list;
}
function rpReviewSection(cur, A, B) {
  const f = RP.rv.filter, opt = (v, l) => `<option value="${v}"${f === v ? ' selected' : ''}>${l}</option>`;
  return `<section class="panel" id="rp-review"><h2>Salvo review</h2>
    <p class="sub">One salvo at a time. The drawing shows the target when the guns fired, the path it really took while the shells were in the air, where it would have been had it held its course and speed, and where its turn was taking it. Compare those with where the shells fell.</p>
    <div class="rv-ctl">
      <div class="seg" role="group" aria-label="Whose salvos"><button data-act="rv-who" data-v="a" aria-pressed="${RP.rv.who === 'a'}">${esc(A.name)}</button><button data-act="rv-who" data-v="b" aria-pressed="${RP.rv.who === 'b'}">${esc(B.name)}</button></div>
      <select class="ctl" id="rv-filter" aria-label="Which salvos">${opt('all', 'All salvos')}${opt('turn', 'Target was turning')}${opt('miss', 'Complete misses')}</select>
    </div>
    <div id="rv-body">${rpReviewBody(cur)}</div></section>`;
}
function rpReviewBody(cur) {          // the slider stays in place while its content is redrawn, so it can be dragged
  const n = rpReviewList(cur).length;
  RP.rv.i = Math.max(0, Math.min(n - 1, RP.rv.i));
  return `${n ? `<div class="rv-nav"><button class="btn" data-act="rv-step" data-v="-1">Previous</button>
      <input type="range" id="rv-slider" min="0" max="${n - 1}" value="${RP.rv.i}" aria-label="Salvo"${n < 2 ? ' disabled' : ''}>
      <button class="btn" data-act="rv-step" data-v="1">Next</button></div>` : ''}<div id="rv-content">${rpReviewContent(cur)}</div>`;
}
function rpReviewContent(cur) {
  const list = rpReviewList(cur), k = RP.rv.who === 'b' ? 'b' : 'a', who = cur.P.get(k === 'b' ? RP.b : RP.a);
  if (!list.length) { RP.shot = null; return `<p class="count">No main-battery salvos to show for ${esc(who.name)} with this filter. A salvo needs a visible target to be reviewed.</p>`; }
  RP.rv.i = Math.max(0, Math.min(list.length - 1, RP.rv.i));
  const s = list[RP.rv.i], m = cur.raw.meta, tg = cur.P.get(s.tg);
  RP.shot = s;
  const eS = gap(s.slx, s.slz, s.ax, s.az), eT = gap(s.tlx, s.tlz, s.ax, s.az), travel = gap(s.px, s.pz, s.ax, s.az), tn = turning(s), ins = insideTurn(s);
  const side = v => v > 0 ? 'starboard' : 'port';
  const rows = [
    ['Target', `${esc(tg ? pname(tg) : 'Ship')}, ${esc(tg ? pship(tg) : '')}`],
    ['Range', km(s.rng / 1000)],
    ['Shell flight time', s.T.toFixed(1) + ' s'],
    ['Muzzle velocity', s.v0 ? int(s.v0) + ' m/s' : dash],
    ['Target speed', `${s.kn.toFixed(1)} kn${Math.abs(s.acc) >= 0.3 ? `, ${s.acc > 0 ? 'gaining' : 'losing'} ${Math.abs(s.acc).toFixed(1)} kn a second` : ''}`],
    ['Course and heading', `${(s.crs + 360) % 360}\u00B0 and ${(s.hd + 360) % 360}\u00B0`],
    ['Turn rate', Math.abs(s.om) < 0.3 ? 'none' : `${Math.abs(s.om).toFixed(1)}\u00B0 a second to ${side(s.om)}`],
    ['Rudder', s.rud ? `${Math.abs(s.rud)}\u00B0 to ${side(s.rud)}` : 'amidships'],
    ['Target moved during the flight', int(travel) + ' m'],
    ['Hold-course lead point to the ship', int(eS) + ' m'],
    ['Turn-aware lead point to the ship', int(eT) + ' m'],
    ['Salvo centre to the ship', int(s.miss) + ' m'],
    ['Shells that hit', `${s.hits} of ${s.n}`],
  ];
  const verdict = [
    tn ? `The target was turning to ${side(s.om || s.rud)}${Math.abs(s.om) >= 0.3 ? ` at ${Math.abs(s.om).toFixed(1)}\u00B0 a second` : ''}${s.rud ? ` with ${Math.abs(s.rud)}\u00B0 of rudder on` : ''}.` : 'The target was holding a steady course.',
    `It moved ${int(travel)} m while the shells flew for ${s.T.toFixed(1)} s.`,
    tn ? `Leading it as if it would hold course lands ${int(eS)} m from where it really was; allowing for the turn, ${int(eT)} m.` : `Leading it on its course and speed lands ${int(eS)} m from where it really was.`,
    `The salvo centred ${int(s.miss)} m from the ship${tn && Math.abs(ins) >= 25 ? `, on the ${ins > 0 ? 'inside' : 'outside'} of the turn` : ''}, and ${s.hits ? `${s.hits} of ${s.n} shells hit` : 'every shell missed'}.`,
  ].join(' ');
  return `<p class="rv-title"><b>Salvo ${RP.rv.i + 1} of ${list.length}</b> at ${clockOf(s.t - m.start)} <button class="btn quiet" data-act="rv-map">Show this moment on the map</button></p>
    <div class="rp-two"><div>${rpSalvoFigure(s, k, tg)}
      <p class="legend"><span><i class="lg hull0"></i>Target when the guns fired</span><span><i class="lg hull1"></i>Target when the shells arrived</span><span><i class="lg path"></i>Its real path</span>
        <span><i class="lg sq"></i>Had it held course and speed</span><span><i class="lg dm"></i>Had it kept turning as it was</span><span><i class="lg sh k${k}"></i>Shell, filled if it hit</span><span><i class="lg cx"></i>Salvo centre</span></p></div>
    <div><table class="cmp one"><tbody>${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</tbody></table><p class="count">${verdict}</p>
      <p class="count">The turn-aware point holds the turn rate the ship had when the guns fired, and its change of speed for three seconds. The rudder angle comes from the replay and is shown for reference: steering the prediction by it tested worse than the turn rate the ship was already showing.</p></div></div>`;
}
function rpSalvoFigure(s, k, tg) {
  const S = 520, shells = [];
  for (let i = 0; i < s.sh.length; i += 3) shells.push([s.lx + s.sh[i] / 30, s.lz + s.sh[i + 1] / 30, s.sh[i + 2]]);
  const real = [[s.px, s.pz]];
  for (let i = 0; i < s.path.length; i += 2) real.push([s.px + s.path[i], s.pz + s.path[i + 1]]);
  real.push([s.ax, s.az]);
  const arc = rpTravel(s.px, s.pz, s.crs, s.kn, s.acc, s.om, s.T, 0.5);
  const all = real.concat(shells, [[s.slx, s.slz], [s.tlx, s.tlz], [s.lx, s.lz]]);
  const xs = all.map(p => p[0]), zs = all.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const hullM = { DD: 120, CA: 190, BB: 240, CV: 260, SS: 90 }[tg && tg.cls] || 180;      // typical hull length for the class
  const room = hullM / 30 * 1.5 + 6;                                                      // keep both hulls and the labels inside the frame
  const span = Math.max(16, Math.max(...xs) - Math.min(...xs) + room, Math.max(...zs) - Math.min(...zs) + room), u = S / span;
  const X = x => ((x - cx) * u + S / 2).toFixed(1), Y = z => (S / 2 - (z - cz) * u).toFixed(1);
  const line = pts => pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]) + ' ' + Y(p[1])).join('');
  const len = hullM / 30 * u, w = len / 7;
  const hull = (x, z, deg, cls) => `<path class="${cls}" transform="translate(${X(x)} ${Y(z)}) rotate(${deg})" d="M0 ${(-len / 2).toFixed(1)}C${w.toFixed(1)} ${(-len / 4).toFixed(1)} ${w.toFixed(1)} ${(len / 3).toFixed(1)} ${(w * 0.6).toFixed(1)} ${(len / 2).toFixed(1)}L${(-w * 0.6).toFixed(1)} ${(len / 2).toFixed(1)}C${(-w).toFixed(1)} ${(len / 3).toFixed(1)} ${(-w).toFixed(1)} ${(-len / 4).toFixed(1)} 0 ${(-len / 2).toFixed(1)}Z"/>`;
  const bar = [50, 100, 200, 500, 1000].reduce((b, m) => Math.abs(m / 30 * u - 90) < Math.abs(b / 30 * u - 90) ? m : b, 50), barPx = bar / 30 * u;
  const phi = Math.atan2(s.ox - s.ax, s.oz - s.az), ex = S / 2 + (S / 2 - 22) * Math.sin(phi), ey = S / 2 - (S / 2 - 22) * Math.cos(phi);
  const sx = +X(s.slx), sy = +Y(s.slz), tx = +X(s.tlx), ty = +Y(s.tlz), lx = +X(s.lx), ly = +Y(s.lz);
  const mp = RP.cur && rpMapOf(RP.cur), MW = mp ? rpSize(RP.cur) : 0;
  const land = mp ? `<image class="land" href="${mp.href}" x="${X(-MW / 2)}" y="${Y(MW / 2)}" width="${(MW * u).toFixed(1)}" height="${(MW * u).toFixed(1)}" preserveAspectRatio="none"/>` : '';
  return `<svg class="rv-fig" viewBox="0 0 ${S} ${S}" role="img" aria-label="Salvo at ${(s.rng / 1000).toFixed(1)} km: target path, predicted positions and shell landings">
    <rect class="sea" width="${S}" height="${S}"/>${land}
    <path class="lead" d="M${X(s.px)} ${Y(s.pz)}L${sx} ${sy}"/><path class="lead" d="${line(arc)}"/>
    <path class="real" d="${line(real)}"/>
    ${hull(s.px, s.pz, s.hd, 'hull0')}${hull(s.ax, s.az, s.ahd, 'hull1')}
    <rect class="mk-sq" x="${sx - 6}" y="${sy - 6}" width="12" height="12"><title>Had it held course and speed</title></rect>
    <rect class="mk-sq" x="${tx - 6}" y="${ty - 6}" width="12" height="12" transform="rotate(45 ${tx} ${ty})"><title>Had it kept turning as it was</title></rect>
    ${shells.map(p => `<circle class="dot d${k}${p[2] ? '' : ' miss'}" cx="${X(p[0])}" cy="${Y(p[1])}" r="4.5"><title>${p[2] ? 'Hit' : 'Miss'}</title></circle>`).join('')}
    <path class="cx halo" d="M${lx - 9} ${ly}h18M${lx} ${ly - 9}v18"/><path class="cx" d="M${lx - 9} ${ly}h18M${lx} ${ly - 9}v18"/>
    <g transform="translate(${ex.toFixed(1)} ${ey.toFixed(1)}) rotate(${(phi * 180 / Math.PI + 180).toFixed(1)})"><path class="from" d="M0 -12L7 4L0 0L-7 4Z"/></g>
    <text class="tick" x="${Math.max(70, Math.min(S - 70, ex)).toFixed(1)}" y="${(ey > S / 2 ? ey - 16 : ey + 28).toFixed(1)}" text-anchor="middle">shells came from here</text>
    <path class="scale" d="M16 ${S - 18}h${barPx.toFixed(1)}M16 ${S - 23}v10M${(16 + barPx).toFixed(1)} ${S - 23}v10"/><text class="tick" x="${(22 + barPx).toFixed(1)}" y="${S - 14}">${bar} m</text>
    <text class="tick" x="${S - 12}" y="${S - 14}" text-anchor="end">north is up</text></svg>`;
}

/* angling */
function rpRose(ang, k, name) {
  const S = 260, C = S / 2, max = Math.max(1, ...ang.sectors), R0 = 26, R1 = 94;
  const arc = (r, a0, a1) => { const p = a => [C + r * Math.sin(a), C - r * Math.cos(a)]; const [x0, y0] = p(a0), [x1, y1] = p(a1); return [x0, y0, x1, y1]; };
  let wedges = '';
  ang.sectors.forEach((n, i) => {
    if (!n) return;
    const a0 = (i * 30 - 13.5) * Math.PI / 180, a1 = (i * 30 + 13.5) * Math.PI / 180, r = R0 + (R1 - R0) * n / max;
    const [ix0, iy0, ix1, iy1] = arc(R0, a0, a1), [ox0, oy0, ox1, oy1] = arc(r, a0, a1);
    const from = i === 0 ? 'dead ahead' : i === 6 ? 'dead astern' : `${i * 30 > 180 ? 360 - i * 30 : i * 30}° off the bow to ${i * 30 > 180 ? 'port' : 'starboard'}`;
    wedges += `<path class="wedge w${k}" d="M${ix0.toFixed(1)} ${iy0.toFixed(1)}L${ox0.toFixed(1)} ${oy0.toFixed(1)}A${r} ${r} 0 0 1 ${ox1.toFixed(1)} ${oy1.toFixed(1)}L${ix1.toFixed(1)} ${iy1.toFixed(1)}A${R0} ${R0} 0 0 0 ${ix0.toFixed(1)} ${iy0.toFixed(1)}Z"><title>${n} hit${n === 1 ? '' : 's'} from ${from}</title></path>`;
  });
  return `<figure class="scat"><figcaption><i class="key k${k}"></i>${esc(name)}</figcaption>
    <svg viewBox="0 0 ${S} ${S}" role="img" aria-label="Directions ${esc(name)} was hit from, relative to the bow">
      <circle class="gl" cx="${C}" cy="${C}" r="${R1}"/><circle class="gl" cx="${C}" cy="${C}" r="${(R0 + R1) / 2}"/>
      ${wedges}<path class="hull" d="M${C} ${C - 22}C${C + 8} ${C - 10} ${C + 7} ${C + 12} ${C + 5} ${C + 21}L${C - 5} ${C + 21}C${C - 7} ${C + 12} ${C - 8} ${C - 10} ${C} ${C - 22}Z"/>
      <text class="tick" x="${C}" y="11" text-anchor="middle">bow</text><text class="tick" x="${C}" y="${S - 3}" text-anchor="middle">stern</text>
      <text class="tick" x="${S - 2}" y="${C + 4}" text-anchor="end">beam</text><text class="tick" x="2" y="${C + 4}">beam</text></svg>
    <p class="count">${ang.n ? `${ang.n} shell hit${ang.n === 1 ? '' : 's'} taken. Longest spoke: ${max}.` : 'No shell hits seen on this ship.'}</p></figure>`;
}
function rpAngleSection(cur, A, B) {
  const a = rpAngle(cur, A.e), b = rpAngle(cur, B.e);
  const part = (x, i) => x.n ? `${share(x.buckets[i], x.n)} <small>${x.buckets[i]}</small>` : dash;
  const inc = (x, i) => x.inc ? `${share(x.incB[i], x.inc)} <small>${x.incB[i]}</small>` : dash;
  const apRow = (x, i) => { const g = x.ap[i]; return g.n ? `${g.dmg} damaging, ${g.bounce} bounced, ${g.over} overpen` : dash; };
  const rows = [
    ['Shell hits taken', int(a.n), int(b.n)],
    ['Taken angled, within 30° of bow or stern', part(a, 0), part(b, 0)],
    ['Taken at 30° to 60°', part(a, 1), part(b, 1)],
    ['Taken broadside, 60° to 90°', part(a, 2), part(b, 2)],
    ['Enemy salvos aimed at the ship', int(a.inc), int(b.inc)],
    ['of those, fired while it was broadside', inc(a, 2), inc(b, 2)],
    (a.apN || b.apN) ? ['Armour-piercing hits while angled', apRow(a, 0), apRow(b, 0)] : null,
    (a.apN || b.apN) ? ['Armour-piercing hits at 30° to 60°', apRow(a, 1), apRow(b, 1)] : null,
    (a.apN || b.apN) ? ['Armour-piercing hits while broadside', apRow(a, 2), apRow(b, 2)] : null,
  ];
  const say = (p, x) => x.n >= 10 ? `${esc(p.name)} took ${share(x.buckets[2], x.n)} of hits broadside.` : '';
  return `<section class="panel"><h2>Angling</h2>
    <p class="sub">Each spoke counts main-battery shells that struck the ship, by the direction they came from relative to its bow. Long spokes on the beam mean the ship was showing its side.</p>
    <div class="rp-two"><div class="scats">${rpRose(a, 'a', A.name)}${rpRose(b, 'b', B.name)}</div>
    <div>${rpCompare(A, B, rows)}<p class="count">${[say(A, a), say(B, b)].filter(Boolean).join(' ')} Damaging means a penetration or citadel; bounced means a ricochet or a shatter. A shell counts as armour-piercing when its ammunition type produced one of those results in this battle, so high-explosive hits are left out of those rows.</p></div></div></section>`;
}

/* everyone in the battle */
function rpScoreboard(cur) {
  const m = cur.raw.meta, hasRes = cur.raw.players.some(p => p.res);
  const rows = cur.raw.players.map(p => ({ p, aim: rpAim(cur, p.e), ang: rpAngle(cur, p.e) }))
    .sort((x, y) => hasRes ? (y.p.res ? y.p.res.dmg : 0) - (x.p.res ? x.p.res.dmg : 0) : y.aim.shells - x.aim.shells);
  const body = rows.map(({ p, aim, ang }) => `<tr class="row${p.e === RP.a ? ' isa' : p.e === RP.b ? ' isb' : ''}" data-act="rp-setb" data-v="${p.e}" tabindex="0">
      <td class="ship"><span class="shipline"><span class="cls">${p.cls || '?'}</span><span class="nm">${esc(pname(p))}</span></span><small>${esc(pship(p))}, ${p.team === m.myTeam ? 'recorder’s team' : 'enemy'}</small></td>
      <td>${p.res ? int(p.res.dmg) : dash}</td><td class="wide">${p.res ? p.res.kills : dash}</td>
      <td>${aim.hitRate != null ? pct(aim.hitRate, 0) : dash}</td>
      <td class="wide">${aim.lead != null ? rpSigned(aim.lead, 'ahead', 'behind') : dash}</td>
      <td>${ang.n >= 5 ? share(ang.buckets[2], ang.n) + ` <small>of ${ang.n}</small>` : dash}</td></tr>`).join('');
  return `<section class="panel"><h2>Everyone in the battle</h2><p class="sub">Click a row to make that player B.${hasRes ? '' : ' Damage is missing because the recording stopped before the results screen.'}</p>
    <table class="rp-sb"><thead><tr><th>Player</th><th>Damage</th><th class="wide">Kills</th><th>Shell hits</th><th class="wide">Lead</th><th>Hits taken broadside</th></tr></thead><tbody>${body}</tbody></table></section>`;
}

/* ---------- playing the battle on the map ---------- */
let rpRaf = 0, rpTick = 0;
function rpShowTime() {
  const cur = RP.cur, g = $('#rp-now');
  if (!cur || !g) return false;
  g.innerHTML = rpNow(cur, cur.P.get(RP.a), cur.P.get(RP.b), RP.t != null ? RP.t : cur.raw.meta.end);
  return true;
}
function rpPlay(on) {
  cancelAnimationFrame(rpRaf);
  RP.playing = !!on && !!RP.cur;
  const b = $('#rp-play');
  if (b) { b.textContent = RP.playing ? 'Pause' : 'Play'; b.setAttribute('aria-pressed', RP.playing); }
  if (!RP.playing) return;
  const m = RP.cur.raw.meta;
  if (RP.t == null || RP.t >= m.end - 1) RP.t = m.start;         // at the end: start over
  rpTick = 0; rpRaf = requestAnimationFrame(rpFrame);
}
function rpFrame(now) {
  const cur = RP.cur;
  if (!RP.playing || !cur || state.view !== 'replays') { RP.playing = false; return; }
  const m = cur.raw.meta, dt = rpTick ? Math.min(0.1, (now - rpTick) / 1000) : 0;
  rpTick = now;
  RP.t = Math.min(m.end, RP.t + dt * RP.speed);
  if (!rpShowTime()) { RP.playing = false; return; }
  const sc = $('#rp-scrub'), ck = $('#rp-clock');
  if (sc) sc.value = RP.t;
  if (ck) ck.textContent = clockOf(RP.t - m.start);
  if (RP.t >= m.end) return rpPlay(false);
  rpRaf = requestAnimationFrame(rpFrame);
}

/* ---------- wiring ---------- */
async function rpOpenId(id) {
  const a = await DB.get('rp:' + id);
  if (rpKnown(a)) rpOpen(a); else { RP.list = RP.list.filter(x => x.id !== id); await DB.set('rp:index', RP.list); render(); }
}
async function rpSample() {
  RP.errors = []; RP.pending = 1; RP.status = 'Loading the sample battle'; rpStatus();
  try {
    const r = await fetch('replay/sample.json');
    if (!r.ok) throw new Error('missing');
    const a = await r.json();
    RP.pending = 0; RP.status = '';
    rpOpen(a);
  } catch (e) { RP.pending = 0; RP.errors = ['The sample battle (replay/sample.json) is missing from this installation.']; rpStatus(); }
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-act^="rp-"],[data-act^="rv-"],[data-act="view"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v;
  if (act === 'view') setView(v);
  else if (act === 'rp-add') $('#rp-file').click();
  else if (act === 'rp-sample') rpSample();
  else if (act === 'rp-folder') DESK.chooseFolder().then(async s => { RP.desk.folder = s.folder; RP.desk.note = ''; await rpDeskRefresh(); rpDeskUpgrade(); });
  else if (act === 'rp-import') rpDeskImport(rpDeskWaiting().slice(0, v === 'all' ? Infinity : 10), false);
  else if (act === 'rp-stop') { if (RP.desk.queued.size) { RP.desk.stop = true; render(); } }
  else if (act === 'rp-tab') { RP.tab = v === 'trends' ? 'trends' : 'list'; LS.set('rpTab', RP.tab); render(); }
  else if (act === 'rp-trange') { RP.trend.range = v; LS.set('rpRange', v); render(); }
  else if (act === 'rp-back') { RP.playing = false; RP.cur = null; render(); }
  else if (act === 'rp-play') rpPlay(!RP.playing);
  else if (act === 'rp-open') rpOpenId(v);
  else if (act === 'rp-del') {
    e.stopPropagation();
    const gone = RP.list.find(x => x.id === v);
    RP.list = RP.list.filter(x => x.id !== v); DB.set('rp:index', RP.list); DB.del('rp:' + v); DB.del('rp:tr:' + v);
    if (RP.trends) RP.trends.delete(v);
    if (gone) rpDismiss(gone.file, true);
    render();
  }
  else if (act === 'rv-who') { RP.rv.who = v; RP.rv.i = 0; render(); $('#rp-review').scrollIntoView({ block: 'start' }); }
  else if (act === 'rv-step') { RP.rv.i += +v; rpReviewRefresh(false); }
  else if (act === 'rv-map') { if (RP.shot) { RP.t = Math.round(RP.shot.t / 2) * 2; const sc = $('#rp-scrub'); sc.value = RP.t; sc.dispatchEvent(new Event('input', { bubbles: true })); $('.rp-map').scrollIntoView({ block: 'center' }); } }
  else if (act === 'rp-setb') { if (+v !== RP.a) { RP.b = +v; render(); const el = $('#rp-b'); if (el) el.scrollIntoView({ block: 'center' }); } }
});
document.addEventListener('change', e => {
  if (e.target.id === 'rp-a') { RP.a = +e.target.value; render(); }
  else if (e.target.id === 'rp-b') { RP.b = +e.target.value; render(); }
  else if (e.target.id === 'rp-auto') { RP.desk.auto = e.target.checked; DESK.setAuto(RP.desk.auto); }
  else if (e.target.id === 'rp-tw') { Object.assign(RP.trend, { who: e.target.value, cls: '', ship: '' }); render(); }
  else if (e.target.id === 'rp-tc') { Object.assign(RP.trend, { cls: e.target.value, ship: '' }); render(); }
  else if (e.target.id === 'rp-ts') { Object.assign(RP.trend, { ship: e.target.value }); render(); }
  else if (e.target.id === 'rp-tm') { RP.trend.metric = e.target.value; LS.set('rpMetric', RP.trend.metric); render(); }
  else if (e.target.id === 'rp-sight' && RP.cur) { RP.sight = e.target.checked; rpShowTime(); }
  else if (e.target.id === 'rp-shells' && RP.cur) { RP.shells = e.target.checked; LS.set('rpShells', RP.shells); rpShowTime(); }
  else if (e.target.id === 'rp-torps' && RP.cur) { RP.torps = e.target.checked; LS.set('rpTorps', RP.torps); rpShowTime(); }
  else if (e.target.id === 'rp-speed') { RP.speed = +e.target.value || 10; LS.set('rpSpeed', RP.speed); }
  else if (e.target.id === 'rv-filter') { RP.rv.filter = e.target.value; RP.rv.i = 0; rpReviewRefresh(true); }
  else if (e.target.id === 'rp-file') { rpAddFiles(e.target.files); e.target.value = ''; }
});
function rpReviewRefresh(whole) {
  if (!RP.cur) return;
  if (whole) { const el = $('#rv-body'); if (el) el.innerHTML = rpReviewBody(RP.cur); return; }
  const el = $('#rv-content'), slider = $('#rv-slider');
  if (el) el.innerHTML = rpReviewContent(RP.cur);
  if (slider) slider.value = RP.rv.i;
}
document.addEventListener('input', e => {
  if (e.target.id === 'rv-slider' && RP.cur) { RP.rv.i = +e.target.value; rpReviewRefresh(false); return; }
  if (e.target.id !== 'rp-scrub' || !RP.cur) return;
  RP.t = +e.target.value;
  const cur = RP.cur;
  $('#rp-now').innerHTML = rpNow(cur, cur.P.get(RP.a), cur.P.get(RP.b), RP.t);
  $('#rp-clock').textContent = clockOf(RP.t - cur.raw.meta.start);
});
document.addEventListener('pointermove', e => { const svg = e.target.closest && e.target.closest('svg.lc'); if (svg) rpHover(svg, e.clientX); });
document.addEventListener('pointerdown', e => { const svg = e.target.closest && e.target.closest('svg.lc'); if (svg) rpHover(svg, e.clientX); });
document.addEventListener('dragover', e => { if (state.view === 'replays') e.preventDefault(); });
document.addEventListener('drop', e => {
  if (state.view !== 'replays' || !e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault(); RP.cur = null; render(); rpAddFiles(e.dataTransfer.files);
});
function setView(v) {
  state.view = v === 'replays' ? 'replays' : 'stats';
  if (state.view === 'replays') rpBoot().then(render); else render();
}
