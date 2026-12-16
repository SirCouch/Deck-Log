/* =====================================================================
   Match: the battle being played. The desktop shell reads the line-up
   from the tempArenaInfo.json the game writes when a battle loads; this
   file asks Wargaming for each player's Random battle stats and adds
   what Deck Log knows itself: how often they were in your analysed
   replays, and your own notes on them.
   ===================================================================== */
'use strict';
const MT = { arena: null, live: false, key: '', rows: new Map(), busy: false, error: null, seq: 0,
  scope: LS.get('mtScope', 'ship') === 'acct' ? 'acct' : 'ship', notes: {}, met: null, metJob: null, edit: null };
const mtId = name => state.region + ':' + String(name).toLowerCase();        // notes are kept per server and name
const mtBot = name => /^:.*:$/.test(name);                                   // the game writes bots as :Name:
const MT_CORE = CORE.concat(RATE).map(f => 'pvp.' + f).join(',');

async function mtBoot() {
  MT.notes = (await DB.get('notes')) || {};
  if (!DESK.arena) return;
  DESK.onArena(mtSet);
  try { mtSet(await DESK.arena()); } catch (e) { /* no replay folder yet */ }
}
function mtSet(a) {
  if (!a) MT.live = false;
  else {
    MT.live = true;
    const key = a.date + '|' + a.map;
    if (key !== MT.key) { MT.arena = a; MT.key = key; MT.rows = new Map(); MT.error = null; MT.edit = null; mtLoad(); }
  }
  if (state.view === 'match') render(); else frDraw();        // the Match tab's dot says a battle is on
}
// 26 requests for a 12 v 12 battle: one for everyone's account, one for their totals, one per player for their ships.
async function mtLoad() {
  const a = MT.arena, seq = ++MT.seq, region = state.region;
  if (!a || !state.appId) return;
  const names = a.players.map(p => p.name).filter(n => !mtBot(n));
  if (!names.length) return;
  MT.busy = true; MT.error = null;
  const show = () => { if (seq === MT.seq && state.view === 'match' && !MT.edit) render(); };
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
  if (seq === MT.seq) { MT.busy = false; if (state.view === 'match') render(); }
}
/* ---------- how often each player was in your analysed replays ---------- */
// Every analysed battle keeps a small list of who was in it under rp:ros:<id> (replays.js writes it).
// Battles analysed before that get theirs here, from the stored summary, the first time Match opens.
function mtMet() {
  if (MT.met || MT.metJob) return MT.metJob;
  MT.metJob = (async () => {
    await rpBoot();
    const have = new Map((await DB.range('rp:ros:')).map(([k, v]) => [k.slice('rp:ros:'.length), v]));
    for (const r of RP.list) {
      if (have.has(r.id)) continue;
      const a = await DB.read('rp:' + r.id).catch(() => null);
      if (!rpKnown(a)) continue;
      const ros = rpRoster(a);
      have.set(r.id, ros); await DB.put('rp:ros:' + r.id, ros);
    }
    const live = new Set(RP.list.map(r => r.id));
    MT.met = metCounts([...have].filter(([id]) => live.has(id)).map(x => x[1]));
  })().catch(() => { MT.met = new Map(); }).finally(() => { MT.metJob = null; if (state.view === 'match') render(); });
  return MT.metJob;
}
/* ---------- view ---------- */
function mtView() {
  mtMet();
  const a = MT.arena, top = '<section class="rp-head"><div class="rp-top"><h1>Match</h1></div>';
  if (!a) {
    return `${top}<p class="sub">When a battle loads, everyone in it is listed here with their Random battle stats, how often you have met them in your analysed replays, and your notes on them.</p>
      <p class="count">${RP.desk.folder ? 'No battle is being played right now.' : 'Choose the replay folder in Settings first: the game writes the line-up of the battle being played there.'}</p></section>`;
  }
  const ship = MT.scope === 'ship', m = /^(\d\d)\.(\d\d)\.(\d{4}) (\d\d:\d\d)/.exec(a.date);
  const when = m ? rpDate(`${m[3]}-${m[2]}-${m[1]}T${m[4]}`) : '';
  const head = `${top}<p class="who-meta"><span>${MT.live ? 'Being played now' : 'The last battle played'}</span><span>${esc(mapTitle(a.map))}</span><span>${esc(a.mode === 'pvp' ? 'Random battle' : tidyName(a.mode) || 'Battle')}</span>${when ? `<span>${esc(when)}</span>` : ''}</p>
    <div class="sessline"><div class="seg" role="group" aria-label="Which stats"><button data-act="mt-scope" data-v="ship" aria-pressed="${ship}">In the ship they are in</button><button data-act="mt-scope" data-v="acct" aria-pressed="${!ship}">Whole account</button></div>
      ${state.appId ? `<button class="btn quiet" data-act="mt-refresh"${MT.busy ? ' disabled' : ''}>Refresh</button>` : ''}${MT.busy ? '<span class="count"><i class="spin"></i>Loading from Wargaming</span>' : ''}</div>
    ${!state.appId ? '<p class="count">Add a Wargaming application ID in Settings to see each player’s stats. Times met and notes work without one.</p>' : ''}
    ${MT.error ? `<p class="rp-err">${esc(explain(MT.error))}</p>` : ''}
    <p class="count">${a.mode === 'pvp' ? '' : 'These are Random battle statistics, whatever kind of battle this is. '}Personal Rating needs the ship’s server averages, so a ship too new to have them shows none. Looking in ${esc(REGIONS[state.region].label)}; change the server at the top if this battle is on another one.</p></section>`;
  const team = (label, list) => {
    const rows = list.map(p => {
      const r = MT.rows.get(p.name) || {}, s = shipInfo(p.ship), st = ship ? r.ship : r.acct, d = st ? derive(st) : null, pr = ship ? r.shipPr : r.acctPr;
      const dr = !r.items ? null : ship ? (r.mine ? drOf([r.mine]) : null) : drOf(r.items);        // worked out now: its averages grow as the line-up loads
      return { p, r, s, d: d && d.b ? d : null, pr: pr == null ? null : pr, dr };
    }).sort((x, y) => TYPE_ORDER.indexOf(x.s.y) - TYPE_ORDER.indexOf(y.s.y) || y.s.t - x.s.t || x.p.name.localeCompare(y.p.name));
    const body = rows.map(({ p, r, s, d, pr, dr }) => {
      const met = MT.met && MT.met.get(p.name.toLowerCase()), note = MT.notes[mtId(p.name)] || '', editing = MT.edit === p.name;
      const why = mtBot(p.name) ? 'bot' : r.hidden ? 'hidden profile' : r.failed ? 'not loaded' : r.id === 0 ? 'not found on this server' : st(r) ? '' : (state.appId && MT.busy ? 'loading' : '');
      const cells = d ? `<td>${int(d.b)}</td><td>${wrCell(d.wr)}</td><td>${prChip(pr)}</td><td>${prChip(dr)}</td><td>${int(d.dmg)}</td><td class="wide">${dec(d.fr)}</td>`
        : `<td colspan="6" class="mt-none">${ship && r.done ? 'no Random battles in this ship yet' : why || dash}</td>`;
      return `<tr class="${r.id ? 'row' : ''}${p.rel === 0 ? ' isa' : ''}"${r.id ? ` data-act="mt-open" data-id="${r.id}" data-nick="${esc(p.name)}" tabindex="0"` : ''}>
        <td class="ship"><span class="shipline"><span class="cls">${s.y}</span><span class="nm">${esc(p.name)}</span></span>
          <small>${ROMAN[s.t] || ''} ${esc(s.n)}${met && p.rel !== 0 ? `, met ${plural(met.n, 'time')}, last ${esc(dayLabel(met.last.slice(0, 10), true))}` : ''}</small>
          ${editing ? `<input class="ctl mt-note" id="mt-note" type="text" maxlength="200" value="${esc(note)}" placeholder="Your note on ${esc(p.name)}" aria-label="Note on ${esc(p.name)}">` : note ? `<small class="mt-said">${esc(note)}</small>` : ''}</td>
        ${cells}<td><button class="btn quiet" data-act="mt-note" data-v="${esc(p.name)}">${editing ? 'Done' : note ? 'Edit note' : 'Note'}</button></td></tr>`;
    }).join('');
    const got = rows.filter(x => x.d), mean = f => got.length ? sum(got, f) / got.length : null, prs = rows.filter(x => x.pr != null);
    const wr = mean(x => x.d.wr), dmg = mean(x => x.d.dmg), pr = prs.length ? sum(prs, x => x.pr) / prs.length : null, drs = rows.filter(x => x.dr != null), dr = drs.length ? sum(drs, x => x.dr) / drs.length : null;
    return `<section class="panel"><h2>${label}</h2><table class="rp-sb sb mt"><thead><tr><th>Player</th><th>Battles</th><th>Win rate</th><th>PR</th><th title="Deck Rating: the player’s own performance first, win rate under a tenth of it">DR</th><th>Avg damage</th><th class="wide">Avg kills</th><th></th></tr></thead>
      <tbody>${body}</tbody><tfoot><tr><td>Average of ${plural(got.length, 'player')}</td><td></td><td>${wr != null ? wrCell(wr) : ''}</td><td>${pr != null ? prChip(pr) : ''}</td><td>${dr != null ? prChip(dr) : ''}</td><td>${dmg != null ? int(dmg) : ''}</td><td class="wide"></td><td></td></tr></tfoot></table></section>`;
  };
  const st = r => (ship ? r.ship : r.acct);
  return head + team('Your team', a.players.filter(p => p.rel !== 2)) + team('Enemy team', a.players.filter(p => p.rel === 2));
}
/* ---------- wiring ---------- */
function mtSaveNote(name, text) {
  const k = mtId(name), t = String(text || '').trim().slice(0, 200);
  if (t) MT.notes[k] = t; else delete MT.notes[k];
  DB.set('notes', MT.notes);
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-act^="mt-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v;
  if (act === 'mt-scope') { MT.scope = v === 'acct' ? 'acct' : 'ship'; LS.set('mtScope', MT.scope); render(); }
  else if (act === 'mt-refresh') { MT.rows = new Map(); mtLoad(); render(); }
  else if (act === 'mt-note') {
    e.stopPropagation();
    const box = $('#mt-note');
    if (MT.edit && box) mtSaveNote(MT.edit, box.value);
    MT.edit = MT.edit === v ? null : v;
    render();
    const el = $('#mt-note'); if (el) el.focus();
  }
  else if (act === 'mt-open') { if (e.target.closest('button,input')) return; openPlayer(state.region, +t.dataset.id, t.dataset.nick); }
});
document.addEventListener('keydown', e => {
  if (e.target.id !== 'mt-note') return;
  e.stopPropagation();
  if (e.key === 'Enter') { mtSaveNote(MT.edit, e.target.value); MT.edit = null; render(); }
  else if (e.key === 'Escape') { MT.edit = null; render(); }
}, true);
