'use strict';
/* Deck Log: the list of analysed battles and the session stats, in the manner of the WoWs Toolkit
   replay listing (landaire/wows-toolkit, MIT): battles grouped by date or ship under headings with
   the win-loss record, a row per battle with PR, MC, division, damage, kills and time, a menu per
   row and per group, and a session of battles added up overall and by ship. The sums
   are groupBattles and sessionStats in calc.js. */
const LIB_V = 1;                          // raise when libExtra changes: stored list entries are rebuilt from their summaries
// [key, label]: what a row shows, each switchable, as in the toolkit's listing options
const LIB_ELEMS = [['pr', 'Personal Rating'], ['mc', 'Match Contribution'], ['div', 'Division'], ['dmg', 'Damage'], ['kills', 'Kills'], ['time', 'Battle Time'], ['aim', 'Aim and angling (Deck Log)']];
const LIB_STATS = [['dmg', 'Avg damage'], ['wr', 'Win rate'], ['kills', 'Avg frags'], ['pr', 'PR'], ['mc', 'MC'], ['n', 'Battles']];
const LIB = { group: LS.get('libGroup', 'date'), elems: Object.assign(Object.fromEntries(LIB_ELEMS.map(e => [e[0], true])), LS.get('libElems', {})), allModes: !!LS.get('libAllModes', false), shut: new Set(), opts: false,
  opened: Date.now(), ses: Object.assign({ mode: 'manual', ids: [] }, LS.get('libSession', {})), div: 'all', stat: 'dmg', job: null };
const libSaveSes = () => LS.set('libSession', LIB.ses);
// What the list keeps about a battle beyond rpStore's entry: figures that need the whole summary.
function libExtra(cur) {
  const a = cur.raw, m = a.meta, me = cur.P.get(m.me);
  cur.inD = null;
  const D = inData(cur), row = me && D.by.get(me.e), eco = D.eco;
  cur.inD = null;                                                    // built before names and averages may have loaded: not kept
  return { x: LIB_V, xe: !!(state.expected && state.expected.size), mode: m.gameType || m.mode || '', rated: D.rated, mc: row && row.v.mc != null ? Math.round(row.v.mc) : null,
    div: me && me.div ? a.players.filter(p => p.div === me.div && p.team === me.team && p.e !== me.e).map(p => p.name) : [], dur: Math.round(m.end - m.start), surv: me ? me.died == null : null,
    bxp: row && row.v.bxp != null ? row.v.bxp : null, net: eco ? eco.credits.net : null, gross: eco ? eco.credits.gross : null, fxp: eco ? eco.experience.free : null };
}
// A battle that ended while the app was open joins the manual session, as battles played do in the toolkit.
function libJoin(entry) {
  const t = new Date(entry.date).getTime();
  if (isNaN(t) || t + (entry.dur || 0) * 1000 < LIB.opened - 60000 || LIB.ses.ids.includes(entry.id)) return;
  LIB.ses.ids.push(entry.id); libSaveSes();
}
const libStale = r => r.x !== LIB_V || (!r.xe && r.rated && state.expected && state.expected.size > 0);
function libBackfill() {
  if (LIB.job || !RP.list.some(libStale)) return;
  LIB.job = (async () => {
    for (const r of RP.list.filter(libStale)) {
      try { const a = await DB.get('rp:' + r.id); if (a && rpKnown(a)) Object.assign(r, libExtra(rpHydrate(a))); else Object.assign(r, { x: LIB_V, xe: true }); }
      catch (e) { Object.assign(r, { x: LIB_V, xe: true }); }
    }
    await DB.set('rp:index', RP.list);
  })().finally(() => { LIB.job = null; if ((state.view === 'replays' && !RP.cur && (RP.tab === 'list' || RP.tab === 'session')) || state.view === 'stats') render(); });
}

/* ---------- the list ---------- */
const libPr = r => (r.rated !== false && r.kills != null && r.damage != null ? (prParts(state.expected, r.ship, r.damage, r.kills, r.result === 'win') || {}).total : null);
const rpLibItem = r => ({ r, id: r.id, map: r.mapName, ship: rpShipName(r), shipName: rpShipName(r), name: r.name, cls: r.cls, tier: r.tier, result: r.result, damage: r.damage, kills: r.kills, hit: r.hit, date: r.date,
  mode: r.mode || '', div: r.div || [], rated: r.rated !== false, mc: r.mc != null ? r.mc : null, pr: (() => { const v = libPr(r); return v != null ? v : null; })() });
const libMode = s => String(s || '').replace(/Battle$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
const libResult = r => `<span class="lib-res ${r.result || 'none'}">${r.result === 'win' ? 'Victory' : r.result === 'loss' ? 'Defeat' : r.result === 'draw' ? 'Draw' : 'Unknown'}</span>`;
function libCols() {
  const e = LIB.elems;
  return [['Battle', ''], ['Result', ''], e.pr && ['PR', ''], e.mc && ['MC', ''], e.dmg && ['Damage', ''], e.kills && ['Kills', ''], e.time && ['Time', ''], e.div && ['Division', ''],
    e.aim && ['Shell hits', 'wide'], e.aim && ['Lead', 'wide'], e.aim && ['Hits taken broadside', 'wide'], ['', '']].filter(Boolean);
}
function libRow(it) {
  const r = it.r, e = LIB.elems, inSes = LIB.ses.mode === 'manual' && LIB.ses.ids.includes(r.id);
  return `<tr class="row lib-row ${r.result || ''}" data-act="rp-open" data-v="${esc(r.id)}" tabindex="0">
    <td>${r.cls ? `<span class="cls">${r.cls}</span> ` : ''}<b>${esc(it.shipName)} - ${esc(r.mapName)}</b>${inSes ? ' <span class="lib-ses" title="In the session">Session</span>' : ''}<br><small>${esc(rpDate(r.date))}${r.mode ? ' · ' + esc(libMode(r.mode)) : ''} · ${esc(r.name)}</small></td>
    <td>${libResult(r)}</td>
    ${e.pr ? `<td>${it.rated ? prChip(it.pr) : '<span class="chip none" title="Not a Random or Ranked battle">unrated</span>'}</td>` : ''}
    ${e.mc ? `<td>${it.rated ? inChip(it.mc) : '<span class="chip none" title="Not a Random or Ranked battle">unrated</span>'}</td>` : ''}
    ${e.dmg ? `<td>${r.damage != null ? int(r.damage) : dash}</td>` : ''}
    ${e.kills ? `<td>${r.kills != null ? int(r.kills) : dash}</td>` : ''}
    ${e.time ? `<td>${r.dur ? clockOf(r.dur) : dash}${r.surv != null ? `<br><small>${r.surv ? 'survived' : 'sunk'}</small>` : ''}</td>` : ''}
    ${e.div ? `<td>${it.div.length ? `<span class="lib-div" title="Division: ${esc(it.div.join(', '))}">Div</span> <small>${esc(it.div.join(', '))}</small>` : ''}</td>` : ''}
    ${e.aim ? `<td class="wide">${r.hit != null ? pct(r.hit, 0) : dash}</td><td class="wide">${r.lead != null ? rpSigned(r.lead, 'ahead', 'behind') : dash}</td><td class="wide">${r.broad != null ? pct(r.broad, 0) : dash}</td>` : ''}
    <td><button class="btn quiet" data-act="lib-menu" data-v="${esc(r.id)}" aria-label="Actions for ${esc(it.shipName)} on ${esc(r.mapName)}" title="Battle actions (or right-click the row)">⋯</button></td></tr>`;
}
function rpLibRows() {
  const all = RP.list.map(rpLibItem), found = RP.q.trim() ? all.filter(replayQuery(RP.q)) : all, n = libCols().length;
  const rows = groupBattles(found, LIB.group, LIB.allModes).map(g => {
    if (!g.key) return g.items.map(libRow).join('');
    const shut = LIB.shut.has(g.key);
    return `<tr class="lib-g" data-act="lib-fold" data-v="${esc(g.key)}" data-group="${esc(g.key)}" tabindex="0"><th colspan="${n}" aria-expanded="${!shut}"><span class="tw">${shut ? '▸' : '▾'}</span> ${esc(g.name)} (${g.items.length})
      ${g.w + g.l ? `<span class="lib-rec ${g.wr >= 50 ? 'up' : 'down'}">${g.w}W - ${g.l}L (${g.wr.toFixed(0)}%)</span>` : ''}</th></tr>${shut ? '' : g.items.map(libRow).join('')}`;
  }).join('');
  const done = found.filter(x => x.result === 'win' || x.result === 'loss'), dmg = found.filter(x => x.damage != null), rated = found.filter(x => x.pr != null), mcs = found.filter(x => x.mc != null && x.rated);
  const count = !found.length ? 'No battle matches.' : `${int(found.length)} battle${found.length === 1 ? '' : 's'}${RP.q.trim() ? ` of ${int(all.length)}` : ''}`
    + (done.length ? `, ${share(done.filter(x => x.result === 'win').length, done.length)} won` : '') + (dmg.length ? `, average damage ${int(sum(dmg, x => x.damage) / dmg.length)}` : '')
    + (rated.length ? `, average PR ${int(sum(rated, x => x.pr) / rated.length)}` : '') + (mcs.length ? `, average MC ${int(sum(mcs, x => x.mc) / mcs.length)}` : '') + '.';
  return { rows, count, found };
}
function rpLibrary() {
  libBackfill();
  const { rows, count } = rpLibRows(), seg = (v, label) => `<button data-act="lib-group" data-v="${v}" aria-pressed="${LIB.group === v}">${label}</button>`;
  return `<section class="rp-head">${rpTop()}
      <p class="sub">The game saves a .wowsreplay file after every battle, in the replays folder of your World of Warships install. Add some here for each battle’s full scoreboard, and to compare how you and anyone else in it aimed, positioned and angled. Files are read on this computer and are not uploaded.</p>
      ${rpDeskBar()}
      <div class="drop" id="drop"><button class="btn" data-act="rp-add">Add replay files</button><span>or drop them anywhere on this window</span>
        <button class="btn" data-act="rp-sample">Open the sample battle</button></div>
      <div id="rp-status"></div></section>
    ${RP.list.length ? `<section class="panel"><div class="filters lib-bar"><input class="ctl" id="rp-q" type="search" value="${esc(RP.q)}" placeholder="Search: win bb damage&gt;=100k mc&gt;=1500 map:north" aria-label="Search battles" autocomplete="off" spellcheck="false">
        <span class="lib-lab">Replay grouping</span><div class="seg" role="group" aria-label="Replay grouping">${seg('date', 'Date')}${seg('ship', 'Ship')}${seg('none', 'None')}</div>
        <button class="btn${LIB.opts ? ' primary' : ''}" data-act="lib-opts" aria-pressed="${LIB.opts}">Listing options</button></div>
      ${LIB.opts ? `<div class="lib-opts"><b>Row elements</b>${LIB_ELEMS.map(e => `<label class="check"><input type="checkbox" data-libelem="${e[0]}"${LIB.elems[e[0]] ? ' checked' : ''}> ${e[1]}</label>`).join('')}
        <label class="check" title="By default, group headings count only Random and Ranked battles."><input type="checkbox" id="lib-allmodes"${LIB.allModes ? ' checked' : ''}> Count all game modes in group win rates</label></div>` : ''}
      <p class="count">Any word looks in the map, ship and player. Also: win, loss, a class (dd, ca, bb, cv, ss), map: ship: player: mode: div: tier: date:2026-12, and damage, kills, hit, pr, mc with &gt;=, &lt;=, &gt;, &lt; or =. PR and MC are worked out as on the battle’s scoreboard and apply to Random and Ranked battles. Right-click a battle or a heading for its menu.${LIB.job ? ' <i class="spin"></i>Working out the ratings of older battles.' : ''}</p>
      <p class="count" id="rp-count">${count}</p>
      <table class="rp-lib"><thead><tr>${libCols().map(c => `<th${c[1] ? ` class="${c[1]}"` : ''}>${c[0]}</th>`).join('')}</tr></thead><tbody id="rp-rows">${rows}</tbody></table></section>`
      : `<p class="count">No replays added yet.</p>`}`;
}

/* ---------- session stats ---------- */
function libSessionItems() {
  const s = LIB.ses, list = s.mode === 'since' ? RP.list.filter(r => new Date(r.date).getTime() >= LIB.opened) : RP.list.filter(r => s.ids.includes(r.id));
  return list.map(rpLibItem).filter(x => LIB.div === 'all' || (LIB.div === 'div') === x.div.length > 0).map(x => Object.assign(x, { ship: x.r.ship, net: x.r.net, gross: x.r.gross, fxp: x.r.fxp }));
}
const libSince = () => new Date(LIB.opened).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
function libSessionTable(S) {
  return [['Ship', 'Battles', 'Win rate', 'Avg damage', 'Avg frags', 'PR', 'MC']].concat(S.ships.map(x => [x.name, String(x.n), x.wr != null ? x.wr.toFixed(0) + '%' : '-', x.dmg != null ? int(x.dmg) : '-', x.kills != null ? x.kills.toFixed(2) : '-', x.pr != null ? x.pr.toFixed(0) : '-', x.mc != null ? x.mc.toFixed(0) : '-']));
}
function libSessionView() {
  libBackfill();
  const items = libSessionItems(), S = sessionStats(items, state.expected), s = LIB.ses, manual = s.mode === 'manual';
  const seg = (act, cur, list) => `<div class="seg" role="group">${list.map(x => `<button data-act="${act}" data-v="${x[0]}" aria-pressed="${cur === x[0]}"${x[2] ? ` title="${esc(x[2])}"` : ''}>${x[1]}</button>`).join('')}</div>`;
  const tile = (v, label, cls) => `<div class="stat${cls ? ' ' + cls : ''}"><b>${v}</b><span>${label}</span></div>`;
  const band = v => (v == null ? '' : ` style="color:${PR_BANDS[bandOf(v)].c}"`), stat = LIB.stat, top = Math.max(0, ...S.ships.map(x => x[stat] || 0));
  const fmt = (k, v) => v == null ? dash : k === 'wr' ? v.toFixed(0) + '%' : k === 'kills' ? v.toFixed(2) : int(v);
  return `<section class="rp-head">${rpTop()}
    <p class="sub">Session stats add up a set of battles from the recording player’s side: overall and by ship.</p>
    <div class="filters lib-bar">${seg('lib-smode', s.mode, [['manual', 'Manual', 'The session holds the battles you play while Deck Log is open and the replays you set or add from the battle list. It is kept between runs.'], ['since', 'Since the app opened', `The session holds every battle that started at or after ${libSince()}, when the app opened.`]])}
      <span class="lib-lab">Division:</span>${seg('lib-sdiv', LIB.div, [['all', 'All'], ['solo', 'Solo'], ['div', 'Division']])}
      <span class="in-sp"></span><button class="btn" data-act="lib-scopy" data-v="md">Copy as Markdown</button><button class="btn" data-act="lib-scopy" data-v="csv">Copy as CSV</button>
      ${manual ? `<button class="btn quiet" data-act="lib-sclear" title="Empty the session; the battles stay in the list">Clear</button>` : ''}</div>
    <p class="count">${manual ? `Session: ${int(S.n)} battle${S.n === 1 ? '' : 's'}` : `Session since ${libSince()}: ${int(S.n)} battle${S.n === 1 ? '' : 's'}`}</p></section>
    ${!S.n ? `<section class="panel"><h2>No battles in this session yet</h2><p class="count">${manual ? 'Battles you play join the session as they finish. You can also set or add replays from the menu of a battle or a group in the Battles list.' : `Battles that start after ${libSince()} join the session as they finish.`}</p></section>`
    : `<section class="panel"><h2>Overview</h2><div class="stats in-tiles">${tile(int(S.n), 'Battles')}${tile(`${S.w} - ${S.l}`, S.wr != null ? `Won - lost (${S.wr.toFixed(0)}%)` : 'Won - lost')}${tile(S.dmg != null ? int(S.dmg) : dash, 'Avg damage')}${tile(S.kills != null ? S.kills.toFixed(2) : dash, 'Avg frags')}
        <div class="stat"><b${band(S.pr)}>${S.pr != null ? S.pr.toFixed(0) : dash}</b><span>PR${S.pr != null ? ' - ' + PR_BANDS[bandOf(S.pr)].name : ''}</span></div><div class="stat"><b${band(S.mc)}>${S.mc != null ? S.mc.toFixed(0) : dash}</b><span>MC${S.mc != null ? ' - ' + PR_BANDS[bandOf(S.mc)].name : ''}</span></div></div>
      <p class="lib-facts">${S.best ? `<span>Best: ${esc(S.best.name)} (${S.best.kills} ${S.best.kills === 1 ? 'frag' : 'frags'})</span>` : ''}${S.max ? `<span>Max DMG: ${esc(S.max.name)} (${int(S.max.damage)})</span>` : ''}
        ${S.fxp != null ? `<span>Free XP: ${int(S.fxp)}</span>` : ''}${S.gross != null ? `<span>Credits Earned: ${int(S.gross)}</span>` : ''}${S.net != null ? `<span>Net Credits: ${int(S.net)}</span>` : ''}</p></section>
    <section class="panel"><h2>Ships</h2><table class="rp-lib lib-ships"><thead><tr><th>Ship</th><th>Battles</th><th>Win rate</th><th>Avg damage</th><th>Avg frags</th><th>PR</th><th>MC</th></tr></thead>
      <tbody>${S.ships.map(x => `<tr><td><b>${esc(x.name)}</b></td><td>${int(x.n)}</td><td>${x.wr != null ? x.wr.toFixed(0) + '%' : dash}</td><td>${fmt('dmg', x.dmg)}</td><td>${fmt('kills', x.kills)}</td><td>${prChip(x.pr)}</td><td>${inChip(x.mc)}</td></tr>`).join('')}</tbody></table></section>
    <section class="panel"><h2>Chart</h2><div class="filters lib-bar"><span class="lib-lab">Statistic</span>${seg('lib-stat', stat, LIB_STATS)}</div>
      ${top > 0 ? `<div class="lib-chart">${S.ships.map(x => `<div class="lib-barrow"><span>${esc(x.name)}</span><div class="lib-track"><i style="width:${((x[stat] || 0) / top * 100).toFixed(1)}%"></i></div><b>${fmt(stat, x[stat])}</b></div>`).join('')}</div>` : '<p class="count">Nothing to plot for the current filters.</p>'}</section>
    <section class="panel"><h2>Battles</h2><table class="rp-lib"><thead><tr>${libCols().map(c => `<th${c[1] ? ` class="${c[1]}"` : ''}>${c[0]}</th>`).join('')}</tr></thead><tbody>${items.map(libRow).join('')}</tbody></table></section>`}`;
}

/* ---------- menus and controls ---------- */
function libRemove(id) {
  const gone = RP.list.find(x => x.id === id);
  RP.list = RP.list.filter(x => x.id !== id); DB.set('rp:index', RP.list); DB.del('rp:' + id); DB.del('rp:tr:' + id); DB.del('rp:ros:' + id); DB.del('rp:sh:' + id); DB.del('rp:hm:' + id);
  if (SH.recs) SH.recs.delete(id); if (HM.recs) HM.recs.delete(id); if (typeof MT !== 'undefined') MT.met = null; if (RP.trends) RP.trends.delete(id);
  LIB.ses.ids = LIB.ses.ids.filter(x => x !== id); libSaveSes();
  if (gone) rpDismiss(gone.file, true);
  frClose(tabId('battle', id));
}
function libRowMenu(id, x, y) {
  const r = RP.list.find(q => q.id === id); if (!r) return;
  const it = (act, label, v) => `<button data-act="${act}" data-v="${esc(v != null ? v : id)}">${label}</button>`, manual = LIB.ses.mode === 'manual', inSes = LIB.ses.ids.includes(id);
  inMenuShow(`<div class="in-menu-h">${esc(rpShipName(r))} - ${esc(r.mapName)}</div>${it('lib-open', 'Open Scoreboard', id + '|score')}${it('lib-open', 'Open Replay on the Map', id + '|replay')}${it('lib-open', 'Open Builds', id + '|builds')}<hr>
    ${manual ? it('lib-sset', 'Set as Session') + (inSes ? it('lib-srem', 'Remove from Session') : it('lib-sadd', 'Add to Session')) : `<div class="in-menu-h">The session holds battles since ${libSince()}. Switch it to Manual to set or add replays.</div>`}<hr>
    ${it('lib-copy', 'Copy Battle Name')}${it('lib-copy', 'Copy File Name', id + '|file')}<hr>${it('lib-del', 'Remove from Library')}`, x, y);
}
function libGroupMenu(key, x, y) {
  const it = (act, label) => `<button data-act="${act}" data-v="${esc(key)}">${label}</button>`, g = groupBattles(rpLibRows().found, LIB.group, LIB.allModes).find(q => q.key === key); if (!g) return;
  inMenuShow(`<div class="in-menu-h">${esc(g.name)} (${g.items.length})</div>${LIB.ses.mode === 'manual' ? it('lib-gset', 'Set Session to These Battles') + it('lib-gadd', 'Add These Battles to Session') : ''}<hr>${it('lib-gall', 'Collapse All Groups')}${it('lib-gnone', 'Expand All Groups')}`, x, y);
}
const libGroupIds = key => { const g = groupBattles(rpLibRows().found, LIB.group, LIB.allModes).find(q => q.key === key); return g ? g.items.map(x => x.id) : []; };
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="lib-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v || '';
  if (act === 'lib-menu') { e.stopPropagation(); const b = t.getBoundingClientRect(); libRowMenu(v, b.left, b.bottom + 2); return; }
  if (act === 'lib-fold') { if (LIB.shut.has(v)) LIB.shut.delete(v); else LIB.shut.add(v); }
  else if (act === 'lib-group') { LIB.group = v; LS.set('libGroup', v); LIB.shut.clear(); }
  else if (act === 'lib-opts') LIB.opts = !LIB.opts;
  else if (act === 'lib-open') { const [id, tab] = v.split('|'); inMenuHide(); LS.set('rpBtab', tab); rpOpenId(id, tab); return; }
  else if (act === 'lib-sset') { LIB.ses.ids = [v]; libSaveSes(); inToast('Session set to this battle'); }
  else if (act === 'lib-sadd') { if (!LIB.ses.ids.includes(v)) LIB.ses.ids.push(v); libSaveSes(); inToast('Added to the session'); }
  else if (act === 'lib-srem') { LIB.ses.ids = LIB.ses.ids.filter(x => x !== v); libSaveSes(); }
  else if (act === 'lib-gset') { LIB.ses.ids = libGroupIds(v); libSaveSes(); inToast(`Session set to ${LIB.ses.ids.length} battles`); }
  else if (act === 'lib-gadd') { for (const id of libGroupIds(v)) if (!LIB.ses.ids.includes(id)) LIB.ses.ids.push(id); libSaveSes(); inToast('Added to the session'); }
  else if (act === 'lib-gall') LIB.shut = new Set(groupBattles(rpLibRows().found, LIB.group, LIB.allModes).map(g => g.key));
  else if (act === 'lib-gnone') LIB.shut.clear();
  else if (act === 'lib-copy') { const [id, what] = v.split('|'), r = RP.list.find(q => q.id === id); inMenuHide(); if (r) inClip(what === 'file' ? r.file : `${rpShipName(r)} - ${r.mapName}`); return; }
  else if (act === 'lib-del') libRemove(v);
  else if (act === 'lib-smode') { LIB.ses.mode = v === 'since' ? 'since' : 'manual'; libSaveSes(); }
  else if (act === 'lib-sdiv') LIB.div = v;
  else if (act === 'lib-stat') LIB.stat = v;
  else if (act === 'lib-sclear') { LIB.ses.ids = []; libSaveSes(); }
  else if (act === 'lib-scopy') { const rows = libSessionTable(sessionStats(libSessionItems(), state.expected)); inClip(v === 'csv' ? toCsv(rows) : toMarkdown(rows)); return; }
  inMenuHide(); render();
});
document.addEventListener('change', e => {
  const k = e.target.dataset && e.target.dataset.libelem;
  if (k) { LIB.elems[k] = e.target.checked; LS.set('libElems', LIB.elems); render(); }
  else if (e.target.id === 'lib-allmodes') { LIB.allModes = e.target.checked; LS.set('libAllModes', LIB.allModes); render(); }
});
document.addEventListener('contextmenu', e => {
  if (state.view !== 'replays' || RP.cur || !e.target.closest) return;
  const row = e.target.closest('.lib-row'), g = e.target.closest('.lib-g');
  if (row) { e.preventDefault(); libRowMenu(row.dataset.v, e.clientX, e.clientY); }
  else if (g) { e.preventDefault(); libGroupMenu(g.dataset.group, e.clientX, e.clientY); }
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('lib-g')) e.target.click(); });
