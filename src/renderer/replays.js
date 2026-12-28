/* =====================================================================
   Replays: battle analysis from .wowsreplay files.
   A web worker runs the Python engine (replay/worker.mjs); this file stores
   the summaries and draws the comparisons. Everything here describes only
   what the recording player's client saw.
   ===================================================================== */
'use strict';
const RP_TABS = ['list', 'ships', 'maps', 'trends', 'session'];      // the Battles tab's views
const RP = { ready: false, unread: false, bad: new Set(), list: [], cur: null, a: null, b: null, t: null, status: '', errors: [], pending: 0, charts: {}, rv: { who: 'a', filter: 'all', i: 0 }, shot: null, map: null, sight: true,
  playing: false, speed: +LS.get('rpSpeed', 10) || 10, shells: LS.get('rpShells', true), torps: LS.get('rpTorps', true),
  tab: RP_TABS.includes(LS.get('rpTab', 'list')) ? LS.get('rpTab', 'list') : 'list', pick: null, trend: { who: '', kind: '', cls: '', ship: '', metric: LS.get('rpMetric', 'hitRate'), range: String(LS.get('rpRange', '30')), view: LS.get('trView', 'plot') === 'targets' ? 'targets' : 'plot' }, trendPrep: '',
  trends: null, trendMapsFor: null, trendBroken: '', tv: null, defsNow: null,
  btab: ['score', 'replay', 'builds', 'armor', 'compare'].includes(LS.get('rpBtab', 'score')) ? LS.get('rpBtab', 'score') : 'score', sb: { k: 'dmg', d: -1, open: null }, q: '', names: LS.get('rpNames', true), sideKey: '' };
const RP_ENGINE = 12;                  // summary format the engine writes now
// Older formats the page still reads: 3 lacks torpedoes and secondary-gun fire, 3 and 4 lack the full
// scoreboard (damage by type, ribbons, chat) and can call a battle a draw when the recorder left early,
// 3 to 5 lack each ship's build (upgrades, captain skills, consumables), 3 to 9 do not say which
// parser data read them (meta.defs), 3 to 10 which battle they are (meta.arena), and 3 to 11 what the replay itself
// recorded of the recorder's damage and the winner (meta.dc, meta.bw), which judge a battle read again (readingKeep).
const rpKnown = a => !!a && (a.v >= 3 && a.v <= RP_ENGINE);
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
// A ship's name: Wargaming's when the encyclopedia is loaded, else the game install's, else the replay's internal one.
const pship = p => `${ROMAN[p.tier] || ''} ${p.shipInfoName || gameName(GN.names, 'ship', p.si) || p.shipName || 'Ship'}`.trim();
const rpShipName = r => (state.ships.get(r.ship) || {}).n || gameName(GN.names, 'ship', r.si) || r.shipName || 'Ship ' + r.ship;      // a library entry's ship, Wargaming's name first

/* ---------- the game's replay folder, watched by the desktop shell ---------- */
// Files are matched by name, which the game builds from the battle's date, time, ship and map.
// queued: being analysed now. dismissed: removed from the library, so not imported again by itself.
// held: file name -> game version, the battles that wait for other parser data: there was none for their
// version, or what there is does not fit them (worker.mjs). They are tried again, see rpHeldRetry.
RP.desk = { ready: false, folder: '', auto: true, files: [], note: '', queued: new Set(), dismissed: new Set(), dismissedUnread: false, held: new Map(), stop: false };
async function rpDismissedReady() {
  if (!RP.desk.dismissedUnread) return true;
  const gone = await DB.get('rp:dismissed').then(v => v || [], () => null);
  if (!gone) return false;
  RP.desk.dismissed = new Set(gone);
  RP.desk.dismissedUnread = false;
  return true;
}
async function rpDeskBoot(s) {
  if (RP.desk.ready) return;
  RP.desk.ready = true;
  RP.desk.folder = (s && s.folder) || '';
  if (s && s.auto !== undefined) RP.desk.auto = s.auto;
  const gone = await DB.get('rp:dismissed').then(v => v || [], () => null);
  RP.desk.dismissed = new Set(gone || []);
  RP.desk.dismissedUnread = !gone;
  const held = LS.get('rpHeld', []);
  if (Array.isArray(held)) RP.desk.held = new Map(held.filter(x => Array.isArray(x) && x.length === 2));
  DESK.onNewReplay(async entry => {
    await rpDismissedReady();
    if (RP.desk.auto && !RP.desk.dismissedUnread && !RP.desk.dismissed.has(entry.name)) rpDeskImport([entry], true);
    else rpDeskRefresh();
  });
  await rpDeskRefresh();
  const fresh = RP.desk.files.filter(f => Date.now() - f.mtime < DAY).slice(0, 3)       // battles finished while the app was closed
    .filter(f => !RP.desk.dismissed.has(f.name));
  if (RP.desk.auto && fresh.length && !RP.desk.dismissedUnread) rpDeskImport(fresh, false);      // not while it is not known which were removed
  if (!RP.desk.dismissedUnread) rpHeldRetry();
  rpDeskUpgrade();
}
// Battles analysed by an older engine are analysed again when their replay file is still in the
// folder, so they gain what the engine has learned to record since. One that fails is not tried
// again for this engine version. So are those an older Deck Log stored with nobody in them, when
// its parser data was faulty, and those read with a file of parser data that has since been
// corrected (meta.defs against the index's files, RP.defsNow), until reading one with the file
// now in use fails (rd).
const rpDefsNow = x => { const k = String(x.defs || '').split(':')[0], f = RP.defsNow && RP.defsNow[k]; return f ? `${k}:${f}` : ''; };
const rpDefsOld = x => !!x.defs && !!rpDefsNow(x) && x.defs !== rpDefsNow(x) && x.rd !== rpDefsNow(x);
// The game writes a replay when its recorder leaves the battle, and adds the results to the same file when the battle ends,
// minutes later. So a battle with no result is read again when its replay is not the size it was read at (fz: the bytes read,
// or tried when reading them failed; an entry stored before has none, and is read once more). size: the file's now.
const rpLate = (x, size) => !!x && !x.result && size != null && size !== x.fz;
function rpDeskOutdated() {
  const size = new Map(RP.desk.files.map(f => [f.name, f.size]));
  const old = new Set(RP.list.filter(x => (((x.v || 0) < RP_ENGINE || !x.ship) && x.redo !== RP_ENGINE) || rpDefsOld(x) || rpLate(x, size.get(x.file))).map(x => x.file));
  return RP.desk.files.filter(f => old.has(f.name) && !RP.desk.queued.has(f.name));
}
async function rpDeskUpgrade() {
  if (!(await rpLoaded())) return;
  await rpJoinOld();
  const idx = await fetch('replay/defs/index.json', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null), () => null);
  if (idx && idx.files) RP.defsNow = idx.files;                    // else as last known: nothing is read again on a guess
  const todo = rpDeskOutdated();
  if (!todo.length) return;
  const by = new Map(RP.list.map(x => [x.file, x])), all = test => todo.every(f => test(by.get(f.name) || {}, f)), n = todo.length, s = n === 1 ? '' : 's';
  const note = RP.desk.note = all(x => rpDefsOld(x)) ? `Analysing ${int(n)} battle${s} again with corrected parser data.`
    : all((x, f) => rpLate(x, f.size)) ? `Reading again ${n === 1 ? 'a battle' : `${int(n)} battles`} you left before the end, for the result${s} the game adds to the replay${s} when the battle ends.`
    : `Analysing ${int(n)} older battle${s} again, for the full scoreboard and the battle state on the map.`;
  await rpDeskImport(todo, false, true);
  if (RP.desk.note === note) { RP.desk.note = ''; rpShowProgress(); }
}
function rpHold(file, ver) {
  const held = RP.desk.held;
  if (ver ? held.get(file) === ver : !held.has(file)) return;
  if (ver) held.set(file, ver); else held.delete(file);
  LS.set('rpHeld', [...held].slice(-500));
}
const rpHeld = () => rpDeskWaiting().filter(f => RP.desk.held.has(f.name));
// The battles held are tried again at every start, once another battle could be read, and after Settings has
// found other parser data. The worker is quick about those that its data still does not fit.
async function rpHeldRetry() {
  if (!(await rpLoaded())) return;
  const todo = rpHeld();
  if (todo.length) await rpDeskImport(todo, false, false, true);
}
// file name -> the list entry of the battle it is a replay of (rpFiles: also the other replays of a battle rejoined)
const rpKnownFiles = () => new Map(RP.list.flatMap(x => rpFiles(x).map(f => [f, x])));
function rpDeskWaiting() {            // in the folder, not analysed, not being analysed, not removed by the user
  const known = rpKnownFiles(), d = RP.desk;
  if (d.dismissedUnread) return [];
  return d.files.filter(f => !known.has(f.name) && !d.queued.has(f.name) && !d.dismissed.has(f.name));
}
function rpDismiss(file, gone) {
  if (!file || RP.desk.dismissed.has(file) === gone) return;
  if (gone) RP.desk.dismissed.add(file); else RP.desk.dismissed.delete(file);
  DB.set('rp:dismissed', [...RP.desk.dismissed].slice(-500));
}
async function rpDeskRefresh() {
  await rpDismissedReady();
  try { RP.desk.files = RP.desk.folder ? await DESK.listReplays() : []; } catch (e) { RP.desk.files = []; }
  rpRedraw();
}
// again: battles already in the library, to be analysed afresh. held: battles that waited for parser data (rpHeldRetry).
// A battle in the library with no result is read again too when its replay has changed since (rpLate).
// A battle removed while it waits or is being analysed is not stored (rpStore), and Clear saved stats stops what is left.
async function rpDeskImport(entries, live, again, held) {
  if (!(await rpLoaded())) return;                             // they stay waiting in the folder: which are new is not known, and none could be saved
  const era = await rpCalm();
  const known = rpKnownFiles(), queued = RP.desk.queued, own = f => { const x = known.get(f.name); return x && x.file === f.name ? x : null; };
  const todo = entries.filter(f => (again || !known.has(f.name) || rpLate(own(f), f.size)) && !queued.has(f.name));
  if (!todo.length) return;
  todo.forEach(f => queued.add(f.name));
  const by = new Set();                  // who recorded the battles that have just finished
  let read = 0, kept = 0, keptWhy = '';
  if (!held) RP.errors = [];             // a retry nobody asked for leaves what is said of the last one
  RP.pending += todo.length; RP.status = 'Starting'; rpShowProgress();
  for (const f of todo) {
    if (RP.desk.stop || RP.desk.dismissed.has(f.name) || (await rpCalm()) !== era) { queued.delete(f.name); RP.pending--; continue; }       // Stop, removed, or cleared: the rest stay waiting in the folder
    const re = again || known.has(f.name);
    let size = f.size;
    try {
      const bytes = await DESK.readReplay(f.rel);
      size = bytes.byteLength;
      const a = await rpAnalyze({ name: f.name, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
      const stored = await rpStore(a, { era, size });
      if (stored) read++;
      if (stored || a.joined) {
        if (live) {
          RP.desk.note = `${a.joined ? 'Another replay of a battle you rejoined, counted as one battle' : !re ? 'New battle analysed' : a.meta.result ? 'Result read for a battle you left before the end' : 'Battle read again'}: ${a.meta.mapName}, ${rpDate(a.meta.date)}`;
          const me = (a.players || []).find(p => p.e === a.meta.me); if (me && me.name) by.add(String(me.name).toLowerCase());
        }
      }
    } catch (e) {
      if (e.kept) { kept++; keptWhy = keptWhy || e.kept; }                  // one line for them all, below
      else if (e.wait && !re) rpHold(f.name, e.wait); else if (!e.wait) RP.errors.push(`${f.name}: ${e.message}`);       // held battles have a line of their own (rpHeldSay)
      if (e.unsaved) { RP.desk.stop = true; RP.desk.note = ''; }             // the next would not be saved either: the rest stay waiting in the folder
      // analysed again and failed: it keeps what it had, and is not tried again by this engine, nor with this parser data (waiting,
      // it is tried with the next), nor until its replay changes again
      const was = re && !e.unsaved && (await rpCalm()) === era && RP.list.find(x => x.file === f.name);
      if (was) { if (!e.wait) was.redo = RP_ENGINE; was.rd = rpDefsNow(was); was.fz = size; await DB.set('rp:index', RP.list); }
    }
    queued.delete(f.name);
    RP.pending--; rpShowProgress();
  }
  if (kept) RP.errors.push(kept === 1 ? `A battle read again would have changed ${keptWhy}, which its replay does not bear out, so it keeps what it had.`
    : `${int(kept)} battles read again would have changed figures their replays do not bear out, so they keep what they had (in the first, ${keptWhy}).`);
  if (!queued.size) RP.desk.stop = false;
  if (!RP.pending) RP.status = '';
  if (live) rpDeskRefresh();
  rpShowProgress();
  // a finished battle also means new stats for the player who recorded it: their tab, if they have one,
  // is refreshed where it is, once Wargaming has caught up
  if (!state.demo) for (const c of frPlayers()) if (by.has(String(c.player.nick).toLowerCase())) setTimeout(() => { if (frHas(c) && !c.loading && !state.demo) reopenPlayer(c.player, true); }, c.player.replay ? 0 : 45000);
  if (read && !again && !held) rpHeldRetry();
}
// What the Battles tab says of the battles that wait for parser data; '' when there are none.
function rpHeldSay() {
  const list = rpHeld(), vers = [...new Set(list.map(f => RP.desk.held.get(f.name)))].sort();
  if (!list.length) return '';
  const one = list.length === 1;
  return `${one ? '1 battle waits' : `${int(list.length)} battles wait`} for parser data that can read ${one ? 'it' : 'them'} (game ${vers.join(', ')}). ${one ? 'It stays' : 'They stay'} in the replay folder, and Deck Log tries ${one ? 'it' : 'them'} again when it finds new data.`;
}
// The library redraws as each battle is added, so the list and the folder bar's counts stay current.
function rpShowProgress() { if (rpHost()) rpRedraw(); else if (state.view === 'stats' && !state.player && !state.loading) render(); else rpStatus(); }
// The Battles tab again, for a change in the list or the folder. With a battle on screen only the left
// pane is drawn, so the battle stays as it is.
function rpRedraw() {
  if (!rpHost()) return;
  if (RP.cur) { libLeftDraw(); rpStatus(); } else render();
}
function rpDeskBar() {
  const d = RP.desk, known = rpKnownFiles(), waiting = rpDeskWaiting();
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
    ${rpHeldSay() ? `<p class="note" id="rp-held">${esc(rpHeldSay())}</p>` : ''}${d.note ? `<p class="note">${esc(d.note)}</p>` : ''}</div>`;
}

// The stored list of battles. It fails when the list cannot be read, which is not the same as having no
// battles: RP.unread says so on screen, nothing is written over the list (DB), and the next call tries again.
let rpBooting = null;
const rpLoaded = () => rpBoot().then(() => true, () => false);
function rpBoot() {
  return rpBooting || (rpBooting = (async () => {
    RP.list = (await DB.get('rp:index')) || [];
    const back = RP.unread; RP.unread = false;
    // trend records used to sit inside the index; they have their own keys now, so the index stays small
    const inside = RP.list.filter(r => r.tr);
    for (const r of inside) if (await DB.put('rp:tr:' + r.id, r.tr)) delete r.tr;
    if (inside.length) await DB.set('rp:index', RP.list);
    RP.ready = true;
    if (back) {                          // what was counted without the battles is counted again
      RP.trendBroken = ''; HM.broken = ''; SH.broken = ''; MT.met = null;
      hoForget(); render();
    }
  })().catch(e => { rpBooting = null; RP.unread = RP.ready = true; throw e; }));
}
// What the Battles tab and Home say then; '' otherwise.
const rpUnread = () => RP.unread ? `<section class="empty" id="rp-unread"><h2>Your saved battles could not be read</h2><p>They are stored on this computer, but reading them failed, so they are not shown. They have not been changed, and no new battle is added until they can be read. If trying again does not help, restart Deck Log.</p><div class="acts"><button class="btn primary" data-act="rp-retry" data-v="">Try again</button></div></section>` : '';
// The game's own names for ships, upgrades, captain skills and consumables, from the install (served
// by the desktop shell at game/names.json). Without an install the page shows tidied internal names.
const GN = { names: {}, found: false };
async function gnLoad() {
  try {
    const r = await fetch('game/names.json', { cache: 'no-store' }), j = r.ok ? await r.json() : null;
    if (j && j.names && typeof j.names === 'object') { GN.names = j.names; GN.found = !!j.found; if (state.view === 'replays') render(); }
  } catch (e) { /* no names: internal ones are shown */ }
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
          if (m.type === 'done') job.resolve(JSON.parse(m.json)); else job.reject(Object.assign(new Error(m.error), { wait: m.wait || '' }));       // wait: it may be read later (rpHold)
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
  if (!(await rpLoaded())) { inToast('Not added: your saved battles could not be read. Restart Deck Log, then add the files again.'); return; }
  const era = await rpCalm();
  RP.errors = []; RP.pending += list.length; RP.status = 'Starting'; rpStatus();
  let lastOk = null;
  for (const [i, f] of list.entries()) {
    if ((await rpCalm()) !== era) { RP.pending -= list.length - i; break; }      // saved stats were cleared: the rest are not added
    let full = false;
    try {
      let a;
      if (/\.json$/i.test(f.name)) {             // a summary written by the command-line engine
        a = JSON.parse(await f.text());
        if (!rpKnown(a) || !Array.isArray(a.players) || !a.meta) throw new Error('This is not a Deck Log replay summary from the current engine.');
      } else a = await rpAnalyze(f);
      if (await rpStore(a, { era, hand: true, size: /\.json$/i.test(f.name) ? 0 : f.size })) lastOk = a;
      else if (a.joined) RP.errors.push(`${f.name}: another replay of a battle already in the list, which you rejoined. It is counted as one battle.`);
    } catch (e) { RP.errors.push(`${f.name}: ${e.message}`); full = !!e.unsaved; }
    const left = full ? list.length - i - 1 : 0;             // the next would not be saved either
    if (left) RP.errors.push(`${plural(left, 'more file')} not analysed.`);
    RP.pending -= 1 + left; rpStatus();
    if (full) break;
  }
  if (!RP.pending) RP.status = '';
  if (lastOk) rpHeldRetry();
  for (const c of frPlayers()) if (c.player.replay && !c.loading) reopenPlayer(c.player, true);      // a card counted from replays gains the new battles
  if (list.length === 1 && lastOk) rpOpen(lastOk); else render();
}
// RP.storing: until it is settled a battle may be in the list and not on the disk yet (rpRemake waits for it).
RP.storing = Promise.resolve();
// Clear saved stats (frame.js) holds back every write of the battles while it clears (RP.halt, from rpHalt until it calls what
// that answers), and moves RP.era on once the database is empty: a battle analysed before is then not stored after, so what was
// cleared does not come back. rpCalm waits while it clears and answers the era.
RP.era = 0; RP.halt = null;
const rpCalm = async () => { while (RP.halt) await RP.halt; return RP.era; };
function rpHalt() {
  let end;
  const job = RP.halt = new Promise(r => { end = r; });
  return () => { if (RP.halt === job) RP.halt = null; end(); };
}
// Stores a battle: true once it is stored, false when it was not, because saved stats were cleared since o.era (by default the era
// it was called in) or the battle was removed meanwhile. One added by hand (o.hand) is stored also when it was removed before.
function rpStore(a, o) {
  const job = rpStoreNow(a, Object.assign({ era: RP.era, hand: false }, o));
  RP.storing = Promise.allSettled([RP.storing, job]).then(() => {});
  return job;
}
// One battle, one row. When the player rejoins a battle they were disconnected from, the game writes a second replay of it, with
// its own date and so its own id. Two replays are one battle when both have the game's number of the battle (meta.arena, from
// format 11) and it is the same; when either has none, when the same players are in both, each with the same ship and entity
// number, on the same map within an hour. The battle keeps the replay with the result, else the later one: the battle as it
// ended for the player. The list entry names the other replays (also), so that they are not analysed again and are removed
// with it. -> the entry of the battle a summary is another replay of, or null.
const rpFiles = x => [x.file].concat(x.also || []).filter(Boolean);
const rpSamePlayers = (a, b) => {
  const k = p => `${p.e}|${p.ship}|${p.name}`, A = a.players || [], B = new Set((b.players || []).map(k));
  return A.length > 0 && A.length === B.size && A.every(p => B.has(k(p)));
};
const rpKeepFirst = (p, q) => (!!p.result !== !!q.result ? !!p.result : p.date >= q.date);         // { result, date } of each
async function rpTwin(a) {
  const m = a.meta, t = new Date(m.date).getTime();
  for (const x of RP.list.slice()) {
    if (x.id === a.id) continue;
    if (m.arena && x.arena) { if (x.arena === m.arena) return x; continue; }
    if (x.mapName !== m.mapName || !(Math.abs(new Date(x.date).getTime() - t) <= 3600e3)) continue;
    let b;
    try { b = await DB.read('rp:' + x.id); }                // not kept in memory
    catch (e) {                                             // not known: the battle is not stored, and stays waiting in the folder
      throw Object.assign(new Error(`The battle was analysed but not saved, because ${SAVE_WHY.read}. Restart Deck Log, then analyse it again.`), { unsaved: true });
    }
    if (b && rpSamePlayers(a, b)) return x;
  }
  return null;
}
async function rpStoreNow(a, o) {
  if (!a.players.length) throw new Error('Nobody was found in this battle, so it was not added.');
  await rpBoot();                        // never before the stored list is read: this battle joins it
  const cur = rpHydrate(a), m = cur.raw.meta, me = cur.P.get(m.me);
  const aim = me ? rpAim(cur, me.e) : null, ang = me ? rpAngle(cur, me.e) : null;
  const entry = {
    id: a.id, file: a.file, v: a.v, date: m.date, mapName: m.mapName, ver: m.ver, damage: m.damage, defs: m.defs || '', arena: m.arena || '',
    name: me ? me.name : '', ship: me ? me.ship : 0, shipName: me ? me.shipName : '', si: me ? me.si || '' : '', cls: me ? me.cls : '', tier: me ? me.tier : 0,
    hit: aim && aim.shells ? aim.hitRate : null, lead: aim ? aim.lead : null, broad: ang && ang.n >= 5 ? ang.buckets[2] / ang.n * 100 : null,
  };
  if (o.size) entry.fz = o.size;                       // the size of the file read (rpLate)
  if (!entry.ship) entry.redo = RP_ENGINE;             // once is enough (rpDeskOutdated)
  Object.assign(entry, libExtra(cur));
  const tr = await rpTrendFor(a), sh = shRecord(cur), hm = await hmRecord(a), found = await rpTwin(a);
  // read again: the stored reading stays when the new one would change what the replay does not bear out (readingKeep)
  if (RP.list.some(x => x.id === a.id)) {
    let b;
    try { b = await DB.read('rp:' + a.id); }                // not kept in memory
    catch (e) { throw Object.assign(new Error(`The battle was analysed but not saved, because ${SAVE_WHY.read}. Restart Deck Log, then analyse it again.`), { unsaved: true }); }
    const why = b && b.meta && Array.isArray(b.players) ? readingKeep(b, a) : '';
    if (why) throw Object.assign(new Error(`Read again, it would have changed ${why}, which its replay does not bear out, so it keeps what it had.`), { kept: why });
  }
  while (RP.halt) await RP.halt;
  if (RP.era !== o.era || (!o.hand && RP.desk.dismissed.has(a.file))) return false;       // cleared or removed meanwhile
  const was = RP.list.find(x => x.id === a.id), twin = found && RP.list.find(x => x.id === found.id);
  a.joined = !!twin;                                    // said by the callers
  const keepNew = !twin || rpKeepFirst(entry, twin), kept = keepNew ? entry : Object.assign({}, twin);
  const also = [...new Set([was, twin].filter(Boolean).flatMap(rpFiles).concat(a.file))].filter(f => f !== kept.file);
  if (also.length) kept.also = also; else delete kept.also;
  const old = [was, twin].filter(Boolean), out = new Set([a.id].concat(old.map(x => x.id))), rest = () => RP.list.filter(x => !out.has(x.id));
  const drop = old.map(x => x.id).filter(id => id !== kept.id), sort = l => l.sort((p, q) => (p.date < q.date ? 1 : -1));
  // The battle, what is worked out from it and the list go in together or not at all, so a battle analysed again keeps its
  // old summary when the new one cannot be stored; so does a replay of it that leaves, with its records. The battle joins
  // RP.list first, for other writes of the list in the meantime, and is taken out again if it was not stored.
  RP.list = sort([kept].concat(rest()));
  const own = keepNew ? [['rp:' + a.id, a], ['rp:tr:' + a.id, tr], ['rp:ros:' + a.id, rpRoster(a)], ['rp:sh:' + a.id, sh], ['rp:hm:' + a.id, hm]] : [];
  const why = await DB.save(own.concat(drop.flatMap(id => ['rp:', 'rp:tr:', 'rp:ros:', 'rp:sh:', 'rp:hm:'].map(k => [k + id, undefined])), [['rp:index', RP.list]]));
  if (why) {
    if (RP.era === o.era) RP.list = sort(old.concat(rest()));
    throw Object.assign(new Error(`The battle was analysed but not saved, because ${SAVE_WHY[why]}. ${why === 'read' ? 'Restart Deck Log' : 'Free some space'}, then analyse it again.`), { unsaved: true });
  }
  if (RP.era !== o.era || !RP.list.some(x => x.id === kept.id)) return false;       // removed or cleared while it was stored: what it adds is not kept
  rpDropped(drop, kept.id);
  if (!keepNew) return false;                          // the battle is the other replay's (a.joined)
  libJoin(entry); rpHold(a.file, '');
  if (SH.recs) SH.recs.set(a.id, sh);
  if (HM.recs) HM.recs.set(a.id, hm);
  if (typeof MT !== 'undefined') MT.met = null;                // the Match view counts battles together afresh
  if (RP.trends) RP.trends.set(a.id, tr);
  if (o.hand) rpDismiss(a.file, false);    // added again by hand
  return true;
}
// Replays of a battle kept as another one (rpStore, rpJoinOld) leave what is held of them in memory and on screen.
function rpDropped(ids, kept) {
  if (!ids.length) return;
  for (const id of ids) {
    if (RP.pick === id) rpUnpick();
    frClose(tabId('battle', id));
    if (SH.recs) SH.recs.delete(id); if (HM.recs) HM.recs.delete(id); if (RP.trends) RP.trends.delete(id);
  }
  if (typeof MT !== 'undefined') MT.met = null;
  if (ids.some(id => LIB.ses.ids.includes(id))) { LIB.ses.ids = [...new Set(LIB.ses.ids.map(id => (ids.includes(id) ? kept : id)))]; libSaveSes(); }
}
// Replays of one battle that a Deck Log before format 11 stored as two battles are made one, once (rpJoined, set when a pass
// could read all it had to): pairs on the same map by the same player within an hour, by rpTwin's rule, the battle kept as
// rpStore keeps it. A pass that cannot read or write stops, and the next start goes on.
async function rpJoinOld() {
  if (LS.get('rpJoined', 0)) return;
  const era = await rpCalm(), at = x => new Date(x.date).getTime(), L = RP.list.slice().sort((p, q) => at(p) - at(q));
  const sort = l => l.sort((p, q) => (p.date < q.date ? 1 : -1));
  try {
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length && at(L[j]) - at(L[i]) <= 3600e3; j++) {
      const p = L[i], q = L[j];
      if (p.mapName !== q.mapName || p.name !== q.name || (p.arena && q.arena)) continue;
      while (RP.halt) await RP.halt;                       // not while saved stats are cleared: nothing is read of them then
      if (RP.era !== era) return;
      const A = await DB.read('rp:' + p.id), B = await DB.read('rp:' + q.id);      // not kept in memory
      if (!A || !B || !rpSamePlayers(A, B)) continue;
      while (RP.halt) await RP.halt;
      if (RP.era !== era) return;
      const x = RP.list.find(r => r.id === p.id), y = RP.list.find(r => r.id === q.id);
      if (!x || !y) continue;
      const [keep, drop] = rpKeepFirst(x, y) ? [x, y] : [y, x];
      const kept = Object.assign({}, keep, { also: [...new Set(rpFiles(keep).concat(rpFiles(drop)))].filter(f => f !== keep.file) });
      RP.list = RP.list.filter(r => r.id !== drop.id).map(r => (r.id === keep.id ? kept : r));
      const why = await DB.save(['rp:', 'rp:tr:', 'rp:ros:', 'rp:sh:', 'rp:hm:'].map(k => [k + drop.id, undefined]).concat([['rp:index', RP.list]]));
      if (why) { if (RP.era === era) RP.list = sort(RP.list.filter(r => r.id !== keep.id).concat([keep, drop])); return; }
      rpDropped([drop.id], keep.id);
    }
    LS.set('rpJoined', 1);
  } catch (e) { /* a read failed: the next start goes on */ }
}
// Who was in a battle, for the Match view's count of battles together: lower-case names, bots left out.
// Who was in a battle, for Match's times met: every name, and (from v 2) those on the other team from the recording player.
const ROS_V = 2;
const rpRoster = a => {
  const m = a.meta || {}, all = (a.players || []).filter(p => !p.bot && p.name), low = p => String(p.name).toLowerCase();
  return { v: ROS_V, d: m.date || '', n: all.map(low), x: m.myTeam == null ? [] : all.filter(p => p.team !== m.myTeam).map(low) };
};
function rpHydrate(a) {
  const meta = openMeta(a.meta);
  if (meta !== a.meta) a = Object.assign({}, a, { meta });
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
// A battle opens in a tab of its own (frame.js). FR.bt holds, for each battle tab, what comes back when
// the tab shows again: the battle as rpHydrate built it, its map, the two players picked, the moment on
// the map, the salvo under review and the screen it was on. view opens it on that screen. quiet fills a
// tab that is open already and leaves the tab showing where it is.
async function rpOpen(a, view, quiet) {
  const m = a.meta || {}, id = frOpen({ kind: 'battle', key: a.id, title: m.mapName || 'Battle', tone: m.result === 'win' || m.result === 'loss' ? m.result : '' }, quiet);
  if (id) rpFill(id, a, view);
}
// Puts battle a into the tab id: a battle's own tab, or 'battles' for the battle picked in the Battles
// tab's list, which FR.bt holds the same way. It shows when that tab is showing (and, in the Battles
// tab, when its Battles view is).
async function rpFill(id, a, view) {
  const m = a.meta || {};
  let b = FR.bt.get(id);
  // not there yet, another battle, or analysed again by a newer engine since (the same battle read back from storage is another object, not another analysis)
  if (!b || (b.raw !== a && (b.raw.v !== a.v || b.raw.id !== a.id))) { b = { raw: a, cur: null }; FR.bt.set(id, b); if (FR.strip.on === id) RP.cur = null; }
  if (RP_VIEWS.includes(view)) b.btab = view;
  const fresh = !b.cur, here = () => FR.strip.on === id && (id !== 'battles' || RP.tab === 'list');
  if (fresh) {
    if (here()) render();                                    // the tab says it is opening
    const map = await rpLoadMap(m.map);
    if (FR.bt.get(id) !== b) return;                         // closed, or opened afresh, meanwhile
    if (!b.cur) {
      const cur = rpHydrate(a), me = m.me || (a.players[0] && a.players[0].e);
      Object.assign(b, { cur, map, a: me, b: rpSuggest(cur, me), t: null, rv: { who: 'a', filter: 'all', i: 0 }, shot: null, open: null, btab: b.btab || RP.btab });
    }
  }
  if (!here()) return;
  if (RP.cur !== b.cur) rpTabEnter(id);                      // else it is on screen already: what was picked there stays
  else if (RP_VIEWS.includes(view)) RP.btab = view;
  render();
  if (fresh) frTop();
}
// The Battles tab is the one showing. Its Battles view shows the battle picked in its list (RP.pick),
// held in FR.bt under the tab's own id, so RP.cur is set there as on a battle's tab.
const rpHost = () => FR.strip.on === 'battles';
async function rpPick(id) {
  if (!RP.list.some(r => r.id === id)) return;
  const was = FR.bt.get('battles'), same = !!was && was.raw.id === id;
  RP.pick = id;
  if (was && !same) rpDrop();
  if (RP.tab !== 'list') rpTabTo('list');
  else if (!same && rpHost()) render();                      // it says it is opening
  if (same) return;                                          // on screen already, or being read
  const a = await rpFetch(id);
  if (RP.pick !== id) return;                                // another was picked meanwhile
  if (rpKnown(a)) rpFill('battles', a);
  else if (!RP.bad.has(id)) rpForget(id);
  else if (rpHost()) render();                               // it says the battle could not be read
}
function rpDrop() {
  FR.bt.delete('battles');
  if (rpHost() && RP.tab === 'list') { RP.playing = false; RP.cur = null; }
}
// Back to the list's overview, with nothing picked.
function rpUnpick() { RP.pick = null; rpDrop(); }
// The Battles tab's views: the battle picked stays aside while another view shows.
function rpTabTo(v) {
  const to = RP_TABS.includes(v) ? v : 'list';
  if (to === RP.tab) return;
  if (rpHost() && RP.tab === 'list') rpTabLeave('battles');
  RP.tab = to; LS.set('rpTab', to);
  if (rpHost()) { RP.playing = false; RP.cur = null; if (to === 'list') rpTabEnter('battles'); }
  render(); frTop(); $('#fr-left').scrollTop = 0;
}
// The frame's two calls: this battle's tab is showing now (wake: read the battle if the tab has none yet,
// as a tab brought back from the last run has), and it is about to stop showing.
function rpTabEnter(id, t, wake) {
  const b = FR.bt.get(id);
  RP.playing = false;
  if (b && b.cur) {
    RP.cur = b.cur; RP.map = b.map; RP.a = b.a; RP.b = b.b; RP.t = b.t; RP.rv = b.rv; RP.shot = b.shot; RP.btab = b.btab;
    if (typeof IN !== 'undefined') IN.open = b.open;
    return;
  }
  RP.cur = null;
  if (!b && wake && t) rpOpenId(t.key, t.view, true);
}
function rpTabLeave(id) {
  const b = FR.bt.get(id);
  if (b && b.cur && RP.cur === b.cur) Object.assign(b, { a: RP.a, b: RP.b, t: RP.t, rv: RP.rv, shot: RP.shot, btab: RP.btab, open: typeof IN !== 'undefined' ? IN.open : null });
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
  frDraw();                              // the Battles count and the status bar follow the same work
  const el = $('#rp-status');
  if (!el) return;
  el.innerHTML = (RP.pending ? `<p><i class="spin"></i>${esc(RP.status || 'Working')}${RP.pending > 1 ? `, ${RP.pending} files left` : ''}</p>` : '')
    + RP.errors.map(e => `<p class="rp-err">${esc(e)}</p>`).join('');
}
const rpDate = iso => { const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); };
const rpSigned = (v, pos, neg) => Math.abs(v) < 0.5 ? 'on centre' : `${int(Math.abs(v))} m ${v > 0 ? pos : neg}`;

/* ---------- trends: the recording player's battles over time ---------- */
// Every analysed battle keeps a small record of how the player who recorded it aimed, angled and
// positioned (calc.js trendStats lists the fields). The Trends view adds them up over periods.
const TREND_V = 6;                       // raise when rpTrendRecord changes; older records are rebuilt (5 added what Targets reads, 6 took the false draws out: openMeta)
function rpTrendRecord(cur, e, map) {
  const m = cur.raw.meta, p = cur.P.get(e), a = rpAim(cur, e), g = rpAngle(cur, e), pos = rpPosition(cur, e, map);
  const off = p.res && p.res.shots ? p.res : null, R = a.review, gun = gunTempo(a.S, m.start), bits = resultBits(p, cur.raw.cons), b = p.build || {};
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
    ship: p.ship, rated: ratedBattle(m.gameType || m.mode) ? 1 : 0, up: Array.isArray(b.up) ? b.up.slice() : null, sk: Array.isArray(b.sk) ? b.sk.slice() : null,
    alive: Math.round((p.died != null ? p.died : m.end) - m.start), vol: gun.vol, t1st: gun.t1st, sh5: gun.sh5, idle: gun.idle, rband: gun.rband, rib: bits.rib, rdF: bits.rdF, heals: bits.heals,
  };
}
async function rpTrendFor(a) {               // never throws: a battle it cannot read is marked and left out
  try {
    const m = a.meta || {}, cur = rpHydrate(a), me = cur.P.get(m.me);
    return me ? rpTrendRecord(cur, me.e, rpMapUsable(await rpLoadMap(m.map), m)) : { v: TREND_V, none: 1 };
  } catch (e) { return { v: TREND_V, none: 1 }; }
}
// The records worked out from the battles (for Trends, Ships and Maps) made again for the battles in stale, those without
// a good one. recs: battle id -> record; prefix: their key on the disk; ok: whether a record is good; make: one from a
// battle; none: what stands for a battle that cannot be read; say: told how many are left.
// A battle being stored right now is in the list before it is on the disk, and brings its own records: so nothing is
// taken for missing, or written, before that is done.
async function rpRemake(recs, stale, { prefix, ok, make, none, say }) {
  for (let i = 0; i < stale.length; i++) {
    const id = stale[i].id, done = () => ok(recs.get(id)) || !RP.list.some(r => r.id === id);
    say(stale.length - i);
    let a, unread = false, rec = none;
    try {
      a = await DB.read('rp:' + id);
      if (a === undefined) { await RP.storing; if (done()) continue; a = await DB.read('rp:' + id); }
    } catch (e) { unread = true; }                                   // left out until the next start, and nothing is written about it
    try { if (rpKnown(a)) rec = await make(a); } catch (e) { /* a battle it cannot read is left out */ }
    await RP.storing;
    while (RP.halt) await RP.halt;                                   // not a record of a battle being cleared
    if (done()) continue;
    recs.set(id, rec);
    if (!unread && a !== undefined) await DB.put(prefix + id, rec);
  }
}
// Trend records live under rp:tr:<id>, outside the index, and are read when Trends first opens. A
// battle gets a record built from its stored summary when it has none, an older one, or one made
// without the map (no game install found then) while the map can be found now. That last check runs
// again whenever the replay folder changes.
let rpTrendJob = null;
const rpTrendGood = t => !!t && t.v === TREND_V && t.none !== true;        // none was true, and not 1, while a battle being stored could get an empty record
const rpTrendOk = r => { const t = RP.trends && RP.trends.get(r.id); return rpTrendGood(t); };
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
        if (!rpTrendGood(t) || (recheck && t.mapped === false && t.map && await hasMap(t.map))) stale.push(r);
      }
      const old = new Set(stale.map(r => RP.trends.get(r.id)));      // one whose map was found since is good but for that
      await rpRemake(RP.trends, stale, { prefix: 'rp:tr:', ok: t => rpTrendGood(t) && !old.has(t), make: rpTrendFor, none: { v: TREND_V, none: 1 },
        say: n => { RP.trendPrep = `Adding ${plural(n, 'battle')} to the trends`; const el = $('#rp-tprep'); if (el) el.textContent = RP.trendPrep; } });
    } catch (e) { RP.trendBroken = String((e && e.message) || e); }          // shown, not retried in a loop
  })().finally(() => {
    rpTrendJob = null; RP.trendPrep = '';
    if (rpHost() && RP.tab === 'trends') render();
    else if (state.view === 'stats' && state.tab === 'recent' && (state.trendSrc !== 'wg' || (state.player && state.player.replay))) renderTab();        // the player card's Trends tab reads them too
    else if (state.view === 'stats' && FR.strip.on === 'home') render();          // and Home's trend, for an account counted from its replays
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
// The battles the Trends view adds up: whose (the recorder with the most battles until another is
// chosen), which kind (the most frequent until another or all are chosen, since damage against bots and in Random
// battles do not add up to anything), which class and which ship, and the periods worked out from them.
function rpTrendsModel() {
  const trOf = r => RP.trends && RP.trends.get(r.id);
  const t = RP.trend, usable = RP.list.filter(r => { const x = trOf(r); return x && x.v === TREND_V && !x.none && r.name; }), names = new Map();
  for (const r of usable) names.set(r.name, (names.get(r.name) || 0) + 1);
  const who = names.has(t.who) ? t.who : ([...names].sort((x, y) => y[1] - x[1])[0] || [''])[0];
  const mine = usable.filter(r => r.name === who), count = new Map();
  for (const r of mine) { const k = trOf(r).mode || ''; count.set(k, (count.get(k) || 0) + 1); }
  const kinds = [...count].sort((x, y) => y[1] - x[1]), kind = t.kind === 'all' || !kinds.length ? null : count.has(t.kind) ? t.kind : kinds[0][0];
  const ofKind = mine.filter(r => kind == null || (trOf(r).mode || '') === kind), classes = TYPE_ORDER.filter(c => ofKind.some(r => r.cls === c));
  const cls = classes.includes(t.cls) ? t.cls : '', ofCls = ofKind.filter(r => !cls || r.cls === cls);
  const ships = [...new Map(ofCls.map(r => [String(r.ship), r])).values()].sort((x, y) => (y.tier - x.tier) || rpShipName(x).localeCompare(rpShipName(y)));
  const ship = ships.some(r => String(r.ship) === String(t.ship)) ? String(t.ship) : '';
  const rec = new Map(mine.map(r => [r, Object.assign({ date: r.date, id: r.id }, trOf(r))])), recs = ofCls.filter(r => !ship || String(r.ship) === ship).map(r => rec.get(r));
  return { names, who, kinds, kind, left: mine.length - ofKind.length, classes, cls, ships, ship, recs, all: [...rec.values()], P: recs.length ? trendPeriods(recs, Date.now()) : null };
}
const rpOpt = (v, l, cur) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(l)}</option>`;
// How many battles of which kind, for a heading, and what is said of those left out.
const rpTrendCount = T => (T.kind == null ? plural(T.recs.length, 'battle') : plural(T.recs.length, battleKind(T.kind) + ' battle'));
const rpTrendLeft = T => (T.left ? ` ${plural(T.left, 'battle')} of other kinds ${T.left === 1 ? 'is' : 'are'} left out; pick another kind on the left to see ${T.left === 1 ? 'it' : 'them'}.` : '');
// The left pane: which screen, whose battles, which kind, class and ship, then for the Overview the days shown
// and the measures with their value over every battle chosen; the one picked is plotted in the middle.
function rpTrendsLeft() {
  const T = RP.tv, t = RP.trend;
  if (!T) return {};
  const opt = rpOpt;
  const range = RP_RANGES[t.range] ? t.range : '30', key = RP_TREND_METRICS[t.metric] ? t.metric : 'hitRate', all = T.P ? T.P[T.P.length - 1].s : null;
  const pick = `<div class="seg bl-wide" role="group" aria-label="Trends view">${[['plot', 'Overview'], ['targets', 'Targets & compare']].map(([k, l]) => `<button data-act="rp-tview" data-v="${k}" aria-pressed="${t.view === k}">${l}</button>`).join('')}</div>
    ${T.names.size > 1 ? `<select class="ctl" id="rp-tw" aria-label="Player">${[...T.names.keys()].map(n => opt(n, n, T.who)).join('')}</select>` : ''}
    ${T.kinds.length > 1 ? `<select class="ctl" id="rp-tk" aria-label="Kind of battle">${T.kinds.map(([k, n]) => opt(k, `${battleKind(k)} battles (${int(n)})`, T.kind == null ? 'all' : T.kind)).join('')}${opt('all', 'Every kind of battle', T.kind == null ? 'all' : T.kind)}</select>` : ''}
    <select class="ctl" id="rp-tc" aria-label="Ship class">${opt('', 'All classes', T.cls)}${T.classes.map(c => opt(c, TYPE_NAMES[c], T.cls)).join('')}</select>
    <select class="ctl" id="rp-ts" aria-label="Ship">${opt('', 'All ships', T.ship)}${T.ships.map(r => opt(r.ship, `${ROMAN[r.tier] || ''} ${rpShipName(r)}`.trim(), T.ship)).join('')}</select>`;
  if (t.view === 'targets') return tgLeft(pick);
  const head = `${pick}
    <div class="seg bl-wide" role="group" aria-label="Days shown">${Object.entries(RP_RANGES).map(([k, l]) => `<button data-act="rp-trange" data-v="${k}" aria-pressed="${k === range}">${l}</button>`).join('')}</div>`;
  const list = `<nav class="bl-list" aria-label="Measures">${Object.entries(RP_TREND_METRICS).map(([k, M]) => `<button type="button" class="bl-item bl-m" data-act="rp-tm" data-v="${k}" aria-current="${k === key}">
    <b>${M.label}</b><span class="bl-n">${all && all[k] != null ? M.fmt(all[k]) : dash}</span></button>`).join('')}</nav>`;
  return { head, list, foot: 'Each measure over every battle chosen above. Pick one to plot it.' };
}
function rpTrendsView() {
  if (rpTrendsNeedWork()) rpTrendsPrepare();
  const T = RP.tv = rpTrendsModel(), t = RP.trend, { recs } = T;
  if (t.view === 'targets') return rpTargetView(T);
  TG.v = null;
  const head = `<div class="bl-mh"><h1>Trends</h1><span>${T.who ? `${esc(T.who)} · ${rpTrendCount(T)}${T.cls ? ' · ' + TYPE_NAMES[T.cls].toLowerCase() : ''}` : ''}</span></div>
    <p class="pl-sub">How the battles you recorded add up over time: the same measures as each battle’s Aim, Salvo review, Angling and Positioning sections, for the player who recorded the replay. Analyse more replays to fill it in.${rpTrendLeft(T)}</p>
    <p class="pl-note" id="rp-tprep">${esc(RP.trendPrep || (RP.trendBroken && 'The trends could not be loaded: ' + RP.trendBroken))}</p>`;
  if (!recs.length) return head + `<p class="pl-note">${RP.trendPrep ? '' : 'No analysed battles yet. Analyse some replays first.'}</p>`;

  const now = Date.now(), P = T.P, v = (x, f) => x == null ? dash : f(x);
  const pc = x => v(x, y => pct(y, 0)), mt = x => v(x, y => int(y) + ' m');
  const tbl = (title, sub, cols) => `<section class="pl-sec"><h2>${title}</h2>${sub ? `<p class="pl-sub">${sub}</p>` : ''}<table class="pl-t tr-t">
    <thead><tr><th>Period</th>${cols.map(c => `<th${c[2] ? ' class="wn"' : ''}>${c[0]}</th>`).join('')}</tr></thead>
    <tbody>${P.map(p => `<tr><td>${p.label}</td>${cols.map(c => `<td${c[2] ? ' class="wn"' : ''}>${p.s.n ? c[1](p.s) : dash}</td>`).join('')}</tr>`).join('')}</tbody></table></section>`;

  // trend plot: one measure, each day and pooled over the days up to it, against every battle selected
  const key = RP_TREND_METRICS[t.metric] ? t.metric : 'hitRate', M = RP_TREND_METRICS[key];
  const byDay = trendByDay(recs), today = localDay(0, now), first = [...byDay.keys()].sort()[0] || today;
  const range = RP_RANGES[t.range] ? t.range : '30';
  const N = range === 'all' ? Math.max(30, Math.round((Date.parse(today + 'T12:00:00') - Date.parse(first + 'T12:00:00')) / DAY) + 1) : +range;
  const span = trendSpan(N), keys = Array.from({ length: N + span - 1 }, (_, i) => localDay(i - (N + span - 2), now));
  const pool = ks => { const list = ks.flatMap(k => byDay.get(k) || []); if (!list.length) return { n: 0, v: null }; const s = trendStats(list); return { n: s.n, v: s[key] }; };
  const pts = trendSeries(keys, span, pool, { min: 3 }), ref = P[P.length - 1].s[key];
  const dom = trendDomain(pts, ref, { minSpan: metricSpan(M, ref), floor: M.floor, ceil: M.ceil, zero: !!M.signs });
  const plot = `<section class="pl-sec trend"><h2>${M.label}</h2>
    <p class="pl-sub">Each dot is one day’s analysed battles, over the last ${range === 'all' ? plural(N, 'day') : RP_RANGES[range]}. The line adds up the ${span} days up to each day, the same way as the tables below, so one odd day moves it less; it needs three battles, and typical values need five salvos. Days off the scale are arrows at the edge.</p>
    ${dom ? trendChart('rt', Object.assign({}, M, { pts, dom, span, ref: ref != null ? { v: ref, name: 'All analysed battles' } : null, when: dayLabel, today })) : `<p class="pl-note">No battle in these ${int(N)} days has this measure.</p>`}
    ${dom && M.signs ? `<p class="pl-note">Above zero is ${M.signs[0]}, below zero ${M.signs[1]}.</p>` : ''}</section>`;
  let h = head + plot + '<div class="wd-grid">'
    + tbl('Battles', openSay(P[P.length - 1].s.open), [['Battles', s => int(s.n)], ['Win rate', s => v(s.winRate, wrCell)], ['Avg damage', s => v(s.damage, int)], ['Survived', s => pc(s.survived)]])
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
    + tbl('Positioning', '', [['Nearest spotted enemy', s => v(s.near, x => km(x))], ['Island between you and it', s => pc(s.cover)], ['Push toward the enemy spawn', s => pc(s.push)]])
    + '</div>';

  const rows = [...trendDays(recs)].slice(0, 60).map(([d, s]) => `<tr><td>${dayLabel(d, true)}</td><td>${int(s.n)}</td><td>${pc(s.hitRate)}</td>
    <td>${v(s.lead, x => rpSigned(x, 'ahead', 'behind'))}</td><td class="wn">${mt(s.turning)}</td><td>${pc(s.broad)}</td><td class="wn">${pc(s.cover)}</td><td>${v(s.damage, int)}</td></tr>`).join('');
  h += `<section class="pl-sec"><h2>Day by day</h2><table class="pl-t tr-t"><thead><tr><th>Day</th><th>Battles</th><th>Shell hits</th><th>Centre on moving targets</th><th class="wn">Miss, turning</th><th>Hits taken broadside</th><th class="wn">Island cover</th><th>Avg damage</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  return h;
}

/* ---------- trends: targets and compare ---------- */
// The Trends view's second screen: the measures as rows, the battles chosen split into columns (by the
// upgrade in a slot, a captain skill, periods, or the session against all), each figure judged against a
// target. Targets are kept under targets: { '*': {...}, BB: {...}, 'ship:<id>': {...} } (calc.js
// targetsFor). by '' is chosen from the battles; the slot and skill picked are kept for each ship (or
// class, or every ship) under tgPicks, and until one is picked splitPicks chooses. v holds what the
// table was drawn from, for the left pane, the inspector and copying.
const TG_BY = [['slot', 'Compare by upgrade slot'], ['skill', 'Compare by captain skill'], ['periods', 'Compare periods'], ['session', 'Compare the session with all']];
const TG_UNIT = { pct0: '%', pct1: '%', sec: 's', m: 'm', pm: 'm' };
const TG = { by: TG_BY.some(x => x[0] === LS.get('tgBy', '')) ? LS.get('tgBy', '') : '', picks: LS.get('tgPicks', {}) || {}, add: ['', 'today', 'session'].includes(LS.get('tgAdd', 'today')) ? LS.get('tgAdd', 'today') : 'today',
  rows: LS.get('tgRows', 'compact') === 'full' ? 'full' : 'compact', edit: false, scope: '', store: LS.get('targets', {}) || {}, v: null };
const tgPickKey = T => (T.ship ? 'ship:' + T.ship : T.cls || '*');
function tgPick(k, v) {
  const V = TG.v; if (!V) return;
  TG.picks = Object.assign({}, TG.picks, { [V.pickKey]: Object.assign({}, TG.picks[V.pickKey], { [k]: v }) });
  LS.set('tgPicks', TG.picks); render();
}
const tgSessionIds = () => (LIB.ses.mode === 'since' ? RP.list.filter(r => new Date(r.date).getTime() >= LIB.opened).map(r => r.id) : LIB.ses.ids);
// Whose targets the table reads: the ship chosen, else its class, else every ship.
function tgScopeOf(T) {
  const r = T.ship ? T.ships.find(x => String(x.ship) === T.ship) : null;
  return { cls: r ? r.cls : T.cls, ship: r ? T.ship : '', name: r ? rpShipName(r) : '' };
}
// The scopes the inspector can set targets for, narrowest first, and the one it shows.
function tgScopes(V) {
  const sc = V.scope, list = [sc.ship ? ['ship', 'This ship'] : null, sc.cls ? ['cls', TYPE_NAMES[sc.cls] || sc.cls] : null, ['all', 'All ships']].filter(Boolean);
  const at = list.some(x => x[0] === TG.scope) ? TG.scope : list[0][0];
  return { list, at, key: targetScope(at, sc.cls, sc.ship) };
}
function rpTargetView(T) {
  const { recs } = T, picks = splitPicks(recs), scope = tgScopeOf(T);
  const pickKey = tgPickKey(T), mine = Object.hasOwn(TG.picks, pickKey) && TG.picks[pickKey] || {}, by = TG.by || (T.ship && picks.slot >= 0 ? 'slot' : 'periods');
  const slot = Number.isInteger(mine.slot) && mine.slot >= 0 && mine.slot < picks.slots ? mine.slot : Math.max(0, picks.slot);
  const skill = picks.skills.some(x => x[0] === mine.skill) ? mine.skill : (picks.skills[0] || [''])[0];
  const spec = { by, slot, skill, add: TG.add, ids: tgSessionIds(), names: GN.names }, cohorts = recs.length ? cohortSplit(recs, spec, Date.now(), state.expected, T.all) : [];
  const targets = targetsFor(TG.store, scope.cls, scope.ship), rows = TARGET_ROWS[TG.rows] || TARGET_ROWS.compact;
  TG.v = { picks, pickKey, by, slot, skill, spec, cohorts, rows, targets, scope };
  const whose = scope.ship ? esc(scope.name) : scope.cls ? TYPE_NAMES[scope.cls].toLowerCase() : 'every ship';
  const head = `<div class="bl-mh"><h1>Targets</h1><span>${T.who ? `${esc(T.who)} · ${rpTrendCount(T)} · ${whose}` : ''}</span></div>
    <p class="pl-sub">The battles chosen on the left, split into columns to compare, with every figure judged against its target: met, within a tenth of it, or short. Right under each figure is the range your true figure is likely in. Pick a target to change it; targets are kept for each ship, each class and every ship.${rpTrendLeft(T)}</p>
    <p class="pl-note" id="rp-tprep">${esc(RP.trendPrep || (RP.trendBroken && 'The trends could not be loaded: ' + RP.trendBroken))}</p>`;
  if (!recs.length) return head + `<p class="pl-note">${RP.trendPrep ? '' : 'No analysed battles yet. Analyse some replays first.'}</p>`;
  const why = by === 'slot' && !picks.built ? 'None of these battles has its upgrades recorded: replays analysed before Deck Log read builds have none. Analyse them again to split them by upgrade.'
    : by === 'slot' && picks.slot < 0 ? 'Every one of these battles had the same upgrades, so there is one column for them.'
    : by === 'skill' && !picks.skills.length ? (picks.skilled ? 'Every one of these battles had the same captain skills, so there is nothing to split them by.' : 'None of these battles has its captain skills recorded.')
    : by === 'slot' && !T.ship ? 'These battles are of more than one ship, whose upgrade slots may hold different things. Pick a ship for a fair comparison.' : '';
  if (!cohorts.length) return head + `<p class="pl-note">${why}</p>`;

  const T2 = targetTable(cohorts, rows, targets), n = cohorts.length + 2, few = c => c.s.n > 0 && c.s.n < SPREAD_MIN, baseCol = cohorts.find(c => c.anchor) || cohorts[0];
  const th = c => `<th scope="col"${few(c) ? ' class="tg-few"' : ''}>${esc(c.label)}<small>${plural(c.s.n, 'battle')}${few(c) ? ', few' : ''}${c.sub ? ` · ${esc(c.sub)}` : ''}</small></th>`;
  const part = p => `<span class="tg-v${p.status ? ' tg-' + p.status : ''}"${p.title ? ` title="${esc(p.title)}"` : ''}>${p.status ? `<i class="tg-pip" role="img" aria-label="${TG_SAY[p.status]}"></i>` : ''}${esc(p.text)}</span>${p.mark ? `<i class="tg-d" role="img" aria-label="${p.mark === '▲' ? 'Higher' : 'Lower'} than ${esc(baseCol.label)} by more than chance">${p.mark}</i>` : ''}`;
  const goal = g => (g.none ? `<span title="Shown for comparison, with no target">${dash}</span>`
    : `<button type="button" class="tg-goal" data-act="tg-edit" data-v="${g.key}" aria-label="Target for ${esc(g.label)}: ${g.set ? esc(g.text) : 'none'}. Change it">${esc(g.text)}</button>`);
  const sl = '<span class="tg-sl"> / </span>';
  let group = '';
  const body = T2.rows.map(r => {
    const top = r.group && r.group !== group ? `<tr class="tg-g"><th scope="colgroup" colspan="${n}">${(TARGET_GROUPS.find(x => x[0] === r.group) || ['', ''])[1]}</th></tr>` : '';
    group = r.group || group;
    const note = r.keys.map(k => (TARGET_METRICS.find(m => m.key === k) || {}).note).filter(Boolean).join('. ');
    return top + `<tr><th scope="row" title="${esc(note)}">${esc(r.label)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</th><td class="tg-tgt">${r.goals.map(goal).join(sl)}</td>
      ${r.cells.map(c => `<td>${c.parts.map(part).join(sl)}${c.range ? `<small class="tg-r">${esc(c.range)}</small>` : ''}${c.sub ? `<small>${esc(c.sub)}</small>` : ''}</td>`).join('')}</tr>`;
  }).join('');
  const key = ['hit', 'near', 'miss'].map(k => `<span class="tg-v tg-${k}"><i class="tg-pip" aria-hidden="true"></i>${k === 'hit' ? 'met' : k === 'near' ? 'within a tenth' : 'short'}</span>`).join('') + (cohorts.length > 1 ? `<span><i class="tg-d" aria-hidden="true">▲▼</i>differs from ${baseCol === cohorts[0] ? 'the first column' : esc(baseCol.label)} by more than chance</span>` : '');
  const say = cohortSay(cohorts, spec).map(l => `<p><b>${esc(l.about)}.</b> ${esc(l.text)}${l.also ? ` <span>${esc(l.also)}</span>` : ''}</p>`).join('');
  return head + (why ? `<p class="pl-note">${why}</p>` : '') + (say ? `<section class="tg-say" aria-label="What the comparison shows">${say}</section>` : '') + `<section class="pl-sec"><div class="tg-wrap"><table class="pl-t tg-t" id="tg-table">
      <thead><tr><th scope="col">Measure</th><th scope="col">Target</th>${cohorts.map(th).join('')}</tr></thead><tbody>${body}</tbody></table></div>
    <p class="pl-note tg-key">${key}</p>
    <p class="pl-note">Under a figure is the range that would hold your true figure 19 times in 20, going by how much these battles differ from each other and from day to day; it needs ${SPREAD_MIN} battles, and a few days of play to know how alike the battles of one day are, for which your battles in every ship count. A difference from the first column with no ▲ or ▼ can be chance. The marks allow for how many measures are compared, as with 27 of them one or two often look different by chance alone. To test an upgrade or a skill fairly, change only that, and play both on the same days, so that a good or a bad day counts for both.</p>
    <p class="pl-note">Point at a figure for how far it is from its target and from the first column. PR counts the Random and Ranked battles${state.expected && state.expected.size ? '' : ', and needs the WoWS Numbers averages, which have not been downloaded yet'}. ${openSay(recs.filter(r => !r.result).length)} Accuracy by range counts the hits your client saw; under it are the shells fired at that range and their share of all, and the AP and HE hit rates. Salvos ${VOLLEY_GAP} s or less apart are one volley.</p></section>`;
}
// The left pane in Targets: whose battles (from rpTrendsLeft), how they are split, an added column, the rows, and copying.
function tgLeft(pick) {
  const V = TG.v;
  if (!V) return { head: pick };
  const P = V.picks, up = k => (k ? buildCode(buildLabel(GN.names, 'up', k)) : 'empty');
  let head = pick + `<select class="ctl" id="tg-by" data-act="tg-by" aria-label="Compare by">${TG_BY.map(([k, l]) => rpOpt(k, l, V.by)).join('')}</select>`;
  if (V.by === 'slot' && P.slots) head += `<select class="ctl" id="tg-slot" data-act="tg-slot" aria-label="Upgrade slot">${P.ups.map((list, i) => rpOpt(i, `Slot ${i + 1}: ${list.slice(0, 3).map(([k, c]) => `${up(k)} ${c}`).join(', ')}`, V.slot)).join('')}</select>`;
  if (V.by === 'skill' && P.skills.length) head += `<select class="ctl" id="tg-skill" data-act="tg-skill" aria-label="Captain skill">${P.skills.map(([k, c]) => rpOpt(k, `${buildLabel(GN.names, 'sk', k)}: ${c} of ${P.skilled}`, V.skill)).join('')}</select>`;
  head += `<div class="bl-line"><span class="bl-count">Add</span>${libSeg('tg-add', TG.add, [['', 'Nothing'], ['today', 'Today'], ['session', 'Session']], 'Add a column')}</div>
    <div class="bl-line"><span class="bl-count">Rows</span>${libSeg('tg-rows', TG.rows, [['compact', 'Compact'], ['full', 'Every measure']], 'Rows')}</div>
    <div class="bl-acts"><button class="btn" data-act="tg-edit" aria-pressed="${TG.edit}">Edit targets</button><button class="btn" data-act="tg-copy" data-v="md">Copy as Markdown</button><button class="btn" data-act="tg-copy" data-v="csv">Copy as CSV</button></div>`;
  return { head, foot: 'Each column adds up some of the battles chosen above. Upgrade slots and captain skills offer the ones that differ between these battles, most even split first.' };
}
// The inspector: the targets of one scope, each one's own or from a wider scope, as a number to change.
function tgSide() {
  const V = TG.v;
  if (!TG.edit || !V || RP.trend.view !== 'targets') return null;
  const sc = V.scope, S = tgScopes(V), eff = targetsFor(TG.store, sc.cls, sc.ship, S.at);
  const wider = g => (g.from === 'default' ? 'Deck Log' : g.from === 'all' ? 'all ships' : (TYPE_NAMES[sc.cls] || '').toLowerCase());
  const row = m => {
    const g = eff[m.key], v = g && g.v != null ? g.v : '';
    return `<div class="tg-row"><label for="tg-in-${m.key}" title="${esc(m.note)}">${esc(m.label)}<small id="tg-from-${m.key}">${tgFrom(g, S.at, wider)}</small></label>
      <span class="tg-sign" aria-hidden="true">${TG_SIGN[m.dir]}</span><input class="ctl" id="tg-in-${m.key}" type="number" step="any" data-act="tg-goal" data-v="${m.key}" value="${v}" placeholder="none" aria-describedby="tg-from-${m.key}">
      <span class="tg-unit" aria-hidden="true">${TG_UNIT[m.fmt] || ''}</span><button type="button" class="sd-x tg-undo" data-act="tg-unset" data-v="${m.key}" aria-label="Use the wider target for ${esc(m.label)}" title="Use the wider target"${g && g.from === S.at ? '' : ' hidden'}>↺</button></div>`;
  };
  const what = S.at === 'ship' ? esc(sc.name) : S.at === 'cls' ? (TYPE_NAMES[sc.cls] || '').toLowerCase() : 'every ship';
  const html = sdHead('Targets', `For ${what}. ≥ is a least value, ≤ a most, ± the largest error either way. Empty is no target.`, '', 'tg-x')
    + (S.list.length > 1 ? `<div class="tg-scope">${libSeg('tg-scope', S.at, S.list, 'Targets for')}</div>` : '')
    + TARGET_GROUPS.map(([g, name]) => sdSec(name, TARGET_METRICS.filter(m => m.group === g && m.dir !== 'info').map(row).join(''))).join('')
    + sdActs([`<button class="btn" data-act="tg-reset">Reset ${S.at === 'ship' ? 'this ship' : S.at === 'cls' ? (TYPE_NAMES[sc.cls] || '').toLowerCase() : 'all ships'}</button>`])
    + `<p class="sd-note">Reset takes away the targets set here, so those of ${S.at === 'all' ? 'Deck Log' : 'the wider scope'} apply again.</p>`;
  return { key: S.at, html, label: 'Targets' };
}
// Where a target comes from, under its name in the inspector.
const tgFrom = (g, at, wider) => (!g ? 'No target' : g.from === at ? (g.v == null ? 'None, set here' : 'Set here') : `From ${wider(g)}${g.v == null ? ', none' : ''}`);
function tgFocus(k) { const el = $('#tg-in-' + k); if (el) { el.focus(); el.select(); } }
// A target typed in: kept, the table drawn again, and its line in the inspector changed where it is, so
// the focus moves on as it would (the pane is drawn in full the next time).
function tgGoal(el) {
  const V = TG.v, k = el.dataset.v, raw = el.value.trim(), v = raw === '' ? null : +raw;
  if (!V || !TARGET_METRICS.some(m => m.key === k) || (v !== null && !Number.isFinite(v))) return;
  const S = tgScopes(V);
  TG.store = targetSet(TG.store, S.key, k, v); LS.set('targets', TG.store);
  if (rpHost() && RP.tab === 'trends') app.innerHTML = rpTrendsView();
  const g = targetsFor(TG.store, V.scope.cls, V.scope.ship, S.at)[k], from = $('#tg-from-' + k), undo = $(`#fr-side [data-act="tg-unset"][data-v="${k}"]`);
  if (from) from.textContent = tgFrom(g, S.at, () => '');
  if (undo) undo.hidden = false;
  FR.drawn['fr-side'] = null;
}
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="tg-"]');
  if (!t || !rpHost()) return;
  const act = t.dataset.act, v = t.dataset.v || '', V = TG.v;
  if (act === 'tg-edit') { TG.edit = v ? true : !TG.edit; render(); if (v) tgFocus(v); }
  else if (act === 'tg-x') { TG.edit = false; render(); const b = $('#fr-left [data-act="tg-edit"]'); if (b) b.focus({ preventScroll: true }); }
  else if (act === 'tg-add') { TG.add = ['today', 'session'].includes(v) ? v : ''; LS.set('tgAdd', TG.add); render(); }
  else if (act === 'tg-rows') { TG.rows = v === 'full' ? 'full' : 'compact'; LS.set('tgRows', TG.rows); render(); }
  else if (act === 'tg-scope') { TG.scope = v; render(); }
  else if (act === 'tg-unset' && V) { TG.store = targetSet(TG.store, tgScopes(V).key, v, undefined); LS.set('targets', TG.store); render(); tgFocus(v); }
  else if (act === 'tg-reset' && V) { TG.store = targetReset(TG.store, tgScopes(V).key); LS.set('targets', TG.store); render(); }
  else if (act === 'tg-copy' && V) { const rows = targetTableRows(V.cohorts, V.rows, V.targets, V.spec); inClip(v === 'csv' ? toCsv(rows) : toMarkdown(rows), 'Table copied'); }
});
document.addEventListener('change', e => {
  const el = e.target;
  if (!rpHost()) return;
  if (el.id === 'tg-by') { TG.by = TG_BY.some(x => x[0] === el.value) ? el.value : ''; LS.set('tgBy', TG.by); render(); }
  else if (el.id === 'tg-slot') tgPick('slot', +el.value);
  else if (el.id === 'tg-skill') tgPick('skill', el.value);
  else if (el.dataset && el.dataset.act === 'tg-goal') tgGoal(el);
});

/* ---------- battle screen ---------- */
const rpOpening = (title, id) => `<div class="who"><div><h1>${esc(title)}</h1><p class="who-meta"><span>${RP.bad.has(id) ? 'This battle could not be read from this computer. It stays in your list.' : '<i class="spin"></i>Opening the battle'}</span></p>${RP.bad.has(id) ? `<p style="margin-top:8px"><button class="btn" data-act="rp-retry" data-v="${esc(id)}">Try again</button></p>` : ''}</div></div>`;
// The views of a battle, in the order of its tabs.
const RP_VIEW_NAMES = [['score', 'Scoreboard'], ['replay', 'Replay'], ['builds', 'Builds'], ['armor', 'Armour'], ['compare', 'Compare']];
// The battle showing, laid out for the panes: { head, left, main, side, ... }. Each view gives its own
// parts: left (its controls and list), main, and side (the inspector, with sideKey and sideLabel). A
// battle's own tab has its name and views in a bar across the tab and the view's left part in the left
// pane; in the Battles tab, whose left pane is the list, they go at the top of the middle.
function rpBattle() {
  const cur = RP.cur, m = cur.raw.meta, host = rpHost();
  const meP = cur.P.get(m.me), badge = m.result ? `<span class="in-badge ${m.result}">${m.result === 'win' ? 'Victory' : m.result === 'loss' ? 'Defeat' : 'Draw'}</span>` : '';
  const kind = /^random|^pvp$/i.test(m.gameType || m.mode) ? 'Random battle' : tidyName(String(m.gameType || m.mode || 'Battle').replace(/([a-z])([A-Z])/g, '$1 $2'));
  const meta = [meP ? `${pname(meP)}, ${pship(meP)}` : '', kind, m.common && m.common.scenario_name ? tidyName(m.common.scenario_name) : '', host ? 'Game ' + m.ver : '', rpDate(m.date)].filter(Boolean).map(esc).join(' · ');
  const tabs = rpViewTabs(), v = rpViewParts(cur);
  if (!host) return Object.assign({ head: `<div class="bt-id">${badge}<h1>${esc(m.mapName)}</h1><p class="bt-meta" title="Game ${esc(m.ver)}">${meta}</p></div>${tabs}` }, v);
  const top = `<div class="bt-top"><div class="bt-id">${badge}<h1>${esc(m.mapName)}</h1></div><p class="bt-meta">${meta}</p>
    <div class="bt-row">${tabs}<span class="bt-acts"><button type="button" class="bt-link" data-act="rp-tabopen" title="Open this battle in a tab of its own">Open in a tab</button><button type="button" class="sd-x" data-act="rp-unpick" aria-label="Close the battle" title="Close">✕</button></span></div></div>`;
  return Object.assign({}, v, { left: '', main: top + (v.left ? `<div class="bt-in v-${RP.btab}"><aside class="bt-l" aria-label="${esc(v.leftLabel || '')}">${v.left}</aside><div class="bt-m">${v.main}</div></div>` : v.main) });
}
const rpViewTabs = () => `<nav class="bt-tabs" aria-label="Battle view">${RP_VIEW_NAMES.map(x => `<button type="button" data-act="rp-btab" data-v="${x[0]}" aria-current="${RP.btab === x[0] ? 'page' : 'false'}">${x[1]}</button>`).join('')}</nav>`;
// The view showing, as its parts: { left?, leftLabel?, main, side?, sideKey?, sideLabel? }.
function rpViewParts(cur) {
  const v = RP.btab === 'replay' ? rvTab(cur) : RP.btab === 'builds' ? rpBuildsTab(cur) : RP.btab === 'armor' ? arTab(cur) : RP.btab === 'compare' ? rpCompareView(cur) : inView(cur);
  return typeof v === 'string' ? { main: v } : v;
}
// A battle view's inspector drawn on its own, after a pick, in the battle's tab or in the Battles tab.
// s is the view's { side, sideKey, sideLabel }; another key starts the pane at the top.
function rpSide(s) {
  if (rpHost()) return libSide(s.side ? { key: s.sideKey, html: s.side, label: s.sideLabel } : null);
  if (s.sideKey !== RP.sideKey) $('#fr-side').scrollTop = 0;
  RP.sideKey = s.sideKey;
  frPane('fr-side', s.side, s.sideLabel);
}
// Compare: A and B and everyone in the battle in the left pane, one section in the middle, its figures and a
// glance at the other sections in the inspector. The section is kept with the battle's review state (RP.rv.sec).
// -> { left, leftLabel, main, side, sideKey, sideLabel }
const RP_SECS = [['pos', 'Positioning'], ['aim', 'Aim'], ['review', 'Salvo review'], ['angle', 'Angling']];
const rpReviewable = (cur, e) => cur.S.filter(s => s.o === e && !s.sec && s.T != null);
function rpCompareView(cur) {
  const m = cur.raw.meta, A = cur.P.get(RP.a), B = cur.P.get(RP.b);
  if (!A || !B) return { main: '<p class="pl-note">This battle has no players to show.</p>' };
  const sec = RP_SECS.some(x => x[0] === RP.rv.sec) ? RP.rv.sec : 'pos';
  const part = sec === 'aim' ? rpAimSection(cur, A, B) : sec === 'review' ? rpReviewSection(cur, A, B) : sec === 'angle' ? rpAngleSection(cur, A, B) : rpPositionSection(cur, A, B);
  const tabs = `<nav class="bt-tabs cmp-secs" aria-label="Compare">${RP_SECS.map(x => `<button type="button" data-act="rp-sec" data-v="${x[0]}" aria-current="${sec === x[0] ? 'page' : 'false'}">${x[1]}${x[0] === 'review' ? ` <small>${rpReviewable(cur, RP.rv.who === 'b' ? B.e : A.e).length}</small>` : ''}</button>`).join('')}</nav>`;
  const main = `<div class="cmp-top">${tabs}<span class="pl-note">Only what the recorder’s game client saw</span></div>${part.main}`;
  // the left pane: A and B, then everyone by damage
  const opt = p => `<option value="${p.e}">${esc(pname(p))}, ${esc(pship(p))}${p.res ? ', ' + int(p.res.dmg) : ''}</option>`;
  const groups = sel => [['Recording player’s team', p => p.team === m.myTeam], ['Enemy team', p => p.team !== m.myTeam]]
    .map(([label, f]) => `<optgroup label="${label}">${cur.raw.players.filter(f).sort((x, y) => (y.res ? y.res.dmg : 0) - (x.res ? x.res.dmg : 0)).map(opt).join('')}</optgroup>`).join('')
    .replace(`value="${sel}"`, `value="${sel}" selected`);
  const card = (p, k) => `<div class="cmp-card k${k}"><span class="cmp-k"><i class="key k${k}"></i>Player ${k.toUpperCase()}</span><b>${esc(pname(p))}</b><small>${esc(pship(p))}${p.res ? ` · ${int(p.res.dmg)} damage` : ''}</small>
      <select class="ctl" id="rp-${k}" aria-label="Player ${k.toUpperCase()}">${groups(k === 'a' ? RP.a : RP.b)}</select></div>`;
  const hasRes = cur.raw.players.some(p => p.res);
  const every = cur.raw.players.slice().sort((x, y) => (y.res ? y.res.dmg : 0) - (x.res ? x.res.dmg : 0)).map(p => { const k = p.e === RP.a ? 'a' : p.e === RP.b ? 'b' : '';
    return `<button type="button" class="cmp-p${k ? ' is' + k : ''}" data-act="rp-setb" data-v="${p.e}" aria-pressed="${p.e === RP.b}"><span class="cls ${p.team === m.myTeam ? 'ally' : 'enemy'}">${p.cls || '?'}</span><span class="nm">${esc(pname(p))}<small>${esc(pship(p))}</small></span><em>${p.res ? int(p.res.dmg) : dash}</em>${k ? `<i class="key k${k}" title="Player ${k.toUpperCase()}"></i>` : '<i></i>'}</button>`; }).join('');
  const left = `${card(A, 'a')}${card(B, 'b')}<button type="button" class="btn" data-act="rp-swap">Swap A and B</button>
    <section class="cmp-every"><h3>Everyone in the battle</h3><p class="pl-note">By damage. Click a player to make them B.${hasRes ? '' : ' Damage is missing because the recording stopped before the results screen.'}</p><div class="cmp-list">${every}</div></section>`;
  // the inspector: the section's figures, then the others at a glance
  const aim = [rpAim(cur, A.e), rpAim(cur, B.e)], ang = [rpAngle(cur, A.e), rpAngle(cur, B.e)], pos = sec === 'pos' || !RP.rv.shut ? [rpPosition(cur, A.e), rpPosition(cur, B.e)] : null;
  const glance = { pos: ['Nearest spotted enemy, on average', pos ? km(pos[0].enemy) : dash, pos ? km(pos[1].enemy) : dash],
    aim: ['Shells that hit a ship', aim[0].hitRate != null ? pct(aim[0].hitRate, 0) : dash, aim[1].hitRate != null ? pct(aim[1].hitRate, 0) : dash],
    review: ['Salvos to review', int(rpReviewable(cur, A.e).length), int(rpReviewable(cur, B.e).length)],
    angle: ['Hits taken broadside', ang[0].n ? share(ang[0].buckets[2], ang[0].n) : dash, ang[1].n ? share(ang[1].buckets[2], ang[1].n) : dash] };
  const others = RP_SECS.filter(x => x[0] !== sec).map(x => { const g = glance[x[0]];
    return `<div class="cmp-gl"><div class="cmp-gl-h"><b>${x[1]}</b><button type="button" class="bt-link" data-act="rp-sec" data-v="${x[0]}">Open</button></div><span class="cmp-gl-l">${g[0]}</span><span class="cmp-gl-v"><i class="key ka"></i>${g[1]}</span><span class="cmp-gl-v"><i class="key kb"></i>${g[2]}</span></div>`; }).join('');
  const at = sec === 'review' && RP.shot ? RP.shot.t : sec === 'pos' ? (RP.t != null ? RP.t : m.end) : null;
  const side = RP.rv.shut ? '' : `${sdHead((RP_SECS.find(x => x[0] === sec) || [])[1], `${esc(A.name)} against ${esc(B.name)}`, '', 'rp-cmpx')}${part.side}${sdSec('The other sections at a glance', others)}
    ${at != null ? sdActs([`<button class="btn" data-act="in-seek" data-v="${at + 2}">Show ${inTime(m, at)} in Replay</button>`]) : ''}`;
  return { left, leftLabel: 'Players compared', main, side, sideKey: 'compare:' + sec, sideLabel: 'Figures' };
}
// The inspector of Compare drawn again on its own, after the salvo under review changes.
function rpCompareSide() { if (RP.cur && RP.btab === 'compare') rpSide(rpCompareView(RP.cur)); }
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
    <label class="check"><input type="checkbox" id="rp-shells"${RP.shells ? ' checked' : ''}> Shells</label><label class="check"><input type="checkbox" id="rp-torps"${RP.torps ? ' checked' : ''}> Torpedoes</label>
    <label class="check"><input type="checkbox" id="rp-names"${RP.names ? ' checked' : ''}> Names and health</label>`;
  const old = cur.raw.v < 4 ? ' This battle was analysed before torpedoes and secondary guns were recorded. Deck Log analyses such battles again by itself when their replay file is still in the replay folder; if this one’s file is elsewhere, add it again by hand.' : '';
  const sight = mp ? `<span><i class="lg sight"></i>Sightline from ${esc(A.name)} to an enemy</span><span><i class="lg sight blocked"></i>Island in the way</span>
    <label class="check"><input type="checkbox" id="rp-sight"${RP.sight ? ' checked' : ''}> Sightlines</label>` : '';
  const note = mp ? 'Islands come from your World of Warships install. A sightline counts as blocked when the straight line crosses land on the map; island height is not known, so a low rock counts the same as a mountain.'
    : 'Islands appear when the replay folder is inside a World of Warships install that has this map.';
  return { side: table, main: `<div class="rp-two"><div>
      ${rpMap(cur, A, B)}
      <div class="scrub"><button class="btn" type="button" id="rp-play" data-act="rp-play" aria-pressed="${RP.playing}">${RP.playing ? 'Pause' : 'Play'}</button>
        <select class="ctl" id="rp-speed" aria-label="Playback speed">${[5, 10, 20, 40].map(x => `<option value="${x}"${x === RP.speed ? ' selected' : ''}>${x}× speed</option>`).join('')}</select>
        <input type="range" id="rp-scrub" min="${Math.ceil(m.start)}" max="${Math.floor(m.end)}" step="2" value="${Math.round(t)}" aria-label="Battle time"><output id="rp-clock">${clockOf(t - m.start)}</output></div>
      <p class="legend"><span><i class="key ka"></i>${esc(A.name)}</span><span><i class="key kb"></i>${esc(B.name)}</span><span><i class="mk ally"></i>Same team as A</span><span><i class="mk foe"></i>Other team</span><span><i class="mk cap"></i>Capture area</span><span><i class="lg pr"></i>Next 20 s: curved if it keeps turning, dashed if it holds course</span>${sight}</p>
      <p class="legend">${fire}</p>
      <div class="rp-feed" id="rp-feed" aria-live="off">${rpFeed(cur, t)}</div>
      <p class="count">Shells and torpedoes take the colour of A, of B, of A’s team (grey) or of the other team (red). A shell is drawn along the straight line from the gun to where the salvo landed, at an even pace; a torpedo follows the positions the replay recorded, and one whose end was not recorded is run out to its range.${old}</p>
      <p class="count">Push is how far along the line from the ship’s own spawn to the enemy spawn it sat: 0% at home, 100% at theirs. ${note}</p>
    </div><div>
      ${rpLine('dist', 'Distance to the nearest spotted enemy', 'km', [{ name: A.name, k: 'a', pts: pa.series }, { name: B.name, k: 'b', pts: pb.series }], m.end - m.start)}
    </div></div>` };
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
  return `<svg class="rp-map" viewBox="0 0 1000 1000" role="img" aria-label="Map of ${esc(m.mapName)}${B ? ` with the tracks of ${esc(A.name)} and ${esc(B.name)}` : ''}">
    <rect class="sea" width="1000" height="1000"/>${mp ? `<image class="land" href="${mp.href}" width="1000" height="1000" preserveAspectRatio="none"/>` : ''}<g class="grid">${g}</g><g class="glab">${labels}</g>${caps}
    ${B ? trail(B, 'b') + trail(A, 'a') : ''}<g id="rp-now">${rpNow(cur, A, B, RP.t != null ? RP.t : m.end)}</g></svg>`;
}
// Health of a ship at time t as a share of its full health, null when the replay has no reading yet.
function rpHealthAt(cur, p, t) {
  const h = cur.raw.health && cur.raw.health[p.e];
  if (!h || !h.length || !p.hp) return null;
  let v = null;
  for (let i = 0; i < h.length && h[i] <= t; i += 2) v = h[i + 1];
  return v == null ? null : Math.max(0, Math.min(1, v / p.hp));
}
// What has just happened at time t: the last few sinkings and chat lines, newest first.
function rpFeed(cur, t) {
  const a = cur.raw, m = a.meta, ev = [];
  for (const d of a.deaths || []) if (d[0] <= t) { const v = cur.P.get(d[1]), k = cur.P.get(d[2]);
    ev.push([d[0], `<b class="${k && k.team === m.myTeam ? 'ours' : 'theirs'}">${k ? esc(k.name) : 'Someone'}</b> sank <b class="${v && v.team === m.myTeam ? 'ours' : 'theirs'}">${v ? esc(v.name) : 'a ship'}</b>${d[3] ? ' with ' + esc(sbCause(d[3])) : ''}`]); }
  for (const c of a.chat || []) if (c[0] <= t) { const p = cur.P.get(c[1]);
    ev.push([c[0], `<b class="${p ? (p.team === m.myTeam ? 'ours' : 'theirs') : ''}">${p ? esc(p.name) : 'Unknown'}</b>: ${esc(c[3])}`]); }
  ev.sort((x, y) => y[0] - x[0]);
  return ev.length ? ev.slice(0, 6).map(e => `<p><span>${clockOf(Math.max(0, e[0] - m.start))}</span>${e[1]}</p>`).join('') : '<p class="count">Sinkings and chat appear here as the battle plays.</p>';
}
// Shells and torpedoes in the water at time t.
function rpFireNow(cur, A, B, t, X, Y) {
  const f1 = v => v.toFixed(1), side = o => !B ? ((cur.P.get(o) || {}).team === A.team ? 'fa' : 'ffo') : o === A.e ? 'fa' : o === B.e ? 'fb' : (cur.P.get(o) || {}).team === A.team ? 'fal' : 'ffo';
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
// The Replay tab shows every ship from the recorder's side; Compare marks players A and B.
const rpMe = cur => cur.P.get(cur.raw.meta.me) || cur.raw.players[0];
const rpNowHtml = (cur, t) => RP.btab === 'replay' ? rvNow(cur, t) : rpNow(cur, cur.P.get(RP.a), cur.P.get(RP.b), t);
function rpNow(cur, A, B, t) {
  const W = rpSize(cur), X = x => (x / W + 0.5) * 1000, Y = z => (0.5 - z / W) * 1000, rpPosAt = rpPosLerp;      // ships glide between fixes here
  let h = '';
  const mp = rpMapOf(cur), me = RP.sight && mp && !(A.died != null && t > A.died) ? rpPosAt(cur.raw.tracks[A.e] || [], t, 6) : null;
  if (me) for (const p of cur.raw.players) {               // sightlines from A to every enemy whose position is known now
    if (p.team === A.team || (p.died != null && t > p.died)) continue;
    const q = rpPosAt(cur.raw.tracks[p.e] || [], t, 6);
    if (q) h += `<path class="sight${landBetween(mp, W, me, q) ? ' blocked' : ''}" d="M${X(me[0]).toFixed(1)} ${Y(me[1]).toFixed(1)}L${X(q[0]).toFixed(1)} ${Y(q[1]).toFixed(1)}"/>`;
  }
  const pair = B ? [[B, 'b'], [A, 'a']] : [];
  for (const p of cur.raw.players) {
    if (B && (p.e === A.e || p.e === B.e)) continue;
    const gone = p.died != null && t > p.died;
    if (gone && B) continue;
    const q = rpPosAt(cur.raw.tracks[p.e] || [], gone ? p.died : t, gone ? 12 : 6);
    if (!q) continue;
    const x = X(q[0]).toFixed(1), y = Y(q[1]).toFixed(1);
    if (!B) {            // the Replay tab: every ship as a hull pointing where it heads, by team, the recorder marked
      const k = p.team === A.team ? 'ours' : 'theirs';
      h += gone ? `<path class="wreck ${k}" d="M${x - 9} ${y - 9}l18 18m0 -18l-18 18"><title>${esc(p.name)} was sunk here</title></path>`
        : `<path class="hullmk ${k}${p.e === A.e ? ' me' : ''}" d="M0 -17L10 12L0 6L-10 12Z" transform="translate(${x} ${y}) rotate(${q[2]})"><title>${esc(p.name)}, ${esc(pship(p))}</title></path>`;
      continue;
    }
    h += p.team === A.team ? `<circle class="ally" cx="${x}" cy="${y}" r="7"><title>${esc(p.name)}, ${esc(pship(p))}</title></circle>`
      : `<rect class="foe" x="${(x - 6).toFixed(1)}" y="${(y - 6).toFixed(1)}" width="12" height="12" transform="rotate(45 ${x} ${y})"><title>${esc(p.name)}, ${esc(pship(p))}</title></rect>`;
  }
  h += rpFireNow(cur, A, B, t, X, Y);
  if (RP.names) for (const p of cur.raw.players) {            // a name and a health bar by every ship in view
    if (p.died != null && t > p.died) continue;
    const q = rpPosAt(cur.raw.tracks[p.e] || [], t, 6);
    if (!q) continue;
    const x = X(q[0]), y = Y(q[1]), hp = rpHealthAt(cur, p, t), side = p.team === A.team ? 'ours' : 'theirs';
    h += `<text class="tag ${side}" x="${x.toFixed(1)}" y="${(y - 20).toFixed(1)}" text-anchor="middle">${esc(p.name)}</text>`
      + (hp != null ? `<rect class="hpbar" x="${(x - 20).toFixed(1)}" y="${(y - 16).toFixed(1)}" width="40" height="4"/><rect class="hp ${side}" x="${(x - 20).toFixed(1)}" y="${(y - 16).toFixed(1)}" width="${(40 * hp).toFixed(1)}" height="4"/>` : '');
  }
  const shot = B ? RP.shot : null;
  if (shot && Math.abs(t - shot.t) <= 2) h += `<path class="shotline" d="M${X(shot.ox).toFixed(1)} ${Y(shot.oz).toFixed(1)}L${X(shot.lx).toFixed(1)} ${Y(shot.lz).toFixed(1)}"/><circle class="shotend" cx="${X(shot.lx).toFixed(1)}" cy="${Y(shot.lz).toFixed(1)}" r="9"><title>Where the reviewed salvo landed</title></circle>`;
  for (const [p, k] of pair) {       // where each ship is heading over the next 20 seconds
    if (p.died != null && t > p.died) continue;
    const tr = cur.raw.tracks[p.e] || [], now = rpPosAt(tr, t, 3), was = rpPosAt(tr, t - 4, 3);
    if (!now || !was) continue;
    const vx = (now[0] - was[0]) / 4, vz = (now[1] - was[1]) / 4, kn = Math.hypot(vx, vz) / (2.6854 / 30);
    if (kn < 3) continue;
    const om = ((now[2] - was[2] + 540) % 360 - 180) / 4, crs = Math.atan2(vx, vz) * 180 / Math.PI;
    const d = pts => pts.map((q, i) => (i ? 'L' : 'M') + X(q[0]).toFixed(1) + ' ' + Y(q[1]).toFixed(1)).join('');
    h += `<path class="pred p${k} straight" d="${d(rpTravel(now[0], now[1], crs, kn, 0, 0, 20, 20))}"/><path class="pred p${k}" d="${d(rpTravel(now[0], now[1], crs, kn, 0, om, 20, 1))}"/>`;
  }
  for (const [p, k] of pair) {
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
  return { main: `<p class="pl-note">Each dot is one main-battery salvo, placed where its shells landed relative to the ship they were aimed at, seen from the shooter. The square is the target’s centre. Filled dots hit at least once.</p>
    <div class="scats">${rpScatter(a, 'a', A.name, cur.raw.meta.start, lim)}${rpScatter(b, 'b', B.name, cur.raw.meta.start, lim)}</div>`,
    side: `${rpCompare(A, B, rows)}<p class="pl-note">${[say(A, a), say(B, b)].filter(Boolean).join(' ')} Ahead and behind are measured along the target’s course at the moment the shells arrived, for targets that were under way.</p>` };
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
  const main = `<div id="rp-review"><p class="pl-note">One salvo at a time. The drawing shows the target when the guns fired, the path it really took while the shells were in the air, where it would have been had it held its course and speed, and where its turn was taking it. Compare those with where the shells fell.</p>
    <div class="rv-ctl">
      <div class="seg" role="group" aria-label="Whose salvos"><button data-act="rv-who" data-v="a" aria-pressed="${RP.rv.who === 'a'}">${esc(A.name)}</button><button data-act="rv-who" data-v="b" aria-pressed="${RP.rv.who === 'b'}">${esc(B.name)}</button></div>
      <select class="ctl" id="rv-filter" aria-label="Which salvos">${opt('all', 'All salvos')}${opt('turn', 'Target was turning')}${opt('miss', 'Complete misses')}</select>
    </div>
    <div id="rv-body">${rpReviewBody(cur)}</div></div>`;
  return { main, side: rpReviewParts(cur).side };
}
function rpReviewBody(cur) {          // the slider stays in place while its content is redrawn, so it can be dragged
  const n = rpReviewList(cur).length;
  RP.rv.i = Math.max(0, Math.min(n - 1, RP.rv.i));
  return `${n ? `<div class="rv-nav"><button class="btn" data-act="rv-step" data-v="-1">Previous</button>
      <input type="range" id="rv-slider" min="0" max="${n - 1}" value="${RP.rv.i}" aria-label="Salvo"${n < 2 ? ' disabled' : ''}>
      <button class="btn" data-act="rv-step" data-v="1">Next</button></div>` : ''}<div id="rv-content">${rpReviewContent(cur)}</div>`;
}
const rpReviewContent = cur => rpReviewParts(cur).fig;
// The salvo under review: its drawing for the middle, its figures for the inspector. -> { fig, side }
function rpReviewParts(cur) {
  const list = rpReviewList(cur), k = RP.rv.who === 'b' ? 'b' : 'a', who = cur.P.get(k === 'b' ? RP.b : RP.a);
  if (!list.length) { RP.shot = null; return { fig: `<p class="pl-note">No main-battery salvos to show for ${esc(who.name)} with this filter. A salvo needs a visible target to be reviewed.</p>`, side: '' }; }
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
  return { fig: `<p class="rv-title"><b>Salvo ${RP.rv.i + 1} of ${list.length}</b> at ${clockOf(s.t - m.start)} <button class="btn quiet" data-act="rv-map">Show this moment on the map</button></p>
    <div class="rv-figw">${rpSalvoFigure(s, k, tg)}
      <p class="legend"><span><i class="lg hull0"></i>Target when the guns fired</span><span><i class="lg hull1"></i>Target when the shells arrived</span><span><i class="lg path"></i>Its real path</span>
        <span><i class="lg sq"></i>Had it held course and speed</span><span><i class="lg dm"></i>Had it kept turning as it was</span><span><i class="lg sh k${k}"></i>Shell, filled if it hit</span><span><i class="lg cx"></i>Salvo centre</span></p></div>`,
    side: `<p class="rv-sub">Salvo ${RP.rv.i + 1} of ${list.length} by ${esc(who.name)}, at ${clockOf(s.t - m.start)}</p><table class="cmp one"><tbody>${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</tbody></table><p class="pl-note">${verdict}</p>
      <p class="pl-note">The turn-aware point holds the turn rate the ship had when the guns fired, and its change of speed for three seconds. The rudder angle comes from the replay and is shown for reference: steering the prediction by it tested worse than the turn rate the ship was already showing.</p>` };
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
  return { main: `<p class="pl-note">Each spoke counts main-battery shells that struck the ship, by the direction they came from relative to its bow. Long spokes on the beam mean the ship was showing its side.</p>
    <div class="scats">${rpRose(a, 'a', A.name)}${rpRose(b, 'b', B.name)}</div>`,
    side: `${rpCompare(A, B, rows)}<p class="pl-note">${[say(A, a), say(B, b)].filter(Boolean).join(' ')} Damaging means a penetration or citadel; bounced means a ricochet or a shatter. A shell counts as armour-piercing when its ammunition type produced one of those results in this battle, so high-explosive hits are left out of those rows.</p>` };
}

/* ---------- scoreboard: labels shared with inspect.js, which draws the results screen for every player ---------- */
const SB_RIBBONS = [['MAIN_CALIBER', 'Main battery hits'], ['MAIN_CALIBER_PENETRATION', 'Penetrations'], ['CITADEL', 'Citadel hits'], ['MAIN_CALIBER_OVER_PENETRATION', 'Overpenetrations'],
  ['MAIN_CALIBER_RICOCHET', 'Ricochets'], ['MAIN_CALIBER_NO_PENETRATION', 'Non-penetrations'], ['BULGE', 'Torpedo protection hits'], ['SECONDARY_CALIBER', 'Secondary hits'],
  ['TORPEDO', 'Torpedo hits'], ['BOMB', 'Bomb hits'], ['ROCKET', 'Rocket hits'], ['DBOMB', 'Depth charge hits'], ['BURN', 'Fires set'], ['FLOOD', 'Floodings caused'],
  ['CRIT', 'Incapacitations'], ['FRAG', 'Ships destroyed'], ['PLANE', 'Aircraft shot down'], ['DETECTED', 'Spotted'], ['BASE_CAPTURE', 'Captured'],
  ['BASE_CAPTURE_ASSIST', 'Assisted in capture'], ['BASE_DEFENSE', 'Defended'], ['SUPPRESSED', 'Suppressed']];
const SB_CAUSES = { AP_SHELL: 'AP shell', HE_SHELL: 'HE shell', CS_SHELL: 'SAP shell', ARTILLERY: 'gunfire', ATBA: 'secondary guns', TORPEDO: 'torpedo', BURNING: 'fire', FLOOD: 'flooding',
  RAM: 'ramming', BOMB: 'bomb', TBOMB: 'aerial torpedo', ROCKET: 'rocket', SKIP_BOMB: 'skip bomb', DBOMB: 'depth charge', ADBOMB: 'airstrike depth charge', SEA_MINE: 'mine', DETONATE: 'detonation' };
const SB_AWARDS = { FIRST_BLOOD: 'First Blood', DREADNOUGHT: 'Dreadnought', RETRIBUTION: 'It’s Just a Flesh Wound', INSTANT_KILL: 'Devastating Strike', DOUBLE_KILL: 'Double Strike',
  MAIN_CALIBER: 'High Caliber', ATBA_CALIBER: 'Close Quarters Expert', WARRIOR: 'Kraken Unleashed', SUPPORT: 'Confederate', WITHERING: 'Witherer', ARSONIST: 'Arsonist',
  FIREPROOF: 'Fireproof', HEADBUTT: 'Die-Hard', COMBAT_RECON: 'Combat Scout', UNSINKABLE: 'Unsinkable', DETONATED: 'Detonation', LIQUIDATOR: 'Liquidator', CLEAR_SKY: 'Clear Sky' };
const SB_CHANNELS = { battle_common: 'All', battle_team: 'Team', battle_prebattle: 'Division' };
const sbCause = c => c ? SB_CAUSES[c] || tidyName(c).toLowerCase() : '';
const sbAward = n => { if (!n) return 'Achievement'; const own = gameName(GN.names, 'ach', n); if (own) return own; const div = /_SQUAD$/.test(n), base = n.replace(/_SQUAD$/, ''); return (SB_AWARDS[base] || tidyName(base)) + (div ? ' (division)' : ''); };
const sbWho = p => p ? `${esc(pname(p))} <small>${esc(pship(p))}</small>` : 'a ship outside the roster';
/* ---------- playing the battle on the map ---------- */
let rpRaf = 0, rpTick = 0, rpFeedHtml = '';
function rpShowFeed() {            // rewritten only when its lines change, so it does not flicker while the battle plays
  const el = $('#rp-feed'), cur = RP.cur;
  if (!el || !cur) return;
  const h = rpFeed(cur, RP.t != null ? RP.t : cur.raw.meta.end);
  if (h !== rpFeedHtml || !el.firstChild) { rpFeedHtml = h; el.innerHTML = h; }
}
function rpShowTime() {
  const cur = RP.cur, g = $('#rp-now');
  if (!cur || !g) return false;
  g.innerHTML = rpNowHtml(cur, RP.t != null ? RP.t : cur.raw.meta.end);
  rpShowFeed(); rpShowRosters();
  if (RP.btab === 'replay') rvShowOverlay();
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
  if (ck && RP.btab !== 'replay') ck.textContent = clockOf(RP.t - m.start);
  if (RP.t >= m.end) return rpPlay(false);
  rpRaf = requestAnimationFrame(rpFrame);
}

/* ---------- the Replay tab: the whole battle on the map, a roster each side ---------- */
const CLS_ORDER = { CV: 0, BB: 1, CA: 2, DD: 3, SS: 4 };
function rpRosterHtml(cur, ours, t) {
  const m = cur.raw.meta, list = cur.raw.players.filter(p => (p.team === m.myTeam) === ours)
    .sort((x, y) => (CLS_ORDER[x.cls] ?? 9) - (CLS_ORDER[y.cls] ?? 9) || (y.tier || 0) - (x.tier || 0) || (x.name < y.name ? -1 : 1));
  let afloat = 0, hpNow = 0, hpAll = 0;
  const rows = list.map(p => {
    const dead = p.died != null && t >= p.died, f = dead ? 0 : rpHealthAt(cur, p, t), hp = p.hp || 0;
    if (!dead) afloat++;
    hpAll += hp; hpNow += hp * (f == null ? 1 : f);
    return `<div class="rr${dead ? ' dead' : ''}${p.e === m.me ? ' me' : ''}"><span class="cls">${p.cls || '?'}</span><span class="nm">${esc(p.name)}</span><span class="hpn">${dead ? 'Sunk' : f == null || !hp ? dash : int(hp * f)}</span>
      <small>${esc(pship(p))}</small><span class="bar"><i class="${ours ? 'ours' : 'theirs'}" style="width:${dead ? 0 : Math.round((f == null ? 1 : f) * 100)}%"></i></span></div>`;
  }).join('');
  return `<h3>${ours ? 'Recording player’s team' : 'Enemy team'}</h3><p class="count">${afloat} of ${list.length} afloat${hpAll ? ', ' + Math.round(hpNow / hpAll * 100) + '% of health left' : ''}</p>${rows}`;
}
let rpRosterShown = ['', ''];
function rpShowRosters() {
  const cur = RP.cur, a = $('#rpl-ours'), b = $('#rpl-theirs');
  if (!cur || !a || !b) return;
  const t = RP.t != null ? RP.t : cur.raw.meta.end;
  [a, b].forEach((el, i) => { const h = rpRosterHtml(cur, i === 0, t); if (h !== rpRosterShown[i] || !el.firstChild) { rpRosterShown[i] = h; el.innerHTML = h; } });
}

/* ---------- the Builds tab: what every ship in the battle was fitted with ---------- */
const bChips = (kind, list) => list && list.length ? `<span class="ribs">${list.map(x => x ? `<span class="rib">${esc(buildLabel(GN.names, kind, x))}</span>` : '<span class="rib none">Empty slot</span>').join('')}</span>` : dash;
/* ---------- Builds: what each ship carried; the player picked (IN.open, shared with the scoreboard) in the inspector ---------- */
const BD = { names: LS.get('bdNames', false) === true };      // names: full names in the table, else short codes
const BD_CONS = { crashCrew: 'DCP', regenCrew: 'Repair', sonar: 'Hydro', rls: 'Radar', smokeGenerator: 'Smoke', speedBoosters: 'Boost', airDefenseDisp: 'DFAA', artilleryBoosters: 'MBRB',
  torpedoReloader: 'TRB', scout: 'Spotter', fighter: 'Fighter', callFighters: 'Fighters', hydrophone: 'Phone', submarineLocator: 'Sub radar', fastRudders: 'Rudders', depthCharges: 'DC',
  regenerateHealth: 'Repair', healForsage: 'Cooling', planeSmokeGenerator: 'Curtain', weaponReloadBooster: 'Reload', subsEnergyFreeze: 'Battery', invulnerable: 'Invuln', minefield: 'Mines' };
// A player's consumables: by type when the summary has them (format 7), else the items carried. -> [[code, full name]]
const bdCons = p => p.cn && Object.keys(p.cn).length ? Object.keys(p.cn).map(c => [BD_CONS[c] || buildCode(inConsName(c)), inConsName(c)])
  : ((p.build || {}).co || []).map(x => { const n = buildLabel(GN.names, 'co', x); return [buildCode(n), n]; });
// The captain's skill grid of the ship's class, the skills taken lit: 4 rows by point cost, 6 columns.
function bdGrid(p, big) {
  const grid = SKILL_GRID[p.cls], taken = new Set((p.build || {}).sk || []);
  if (!grid) return '';
  const cells = Array(24).fill(null);
  for (const [k, g] of Object.entries(grid)) if (g[0] >= 1 && g[0] <= 4 && g[1] >= 1 && g[1] <= 6) cells[(g[0] - 1) * 6 + g[1] - 1] = [k, g];
  return `<span class="bd-grid${big ? ' big' : ''}" role="img" aria-label="${taken.size} skills taken">${cells.map(c => c ? `<i class="${taken.has(c[0]) ? 'on ' + c[1][2] : ''}" title="${esc(buildLabel(GN.names, 'sk', c[0]))}, ${c[1][0]} pt"></i>` : '<i class="gap"></i>').join('')}</span>`;
}
function rpBuildsTab(cur) {
  const m = cur.raw.meta;
  if (!cur.raw.players.some(p => p.build)) return { main: `<section class="panel"><h2>Builds</h2><p class="sub">${cur.raw.v < 6
    ? 'This battle was analysed before upgrades and captain skills were read. Deck Log analyses such battles again by itself when their replay file is still in the replay folder; if this one’s file is elsewhere, add it again by hand.'
    : 'This replay holds no ship configurations.'}</p></section>` };
  const D = inData(cur), pick = IN.shut ? null : inPick(cur, D), full = BD.names;
  const ups = b => !(b.up || []).length ? dash : full ? bChips('up', b.up) : `<span class="bd-ups">${b.up.map(u => { if (!u) return '<span class="bd-up none" title="Empty slot">–</span>'; const n = buildLabel(GN.names, 'up', u);
    return `<span class="bd-up" title="${esc(n)}">${esc(buildCode(n))}</span>`; }).join('')}</span>`;
  const skills = (p, row) => { const b = p.build || {}; if (!(b.sk || []).length) return dash;
    const pts = row && row.sk ? `<small class="tone-${row.sk.tone}">${row.sk.pts} pts · ${plural(row.sk.n, 'skill')}</small>` : '';
    return full ? `${bChips('sk', b.sk)}${pts}` : `<span class="bd-skl">${bdGrid(p) || bChips('sk', b.sk)}${pts}</span>`; };
  const cons = p => { const list = bdCons(p); return list.length ? `<span class="ribs">${list.map(c => `<span class="rib"${full ? '' : ` title="${esc(c[1])}"`}>${esc(full ? c[1] : c[0])}</span>`).join('')}</span>` : dash; };
  const team = (label, enemy) => {
    const list = cur.raw.players.filter(p => (p.team === m.myTeam) !== enemy).sort((x, y) => (CLS_ORDER[x.cls] ?? 9) - (CLS_ORDER[y.cls] ?? 9) || (y.res ? y.res.dmg : 0) - (x.res ? x.res.dmg : 0));
    const rows = list.map(p => { const row = D.by.get(p.e), b = p.build || {}, rel = row ? (row.mate ? 'mate' : row.rel) : enemy ? 'enemy' : 'ally';
      return `<tr class="row bd-row ${rel}" data-act="bd-pick" data-v="${p.e}" tabindex="0" aria-current="${!!pick && pick.p === p}"><td class="bd-who"><span class="in-nl"><span class="cls ${rel}">${p.cls || '?'}</span><span class="nm">${esc(row ? row.v.name : pname(p))}</span></span><small>${esc(pship(p))}</small></td>
        <td>${p.build ? ups(b) : '<small>Never spotted</small>'}</td><td>${p.build ? skills(p, row) : ''}</td><td>${p.build || p.cn ? cons(p) : ''}</td></tr>`; }).join('');
    return `<div class="bd-team"><h3 class="bd-h ${enemy ? 'en' : 'al'}">${label}</h3><table class="pl-t bd-t${full ? ' full' : ''}"><thead><tr><th>Player</th><th>Upgrades, slot 1 to 6</th><th>Captain skills</th><th>Consumables</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  };
  const main = `<div class="bd-top"><p class="pl-note">What each ship carried into this battle. ${GN.found ? '' : 'Names are the game’s internal ones because no World of Warships install was found beside the replay folder. '}Every battle’s builds are added up by ship in the Battles tab, under Ships.</p>
      <span class="seg" role="group" aria-label="Show"><button type="button" data-act="bd-names" data-v="0" aria-pressed="${!full}">Codes</button><button type="button" data-act="bd-names" data-v="1" aria-pressed="${full}">Full names</button></span>
      <button class="btn" data-act="bd-copy">Copy</button></div>
    <div class="wd-pair bd-pair">${team('Allies', false)}${team('Enemies', true)}</div>`;
  return Object.assign({ main }, bdSide(cur, D));
}
function bdSide(cur, D) {
  const row = IN.shut ? null : inPick(cur, D);
  if (!row) return { sideKey: '', side: '' };
  const p = row.p, b = p.build || {}, grid = SKILL_GRID[p.cls] || {};
  const ups = (b.up || []).length ? `<ol class="bd-list">${b.up.map((u, i) => { const n = u ? buildLabel(GN.names, 'up', u) : '';
    return `<li><span class="bd-n">${i + 1}</span>${u ? `<b class="bd-up">${esc(buildCode(n))}</b><span>${esc(n)}</span>` : '<span class="bd-up none">–</span><small>Empty slot</small>'}</li>`; }).join('')}</ol>` : '';
  const sks = (b.sk || []).map(x => [x, (grid[x] || [])[0] || 0]).sort((x, y) => (x[1] || 9) - (y[1] || 9));
  const skills = sks.length ? `${row.sk ? `<p class="in-pts tone-${row.sk.tone}">${row.sk.pts} skill points in ${plural(row.sk.n, 'skill')}${row.sk.hover ? ` <small>${esc(row.sk.hover)}</small>` : ''}</p>` : ''}${bdGrid(p, true)}
    <ul class="bd-sks">${sks.map(x => `<li><span>${esc(buildLabel(GN.names, 'sk', x[0]))}</span>${x[1] ? `<small>${x[1]} pt</small>` : ''}</li>`).join('')}</ul>` : '';
  const cons = bdCons(p), types = p.cn || {};
  const consHtml = cons.length ? `<ul class="bd-sks">${(Object.keys(types).length ? Object.keys(types).map(c => [inConsName(c), types[c] < 0 ? '∞' : types[c] != null ? '×' + types[c] : '']) : cons.map(c => [c[1], ''])).map(x => `<li><span>${esc(x[0])}</span>${x[1] ? `<small>${x[1]}</small>` : ''}</li>`).join('')}</ul>` : '';
  const sigs = (b.sg || []).length ? `<p class="ribs">${b.sg.map(x => `<span class="rib">${esc(gameName(GN.names, 'sg', x) || buildLabel(GN.names, 'sg', x).replace(/ Signal Flag$/, ''))}</span>`).join('')}</p>` : '';
  const key = p.si || 'id' + p.ship, can = !!p.build;
  const side = `<div class="in-pl" data-e="${p.e}">${sdHead(esc(row.v.name), `<span class="${row.rel === 'enemy' ? 'en' : 'al'}">${inRelName(row)}</span> · ${ROMAN[p.tier] || ''} ${esc(row.v.ship)} · ${IN_CLS_NAME[p.cls] || 'Ship'}`, '', 'bd-x')}
    ${!can ? '<p class="pl-note">This ship was never spotted, so the replay does not hold its build.</p>' : ''}
    ${sdSec('Upgrades', ups)}${sdSec('Captain skills', skills)}${sdSec('Consumables', consHtml)}${sdSec('Signals', sigs)}
    ${sdActs([`<button class="btn" data-act="bd-ship" data-v="${esc(key)}">Every ${esc(row.v.ship)} build</button>`,
      can ? `<button class="btn" data-act="in-link" data-v="shiptool" data-e="${p.e}">ShipTool ↗</button>` : '', can ? `<button class="btn" data-act="in-link" data-v="wowssb" data-e="${p.e}">ShipBuilder ↗</button>` : ''])}</div>`;
  return { sideKey: 'builds:' + p.e, sideLabel: 'Build', side };
}
function bdCopy(cur) {
  const m = cur.raw.meta, rows = [['Team', 'Player', 'Ship', 'Upgrades', 'Captain skills', 'Consumables', 'Signals']];
  for (const p of cur.raw.players) { const b = p.build || {};
    rows.push([p.team === m.myTeam ? 'Allies' : 'Enemies', pname(p), pship(p), (b.up || []).map(u => u ? buildLabel(GN.names, 'up', u) : '-').join(', '), (b.sk || []).map(x => buildLabel(GN.names, 'sk', x)).join(', '),
      bdCons(p).map(c => c[1]).join(', '), (b.sg || []).map(x => buildLabel(GN.names, 'sg', x)).join(', ')]); }
  return inClip(toTsv(rows), 'Builds copied');
}

/* ---------- Ships: every ship seen in the analysed battles, its results and its builds ---------- */
// Each battle keeps one small record (rp:sh:<id>) with a row per player: results, main-battery
// accuracy, lead and miss from the salvos the recorder saw, hits taken by angle, the build, and who
// sailed it on which side. calc.js shipTable adds them up by ship. Raise SH_V when shRecord changes;
// older records are rebuilt.
const SH_V = 4;
const SH = { recs: null, job: null, broken: '', view: LS.get('shView', 'stats') === 'matrix' ? 'matrix' : 'stats', cls: LS.get('shCls', ''), who: 'all', q: '', kind: LS.get('shKind', 'sk') === 'up' ? 'up' : 'sk', sort: { k: 'n', d: -1 },
  open: null, shut: false, shown: null };      // open: the ship picked (null: the first row); shut: the inspector closed by ✕ until the next pick
function shRecord(cur) {
  const a = cur.raw, m = a.meta, won = m.result === 'win' ? 1 : m.result === 'loss' ? 0 : m.result === 'draw' ? -1 : null, r0 = v => v == null ? null : Math.round(v);
  const ps = a.players.filter(p => !p.bot).map(p => {
    const aim = rpAim(cur, p.e), ang = rpAngle(cur, p.e), off = p.res && p.res.shots ? p.res : null, row = {
      si: p.si || '', id: p.ship || 0, sn: p.shipName || '', c: p.cls || '', t: p.tier || 0, me: p.e === m.me ? 1 : 0, nm: p.name || '', tm: p.team === m.myTeam ? 1 : 0,
      w: won == null ? null : won < 0 ? 0 : (p.team === m.myTeam ? won : 1 - won), dmg: p.res ? p.res.dmg : p.e === m.me ? m.damage : null, k: p.res ? p.res.kills : p.e === m.me ? (a.deaths || []).filter(d => d[2] === p.e).length : 0,
      sh: off ? off.shots : sum(aim.S, s => s.n), h: off ? off.hits : sum(aim.S, s => s.hits),
      ld: r0(aim.lead), ln: aim.lead != null ? aim.nMoving : 0, ms: r0(aim.miss), mn: aim.miss != null ? aim.T.length : 0, tk: ang.buckets.slice() };
    if (p.e === m.me) row.sv = p.died == null ? 1 : 0;
    if (p.build) row.b = p.build;
    return row;
  });
  return Object.assign({ v: SH_V, id: a.id, d: m.date || '', ev: a.v, ps }, ps.length ? null : { none: 1 });
}
const shGood = x => !!x && x.v === SH_V && (!!x.none || (x.ps || []).length > 0);        // empty without none: made while the battle was still being stored
const shNeedWork = () => !SH.broken && (!SH.recs || !RP.list.every(r => shGood(SH.recs.get(r.id))));
function shPrepare() {
  if (SH.job) return SH.job;
  SH.job = (async () => {
    try {
      await rpBoot();
      const recs = SH.recs || new Map((await DB.range('rp:sh:')).map(([k, v]) => [k.slice('rp:sh:'.length), v]));
      SH.recs = recs;
      await rpRemake(recs, RP.list.filter(r => !shGood(recs.get(r.id))), { prefix: 'rp:sh:', ok: shGood, make: a => shRecord(rpHydrate(a)), none: { v: SH_V, ps: [], none: 1 },
        say: n => { const el = $('#sh-prep'); if (el) el.textContent = `Adding ${plural(n, 'battle')}`; } });
    } catch (e) { SH.broken = String((e && e.message) || e); }
  })().finally(() => { SH.job = null; if (rpHost() && RP.tab === 'ships') render(); });
  return SH.job;
}
const shName = s => (state.ships.get(s.id) || {}).n || gameName(GN.names, 'ship', s.si) || s.sn || 'Ship ' + s.id;
const SH_COLS = [['n', 'Battles'], ['win', 'Win rate'], ['dmg', 'Damage'], ['kills', 'Kills'], ['hit', 'Main hits'], ['lead', 'Lead'], ['miss', 'Miss'], ['broad', 'Taken broadside'], ['builds', 'Builds']];
const SH_NARROW = new Set(['hit', 'miss', 'broad', 'builds']);       // left out when the middle pane is narrow
const shCell = (s, k) => { const v = s[k]; return v == null ? dash : k === 'win' || k === 'hit' || k === 'broad' ? pct(v, 0) : k === 'lead' ? rpSigned(v, 'ahead', 'behind') : k === 'miss' ? int(v) + ' m' : k === 'kills' ? v.toFixed(2) : int(v); };
const shReady = () => !!SH.recs && !SH.broken && !shNeedWork();
// The ships of the battles in the list, filtered by whose, the name typed and (unless every type) the type.
function shTable(everyType) {
  const live = new Set(RP.list.map(r => r.id)), recs = [...SH.recs].filter(([id]) => live.has(id)).map(x => x[1]);
  const q = SH.q.trim().toLowerCase();
  return shipTable(recs, { me: SH.who === 'me' }).filter(s => (everyType || !SH.cls || s.cls === SH.cls) && (!q || shName(s).toLowerCase().includes(q)));
}
// The left pane: stats or the matrix, the name filter, whose ships, and the ship types with how many of each.
function shLeft() {
  const sel = (id, cur, opts, label) => `<select class="ctl" id="${id}" aria-label="${label}">${opts.map(o => `<option value="${o[0]}"${o[0] === cur ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>`;
  const head = `<div class="seg bl-wide" role="group" aria-label="Ships view"><button data-act="sh-view" data-v="stats" aria-pressed="${SH.view === 'stats'}">Stats and builds</button><button data-act="sh-view" data-v="matrix" aria-pressed="${SH.view === 'matrix'}">Popularity matrix</button></div>
    <input class="ctl" id="sh-q" type="search" placeholder="Filter by ship name" aria-label="Filter by ship name" value="${esc(SH.q)}" autocomplete="off" spellcheck="false">
    ${sel('sh-who', SH.who, [['all', 'Every player'], ['me', 'Recording player only']], 'Whose ships')}
    ${SH.view === 'matrix' ? sel('sh-kind', SH.kind, [['sk', 'Captain skills'], ['up', 'Upgrades']], 'Matrix of') : ''}`;
  return { head, list: `<nav class="bl-list" id="sh-types" aria-label="Ship type">${shTypes()}</nav>`,
    foot: 'Lead is how far ahead of or behind a moving target the salvos landed, miss how far from it. Both need salvos the recorder could see, so they lean toward ships near the recorder.' };
}
function shTypes() {
  const all = shReady() ? shTable(true) : [], most = Math.max(1, all.length);
  return (SH.view === 'matrix' ? [] : [['', 'All types']]).concat(TYPE_ORDER.map(c => [c, TYPE_NAMES[c]])).map(([c, l]) => {
    const ss = all.filter(s => !c || s.cls === c), n = sum(ss, s => s.n);
    return `<button type="button" class="bl-item${ss.length ? '' : ' none'}" data-act="sh-cls" data-v="${c}" aria-current="${SH.cls === c}" title="${plural(ss.length, 'ship')} in ${plural(n, 'ship-battle')}">
      <b>${l}</b><span class="bl-bar"><i style="width:${(ss.length / most * 100).toFixed(0)}%"></i></span><span class="bl-n">${int(ss.length)}</span></button>`;
  }).join('');
}
function shSay() {
  const t = SH.shown;
  if (!t) return '';
  const battles = sum(t, s => s.n), builds = sum(t, s => s.builds);
  return `${plural(t.length, 'ship')}, ${plural(battles, 'ship-battle')}, ${plural(builds, 'build')} · ${SH.who === 'me' ? 'the recording player only' : 'every player together'}`;
}
function shStats(table) {
  const { k, d } = SH.sort, val = s => k === 'name' ? shName(s).toLowerCase() : s[k];
  const rows = table.slice().sort((x, y) => { const a = val(x), b = val(y); return a == null ? (b == null ? 0 : 1) : b == null ? -1 : (a < b ? -d : a > b ? d : 0); });
  const pick = rows.find(s => s.key === SH.open) || rows[0];
  SH.shown = rows;
  const th = (key, label) => `<th${SH_NARROW.has(key) ? ' class="wn"' : ''}><button data-act="sh-sort" data-v="${key}"${SH.sort.k === key ? ` aria-sort="${SH.sort.d > 0 ? 'ascending' : 'descending'}"` : ''}>${label}</button></th>`;
  return `<table class="pl-t sh-t"><thead><tr>${th('name', 'Ship')}${SH_COLS.map(c => th(c[0], c[1])).join('')}</tr></thead><tbody>${rows.map(s => `<tr class="row" data-act="sh-pick" data-v="${esc(s.key)}" tabindex="0" aria-current="${s === pick}">
      <td class="ship"><span class="shipline"><span class="cls">${s.cls || '?'}</span><span class="tier">${ROMAN[s.tier] || ''}</span><span class="nm">${esc(shName(s))}</span></span></td>${SH_COLS.map(c => `<td${SH_NARROW.has(c[0]) ? ' class="wn"' : ''}>${shCell(s, c[0])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function shMatrix(table) {
  if (!SH.cls) return '<p class="pl-note">Choose a ship type on the left: captain skills differ by type, so the matrix is drawn for one type at a time.</p>';
  const mx = buildMatrix(table, SH.kind), kind = SH.kind;
  if (!mx.rows.length) return '<p class="pl-note">No builds recorded for these ships yet.</p>';
  const cols = mx.cols.slice(0, 40);
  return `<div class="mx-wrap"><table class="mx"><thead><tr><th>Ship <small>builds</small></th>${cols.map(c => `<th class="mx-h"><span>${esc(buildLabel(GN.names, kind, c))}</span></th>`).join('')}</tr></thead>
    <tbody>${mx.rows.map(r => `<tr><th>${esc((ROMAN[r.ship.tier] || '') + ' ' + shName(r.ship))} <small>${r.n}</small></th>${r.cells.slice(0, 40).map(v => v == null ? '<td></td>' : `<td style="background:rgba(var(--mx),${(0.12 + v / 100 * 0.78).toFixed(2)})"${v > 76 ? ' class="hi hi2"' : v > 55 ? ' class="hi"' : ''}>${Math.round(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="pl-note">Each cell is the percentage of that ship’s recorded builds carrying the ${kind === 'sk' ? 'skill' : 'upgrade'}; blank means none did. Columns run from the most used to the least${mx.cols.length > 40 ? ', the 40 most used shown' : ''}.</p>`;
}
function shBody() {
  SH.shown = null;
  if (SH.broken) return `<p class="pl-note">The ship records could not be read: ${esc(SH.broken)}</p>`;
  if (!shReady()) { shPrepare(); return '<p class="pl-note" id="sh-prep">Adding up the battles</p>'; }
  const table = shTable();
  if (!table.length) { SH.shown = []; return `<p class="pl-note">${RP.list.length ? 'No ship matches.' : 'Analyse a battle and its ships appear here.'}</p>`; }
  if (SH.view === 'matrix') { SH.shown = table; return shMatrix(table); }
  return shStats(table);
}
function shView() {
  const body = shBody();
  return `<div class="bl-mh"><h1>Ships</h1><span id="sh-say">${shSay()}</span>${SH.view === 'stats' && SH.shown && SH.shown.length > 1 ? '<span class="end">↑ ↓ to move</span>' : ''}</div>
    <div id="sh-body">${body}</div>`;
}
// Typing a ship name: the table, its line, the counts by type and the inspector follow; the box is left alone.
function shFound() {
  const b = $('#sh-body'), say = $('#sh-say'), types = $('#sh-types');
  if (b) b.innerHTML = shBody();
  if (say) say.textContent = shSay();
  if (types) types.innerHTML = shTypes();
  shSideDraw();
}
// The inspector: who sailed the ship picked and how it went, then its builds: upgrades by slot,
// captain skills by their cost in points, consumables, each as the share of the builds carrying it.
const shQuery = s => shName(s).toLowerCase().split(/\s+/).filter(Boolean).map(w => 'ship:' + w).join(' ');
function shSide() {
  if (SH.view !== 'stats' || SH.shut || !SH.shown || !SH.shown.length) return null;
  const s = SH.shown.find(x => x.key === SH.open) || SH.shown[0], games = s.games.slice(0, 8);
  const game = g => `<button type="button" class="sd-game" data-act="sh-battle" data-v="${esc(g.id)}" title="Show this battle in the Battles list">
    <span><b class="${g.me ? 'me' : g.tm ? 'al' : 'en'}">${esc(g.nm || 'A player')}</b> <small>${g.w === 1 ? 'won' : g.w === 0 ? 'lost' : ''}</small></span><span><b>${g.dmg != null ? int(g.dmg) : dash}</b> <small>· ${plural(g.k || 0, 'kill')}</small></span></button>`;
  const bar = (lead, label, n, of) => `<div class="sd-pop"><b>${lead}</b><span style="--w:${(n / of * 100).toFixed(0)}%">${label}</span><em>${n} of ${of}</em></div>`;
  const grid = SKILL_GRID[s.cls] || {}, pts = n => (grid[n] || [])[0] || 0;
  const ups = s.ups.map((list, i) => list.map(([n, c], j) => bar(j ? '' : i + 1, n ? esc(buildLabel(GN.names, 'up', n)) : '<i>Empty</i>', c, s.upN)).join('')).join('');
  const sks = s.sks.slice().sort((a, b) => b[1] - a[1] || pts(a[0]) - pts(b[0])).map(([n, c]) => bar(pts(n) || '', esc(buildLabel(GN.names, 'sk', n)), c, s.skN)).join('');
  const cos = s.cos.map(([n, c]) => bar('', esc(buildLabel(GN.names, 'co', n)), c, s.builds)).join('');
  const none = '<p class="sd-note">None recorded.</p>';
  const html = sdHead(`<span class="tier">${ROMAN[s.tier] || ''}</span> ${esc(shName(s))}`, `${TYPE_ONE[s.cls] || 'Ship'} · ${plural(s.n, 'battle')} · ${plural(s.builds, 'build')}`, '', 'sh-x')
    + sdSec('Who sailed it', games.map(game).join('') + (s.games.length > games.length ? `<p class="sd-note">and ${plural(s.games.length - games.length, 'more battle')}</p>` : ''))
    + (s.builds ? sdSec('Upgrades by slot', `<p class="sd-note sd-first">Each bar is the share of the builds carrying that item.</p>${ups || none}`) + sdSec('Captain skills, by points', sks || none) + sdSec('Consumables', cos || none)
      : '<p class="sd-note">No builds yet for this ship: they come from battles analysed since upgrades and captain skills were read.</p>')
    + sdActs([s.games.some(g => g.me) ? `<button class="btn" data-act="sh-list" data-v="${esc(shQuery(s))}">Its battles in the list</button>` : '']);
  return { key: s.key, html, label: 'Selected ship' };
}
function shSideDraw() { if (rpHost() && RP.tab === 'ships') libSide(shSide()); }

/* ---------- wiring ---------- */
// A battle's stored summary. One that could not be read is in RP.bad, which is not the same as one that is gone.
async function rpFetch(id) {
  try { const a = await DB.get('rp:' + id); RP.bad.delete(id); return a; }
  catch (e) { RP.bad.add(id); return null; }
}
async function rpOpenId(id, view, quiet) {
  const a = await rpFetch(id);
  if (rpKnown(a)) rpOpen(a, view, quiet);
  else if (!RP.bad.has(id)) rpForget(id);
  else if (quiet) render();                                  // its tab says so
  else inToast('This battle could not be read from this computer. It stays in your list.');
}
function rpRetry(id) {
  if (!id) { rpLoaded().then(ok => { if (ok) bkJoin(); else inToast('Reading your saved battles failed again'); }); return; }
  const t = tabFind(FR.strip, FR.strip.on);
  RP.bad.delete(id); render();                               // it says it is opening
  if (rpHost()) rpPick(id); else if (t && t.key === id) rpOpenId(id, t.view, true);
}
async function rpForget(id) {            // its summary is gone, from the copy too: so is its row, its tab and its pick
  while (RP.halt) await RP.halt;         // the list as it is once saved stats are cleared
  const had = RP.list.length;
  RP.list = RP.list.filter(x => x.id !== id);
  if (RP.list.length < had) { await DB.set('rp:index', RP.list); inToast('What was stored of this battle is gone, so it was taken off your list'); }
  if (RP.pick === id) rpUnpick();
  frClose(tabId('battle', id)); render();
}
function rpChooseFolder() { return DESK.chooseFolder().then(async s => { RP.desk.folder = s.folder; RP.desk.note = ''; await rpDeskRefresh(); rpDeskUpgrade(); frDraw(); }); }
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
  const t = e.target.closest('[data-act^="rp-"],[data-act^="rv-"],[data-act^="sh-"],[data-act^="bd-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v;
  if (act === 'rp-add') $('#rp-file').click();
  else if (act === 'rp-sample') rpSample();
  else if (act === 'rp-retry') rpRetry(v);
  else if (act === 'rp-folder') rpChooseFolder();
  else if (act === 'rp-import') rpDeskImport(rpDeskWaiting().slice(0, v === 'all' ? Infinity : 10), false);
  else if (act === 'rp-stop') { if (RP.desk.queued.size) { RP.desk.stop = true; render(); } }
  else if (act === 'rp-tab') rpTabTo(v);
  else if (act === 'rp-pick') { if (e.detail <= 1) rpPick(v); }                       // a double click opens it in a tab (library.js)
  else if (act === 'rp-unpick') { rpUnpick(); render(); }
  else if (act === 'rp-tabopen') { if (RP.pick) rpOpenId(RP.pick, RP.btab); }
  else if (act === 'rp-tm') { RP.trend.metric = v; LS.set('rpMetric', v); render(); }
  else if (act === 'rp-trange') { RP.trend.range = v; LS.set('rpRange', v); render(); }
  else if (act === 'rp-tview') { RP.trend.view = v === 'targets' ? 'targets' : 'plot'; LS.set('trView', RP.trend.view); render(); frTop(); }
  else if (act === 'rp-btab') { RP.playing = false; RP.btab = ['replay', 'builds', 'armor', 'compare'].includes(v) ? v : 'score'; LS.set('rpBtab', RP.btab); render(); frTop(); }
  else if (act === 'rp-cmp') { RP.b = +v; RP.btab = 'compare'; LS.set('rpBtab', 'compare'); render(); frTop(); }
  else if (act === 'bd-pick') { if (!RP.cur) return; IN.open = +v; IN.shut = false; plMark(act, v); rpSide(bdSide(RP.cur, inData(RP.cur))); }
  else if (act === 'bd-x') { if (!RP.cur) return; IN.shut = true; rpSide(bdSide(RP.cur, inData(RP.cur))); const back = $('#app tr[data-act="bd-pick"][aria-current="true"]'); if (back) back.focus({ preventScroll: true }); }
  else if (act === 'bd-names') { BD.names = v === '1'; LS.set('bdNames', BD.names); render(); }
  else if (act === 'bd-copy') { if (RP.cur) bdCopy(RP.cur); }
  else if (act === 'bd-ship') { SH.open = v; SH.shut = false; SH.cls = ''; SH.q = ''; SH.who = 'all'; SH.view = 'stats'; if (!rpHost()) frShow('battles'); if (RP.tab !== 'ships') rpTabTo('ships'); else { render(); frTop(); } }
  else if (act === 'rp-play') rpPlay(!RP.playing);
  else if (act === 'sh-view') { SH.view = v === 'matrix' ? 'matrix' : 'stats'; LS.set('shView', SH.view); render(); }
  else if (act === 'sh-sort') { SH.sort = SH.sort.k === v ? { k: v, d: -SH.sort.d } : { k: v, d: v === 'name' ? 1 : -1 }; render(); }
  else if (act === 'sh-pick') { SH.open = v; SH.shut = false; plMark(act, v); shSideDraw(); }
  else if (act === 'sh-x') { SH.shut = true; shSideDraw(); const back = $('#app tr[data-act="sh-pick"][aria-current="true"]'); if (back) back.focus({ preventScroll: true }); }
  else if (act === 'sh-cls') { SH.cls = v; LS.set('shCls', v); render(); }
  else if (act === 'sh-battle') rpPick(v);
  else if (act === 'sh-list') { RP.q = v; rpTabTo('list'); }
  else if (act === 'rp-open') rpOpenId(v);
  else if (act === 'rv-who') { RP.rv.who = v; RP.rv.i = 0; render(); }
  else if (act === 'rv-step') { RP.rv.i += +v; rpReviewRefresh(false); }
  else if (act === 'rv-map') { if (RP.shot) { RP.t = Math.round(RP.shot.t / 2) * 2; RP.rv.sec = 'pos'; RP.playing = false; render(); frTop(); } }
  else if (act === 'rp-setb') { if (+v !== RP.a) { RP.b = +v; RP.rv.shut = false; render(); } }
  else if (act === 'rp-swap') { [RP.a, RP.b] = [RP.b, RP.a]; render(); }
  else if (act === 'rp-sec') { RP.rv.sec = RP_SECS.some(x => x[0] === v) ? v : 'pos'; RP.rv.shut = false; RP.playing = false; render(); frTop(); }
  else if (act === 'rp-cmpx') { RP.rv.shut = true; render(); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'rp-a') { RP.a = +e.target.value; render(); }
  else if (e.target.id === 'rp-b') { RP.b = +e.target.value; render(); }
  else if (e.target.id === 'sh-who') { SH.who = e.target.value === 'me' ? 'me' : 'all'; render(); }
  else if (e.target.id === 'sh-kind') { SH.kind = e.target.value === 'up' ? 'up' : 'sk'; LS.set('shKind', SH.kind); render(); }
  else if (e.target.id === 'rp-auto') { RP.desk.auto = e.target.checked; DESK.setAuto(RP.desk.auto); }
  else if (e.target.id === 'rp-tw') { Object.assign(RP.trend, { who: e.target.value, kind: '', cls: '', ship: '' }); render(); }
  else if (e.target.id === 'rp-tk') { RP.trend.kind = e.target.value; render(); }
  else if (e.target.id === 'rp-tc') { Object.assign(RP.trend, { cls: e.target.value, ship: '' }); render(); }
  else if (e.target.id === 'rp-ts') { Object.assign(RP.trend, { ship: e.target.value }); render(); }
  else if (e.target.id === 'rp-sight' && RP.cur) { RP.sight = e.target.checked; rpShowTime(); }
  else if (e.target.id === 'rp-shells' && RP.cur) { RP.shells = e.target.checked; LS.set('rpShells', RP.shells); rpShowTime(); }
  else if (e.target.id === 'rp-names' && RP.cur) { RP.names = e.target.checked; LS.set('rpNames', RP.names); rpShowTime(); }
  else if (e.target.id === 'rp-torps' && RP.cur) { RP.torps = e.target.checked; LS.set('rpTorps', RP.torps); rpShowTime(); }
  else if (e.target.id === 'rp-speed') { RP.speed = +e.target.value || 10; LS.set('rpSpeed', RP.speed); }
  else if (e.target.id === 'rv-filter') { RP.rv.filter = e.target.value; RP.rv.i = 0; rpReviewRefresh(true); }
  else if (e.target.id === 'rp-file') { rpAddFiles(e.target.files); e.target.value = ''; }
});
function rpReviewRefresh(whole) {
  if (!RP.cur) return;
  if (whole) { const el = $('#rv-body'); if (el) el.innerHTML = rpReviewBody(RP.cur); rpCompareSide(); return; }
  const el = $('#rv-content'), slider = $('#rv-slider');
  if (el) el.innerHTML = rpReviewContent(RP.cur);
  if (slider) slider.value = RP.rv.i;
  rpCompareSide();
}
document.addEventListener('input', e => {
  if (e.target.id === 'rp-q') { RP.q = e.target.value; libFound(); return; }
  if (e.target.id === 'sh-q') { SH.q = e.target.value; shFound(); return; }
  if (e.target.id === 'rv-slider' && RP.cur) { RP.rv.i = +e.target.value; rpReviewRefresh(false); return; }
  if (e.target.id !== 'rp-scrub' || !RP.cur) return;
  RP.t = +e.target.value;
  const cur = RP.cur;
  $('#rp-now').innerHTML = rpNowHtml(cur, RP.t);
  rpShowFeed(); rpShowRosters();
  $('#rp-clock').textContent = clockOf(RP.t - cur.raw.meta.start);
});
document.addEventListener('pointermove', e => { const svg = e.target.closest && e.target.closest('svg.lc'); if (svg) rpHover(svg, e.clientX); });
document.addEventListener('pointerdown', e => { const svg = e.target.closest && e.target.closest('svg.lc'); if (svg) rpHover(svg, e.clientX); });
document.addEventListener('dragover', e => { if (state.view === 'replays') e.preventDefault(); });
document.addEventListener('drop', e => {
  if (state.view !== 'replays' || !e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault(); frShow('battles'); rpAddFiles(e.dataTransfer.files);
});
