/* =====================================================================
   Match: the battle being played. The desktop shell reads the line-up
   from the tempArenaInfo.json the game writes when a battle loads; this
   file asks Wargaming for each player's Random battle stats and adds
   what Deck Log knows itself: how often they were in your analysed
   replays, and your own notes on them.
   Three panes: the battle and its team averages on the left (mtLeft),
   both teams in the middle (mtMain), the player picked in the inspector
   (mtSide). The sums are classMeans, teamBars and metLog in calc.js.
   ===================================================================== */
'use strict';
const MT = { arena: null, live: false, key: '', rows: new Map(), busy: false, error: null, seq: 0,
  scope: LS.get('mtScope', 'ship') === 'acct' ? 'acct' : 'ship', notes: {}, met: null, metJob: null,
  typed: new Map(), pick: null, shut: false, side: '', saveT: 0, noted: false, unmet: false };        // typed: see mtSaveNote; pick: the name in the inspector (null: the player of this battle); shut: ✕ until the next pick
const mtId = name => state.region + ':' + String(name).toLowerCase();        // notes are kept per server and name
const mtBot = name => /^:.*:$/.test(name);                                   // the game writes bots as :Name:
const MT_CORE = CORE.concat(RATE).map(f => 'pvp.' + f).join(',');

// The notes are written by hand, so they are read before anything is written over them, and one typed while
// they could not be read joins them once they can (noteJoin). -> whether they are read.
async function mtNotes() {
  if (!MT.noted) try {
    const notes = Object.assign({}, await DB.get('notes')), box = $('#mt-note');
    for (const [k, [text, seen]] of MT.typed) {
      const t = noteJoin(notes[k] || '', text, seen);
      if (t) notes[k] = t; else delete notes[k];
      MT.typed.set(k, [t, true]);
      if (box && mtId(box.dataset.v) === k && t !== text) box.value = t;      // it goes on from the whole note
    }
    MT.notes = notes; MT.noted = true;
  } catch (e) { /* the status bar says so, and DB stores no notes until then */ }
  return MT.noted;
}
async function mtBoot() {
  const typed = LS.get('noteEdits', []);
  if (Array.isArray(typed)) for (const x of typed) if (Array.isArray(x) && typeof x[0] === 'string' && Array.isArray(x[1]) && typeof x[1][0] === 'string') { MT.typed.set(x[0], [x[1][0], x[1][1] === true]); if (x[1][0]) MT.notes[x[0]] = x[1][0]; }
  await mtNotes();
  mtKeep();
  if (!DESK.arena) return;
  DESK.onArena(mtSet);
  try { mtSet(await DESK.arena()); } catch (e) { /* no replay folder yet */ }
}
function mtSet(a) {
  if (!a) MT.live = false;
  else {
    MT.live = true;
    const key = a.date + '|' + a.map;
    if (key !== MT.key) { MT.arena = a; MT.key = key; MT.rows = new Map(); MT.error = null; MT.pick = null; MT.shut = false; mtLoad(); }
  }
  if (state.view === 'match' || hoOn()) render(); else frDraw();        // the Match tab's dot says a battle is on, and Home has a Match card
}
// 26 requests for a 12 v 12 battle: one for everyone's account, one for their totals, one per player for their ships.
async function mtLoad() {
  const a = MT.arena, seq = ++MT.seq, region = state.region;
  if (!a || !state.appId) return;
  const names = a.players.map(p => p.name).filter(n => !mtBot(n));
  if (!names.length) return;
  MT.busy = true; MT.error = null;
  const show = () => { if (seq === MT.seq && state.view === 'match') render(); };
  try {
    const found = await wg('account/list', { search: names.join(','), type: 'exact', fields: 'account_id,nickname' }, region);
    if (seq !== MT.seq) return;
    const ids = new Map((found.data || []).map(x => [String(x.nickname).toLowerCase(), x.account_id]));
    for (const n of names) MT.rows.set(n, { id: ids.get(n.toLowerCase()) || 0 });
    const known = [...new Set(ids.values())];
    if (known.length) {
      const info = await wg('account/info', { account_id: known.join(','), fields: 'hidden_profile,' + CORE.map(f => 'statistics.pvp.' + f).join(',') }, region);
      if (seq !== MT.seq) return;
      for (const r of MT.rows.values()) {
        const x = r.id && info.data && info.data[r.id], pvp = x && x.statistics && x.statistics.pvp;
        r.hidden = !!r.id && (!x || !!x.hidden_profile || !pvp);
        r.acct = pvp ? core(pvp) : null;
      }
    }
    show();
    if (!state.ships.size) refreshShips(region).then(show, () => {});
    await Promise.all(a.players.map(async p => {
      const r = MT.rows.get(p.name);
      if (!r || !r.id || r.hidden) return;
      try {
        const s = await wg('ships/stats', { account_id: r.id, fields: 'ship_id,' + MT_CORE }, region);
        if (seq !== MT.seq) return;
        const items = ((s.data && s.data[r.id]) || []).filter(x => x.pvp && x.pvp.battles).map(x => ({ id: x.ship_id, s: core(x.pvp), r: rate(x.pvp) }));
        drLearn(region, r.id, items);
        const mine = items.find(x => x.id === p.ship);
        r.items = items; r.mine = mine || null; r.acctPr = prOf(items); r.ship = mine ? mine.s : Z(); r.shipPr = mine ? prOf([mine]) : null; r.done = true;
      } catch (e) { r.failed = true; }
      show();
    }));
  } catch (e) { if (seq === MT.seq) MT.error = e; }
  if (seq === MT.seq) { MT.busy = false; if (state.view === 'match' || hoOn()) render(); }      // Home's Match card once, when all are in
}
/* ---------- how often each player was in your analysed replays ---------- */
// Every analysed battle keeps a small list of who was in it, and on which side, under rp:ros:<id> (replays.js
// writes it). Battles analysed before that, or before the sides were kept, get theirs here from the stored
// summary, the first time Match opens.
function mtMet() {
  if (MT.met || MT.metJob) return MT.metJob;
  MT.metJob = (async () => {
    await rpBoot();
    const have = new Map((await DB.range('rp:ros:')).map(([k, v]) => [k.slice('rp:ros:'.length), v]));
    for (const r of RP.list) {
      const had = have.get(r.id);
      if (had && had.v === ROS_V) continue;
      let a = await DB.read('rp:' + r.id).catch(() => null);
      if (a === undefined) { await RP.storing; a = await DB.read('rp:' + r.id).catch(() => null); }      // in the list, and still being stored
      if (!rpKnown(a)) continue;
      const ros = rpRoster(a);
      have.set(r.id, ros); await DB.put('rp:ros:' + r.id, ros);
    }
    const live = new Set(RP.list.map(r => r.id));
    MT.unmet = false;
    MT.met = metLog([...have].filter(([id]) => live.has(id)).map(([id, ros]) => Object.assign({ id }, ros)));
  })().catch(() => { MT.met = new Map(); MT.unmet = true; }).finally(() => { MT.metJob = null; if (state.view === 'match') render(); });
  return MT.metJob;
}

/* ---------- the line-up as rows ---------- */
// Each player with the figures of the stats picked (in the ship they are in, or the whole account), by
// class in the game's order, then tier, then name; ours: on the team of the player of this battle.
function mtRows() {
  const ship = MT.scope === 'ship';
  return MT.arena.players.map(p => {
    const r = MT.rows.get(p.name) || {}, s = shipInfo(p.ship), st = ship ? r.ship : r.acct, d = st ? derive(st) : null, pr = ship ? r.shipPr : r.acctPr;
    const dr = !r.items ? null : ship ? (r.mine ? drOf([r.mine]) : null) : drOf(r.items);        // worked out now: its averages grow as the line-up loads
    const inShip = r.ship ? derive(r.ship) : null, low = p.name.toLowerCase();
    return { p, r, s, d: d && d.b ? d : null, pr: pr == null ? null : pr, dr, ours: p.rel !== 2, me: p.rel === 0, bot: mtBot(p.name),
      inShip: inShip && inShip.b ? inShip : null, met: MT.met && p.rel !== 0 ? MT.met.get(low) || null : null, note: MT.notes[mtId(p.name)] || '' };
  }).sort((x, y) => (CLS_ORDER[x.s.y] ?? 9) - (CLS_ORDER[y.s.y] ?? 9) || y.s.t - x.s.t || x.p.name.localeCompare(y.p.name));
}
// Why a row has no figures.
function mtWhy(x) {
  const r = x.r;
  if (x.bot) return 'bot';
  if (r.hidden) return 'hidden profile';
  if (r.failed) return 'not loaded';
  if (r.id === 0) return 'not found on this server';
  if (MT.scope === 'ship' && r.done) return 'no Random battles in this ship yet';
  return state.appId && MT.busy ? 'loading' : '';
}
// A team's averages over the players that have figures.
function mtMeans(rows) {
  const mean = (list, f) => { const l = list.map(f).filter(Number.isFinite); return l.length ? l.reduce((t, v) => t + v, 0) / l.length : null; };
  const got = rows.filter(x => x.d);
  return { n: got.length, wr: mean(got, x => x.d.wr), dmg: mean(got, x => x.d.dmg), pr: mean(rows, x => x.pr), dr: mean(rows, x => x.dr), b: mean(rows, x => x.inShip ? x.inShip.b : null) };
}
const mtPicked = rows => rows.find(x => x.p.name === MT.pick) || rows.find(x => x.me) || rows[0] || null;
const mtWhen = a => { const m = /^(\d\d)\.(\d\d)\.(\d{4}) (\d\d:\d\d)/.exec(a.date); return m ? rpDate(`${m[3]}-${m[2]}-${m[1]}T${m[4]}`) : ''; };
const mtMode = a => a.mode === 'pvp' ? 'Random battle' : tidyName(a.mode) || 'Battle';
const mtTimes = n => n === 1 ? 'once' : n === 2 ? 'twice' : `${int(n)} times`;
const mtRel = x => x.me ? 'You' : x.ours ? 'Your team' : 'Enemy';

/* ---------- the left pane: this battle ---------- */
// One figure for both teams: the two averages as bars, and which is ahead by how much.
function mtVs(label, ours, theirs, fmt, diffFmt) {
  const v = teamBars(ours, theirs);
  if (!v) return '';
  const lead = Math.abs(v.diff) < 1e-9 || diffFmt(Math.abs(v.diff)) === diffFmt(0) ? '<b class="mt-lead">Level</b>'
    : `<b class="mt-lead ${v.diff > 0 ? 'up' : 'down'}">${v.diff > 0 ? 'Yours' : 'Theirs'} +${diffFmt(Math.abs(v.diff))}</b>`;
  const bar = (side, val, w) => `<div class="mt-vs-r"><i class="mt-k ${side}" aria-hidden="true"></i><b>${fmt(val)}</b><span class="mt-bar"><i class="${side}" style="width:${w.toFixed(1)}%"></i></span></div>`;
  return `<div class="mt-vs" role="group" aria-label="${esc(label)}: your team ${esc(fmt(ours))}, enemy team ${esc(fmt(theirs))}"><div class="mt-vs-h"><span>${label}</span>${lead}</div>${bar('ours', ours, v.ours)}${bar('theirs', theirs, v.theirs)}</div>`;
}
function mtLeft(a, rows) {
  const O = mtMeans(rows.filter(x => x.ours)), T = mtMeans(rows.filter(x => !x.ours));
  const vs = [mtVs('Win rate', O.wr, T.wr, v => pct(v), v => v.toFixed(1) + ' pts'), mtVs('PR', O.pr, T.pr, int, int), mtVs('DR', O.dr, T.dr, int, int),
    mtVs('Battles in the ship', O.b, T.b, int, int)].join('');
  const cls = classMeans(rows.map(x => ({ cls: x.s.y, ours: x.ours, v: x.pr })), Object.keys(CLS_ORDER)).filter(c => c.ours.v != null || c.theirs.v != null);
  const met = rows.filter(x => x.met).sort((x, y) => y.met.n - x.met.n || (x.met.last < y.met.last ? 1 : -1));
  const metList = MT.met == null ? '<p class="mt-quiet"><i class="spin"></i>Counting your analysed replays</p>'
    : MT.unmet ? '<p class="mt-quiet">Your saved battles could not be read, so nobody can be listed.</p>'
    : !met.length ? `<p class="mt-quiet">${RP.list.length ? 'Nobody in this battle was in your analysed replays.' : 'Once battles are analysed, the players you have met before are listed here.'}</p>`
    : `<div class="mt-met">${met.map(x => `<button data-act="mt-pick" data-v="${esc(x.p.name)}"><span><b>${esc(x.p.name)}</b> <span class="${x.ours ? 'al' : 'en'}">${x.ours ? 'ally' : 'enemy'}</span></span><small>${mtTimes(x.met.n)} · ${esc(dayLabel(x.met.last.slice(0, 10)))}</small></button>`).join('')}</div>`;
  return `<div class="mt-l">
    <div class="mt-id"><p class="mt-live${MT.live ? ' on' : ''}"><i aria-hidden="true"></i>${MT.live ? 'Being played now' : 'The last battle played'}</p><h1>${esc(mapTitle(a.map))}</h1><p>${esc(mtMode(a))}${mtWhen(a) ? ' · ' + esc(mtWhen(a)) : ''}</p></div>
    ${vs ? sdSec(`Team averages <span class="mt-scope">${MT.scope === 'ship' ? 'in their ships' : 'whole accounts'}</span>`, vs) : ''}
    ${cls.length ? sdSec('Average PR by class', `<table class="mt-cls"><thead><tr><th>Class</th><th>Yours</th><th>Theirs</th></tr></thead><tbody>${cls.map(c => `<tr><td>${esc(TYPE_NAMES[c.cls] || c.cls)}</td><td>${prChip(c.ours.v)}</td><td>${prChip(c.theirs.v)}</td></tr>`).join('')}</tbody></table>`) : ''}
    ${sdSec('Met before', metList)}</div>`;
}

/* ---------- the middle: both teams ---------- */
const MT_TAG = '<span class="mt-tag" title="You wrote a note on this player">note</span>';
function mtTeam(label, list, ours, pick) {
  const M = mtMeans(list), bits = M.n ? [`average of ${int(M.n)}`, M.wr != null ? pct(M.wr) : '', M.pr != null ? 'PR ' + int(M.pr) : '', M.dr != null ? 'DR ' + int(M.dr) : ''].filter(Boolean) : [];
  const body = list.map(x => {
    const { p, s, d } = x;
    const cells = d ? `<td>${int(d.b)}</td><td>${wrCell(d.wr)}</td><td>${prChip(x.pr)}</td><td>${prChip(x.dr)}</td><td>${int(d.dmg)}</td><td class="wd">${dec(d.fr)}</td>`
      : `<td colspan="6" class="mt-none">${mtWhy(x) || dash}</td>`;
    return `<tr class="row${x.me ? ' me' : ''}" data-act="mt-pick" data-v="${esc(p.name)}" tabindex="0" aria-current="${x === pick}"${x.r.id ? ` title="Double-click to open ${esc(p.name)} in a tab"` : ''}>
      <td class="mt-who"><span class="cls ${x.me ? 'self' : ours ? 'ally' : 'enemy'}">${esc(s.y)}</span><b>${esc(p.name)}</b>${x.note ? MT_TAG : ''}<small>${ROMAN[s.t] || ''} ${esc(s.n)}</small></td>
      <td class="mt-ship"><span class="tier">${ROMAN[s.t] || ''}</span>${esc(s.n)}</td>${cells}<td>${x.met ? int(x.met.n) : `<span class="mt-q">${dash}</span>`}</td></tr>`;
  }).join('');
  return `<h2 class="mt-h ${ours ? 'al' : 'en'}">${label}<span>${bits.join(' · ')}</span></h2>
    <table class="pl-t mt-t"><thead><tr><th>Player</th><th>Ship</th><th>Battles</th><th>Win rate</th><th>PR</th><th title="Deck Rating: the player’s own performance first, win rate under a tenth of it">DR</th><th>Damage</th><th class="wd">Kills</th><th title="Times met in your analysed replays">Met</th></tr></thead>
    <tbody>${body}</tbody></table>`;
}
function mtMain(a, rows) {
  const ship = MT.scope === 'ship', pick = mtPicked(rows);
  return `<div class="pl-bar mt-top"><div class="seg" role="group" aria-label="Which stats"><button data-act="mt-scope" data-v="ship" aria-pressed="${ship}">In the ship they are in</button><button data-act="mt-scope" data-v="acct" aria-pressed="${!ship}">Whole account</button></div>
      ${MT.busy ? '<span class="pl-count"><i class="spin"></i>Loading from Wargaming</span>' : '<span class="pl-count">By class, then tier · ↑ ↓ to move</span>'}
      ${state.appId ? `<button class="btn" data-act="mt-refresh"${MT.busy ? ' disabled' : ''}>Refresh</button>` : ''}</div>
    ${!state.appId ? '<p class="pl-note">Add a Wargaming application ID in Settings to see each player’s stats. Times met and notes work without one.</p>' : ''}
    ${MT.error ? `<p class="rp-err">${esc(explain(MT.error))}</p>` : ''}
    <div class="wd-pair"><section class="pl-sec">${mtTeam('Your team', rows.filter(x => x.ours), true, pick)}</section>
    <section class="pl-sec">${mtTeam('Enemy team', rows.filter(x => !x.ours), false, pick)}</section></div>
    <p class="pl-note">${a.mode === 'pvp' ? '' : 'These are Random battle statistics, whatever kind of battle this is. '}Personal Rating needs the ship’s server averages, so a ship too new to have them shows none. Looking in ${esc(REGIONS[state.region].label)}; change the server in Settings if this battle is on another one. Double-click a player to open them in a tab.</p>`;
}
// With no battle: what Match is for, and what it needs.
function mtNone() {
  return `<div class="bl-mh"><h1>Match</h1></div>
    <p class="pl-sub">When a battle loads, everyone in it is listed here with their Random battle stats, how often you have met them in your analysed replays, and your notes on them.</p>
    <p class="pl-note">${RP.desk.folder ? 'No battle is being played right now.' : 'Choose the replay folder in Settings first: the game writes the line-up of the battle being played there.'}</p>`;
}

/* ---------- the inspector: the player picked ---------- */
function mtSide() {
  const rows = mtRows(), x = mtPicked(rows);
  if (!x) return null;
  const { p, r, s } = x, name = esc(p.name), sub = `<span class="${x.ours ? 'al' : 'en'}">${mtRel(x)}</span> · ${ROMAN[s.t] || ''} ${esc(s.n)} · ${IN_CLS_NAME[s.y] || 'Ship'}`;
  const parts = [];
  if (x.bot) parts.push('<p class="sd-note">A bot: Wargaming has no stats for it.</p>');
  else {
    const S = x.inShip, why = r.hidden ? 'Hidden profile.' : r.failed ? 'Not loaded.' : r.id === 0 ? 'Not found on this server.' : r.done ? 'No Random battles in this ship yet.' : '';
    const shipPr = r.shipPr == null ? null : r.shipPr, shipDr = r.mine ? drOf([r.mine]) : null;
    const chip = (label, v) => `<div class="sd-chip"><span class="sd-lbl">${label}</span>${prChip(v)}<small>${v != null ? PR_BANDS[bandOf(v)].name : dash}</small></div>`;
    parts.push(sdSec(`In ${ROMAN[s.t] || ''} ${esc(s.n)}`, S ? `<div class="sd-chips">${chip('PR', shipPr)}${chip('DR', shipDr)}</div>${sdKv([['Battles', int(S.b)], ['Win rate', wrCell(S.wr)], ['Avg damage', int(S.dmg)], ['Avg kills', dec(S.fr)]])}`
      : `<p class="sd-note">${why || (!state.appId ? 'Needs a Wargaming application ID.' : MT.busy ? '<i class="spin"></i>Loading from Wargaming' : dash)}</p>`));
    const A = r.acct ? derive(r.acct) : null;
    if (A && A.b) {
      const dr = r.items ? drOf(r.items) : null;
      parts.push(sdSec('Whole account', `<div class="mt-rates">${rlRate(r.acctPr == null ? null : r.acctPr, 'PR', '')}${rlRate(dr, 'DR', '')}</div><p class="sd-note">${plural(A.b, 'battle')} · ${pct(A.wr, 2)} · ${int(A.dmg)} avg damage</p>`));
    }
  }
  if (x.met) {
    const games = x.met.games.map(g => ({ g, r: RP.list.find(e => e.id === g.id) })).filter(o => o.r).slice(0, 8);
    const said = ({ g, r }) => { const side = g.foe == null ? 'in the battle' : g.foe ? 'against you' : 'on your team', res = r.result === 'win' ? 'you won' : r.result === 'loss' ? 'you lost' : r.result === 'draw' ? 'a draw' : '';
      return `<span class="${r.result === 'win' ? 'up' : r.result === 'loss' ? 'down' : ''}">${side}${res ? ', ' + res : ''}</span> · ${esc(dayLabel(g.d.slice(0, 10)))}`; };
    parts.push(sdSec(`Met ${mtTimes(x.met.n)}`, `<div class="mt-games">${games.map(o => `<button data-act="rp-open" data-v="${esc(o.r.id)}" title="Open this battle in a tab"><b>${esc(o.r.mapName || 'Battle')}</b><small>${said(o)}</small></button>`).join('')}</div>${x.met.n > games.length ? `<p class="sd-note">${plural(x.met.n - games.length, 'more battle')} not shown.</p>` : ''}`));
  }
  if (!x.me) parts.push(`<section class="sd-sec"><label class="mt-nl" for="mt-note">Your note</label><textarea class="set-in mt-note" id="mt-note" data-v="${name}" rows="3" maxlength="200" placeholder="Something to remember about ${name}">${esc(x.note)}</textarea>${MT.noted ? '' : '<p class="sd-note" id="mt-unread">Your notes could not be read from this computer. What you write here is kept and joins them once they can.</p>'}</section>`);
  parts.push(sdActs([r.id ? `<button class="btn" data-act="mt-open" data-id="${r.id}" data-nick="${name}">Open in a tab</button>` : '']));
  return { key: p.name, label: 'Player: ' + p.name, html: sdHead(name, sub, '', 'mt-x') + parts.join('') };
}
// The inspector drawn on its own. While a note is being written in it, it is left as it is until the box loses the focus.
function mtSideDraw() {
  if (state.view !== 'match') return;
  const s = MT.arena && !MT.shut ? mtSide() : null, key = s ? s.key : '', f = document.activeElement;
  if (f && f.id === 'mt-note' && key === MT.side) return;
  if (s && key !== MT.side) $('#fr-side').scrollTop = 0;
  MT.side = key;
  frPane('fr-side', s ? s.html : '', s ? s.label : '');
}
// The whole Match tab: the battle on the left, the teams in the middle, the player picked on the right.
function mtDraw() {
  mtMet();
  frPane('fr-head', '');
  const a = MT.arena;
  document.title = 'Match - Deck Log';
  if (!a) { frPanes({ fit: true }); MT.side = ''; app.innerHTML = mtNone(); return; }
  const rows = mtRows();
  frPane('fr-left', mtLeft(a, rows), 'This battle');
  $('.fr-page').classList.add('fit');
  app.innerHTML = mtMain(a, rows);
  mtSideDraw();
}

/* ---------- wiring ---------- */
// MT.typed holds what was typed and is not stored yet: note key -> [text, whether the stored notes were read when it
// was typed]. It is in localStorage as well, so a note typed while the notes cannot be read, or just before the
// app is closed, is there at the next start. mtKeep stores it, and tries again until it could.
function mtSaveNote(name, text) {
  const k = mtId(name), t = String(text || '').trim().slice(0, 1000);
  if (t) MT.notes[k] = t; else delete MT.notes[k];
  MT.typed.set(k, [t, MT.noted]); LS.set('noteEdits', [...MT.typed]);
  clearTimeout(MT.saveT); MT.saveT = setTimeout(mtKeep, 300);
}
async function mtKeep() {
  clearTimeout(MT.saveT);
  if (!MT.typed.size) return;
  const had = MT.noted, read = await mtNotes(), sent = [...MT.typed];
  if (read && !had && state.view === 'match') render();
  if (read && await DB.set('notes', MT.notes)) for (const [k, x] of sent) if (MT.typed.get(k) === x) MT.typed.delete(k);      // not one typed on since
  LS.set('noteEdits', [...MT.typed]);
  if (MT.typed.size) { clearTimeout(MT.saveT); MT.saveT = setTimeout(mtKeep, 15000); }
}
function mtPick(name) {
  MT.pick = name; MT.shut = false;
  plMark('mt-pick', name);
  mtSideDraw();
}
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="mt-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v;
  if (act === 'mt-scope') { MT.scope = v === 'acct' ? 'acct' : 'ship'; LS.set('mtScope', MT.scope); render(); }
  else if (act === 'mt-refresh') { MT.rows = new Map(); mtLoad(); render(); }
  else if (act === 'mt-pick') mtPick(v);
  else if (act === 'mt-x') { MT.shut = true; mtSideDraw(); const back = $('#app tr[data-act="mt-pick"][aria-current="true"]'); if (back) back.focus({ preventScroll: true }); }
  else if (act === 'mt-open') openPlayer(state.region, +t.dataset.id, t.dataset.nick);
});
document.addEventListener('dblclick', e => {
  const t = e.target.closest && e.target.closest('#app tr[data-act="mt-pick"]'), x = t && MT.rows.get(t.dataset.v);
  if (x && x.id) openPlayer(state.region, x.id, t.dataset.v);
});
document.addEventListener('input', e => { if (e.target.id === 'mt-note') mtSaveNote(e.target.dataset.v, e.target.value); });
// The box is left: the note's mark in the table. Only that, since the click that left it may be on a row, and is lost when the table is drawn again under it.
document.addEventListener('change', e => {
  if (e.target.id !== 'mt-note' || state.view !== 'match') return;
  const who = [...app.querySelectorAll('tr[data-act="mt-pick"]')].find(tr => tr.dataset.v === e.target.dataset.v), tag = who && who.querySelector('.mt-tag'), note = !!MT.notes[mtId(e.target.dataset.v)];
  if (tag && !note) tag.remove(); else if (who && note && !tag) who.querySelector('.mt-who b').insertAdjacentHTML('afterend', MT_TAG);
});
document.addEventListener('keydown', e => {
  if (e.target.id !== 'mt-note') return;
  e.stopPropagation();                                       // the tab shortcuts leave the box alone
  if (e.key === 'Escape') e.target.blur();
}, true);
