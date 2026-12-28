'use strict';
/* Deck Log: the Battles tab. Its left pane holds the views (Battles, Ships, Maps, Trends, Session) and
   each view's list: for Battles the analysed battles in the manner of the WoWs Toolkit replay listing
   (landaire/wows-toolkit, MIT), grouped by date or ship under headings with the win-loss record, a menu
   per row and per group. The middle pane shows the battle picked in the list, or the overview with the
   replay folder when none is; the inspector belongs to the views that have one (Ships, Maps). Also the
   session: a set of battles added up overall and by ship. The sums are groupBattles and sessionStats
   in calc.js. */
const LIB_V = 5;                          // raise when libExtra changes: stored list entries are rebuilt from their summaries (2 added the kills some early entries lack, and the result with the false draws out, 3 the estimate of MC, 4 what MC is worked out from in place of the figure, 5 priority-target share and early-exit flags for the MC estimate)
const LIB_STATS = [['dmg', 'Avg damage'], ['wr', 'Win rate'], ['kills', 'Avg frags'], ['pr', 'PR'], ['mc', 'MC'], ['n', 'Battles']];
const LIB = { unread: new Set(), group: LS.get('libGroup', 'date'), allModes: !!LS.get('libAllModes', false), shut: new Set(),
  opened: Date.now(), ses: Object.assign({ mode: 'manual', ids: [] }, LS.get('libSession', {})), div: 'all', stat: 'dmg', job: null, pickT: 0, side: '' };
const libSaveSes = () => LS.set('libSession', LIB.ses);
// What the list keeps about a battle beyond rpStore's entry: figures that need the whole summary. Of MC it keeps what
// MC is worked out from, mi (mcInputs) or for the estimate mx, never the figure: libMc works it out with the averages
// of the day it shows, as the Scoreboard does, so one battle has one MC everywhere.
function libExtra(cur) {
  const a = cur.raw, m = a.meta, me = cur.P.get(m.me);
  cur.inD = null;
  const D = inData(cur), row = me && D.by.get(me.e), eco = D.eco;
  cur.inD = null;                                                    // built before names and averages may have loaded: not kept
  const kills = me ? (me.res ? me.res.kills : (a.deaths || []).filter(d => d[2] === me.e).length) : null;
  const mi = row && row.mi && row.mi.none == null ? [row.mi.w, row.mi.k, row.mi.rest] : null;
  let ps = null;
  if (me && !mi && D.rated) {
    const myHits = (cur.H || []).filter(h => h.o === me.e && h.v && h.v !== me.e);
    if (myHits.length) ps = Math.round(myHits.filter(h => { const vp = cur.P.get(h.v); return vp && vp.team !== me.team && (vp.cls === 'DD' || vp.cls === 'SS'); }).length / myHits.length * 1000) / 1000;
  }
  const mx = me && !mi && D.rated ? { al: (me.died != null ? me.died : m.end) - m.start, mt: a.players.filter(p => p.team === me.team).map(p => p.ship), sk: me.died != null ? 1 : 0, er: m.ended == null && !m.hasResults ? 1 : 0, ps } : null;
  return { result: m.result || null, kills, mi, mx, mc: undefined, mce: undefined, xe: undefined,
    x: LIB_V, mode: m.gameType || m.mode || '', rated: D.rated,
    div: me && me.div ? a.players.filter(p => p.div === me.div && p.team === me.team && p.e !== me.e).map(p => p.name) : [], dur: Math.round(m.end - m.start), surv: me ? me.died == null : null,
    bxp: row && row.v.bxp != null ? row.v.bxp : null, net: eco ? eco.credits.net : null, gross: eco ? eco.credits.gross : null, fxp: eco ? eco.experience.free : null };
}
// A battle that ended while the app was open joins the manual session, as battles played do in the toolkit.
function libJoin(entry) {
  const t = new Date(entry.date).getTime();
  if (isNaN(t) || t + (entry.dur || 0) * 1000 < LIB.opened - 60000 || LIB.ses.ids.includes(entry.id)) return;
  LIB.ses.ids.push(entry.id); libSaveSes();
}
const libStale = r => !LIB.unread.has(r.id) && r.x !== LIB_V;
// A battle's MC and estimate (mcKept) with the averages of now. An entry not rebuilt yet (libBackfill) shows what it kept.
const libMc = r => (r.x === LIB_V ? mcKept(r, state.expected) : { mc: r.mc != null ? r.mc : null, mce: r.mce != null ? r.mce : null });
function libBackfill() {
  if (LIB.job || !RP.list.some(libStale)) return;
  LIB.job = (async () => {
    const era = RP.era;
    for (const r of RP.list.filter(libStale)) {
      let a;
      try { a = await DB.get('rp:' + r.id); } catch (e) { LIB.unread.add(r.id); continue; }            // left as it is until the next start
      try { if (a && rpKnown(a)) Object.assign(r, libExtra(rpHydrate(a))); else Object.assign(r, { x: LIB_V, mc: undefined, mce: undefined }); }
      catch (e) { Object.assign(r, { x: LIB_V, mc: undefined, mce: undefined }); }
    }
    if ((await rpCalm()) === era) await DB.set('rp:index', RP.list);      // never the list of before Clear saved stats
  })().finally(() => { LIB.job = null; if (rpHost() && (RP.tab === 'list' || RP.tab === 'session')) rpRedraw(); else if (state.view === 'stats') render(); });
}

/* ---------- the list ---------- */
const libBattle = r => ({ ship: r.ship, result: r.result, survived: r.surv, damage: r.damage, kills: r.kills, rated: r.rated !== false });        // as battleSum reads it
const libPr = r => (r.kills != null ? (battleSum([libBattle(r)], state.expected).pr || {}).pr : null);
const rpLibItem = r => ({ r, id: r.id, map: r.mapName, ship: rpShipName(r), shipName: rpShipName(r), name: r.name, cls: r.cls, tier: r.tier, result: r.result, survived: r.surv, damage: r.damage, kills: r.kills, hit: r.hit, date: r.date,
  mode: r.mode || '', div: r.div || [], rated: r.rated !== false, ...libMc(r), pr: (() => { const v = libPr(r); return v != null ? v : null; })() });
const libMode = s => String(s || '').replace(/Battle$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
const LIB_RESULT = { win: 'Victory', loss: 'Defeat', draw: 'Draw' };
const libTime = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
// The day a group of battles was played, as its heading says it: Today, Yesterday, Sat, May 23.
function libDay(key) {
  const now = Date.now();
  if (key === localDay(0, now)) return 'Today';
  if (key === localDay(-1, now)) return 'Yesterday';
  const d = new Date(key + 'T12:00:00');
  return isNaN(d) ? key : d.toLocaleDateString('en-US', Object.assign({ weekday: 'short', month: 'short', day: 'numeric' }, d.getFullYear() === new Date(now).getFullYear() ? null : { year: 'numeric' }));
}
function libWhen(iso, timeOnly) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  if (timeOnly) return libTime(d);
  return d.toLocaleDateString('en-US', Object.assign({ month: 'short', day: 'numeric' }, d.getFullYear() === new Date().getFullYear() ? null : { year: 'numeric' })) + ', ' + libTime(d);
}
// One battle in a list of the left pane: map and damage, then the ship and when, kills and a dot in
// the colour of the battle's Personal Rating; a bar on the left for a win or a loss. by is the list's
// grouping, which says what its headings already show; many: battles recorded by more than one player.
function libItem(it, by, many) {
  const r = it.r, b = it.pr != null ? PR_BANDS[bandOf(it.pr)] : null;
  const sub = [by === 'ship' ? '' : `${ROMAN[r.tier] || ''} ${it.shipName}`.trim(), many ? r.name : '', libWhen(r.date, by === 'date')].filter(Boolean).join(' · ');
  const tip = [LIB_RESULT[r.result] || 'Result unknown', rpDate(r.date), r.mode ? libMode(r.mode) : '', it.rated ? [it.pr != null ? 'PR ' + int(it.pr) : '', it.mc != null ? 'MC ' + int(it.mc) : ''].filter(Boolean).join(', ') : 'Unrated',
    it.div.length ? 'Division: ' + it.div.join(', ') : '', r.dur ? clockOf(r.dur) + (r.surv != null ? (r.surv ? ', survived' : ', sunk') : '') : '', r.name ? 'Recorded by ' + r.name : ''].filter(Boolean).join(' · ');
  return `<button type="button" class="bl-row ${r.result || ''}" data-act="rp-pick" data-v="${esc(r.id)}" aria-current="${RP.pick === r.id}" title="${esc(tip)}">
    <b class="bl-map">${esc(r.mapName || 'Unknown map')}</b><span class="bl-dmg">${r.damage != null ? int(r.damage) : dash}</span>
    <span class="bl-sub">${esc(sub)}</span><span class="bl-k">${r.kills != null ? plural(r.kills, 'kill') : ''}${b ? `<i class="dot" style="--c:${b.c}"></i>` : ''}</span></button>`;
}
// A battle in an inspector, on a map it was played on: the result first, as the map is known.
const libCard = r => `<button type="button" class="bl-row bl-card ${r.result || ''}" data-act="rp-pick" data-v="${esc(r.id)}" title="Show this battle">
  <b class="bl-map">${LIB_RESULT[r.result] || 'Result unknown'}</b><span class="bl-dmg">${r.damage != null ? int(r.damage) : dash}</span>
  <span class="bl-sub">${esc([`${ROMAN[r.tier] || ''} ${rpShipName(r)}`.trim(), libWhen(r.date)].filter(Boolean).join(' · '))}</span><span class="bl-k">${r.kills != null ? plural(r.kills, 'kill') : ''}</span></button>`;
function rpLibRows() {
  const all = RP.list.map(rpLibItem), found = RP.q.trim() ? all.filter(replayQuery(RP.q)) : all, many = new Set(all.map(x => x.name)).size > 1;
  const rows = groupBattles(found, LIB.group, LIB.allModes).map(g => {
    if (!g.key) return g.items.map(x => libItem(x, LIB.group, many)).join('');
    const shut = LIB.shut.has(g.key), rec = g.w + g.l ? ` · <b${g.wr > 50 ? ' class="up"' : ''}>${g.w}–${g.l}</b>` : '';
    return `<button type="button" class="bl-g" data-act="lib-fold" data-v="${esc(g.key)}" data-group="${esc(g.key)}" aria-expanded="${!shut}" title="Fold or unfold. Right-click for the group’s menu.">
      <span class="bl-gn"><span class="tw" aria-hidden="true">${shut ? '▸' : '▾'}</span>${esc(LIB.group === 'date' ? libDay(g.key) : g.name)}</span><span class="bl-gr">${plural(g.items.length, 'battle')}${rec}</span></button>${shut ? '' : g.items.map(x => libItem(x, LIB.group, many)).join('')}`;
  }).join('');
  const count = !found.length ? 'No battle matches.' : RP.q.trim() ? `${int(found.length)} of ${plural(all.length, 'battle')}` : plural(found.length, 'battle');
  return { rows, count, found };
}
// The battles found, added up for the overview in the middle.
const libMcSum = found => mcSum(found.filter(x => x.rated));
function libScopeSum(found) {
  const all = battleSum(found.map(x => libBattle(x.r)), state.expected);
  const use = !LIB.allModes && all.rated > 0 && all.unrated > 0 ? found.filter(x => x.rated) : found;
  const t = use === found ? all : battleSum(use.map(x => libBattle(x.r)), state.expected);
  return { all, use, t, dmg: use.filter(x => x.damage != null), mc: libMcSum(found) };
}
const libSumNotes = found => {
  const { all, mc } = libScopeSum(found);
  return [unratedSay(all.unrated, all.rated, LIB.allModes), mcSay(mc)].filter(Boolean).join(' ');
};
function libSum(found) {
  const { t, dmg, mc } = libScopeSum(found);
  const dd = (label, v, band) => `<div><dt>${label}</dt><dd>${v}${band ? `<i class="dot" style="--c:${band.c}" title="${band.name}"></i>` : ''}</dd></div>`;
  const pr = t.pr ? t.pr.pr : null;
  return dd('Battles', int(found.length)) + dd('Won', t.wr != null ? pct(t.wr, 0) : dash) + dd('Avg damage', dmg.length ? int(sum(dmg, x => x.damage) / dmg.length) : dash)
    + dd('Avg kills', dmg.length ? dec(sum(dmg, x => x.kills || 0) / dmg.length) : dash) + dd('PR', pr != null ? int(pr) : dash, pr != null ? PR_BANDS[bandOf(pr)] : null) + dd('MC', mcNum(mc), mc.mc != null ? PR_BANDS[bandOf(mc.mc)] : null);
}
// Typing in the search: the rows, the count and the overview follow, the search box itself is left alone.
function libFound() {
  const x = rpLibRows(), set = (id, f) => { const el = $('#' + id); if (el) f(el); };
  set('rp-rows', el => { el.innerHTML = x.rows; });
  set('rp-count', el => { el.textContent = x.count; });
  set('rp-sum', el => { el.innerHTML = libSum(x.found); });
  set('rp-sum-n', el => { el.textContent = libSumNotes(x.found); });
  set('rp-sum-h', el => { el.textContent = RP.q.trim() ? 'The battles found' : 'Every battle'; });
}
// A pick moves only the marks, until the battle has been read.
function libMarkRows() { document.querySelectorAll('#fr-left .bl-row').forEach(el => el.setAttribute('aria-current', String(el.dataset.v === RP.pick))); }
const LIB_HELP = 'Any word looks in the map, ship and player. Also: win, loss, a class (dd, ca, bb, cv, ss), map: ship: player: mode: div: tier: date:2026-12, and damage, kills, hit, pr, mc with &gt;=, &lt;=, &gt;, &lt; or =. PR and MC are worked out as on the battle’s scoreboard and apply to Random and Ranked battles; one you left before its end has no MC to look for.';

/* ---------- the Battles tab ---------- */
const LIB_VIEWS = [['list', 'Battles'], ['ships', 'Ships'], ['maps', 'Maps'], ['trends', 'Trends'], ['session', 'Session']];
// The whole tab: the view in the middle first, as the left pane and the inspector show what it worked out.
function libDraw() {
  const v = RP.tab, picked = v === 'list' && RP.pick ? RP.list.find(x => x.id === RP.pick) : null;
  let bt = null;                                     // the battle picked, laid out for the middle and the inspector (replays.js)
  const main = RP.unread ? `<div class="bl-mh"><h1>Battles</h1></div>${rpUnread()}` : v === 'ships' ? shView() : v === 'maps' ? hmView() : v === 'trends' ? rpTrendsView() : v === 'session' ? libSessionView()
    : RP.cur ? (bt = rpBattle()).main : picked ? rpOpening(picked.mapName || 'Battle', picked.id) : libHome();
  libLeftDraw();
  app.innerHTML = (RP.cur ? '' : bkNote()) + main;
  $('.fr-page').classList.add('fit');
  libSide(RP.unread ? null : v === 'ships' ? shSide() : v === 'maps' ? hmSide() : v === 'trends' ? tgSide() : bt && bt.side ? { key: bt.sideKey, html: bt.side, label: bt.sideLabel } : null);
  document.title = RP.cur ? `${RP.cur.raw.meta.mapName} replay - Deck Log` : 'Battles - Deck Log';
}
// The inspector of the view showing, { key, html, label } or null; another key starts it at the top.
function libSide(s) {
  const key = s ? `${RP.tab} ${s.key}` : '';
  if (s && key !== LIB.side) $('#fr-side').scrollTop = 0;
  LIB.side = key;
  frPane('fr-side', s ? s.html : '', s ? s.label : '');
}
// The left pane: the views, then the view's own controls and list. Its top stays put while the list
// scrolls under it; the pane itself scrolls, so the frame keeps its place per tab.
function libLeftDraw() {
  const v = RP.tab, x = RP.unread ? {} : v === 'ships' ? shLeft() : v === 'maps' ? hmLeft() : v === 'trends' ? rpTrendsLeft() : v === 'session' ? libSessionLeft() : libListLeft();
  const nav = `<nav class="bl-nav" aria-label="Replay views">${LIB_VIEWS.map(([k, l]) => `<button type="button" data-act="rp-tab" data-v="${k}"${RP.tab === k ? ' aria-current="page"' : ''}>${l}</button>`).join('')}</nav>`;
  frPane('fr-left', `<div class="bl-pane"><div class="bl-top">${nav}${x.head ? `<div class="bl-head">${x.head}</div>` : ''}</div>${x.list || ''}${x.foot ? `<p class="bl-foot">${x.foot}</p>` : ''}</div>`, 'Battles');
  const top = $('#fr-left .bl-top');
  $('#fr-left').style.scrollPaddingTop = top ? top.offsetHeight + 'px' : '';           // a row the keyboard reaches is not left under the top
}
function libListLeft() {
  libBackfill();
  const { rows, count } = rpLibRows(), seg = (v, label) => `<button data-act="lib-group" data-v="${v}" aria-pressed="${LIB.group === v}">${label}</button>`;
  const head = `<input class="ctl" id="rp-q" type="search" value="${esc(RP.q)}" placeholder="win bb damage&gt;=100k map:north" aria-label="Search battles" title="${LIB_HELP}" autocomplete="off" spellcheck="false">
    <div class="bl-line"><span class="bl-count" id="rp-count">${count}</span><div class="seg" role="group" aria-label="Replay grouping">${seg('date', 'Date')}${seg('ship', 'Ship')}${seg('none', 'None')}</div></div>
    ${libDeskLine()}<div id="rp-status"></div>`;
  return { head, list: RP.list.length ? `<nav class="bl-list" id="rp-rows" aria-label="Battle list">${rows}</nav>` : '<p class="bl-none">No replays added yet.</p>' };
}
// The replay folder in a line, while a battle fills the middle: what is waiting there, what is being read.
function libDeskLine() {
  const d = RP.desk, waiting = d.folder ? rpDeskWaiting() : [];
  if (d.queued.size) return `<p class="bl-desk"><span><i class="spin"></i>Analysing ${plural(d.queued.size, 'replay')}</span><button class="btn quiet" data-act="rp-stop"${d.stop ? ' disabled' : ''}>${d.stop ? 'Stopping' : 'Stop'}</button></p>`;
  if (waiting.length) return `<p class="bl-desk"><span>${plural(waiting.length, 'replay')} in the folder not analysed</span><button class="btn" data-act="rp-import">Analyse ${waiting.length > 10 ? 'the newest 10' : waiting.length === 1 ? 'it' : 'them'}</button></p>`;
  return '';
}
// Nothing picked: the replay folder, adding files, and the battles in the list added up.
function libHome() {
  const { found } = rpLibRows();
  return `<div class="bl-mh"><h1>Battles</h1><span>${RP.list.length ? `${plural(RP.list.length, 'battle')} analysed` : 'No battles analysed yet'}</span></div>
    <p class="pl-sub">The game saves a .wowsreplay file after every battle, in the replays folder of your World of Warships install. Add some here for each battle’s full scoreboard, and to compare how you and anyone else in it aimed, positioned and angled. Files are read on this computer and are not uploaded.</p>
    ${rpDeskBar()}
    <div class="drop" id="drop"><button class="btn" data-act="rp-add">Add replay files</button><span>or drop them anywhere on this window</span>
      <button class="btn" data-act="rp-sample">Open the sample battle</button></div>
    ${RP.list.length ? `<section class="pl-sec"><h2 id="rp-sum-h">${RP.q.trim() ? 'The battles found' : 'Every battle'}</h2><dl class="pl-stats" id="rp-sum">${libSum(found)}</dl>
      <p class="pl-note" id="rp-sum-n">${libSumNotes(found)}</p>
      <p class="pl-note">Pick a battle on the left to see it here. Double-click it, or press Open in a tab beside it, for a tab of its own. Right-click a battle or a day for its menu.</p></section>
      <section class="pl-sec"><h2>Searching the list</h2><p class="pl-note">${LIB_HELP}${LIB.job ? ' <i class="spin"></i>Working out the ratings of older battles.' : ''}</p></section>` : ''}`;
}

/* ---------- session stats ---------- */
function libSessionItems() {
  const s = LIB.ses, list = s.mode === 'since' ? RP.list.filter(r => new Date(r.date).getTime() >= LIB.opened) : RP.list.filter(r => s.ids.includes(r.id));
  return list.map(rpLibItem).filter(x => LIB.div === 'all' || (LIB.div === 'div') === x.div.length > 0).map(x => Object.assign(x, { ship: x.r.ship, net: x.r.net, gross: x.r.gross, fxp: x.r.fxp }));
}
const libSince = () => new Date(LIB.opened).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
function libSessionTable(S) {
  return [['Ship', 'Battles', 'Win rate', 'Avg damage', 'Avg frags', 'PR', 'MC', 'MC estimated for']].concat(S.ships.map(x => [x.name, String(x.n), x.wr != null ? x.wr.toFixed(0) + '%' : '-', x.dmg != null ? int(x.dmg) : '-', x.kills != null ? x.kills.toFixed(2) : '-', x.pr != null ? x.pr.toFixed(0) : '-', x.mc != null ? x.mc.toFixed(0) : '-', String(x.mcs.est)]));
}
const libSeg = (act, cur, list, label) => `<div class="seg" role="group" aria-label="${label}">${list.map(x => `<button data-act="${act}" data-v="${x[0]}" aria-pressed="${cur === x[0]}"${x[2] ? ` title="${esc(x[2])}"` : ''}>${x[1]}</button>`).join('')}</div>`;
// The left pane: which battles make the session, copying it, and its battles.
function libSessionLeft() {
  const items = libSessionItems(), s = LIB.ses, manual = s.mode === 'manual', many = new Set(RP.list.map(x => x.name)).size > 1;
  const head = `${libSeg('lib-smode', s.mode, [['manual', 'Manual', 'The session holds the battles you play while Deck Log is open and the replays you set or add from the battle list. It is kept between runs.'], ['since', 'Since the app opened', `The session holds every battle that started at or after ${libSince()}, when the app opened.`]], 'Session')}
    <div class="bl-line"><span class="bl-count">Division</span>${libSeg('lib-sdiv', LIB.div, [['all', 'All'], ['solo', 'Solo'], ['div', 'Division']], 'Division')}</div>
    <div class="bl-line"><span class="bl-count">${manual ? 'Session' : `Since ${libSince()}`}: ${plural(items.length, 'battle')}</span>${manual && s.ids.length ? '<button class="btn quiet" data-act="lib-sclear" title="Empty the session; the battles stay in the list">Clear</button>' : ''}</div>
    <div class="bl-acts"><button class="btn" data-act="lib-scopy" data-v="md">Copy as Markdown</button><button class="btn" data-act="lib-scopy" data-v="csv">Copy as CSV</button></div>`;
  const list = items.length ? `<nav class="bl-list" aria-label="Battles in the session">${items.map(x => libItem(x, 'none', many)).join('')}</nav>`
    : `<p class="bl-none">${manual ? 'Battles you play join the session as they finish. You can also set or add battles from the menu of a battle or a day in the Battles list.' : `Battles that start after ${libSince()} join the session as they finish.`}</p>`;
  return { head, list };
}
function libSessionView() {
  libBackfill();
  const items = libSessionItems(), S = sessionStats(items, state.expected), manual = LIB.ses.mode === 'manual';
  const R = !LIB.allModes && S.ratedOnly ? S.ratedOnly : S, modeNote = unratedSay(S.unrated, S.ratedN, LIB.allModes);
  const stat = LIB.stat, top = Math.max(0, ...S.ships.map(x => x[stat] || 0));
  const fmt = (k, v) => v == null ? dash : k === 'wr' ? v.toFixed(0) + '%' : k === 'kills' ? v.toFixed(2) : int(v);
  const dd = (label, v, rate) => { const b = rate != null ? PR_BANDS[bandOf(rate)] : null; return `<div><dt>${label}</dt><dd>${v}${b ? `<i class="dot" style="--c:${b.c}" title="${b.name}"></i>` : ''}</dd></div>`; };
  const head = `<div class="bl-mh"><h1>Session</h1><span>${manual ? 'The battles you play while Deck Log is open, and those you add' : `Every battle since ${libSince()}`}${LIB.div !== 'all' ? ` · ${LIB.div === 'div' ? 'in a division' : 'solo'}` : ''}</span></div>
    <p class="pl-sub">A set of battles added up from the recording player’s side: overall and by ship.</p>`;
  if (!S.n) return head + `<section class="pl-sec"><h2>No battles in this session yet</h2><p class="pl-note">${manual ? 'Battles you play join the session as they finish. You can also set or add battles from the menu of a battle or a day in the Battles list.' : `Battles that start after ${libSince()} join the session as they finish.`}</p></section>`;
  return head + `<dl class="pl-stats">${dd('Battles', int(S.n))}${dd(R.wr != null ? `Won–lost, ${R.wr.toFixed(0)}%` : 'Won–lost', `${R.w}–${R.l}`)}${dd('Avg damage', R.dmg != null ? int(R.dmg) : dash)}${dd('Avg frags', R.kills != null ? R.kills.toFixed(2) : dash)}
      ${dd(S.pr != null ? `PR, ${PR_BANDS[bandOf(S.pr)].name}` : 'PR', S.pr != null ? S.pr.toFixed(0) : dash, S.pr)}${dd(S.mc != null ? `MC, ${PR_BANDS[bandOf(S.mc)].name}` : 'MC', S.mc != null ? (S.mcs.est ? '~' : '') + S.mc.toFixed(0) : dash, S.mc)}</dl>
    <p class="lib-facts">${S.best ? `<span>Best: ${esc(S.best.name)} (${S.best.kills} ${S.best.kills === 1 ? 'frag' : 'frags'})</span>` : ''}${S.max ? `<span>Max DMG: ${esc(S.max.name)} (${int(S.max.damage)})</span>` : ''}
      ${S.fxp != null ? `<span>Free XP: ${int(S.fxp)}</span>` : ''}${S.gross != null ? `<span>Credits Earned: ${int(S.gross)}</span>` : ''}${S.net != null ? `<span>Net Credits: ${int(S.net)}</span>` : ''}</p>
    ${modeNote ? `<p class="pl-note">${modeNote}</p>` : ''}${R.open ? `<p class="pl-note">${openSay(R.open)}</p>` : ''}${mcSay(S.mcs) ? `<p class="pl-note">${mcSay(S.mcs)}</p>` : ''}
    <section class="pl-sec"><h2>Ships</h2><table class="pl-t"><thead><tr><th>Ship</th><th>Battles</th><th>Win rate</th><th>Avg damage</th><th>Avg frags</th><th>PR</th><th>MC</th></tr></thead>
      <tbody>${S.ships.map(x => `<tr><td><b>${esc(x.name)}</b></td><td>${int(x.n)}</td><td>${x.wr != null ? x.wr.toFixed(0) + '%' : dash}</td><td>${fmt('dmg', x.dmg)}</td><td>${fmt('kills', x.kills)}</td><td>${prChip(x.pr)}</td><td>${mcChip(x.mcs)}</td></tr>`).join('')}</tbody></table></section>
    <section class="pl-sec"><div class="pl-hrow"><h2>Chart</h2>${libSeg('lib-stat', stat, LIB_STATS, 'Statistic')}</div>
      ${top > 0 ? `<div class="lib-chart">${S.ships.map(x => `<div class="lib-barrow"><span>${esc(x.name)}</span><div class="lib-track"><i style="width:${((x[stat] || 0) / top * 100).toFixed(1)}%"></i></div><b>${stat === 'mc' && x.mcs.est ? '~' : ''}${fmt(stat, x[stat])}</b></div>`).join('')}</div>` : '<p class="pl-note">Nothing to plot for the current filters.</p>'}</section>`;
}

/* ---------- menus and controls ---------- */
// Removes a battle: its row, the battle and its records, and that its file was removed, in one step, so that neither a row
// without its battle nor a battle that comes back is left. The file is marked at once, so an analysis of it under way does not
// store it again (rpStore). When the disk refuses, the battle stays, and the app says so.
async function libRemove(id) {
  while (RP.halt) await RP.halt;                     // not while saved stats are cleared
  const gone = RP.list.find(x => x.id === id), era = RP.era, d = RP.desk.dismissed;
  if (!gone) return;
  const mark = rpFiles(gone).filter(f => !d.has(f));          // every replay of it (a battle rejoined has more than one)
  RP.list = RP.list.filter(x => x.id !== id);
  mark.forEach(f => d.add(f));
  if (RP.pick === id) rpUnpick();
  frClose(tabId('battle', id));
  const why = await DB.save([['rp:index', RP.list], ['rp:dismissed', [...d].slice(-500)]].concat(['rp:', 'rp:tr:', 'rp:ros:', 'rp:sh:', 'rp:hm:'].map(k => [k + id, undefined])));
  if (why) {
    if (RP.era === era && !RP.list.some(x => x.id === id)) RP.list = [gone].concat(RP.list).sort((p, q) => (p.date < q.date ? 1 : -1));
    mark.forEach(f => d.delete(f));
    inToast(`Not removed, because ${SAVE_WHY[why]}`);
    if (rpHost()) rpRedraw(); else render();
    return;
  }
  if (SH.recs) SH.recs.delete(id); if (HM.recs) HM.recs.delete(id); if (typeof MT !== 'undefined') MT.met = null; if (RP.trends) RP.trends.delete(id);
  LIB.ses.ids = LIB.ses.ids.filter(x => x !== id); libSaveSes();
}
function libRowMenu(id, x, y) {
  const r = RP.list.find(q => q.id === id); if (!r) return;
  const it = (act, label, v) => `<button data-act="${act}" data-v="${esc(v != null ? v : id)}">${label}</button>`, manual = LIB.ses.mode === 'manual', inSes = LIB.ses.ids.includes(id);
  inMenuShow(`<div class="in-menu-h">${esc(rpShipName(r))} - ${esc(r.mapName)}</div>${it('lib-open', 'Open Scoreboard in a Tab', id + '|score')}${it('lib-open', 'Open Replay in a Tab', id + '|replay')}${it('lib-open', 'Open Builds in a Tab', id + '|builds')}<hr>
    ${manual ? it('lib-sset', 'Set as Session') + (inSes ? it('lib-srem', 'Remove from Session') : it('lib-sadd', 'Add to Session')) : `<div class="in-menu-h">The session holds battles since ${libSince()}. Switch it to Manual to set or add replays.</div>`}<hr>
    ${it('lib-copy', 'Copy Battle Name')}${it('lib-copy', 'Copy File Name', id + '|file')}<hr>${it('lib-del', 'Remove from Library')}`, x, y);
}
function libGroupMenu(key, x, y) {
  const it = (act, label) => `<button data-act="${act}" data-v="${esc(key)}">${label}</button>`, g = groupBattles(rpLibRows().found, LIB.group, LIB.allModes).find(q => q.key === key); if (!g) return;
  inMenuShow(`<div class="in-menu-h">${esc(LIB.group === 'date' ? libDay(g.key) : g.name)} (${g.items.length})</div>${LIB.ses.mode === 'manual' ? it('lib-gset', 'Set Session to These Battles') + it('lib-gadd', 'Add These Battles to Session') + '<hr>' : ''}${it('lib-gall', 'Collapse All Groups')}${it('lib-gnone', 'Expand All Groups')}<hr>
    ${it('lib-gmodes', `${LIB.allModes ? '✓ ' : ''}Count All Game Modes in the Records`)}`, x, y);
}
const libGroupIds = key => { const g = groupBattles(rpLibRows().found, LIB.group, LIB.allModes).find(q => q.key === key); return g ? g.items.map(x => x.id) : []; };
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="lib-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v || '';
  if (act === 'lib-fold') { if (LIB.shut.has(v)) LIB.shut.delete(v); else LIB.shut.add(v); }
  else if (act === 'lib-group') { LIB.group = v; LS.set('libGroup', v); LIB.shut.clear(); $('#fr-left').scrollTop = 0; }
  else if (act === 'lib-open') { const [id, tab] = v.split('|'); inMenuHide(); LS.set('rpBtab', tab); rpOpenId(id, tab); return; }
  else if (act === 'lib-sset') { LIB.ses.ids = [v]; libSaveSes(); inToast('Session set to this battle'); }
  else if (act === 'lib-sadd') { if (!LIB.ses.ids.includes(v)) LIB.ses.ids.push(v); libSaveSes(); inToast('Added to the session'); }
  else if (act === 'lib-srem') { LIB.ses.ids = LIB.ses.ids.filter(x => x !== v); libSaveSes(); }
  else if (act === 'lib-gset') { LIB.ses.ids = libGroupIds(v); libSaveSes(); inToast(`Session set to ${LIB.ses.ids.length} battles`); }
  else if (act === 'lib-gadd') { for (const id of libGroupIds(v)) if (!LIB.ses.ids.includes(id)) LIB.ses.ids.push(id); libSaveSes(); inToast('Added to the session'); }
  else if (act === 'lib-gall') LIB.shut = new Set(groupBattles(rpLibRows().found, LIB.group, LIB.allModes).map(g => g.key));
  else if (act === 'lib-gnone') LIB.shut.clear();
  else if (act === 'lib-gmodes') { LIB.allModes = !LIB.allModes; LS.set('libAllModes', LIB.allModes); }
  else if (act === 'lib-copy') { const [id, what] = v.split('|'), r = RP.list.find(q => q.id === id); inMenuHide(); if (r) inClip(what === 'file' ? r.file : `${rpShipName(r)} - ${r.mapName}`); return; }
  else if (act === 'lib-del') libRemove(v);
  else if (act === 'lib-smode') { LIB.ses.mode = v === 'since' ? 'since' : 'manual'; libSaveSes(); }
  else if (act === 'lib-sdiv') LIB.div = v;
  else if (act === 'lib-stat') LIB.stat = v;
  else if (act === 'lib-sclear') { LIB.ses.ids = []; libSaveSes(); }
  else if (act === 'lib-scopy') { const rows = libSessionTable(sessionStats(libSessionItems(), state.expected)); inClip(v === 'csv' ? toCsv(rows) : toMarkdown(rows)); return; }
  inMenuHide();
  if (rpHost()) rpRedraw(); else render();        // a battle in the middle stays as it is
});
document.addEventListener('contextmenu', e => {
  if (!rpHost() || !e.target.closest) return;
  const row = e.target.closest('#fr-left .bl-row'), g = e.target.closest('#fr-left .bl-g');
  if (row) { e.preventDefault(); libRowMenu(row.dataset.v, e.clientX, e.clientY); }
  else if (g) { e.preventDefault(); libGroupMenu(g.dataset.group, e.clientX, e.clientY); }
});
// A battle in a tab of its own: a double click, or the middle button as on a link.
document.addEventListener('dblclick', e => { const row = e.target.closest && e.target.closest('#fr-left .bl-row'); if (row) rpOpenId(row.dataset.v, RP.btab); });
document.addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest && e.target.closest('#fr-left .bl-row')) e.preventDefault(); });
document.addEventListener('auxclick', e => { const row = e.button === 1 && e.target.closest && e.target.closest('#fr-left .bl-row'); if (row) { e.preventDefault(); rpOpenId(row.dataset.v, RP.btab); } });
// ↑ and ↓ along a list of the left pane. A battle is read once the keys rest on it; anything else at once.
document.addEventListener('keydown', e => {
  const el = e.target;
  if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.ctrlKey || !el.matches || !el.matches('#fr-left .bl-row, #fr-left .bl-item')) return;
  const all = [...document.querySelectorAll(el.classList.contains('bl-row') ? '#fr-left .bl-row' : '#fr-left .bl-item')], to = all[all.indexOf(el) + (e.key === 'ArrowDown' ? 1 : -1)];
  e.preventDefault();
  if (!to) return;
  to.focus();
  if (!to.classList.contains('bl-row')) { to.click(); return; }
  RP.pick = to.dataset.v; libMarkRows();
  clearTimeout(LIB.pickT); LIB.pickT = setTimeout(() => rpPick(to.dataset.v), 200);
});
