/* =====================================================================
   The frame: the tab strip, the tab that shows, the status bar, the find
   box, the keyboard shortcuts and Settings.
   Home, Battles and Match are pinned; every open player and battle has a
   tab of its own. Which tabs are open is plain data worked out by the
   tab functions in calc.js (FR.strip); this file draws what they return
   and swaps the page's state when another tab comes forward: a player's
   context (app.js) or a battle's (replays.js). The views themselves are
   drawn by render() in app.js into the centre pane, and into the left
   pane and the inspector for the views laid out for them (frPanes).
   ===================================================================== */
'use strict';
const FR = {
  strip: tabsNew(),
  ready: false,            // the stored strip has been read: until then nothing is written over it
  home: state.ctx,         // Home's context: the start screen, with no player in it
  ctx: new Map(),          // player tab id -> its context (ctxNew in app.js)
  bt: new Map(),           // battle tab id, or 'battles' for the battle picked there -> what replays.js keeps for that battle while another tab shows
  scroll: new Map(),       // tab id -> how far down each of its panes was when it stopped showing (PANES order)
  goto: null,              // where the pane is put after the next draw
  kept: '',                // the strip as last stored
  drawn: {},               // what was last written into each part of the frame, so nothing is rewritten for no change
  start: LS.get('tabsStart', 'same') === 'home' ? 'home' : 'same',      // what opens with Deck Log: Home only, or the tabs that were open
  version: '',
};
const RP_VIEWS = ['score', 'replay', 'builds', 'armor', 'compare'];
const PANES = ['fr-main', 'fr-left', 'fr-side'];

/* ---------- which context is whose ---------- */
const frHas = c => FR.ctx.get(c.id) === c;                       // its tab is still open
const frSide = () => tabSideId(tabFind(FR.strip, FR.strip.on));   // the second player of the tab showing, when it is split
const frOn = c => frHas(c) && (FR.strip.on === c.id || frSide() === c.id);      // and is the one showing, or beside it
const frPlayers = () => [...FR.ctx.values()].filter(c => c.player && !c.player.pending);
const frWaiting = () => { const t = tabFind(FR.strip, FR.strip.on); return t && t.kind === 'battle' ? t.title : ''; };
// The context of a player's tab, opening the tab when there is none. quiet never opens or shows a tab:
// it answers null for a player that has none. A player beside another one has the split tab.
function frPlayer(key, title, quiet) {
  const id = tabId('player', key), host = tabHost(FR.strip, id), had = host && (host.id === id ? host : host.side);
  let c = FR.ctx.get(id);
  if (!c) {
    if (quiet) return null;
    c = ctxNew(had ? had.view : ''); c.id = id;
  }
  if (!quiet) {
    FR.ctx.set(id, c);
    if (!frOpen({ kind: 'player', key, title: had ? undefined : title })) { FR.ctx.delete(id); return null; }
    const j = SP.join, J = j && tabFind(FR.strip, j);         // Compare with a player, asked with nobody to compare with
    SP.join = '';
    if (!had && J && j !== id && J.kind === 'player' && !J.side) { frLeave(); FR.strip = tabJoin(FR.strip, j, id); frEnter(false); }
  }
  return c;
}
// The tab takes the player's name as Wargaming writes it, and the colour of their Personal Rating.
function frName(c) {
  const p = c.player;
  if (!p || !frHas(c)) return;
  let tone;
  if (!p.pending && !p.hidden) { const pr = prFrom(state.expected, p.ships.filter(s => s.all[0] > 0).map(s => ({ id: s.id, s: s.all }))); tone = pr != null ? 'b' + bandOf(pr) : state.expected ? '' : undefined; }      // no averages just now: the colour it had stays
  FR.strip = tabSet(FR.strip, c.id, { title: p.nick, tone });
  frDraw(); frKeep();
}

/* ---------- moving between tabs ---------- */
// The tab showing is about to stop showing: what it needs to come back as it was is put away.
function frLeave() {
  const id = FR.strip.on, t = tabFind(FR.strip, id);
  spLeave();                                       // side by side: its left side is the one the page's state points at again
  FR.scroll.set(id, PANES.map(p => $('#' + p).scrollTop));
  frSync();
  if ((t && t.kind === 'battle') || id === 'battles') rpTabLeave(id);
  RP.playing = false;
}
// The strip says which tab shows: the page's state becomes that tab's. wake starts the load of a tab
// that has nothing yet, as one brought back from the last run has until it first shows.
function frEnter(wake) {
  const id = FR.strip.on, t = tabFind(FR.strip, id);
  FR.goto = FR.scroll.get(id) || [0, 0, 0];
  RP.playing = false;
  state.ctx = FR.home;
  if (t && t.kind === 'battle') { state.view = 'replays'; rpTabEnter(id, t, wake); spEnter(t); return; }
  RP.cur = null;
  state.view = id === 'match' ? 'match' : id === 'battles' ? 'replays' : 'stats';
  if (id === 'battles' && RP.tab === 'list') rpTabEnter(id);         // the battle picked in its list
  if (!t) { spEnter(null); return; }
  const c = frCtx(id, t.view), sid = tabSideId(t), d = sid && frCtx(sid, t.side.view);
  state.ctx = c;
  spEnter(t);
  for (const [x, k] of [[c, t], [d, t.side]]) if (x && wake && !x.loading && (!x.player || x.error)) frWake(k, x);     // never loaded, or the last try failed
}
// The context of player tab id, made when it has none yet: a tab brought back from the last run, a player beside another.
function frCtx(id, view) {
  let c = FR.ctx.get(id);
  if (!c) { c = ctxNew(view); c.id = id; FR.ctx.set(id, c); }
  return c;
}
function frWake(t, c) {
  const nick = c.player ? c.player.nick : t.title, i = t.key.indexOf(':'), region = t.key.slice(0, i), id = +t.key.slice(i + 1);
  if (t.key.startsWith('rp:')) openReplayPlayer(nick);
  else if (REGIONS[region] && id) openPlayer(region, id, nick);
}
function frShow(id) {
  const host = tabHost(FR.strip, id);
  if (host) id = host.id;                          // a player beside another: their split tab
  if (!tabOrder(FR.strip).includes(id)) return;
  const t = tabFind(FR.strip, id);
  if (state.demo && t && t.kind === 'player' && t.key !== DEMO_KEY) demoEnd().then(render);      // a real player comes forward: the sample goes
  if (id !== FR.strip.on) {
    frLeave();
    FR.strip = tabShow(FR.strip, id);
    frEnter(true);
  }
  render();
}
// Opens a tab for a player or a battle and shows it, or goes to the tab it has already (for a player beside
// another, their split tab). tab is what tabOpen takes. quiet only passes a newer title or tone to a tab that
// is open. Answers the player's or battle's id, or null when there is no such tab. The caller draws.
function frOpen(tab, quiet) {
  const id = tabId(tab.kind, String(tab.key)), was = FR.strip, had = tabHost(was, id);
  if (quiet || (had && was.on === had.id)) {
    if (!had) return null;
    FR.strip = tabSet(was, id, tab);
    if (FR.strip !== was) { frDraw(); frKeep(); }
    return id;
  }
  if (!tabHost(tabOpen(was, tab), id)) return null;               // a key the strip will not take
  frLeave();
  FR.strip = tabOpen(FR.strip, tab);
  frForget(tabsGone(was, FR.strip));                              // past twelve, the tab shown longest ago made room
  frEnter(false);
  return id;
}
// Closes a tab, both players of a split tab with it; the second player of a split tab closes alone.
function frClose(id) {
  const host = tabHost(FR.strip, id), was = FR.strip;
  if (!host) return;
  const on = FR.strip.on === host.id;
  if (on) frLeave();
  FR.strip = tabClose(FR.strip, id);
  frForget(tabsGone(was, FR.strip));
  if (on) { frEnter(true); render(); } else { frDraw(); frKeep(); }
}
// The strip changes while its tab shows: f takes a strip and gives the next one (side by side begins or
// ends, its sides swap). The tab is left and entered again, and what is no longer open is let go. Answers
// whether anything changed.
function frTurn(f) {
  if (f(FR.strip) === FR.strip) return false;
  frLeave();
  const was = FR.strip;
  FR.strip = f(FR.strip);
  frForget(tabsGone(was, FR.strip));
  frEnter(true);
  render();
  return true;
}
function frForget(ids) {
  for (const id of ids) {
    FR.ctx.delete(id); FR.bt.delete(id); FR.scroll.delete(id);
    if (state.demo && id === tabId('player', DEMO_KEY)) demoEnd().then(render);
  }
}
// Clear saved stats: every player and battle tab closes; Home, Battles and Match stay.
function frReset() {
  FR.strip = tabsNew(); FR.ctx.clear(); FR.bt.clear(); FR.scroll.clear(); FR.kept = ''; RP.pick = null;
  FR.home = ctxNew();
  frEnter(false);
}
function frTop() { FR.goto = null; $('#fr-main').scrollTop = 0; if (spShow()) app.scrollTop = 0; }
function frAfter() {
  if (FR.goto) { PANES.forEach((p, i) => { $('#' + p).scrollTop = FR.goto[i] || 0; }); FR.goto = null; }
  frKeep();
}
// The left pane and the inspector of the tab showing. o.left and o.side are their HTML, each with a
// label for screen readers (o.leftLabel, o.sideLabel); a pane with none is left out and the centre
// pane takes its room. o.head is a bar across all three (a battle's name and its views). o.fit says
// the centre pane holds a view laid out for the panes, in the frame's type size.
function frPanes(o) {
  o = o || {};
  frPane('fr-head', o.head, o.headLabel);
  frPane('fr-left', o.left, o.leftLabel);
  frPane('fr-side', o.side, o.sideLabel);
  $('.fr-page').classList.toggle('fit', !!o.fit);
}
// One side pane, 'fr-left' or 'fr-side' (or the bar 'fr-head'), drawn on its own. It is rewritten only when its HTML changes,
// so its scroll stays put; when it is, the control that had the focus in it has it again.
function frPane(id, html, label) {
  const el = $('#' + id);
  if (spShow()) html = '';                          // side by side has the middle only
  el.hidden = !html;
  if (!html) { frPut(id, ''); return; }             // a hidden pane keeps nothing: no stale controls to find or focus
  el.setAttribute('aria-label', label || '');
  const f = document.activeElement, had = f && el.contains(f) && f.dataset.act ? [f.dataset.act, f.dataset.v] : null;
  if (!frPut(id, html) || !had) return;
  const again = [...el.querySelectorAll('[data-act]')].find(x => x.dataset.act === had[0] && x.dataset.v === had[1]);
  if (again) again.focus({ preventScroll: true });
}

/* ---------- kept between runs ---------- */
// Which screen the tab showing is on goes into the strip, so the tab comes back on it.
function frSync() {
  const t = tabFind(FR.strip, FR.strip.on);
  if (!t) return;
  if (t.kind === 'battle') {
    if (!RP.cur) return;
    const v = spViews();                           // [the left side's, the right side's] when split, else [the view]
    FR.strip = tabSet(FR.strip, t.id, { view: v[0] });
    if (v[1]) FR.strip = tabTwo(FR.strip, t.id, v[1]);
    return;
  }
  for (const id of [t.id, tabSideId(t)]) { const c = id && FR.ctx.get(id); if (c) FR.strip = tabSet(FR.strip, id, { view: c.tab }); }
}
// The sample player and a battle that was only looked at, not kept, have nothing to come back to.
const frLasting = t => t.kind === 'battle' ? RP.unread || RP.list.some(x => x.id === t.key) : /^(na|eu|asia):\d{1,15}$|^rp:./.test(t.key);
function frKeep() {
  if (!FR.ready) return;
  frSync();
  const S = FR.strip, v = tabsSave({ list: S.list.filter(frLasting), on: S.on, n: S.n }), text = JSON.stringify(v);
  if (text !== FR.kept) { FR.kept = text; LS.set('tabs', v); }
}
// Until storage has been read the app takes no input (#fr is inert in index.html): what was opened before that would
// be closed again here, and filling a lost database (backup.js) takes seconds.
for (const type of ['keydown', 'dragover', 'drop']) window.addEventListener(type, e => { if (!FR.ready) { e.stopImmediatePropagation(); if (type !== 'keydown') e.preventDefault(); } }, true);
function frBoot(desk) {
  FR.version = (desk && desk.version) || '';
  const raw = LS.get('tabs', null);
  let S = FR.start === 'same' ? tabsLoad(raw) : tabsNew();
  for (const t of S.list) if (!frLasting(t)) S = tabClose(S, t.id);
  FR.strip = S; FR.ready = true; $('#fr').inert = false;
  if (!raw && FR.start === 'same') {            // the first start with tabs: the player that used to load by itself gets one
    const last = LS.get('recent', [])[0];
    if (last && last.replay) { openReplayPlayer(last.nick); return; }
    if (last && state.appId && REGIONS[last.region]) { openPlayer(last.region, last.id, last.nick); return; }
  }
  frEnter(true);
  render();
}

/* ---------- drawing the strip and the status bar ---------- */
function frPut(id, html) {
  if (FR.drawn[id] === html) return false;
  FR.drawn[id] = html; $('#' + id).innerHTML = html;
  return true;
}
function frMark(t) {
  const band = t.kind === 'player' && /^b[0-7]$/.test(t.tone) ? PR_BANDS[+t.tone[1]] : null;
  return band ? `<i class="fr-sq" style="background:${band.c}" title="${band.name}"></i>` : `<i class="fr-sq${t.tone === 'win' || t.tone === 'loss' ? ' ' + t.tone : ''}"></i>`;
}
function frDraw() {
  const S = FR.strip, sel = id => `role="tab" tabindex="${S.on === id ? 0 : -1}" data-act="fr-show" data-v="${esc(id)}" aria-selected="${S.on === id}"`;      // one stop for Tab: the tab showing; ← → move along
  frPut('fr-pins', `<div class="fr-tab" ${sel('home')}>Home</div><div class="fr-tab" ${sel('battles')}>Battles${RP.list.length ? `<span class="n">${int(RP.list.length)}</span>` : ''}</div>`
    + `<div class="fr-tab" ${sel('match')}>${MT.live ? '<i class="fr-live" title="A battle is being played"></i>' : ''}Match</div>`);
  const open = S.list.map(t => {
    const two = t.side && t.kind === 'player' ? `${t.title} and ${t.side.title}` : t.side ? `${t.title}, two views` : t.title;
    const name = !t.side ? esc(t.title) : t.kind === 'player' ? `${esc(t.title)}<span class="n"> | </span>${esc(t.side.title)}` : `${esc(t.title)}<span class="n"> 2 views</span>`;
    return `<div class="fr-tab" ${sel(t.id)} title="${esc(two)}${t.side ? ', side by side' : ''}">${t.side ? '<span class="fr-two" aria-hidden="true"><i></i><i></i></span>' : frMark(t)}<span class="nm">${name}</span><button class="fr-x" type="button" tabindex="-1" data-act="fr-close" data-v="${esc(t.id)}" aria-label="Close ${esc(two)}" title="Close  Ctrl W">✕</button></div>`;
  }).join('');
  if (frPut('fr-open', open)) { const on = $('#fr-open [aria-selected="true"]'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  const on = tabFind(S, S.on), two = $('#fr-two');          // side by side: for a player or a battle, and pressed while it shows
  two.disabled = !on; two.setAttribute('aria-pressed', String(!!(on && on.side)));
  two.title = on && on.side ? 'Back to one  Ctrl \\' : on ? 'Side by side  Ctrl \\' : 'Side by side, for a player or a battle  Ctrl \\';
  const reg = REGIONS[state.region].label;                // in a narrow window the word Settings gives way to an icon
  if (frPut('fr-set', `${reg}<span class="fr-w"> · Settings</span><svg class="fr-ico" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2 4h12M2 8h12M2 12h12"/><circle cx="5.5" cy="4" r="1.8"/><circle cx="10.5" cy="8" r="1.8"/><circle cx="6.5" cy="12" r="1.8"/></svg>`)) $('#fr-set').setAttribute('aria-label', `Settings, ${reg} server`);
  if (FR.ready) frStatus();              // not before the replay folder and the battle list are known
}
function frDay(sec) {
  const d = new Date(sec * 1000);
  return d.toDateString() === new Date().toDateString() ? 'today' : d.toLocaleDateString('en-US', Object.assign({ month: 'short', day: 'numeric' }, d.getFullYear() === new Date().getFullYear() ? null : { year: 'numeric' }));
}
// What the status bar says while something could not be stored (DB.problem).
function frProblem() {
  const why = DB.problem;
  if (!why) return '';
  const [text, more] = why === 'open' ? ['Saved data not opened', 'Deck Log could not open what it keeps on this computer, so your saved battles are not shown and nothing is being saved. Make sure the disk has room, then restart Deck Log.']
    : why === 'read' ? ['Saved data not read', 'Deck Log could not read part of what it keeps on this computer, so that part is not shown. It stays as it is: nothing is written over it. Restart Deck Log to try again.']
    : [why === 'room' ? 'Not saved: the disk is full' : 'Not saved', `Deck Log could not save to this computer, because ${SAVE_WHY[why]}. A battle that was not saved stays in the replay folder and can be analysed again. Anything else is tried again every half minute while Deck Log is open.`];
  return `<span class="fr-bad" title="${esc(more)}">${text}</span>`;
}
DB.onProblem = () => { if (FR.ready) frStatus(); };
function frStatus() {
  const d = RP.desk, bits = [frProblem(), bkStatus(), `<span>${d.folder ? 'Watching ' + esc(d.folder) : 'No replay folder set'}</span>`, RP.unread ? '' : `<span>${plural(RP.list.length, 'battle')} analysed</span>`, !RP.unread && rpHeld().length ? `<span title="${esc(rpHeldSay())}">${plural(rpHeld().length, 'battle')} waiting for parser data</span>` : ''];
  if (RP.pending) bits.push(`<span><i class="spin"></i>${esc(RP.status || 'Working')}${RP.pending > 1 ? `, ${RP.pending} files left` : ''}</span>`);
  if (state.demo) bits.push('<span>Sample data</span>');
  else bits.push(`<span>${state.expectedAt ? 'Server averages from ' + frDay(state.expectedAt) : state.expected ? 'Server averages loaded' : 'No server averages yet'}</span>`);
  if (RP.list.length && RP.list[0].ver) bits.push(`<span class="end">Game ${esc(RP.list[0].ver)}</span>`);
  frPut('fr-status', bits.join(''));
}

/* ---------- the strip's own events ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="fr-"],[data-act="pick"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v;
  if (act === 'fr-close') frClose(v);
  else if (act === 'fr-show') frShow(v);
  else if (act === 'fr-find') { qEl.focus(); qEl.select(); }
  else if (act === 'fr-two') spToggle();
  else if (act === 'pick') openPlayer(state.region, +t.dataset.id, t.dataset.nick);
});
// The middle button closes a tab, as in a browser.
document.addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest && e.target.closest('#fr-open .fr-tab')) e.preventDefault(); });
document.addEventListener('auxclick', e => {
  const t = e.button === 1 && e.target.closest && e.target.closest('#fr-open .fr-tab');
  if (t) { e.preventDefault(); frClose(t.dataset.v); }
});
$('#fr-open').addEventListener('wheel', e => { if (e.deltaY && !e.deltaX) { e.currentTarget.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
document.addEventListener('keydown', e => {
  const tab = e.target.matches && e.target.matches('.fr-tab') ? e.target : null, set = $('#settings');
  if (tab && !e.ctrlKey && !e.altKey) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); frShow(tab.dataset.v); return; }
    if (e.key === 'Delete') { e.preventDefault(); frClose(tab.dataset.v); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
      const all = [...document.querySelectorAll('.fr-strip .fr-tab')], to = e.key === 'Home' ? all[0] : e.key === 'End' ? all[all.length - 1] : all[all.indexOf(tab) + (e.key === 'ArrowLeft' ? -1 : 1)];
      if (to) { e.preventDefault(); to.focus(); to.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
      return;
    }
  }
  if (e.key === 'F6' && !e.ctrlKey && !e.altKey && !set.open) { e.preventDefault(); frRegion(e.shiftKey ? -1 : 1); return; }
  if (!e.ctrlKey || e.altKey || e.metaKey) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === ',') { e.preventDefault(); if (set.open) setClose(); else openSettings(); return; }
  if (set.open) return;
  if (k === 'Tab') { e.preventDefault(); frShow(tabStep(FR.strip, e.shiftKey ? -1 : 1).on); return; }
  if (k === 'PageUp' || k === 'PageDown') {            // Ctrl Page Up and Down go along the strip, with Shift they move the tab showing
    e.preventDefault();
    if (e.shiftKey) frMoveBy(FR.strip.on, k === 'PageUp' ? -1 : 1); else frShow(tabStep(FR.strip, k === 'PageUp' ? -1 : 1).on);
    return;
  }
  if (e.shiftKey) return;
  if (k === 'k') { e.preventDefault(); qEl.focus(); qEl.select(); }
  else if (k === 'w') { e.preventDefault(); frClose(FR.strip.on); }
  else if (k === '\\' || e.code === 'Backslash') { e.preventDefault(); spToggle(); }
  else if (k >= '1' && k <= '9') { e.preventDefault(); const id = tabAt(FR.strip, +k); if (id) frShow(id); }
});

// An open tab moved d places along the strip (Ctrl Shift Page Up and Down), keeping the focus on it if it had it.
function frMoveBy(id, d) {
  const i = FR.strip.list.findIndex(t => t.id === id), S = i < 0 ? FR.strip : tabMove(FR.strip, id, i + d);
  if (S === FR.strip) return;
  const had = document.activeElement && document.activeElement.matches('.fr-tab');
  FR.strip = S; frDraw(); frKeep();
  const el = $(`#fr-open .fr-tab[data-v="${CSS.escape(id)}"]`);
  if (el) { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); if (had) el.focus(); }
}
// F6 and Shift F6: the focus goes round the tab strip, the battle's bar, the left pane, the middle (each side of a
// split) and the inspector, landing on the row picked there if there is one, or on the pane, which arrows then scroll.
function frRegion(d) {
  const shown = el => el && !el.hidden && el.getClientRects().length;
  const split = [...document.querySelectorAll('#app .sp-body')];
  const all = [$('.fr-strip .fr-tab[aria-selected="true"]'), $('#fr-head'), $('#fr-left')].concat(split.length ? split : [$('#fr-main')], [$('#fr-side')]).filter(shown);
  const at = all.findIndex(r => r.contains(document.activeElement)), to = all[((at < 0 ? (d > 0 ? -1 : 0) : at) + d + all.length) % all.length];
  if (!to) return;
  const pick = to.matches('.fr-tab') ? to : to.querySelector('[aria-current="true"]:is([tabindex="0"],button,a)');
  if (pick) { pick.focus(); return; }
  if (!to.hasAttribute('tabindex')) to.setAttribute('tabindex', '-1');
  to.classList.add('fr-region');
  to.focus({ preventScroll: true });
}

/* ---------- dragging an open tab to a new place ---------- */
const DRAG = { id: '', x: 0, on: false, to: -1 };
$('#fr-open').addEventListener('pointerdown', e => {
  const t = e.button === 0 && !e.target.closest('.fr-x') && e.target.closest('.fr-tab');
  if (t) Object.assign(DRAG, { id: t.dataset.v, x: e.clientX, on: false, to: -1 });
});
document.addEventListener('pointermove', e => {
  if (!DRAG.id || (!DRAG.on && Math.abs(e.clientX - DRAG.x) < 6)) return;
  const tabs = [...document.querySelectorAll('#fr-open .fr-tab')];
  if (!DRAG.on) { DRAG.on = true; document.body.classList.add('fr-dragging'); }
  let to = tabs.findIndex(t => { const r = t.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
  if (to < 0) to = tabs.length;
  DRAG.to = to;
  tabs.forEach((t, k) => { t.classList.toggle('fr-drop', k === to); t.classList.toggle('fr-drop-end', to === tabs.length && k === tabs.length - 1); t.classList.toggle('fr-dragged', t.dataset.v === DRAG.id); });
});
document.addEventListener('pointerup', () => {
  if (!DRAG.id) return;
  const { id, on, to } = DRAG;
  DRAG.id = ''; DRAG.on = false;
  if (!on) return;
  document.body.classList.remove('fr-dragging');
  document.querySelectorAll('#fr-open .fr-tab').forEach(t => t.classList.remove('fr-drop', 'fr-drop-end', 'fr-dragged'));
  const i = FR.strip.list.findIndex(t => t.id === id);
  if (i >= 0 && to >= 0) { const S = tabMove(FR.strip, id, to > i ? to - 1 : to); if (S !== FR.strip) { FR.strip = S; frDraw(); frKeep(); } }
});

/* ---------- the find box: a player on the server, a player counted from replays, an analysed battle ---------- */
const qEl = $('#q'), sugEl = $('#suggest');
const FIND = { timer: null, seq: 0, q: '', wg: [], say: '' };       // wg: Wargaming's answer for the text q; say: a line of its own
function findHide() { sugEl.hidden = true; }
function findDone() {
  clearTimeout(FIND.timer); FIND.seq++; FIND.q = ''; FIND.wg = []; FIND.say = '';
  qEl.value = ''; sugEl.innerHTML = ''; sugEl.hidden = true;
  if (document.activeElement && $('#search').contains(document.activeElement)) document.activeElement.blur();
}
function findSay(html) { FIND.say = html; findDraw(); }
function findDraw() {
  const q = qEl.value.trim(), low = q.toLowerCase(), has = v => v && String(v).toLowerCase().includes(low), head = t => `<li class="head">${t}</li>`;
  let h = FIND.say ? `<li class="hint">${FIND.say}</li>` : '';
  if (q) {
    const answered = FIND.q === q, server = REGIONS[state.region].label;
    const mine = replayNames().filter(x => has(x.nick)).slice(0, 3), battles = RP.list.filter(r => has(r.mapName) || has(rpShipName(r)) || has(r.name)).slice(0, 5);
    if (answered && FIND.wg.length) h += head(`Players on ${server}`) + FIND.wg.map(x => `<li><button type="button" data-act="pick" data-id="${x.account_id}" data-nick="${esc(x.nickname)}">${esc(x.nickname)}</button></li>`).join('');
    if (mine.length) h += head('Counted from your replays') + mine.map(x => `<li><button type="button" data-act="open-rp" data-nick="${esc(x.nick)}">${esc(x.nick)} <small>${plural(x.n, 'replay')}</small></button></li>`).join('');
    if (battles.length) h += head('Battles') + battles.map(r => `<li><button type="button" data-act="rp-open" data-v="${esc(r.id)}"><i class="fr-sq${r.result === 'win' || r.result === 'loss' ? ' ' + r.result : ''}"></i>${esc(r.mapName)} <small>${esc(rpShipName(r))}, ${esc(rpDate(r.date))}</small></button></li>`).join('');
    if (!FIND.say) {
      if (answered && !FIND.wg.length) h += `<li class="hint">No player starts with “${esc(q)}” on ${server}.</li>`;
      else if (q.length < 3 && !mine.length && !battles.length) h += '<li class="hint">Type at least 3 letters to search players.</li>';
      else if (q.length >= 3 && !state.appId) h += '<li class="hint">Players on the server are searched once an application ID is added in Settings.</li>';
    }
  }
  sugEl.innerHTML = h; sugEl.hidden = !h;
}
qEl.addEventListener('input', () => {
  clearTimeout(FIND.timer); FIND.say = '';
  const q = qEl.value.trim();
  findDraw();
  if (q.length < 3 || !state.appId) return;
  FIND.timer = setTimeout(async () => {
    const seq = ++FIND.seq;
    try {
      const r = await wg('account/list', { search: q, limit: 8 });
      if (seq !== FIND.seq || qEl.value.trim() !== q) return;
      FIND.wg = r.data || []; FIND.q = q;
    } catch (err) { if (seq !== FIND.seq) return; FIND.wg = []; FIND.q = ''; FIND.say = esc(explain(err)); }
    findDraw();
  }, 220);
});
qEl.addEventListener('focus', () => { if (qEl.value.trim() || FIND.say) findDraw(); });
$('#search').addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); SP.join = ''; findDone(); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {              // down from the box into the list, and back up
    const stops = [qEl, ...sugEl.querySelectorAll('button')], to = stops[stops.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)];
    e.preventDefault(); if (to) to.focus();
    return;
  }
  if (e.key !== 'Enter' || e.target !== qEl) return;
  e.preventDefault();
  const q = qEl.value.trim(), first = sugEl.hidden ? null : sugEl.querySelector('button[data-act]');
  if (!q) return;
  const exact = FIND.q === q && FIND.wg.find(x => x.nickname.toLowerCase() === q.toLowerCase());
  if (exact) { findDone(); openPlayer(state.region, exact.account_id, exact.nickname); }
  else if (state.appId && q.length >= 3 && FIND.q !== q) openByName(state.region, q);       // entered before the list arrived: the name as typed
  else if (first) first.click();
  else if (state.appId && q.length >= 3) openByName(state.region, q);
  else findSay(esc(state.appId ? explain(new AppError('NOT_ENOUGH_SEARCH_LENGTH')) : explain(new AppError('NO_APP_ID'))));
});
document.addEventListener('click', e => {
  if (!e.target.closest) return;
  if (e.target.closest('#suggest [data-act]')) findDone();          // something in the list was opened
  else if (!e.target.closest('#search, [data-act="fr-two"]')) { findHide(); SP.join = ''; }      // Compare with a player opens the box itself
});

/* ---------- Settings ---------- */
// The three choices made with buttons are held here while the dialog is open, and applied by Save.
const SET = { region: '', theme: '', start: '' };
const SET_SEGS = { 's-region': 'region', 's-theme': 'theme', 's-start': 'start' };
function setSeg(id, v) { for (const b of $('#' + id).children) b.setAttribute('aria-pressed', String(b.dataset.v === v)); }
let clearTimer = 0;
function clearReset(label) {
  if (clearTimer) { clearTimeout(clearTimer); clearTimer = 0; }
  const btn = $('#s-clear');
  if (!btn) return;
  delete btn.dataset.confirm;
  if (label !== undefined) btn.textContent = label;
}
function setClose() { clearReset('Clear saved stats'); const d = $('#settings'); if (d.close) d.close(); else d.removeAttribute('open'); }
function setFolder() {
  const d = RP.desk, known = rpKnownFiles();
  $('#s-folder').textContent = d.folder || 'Not set';
  $('#s-folder-btn').textContent = d.folder ? 'Change' : 'Choose';
  $('#s-folder-n').textContent = d.folder ? `${plural(d.files.length, 'replay')} in the folder, ${int(d.files.filter(f => known.has(f.name)).length)} analysed.`
    : 'Choose the replays folder inside your World of Warships install and new battles are analysed as they finish.';
}
// The newest game version the replay parser has definitions for; check asks the desktop shell to look for newer ones first.
async function setDefs(check) {
  const el = $('#s-defs'), btn = $('#s-defs-btn');
  const newest = list => list.map(v => String(v).split('_').map(Number)).filter(v => v.length > 1 && v.every(Number.isFinite))
    .sort((a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (b[i] || 0) - (a[i] || 0); return 0; })[0];
  const say = v => v ? `up to game ${(v[v.length - 1] === 0 && v.length > 2 ? v.slice(0, -1) : v).join('.')}` : 'none found';
  if (check) { btn.disabled = true; el.textContent = '· checking'; }
  try {
    const before = check ? JSON.parse(btn.dataset.have || '{}') : {};
    const r = await fetch('replay/defs/index.json' + (check ? '?recheck=now' : ''), { cache: 'no-store' }), idx = (r.ok && await r.json()) || {}, have = (idx.versions || []).map(String), files = idx.files || {};
    const added = have.filter(v => !(v in before)).length, fixed = have.filter(v => v in before && before[v] !== (files[v] || '')).length;
    btn.dataset.have = JSON.stringify(Object.fromEntries(have.map(v => [v, files[v] || ''])));
    const found = [added ? `${added} new` : '', fixed ? `${fixed} corrected` : ''].filter(Boolean).join(', ');
    el.textContent = `· ${say(newest(have))}${check ? ` · ${found || (idx.checked === false ? 'could not look for newer ones, try again later' : 'nothing newer')}` : ''}`;
    if (check && found) rpHeldRetry().then(rpDeskUpgrade);
  } catch (e) { el.textContent = '· could not be read'; }
  btn.disabled = false;
}
function openSettings() {
  const d = $('#settings');
  if (d.open) return;
  findHide();
  $('#s-app').value = state.appId; $('#s-app').type = 'password';
  $('#s-show').textContent = 'Show'; $('#s-show').setAttribute('aria-pressed', 'false');
  Object.assign(SET, { region: state.region, theme: state.theme, start: FR.start });
  for (const id of Object.keys(SET_SEGS)) setSeg(id, SET[SET_SEGS[id]]);
  $('#s-auto').checked = !!RP.desk.auto;
  const auto = hoAuto();
  $('#s-home').value = LS.get('homeName', ''); $('#s-home').placeholder = auto ? `${auto}, from the newest replay` : 'As it shows in battle';
  setFolder(); setDefs(false); bkSettings();
  clearReset('Clear saved stats');
  $('#s-about').textContent = `Deck Log${FR.version ? ' ' + FR.version : ''} · Ctrl , opens this`;
  if (d.showModal) d.showModal(); else d.setAttribute('open', '');
}
async function saveSettings() {
  const had = state.appId, auto = $('#s-auto').checked;
  state.appId = $('#s-app').value.trim(); state.theme = SET.theme; FR.start = SET.start === 'home' ? 'home' : 'same';
  LS.set('appId', state.appId); LS.set('theme', state.theme); LS.set('tabsStart', FR.start);
  LS.set('homeName', $('#s-home').value.trim());          // Home follows it (hoName); empty: the newest replay's recorder
  applyTheme();
  if (auto !== !!RP.desk.auto) { RP.desk.auto = auto; DESK.setAuto(auto); }
  setClose();
  if (REGIONS[SET.region] && SET.region !== state.region) { state.region = SET.region; LS.set('region', state.region); await bootShips(state.region); }
  state.error = null;
  if (state.appId && state.appId !== had) {       // a new application ID: what could not be loaded without one is loaded now
    if (state.demo) await demoEnd();
    const p = state.player;
    if (p && !p.replay && p.id) { openPlayer(p.region, p.id, p.nick); return; }
  }
  render();
}
$('#settings').addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('.seg button'), key = b && SET_SEGS[b.parentNode.id];
  if (key) { SET[key] = b.dataset.v; setSeg(b.parentNode.id, b.dataset.v); }
});
$('#s-show').addEventListener('click', () => {
  const el = $('#s-app'), show = el.type === 'password';
  el.type = show ? 'text' : 'password';
  $('#s-show').textContent = show ? 'Hide' : 'Show'; $('#s-show').setAttribute('aria-pressed', String(show));
});
$('#s-folder-btn').addEventListener('click', () => rpChooseFolder().then(setFolder, () => {}));
$('#s-defs-btn').addEventListener('click', () => setDefs(true));
$('#s-save').addEventListener('click', saveSettings);
for (const id of ['#s-app', '#s-home']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveSettings(); } });
$('#s-close').addEventListener('click', setClose);
$('#s-x').addEventListener('click', setClose);
$('#s-clear').addEventListener('click', async () => {
  const btn = $('#s-clear');
  if (!btn.dataset.confirm) {
    btn.dataset.confirm = '1';
    btn.textContent = 'Click again to confirm';
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = setTimeout(() => clearReset('Clear saved stats'), 6000);
    return;
  }
  clearReset();
  const done = rpHalt();                 // no battle is stored or removed meanwhile (replays.js)
  try { await frClear(); } finally { done(); }
});
async function frClear() {
  if (!(await mtNotes()) || !(await DB.clear([['notes', MT.notes]]))) { $('#s-clear').textContent = 'Could not clear'; return; }
  RP.era++;                              // a battle analysed before is not stored after
  const copy = await bkClear(['notes']);
  MT.met = null;                         // notes stay in DB and copy atomically
  const stay = ['decklog:appId', 'decklog:theme', 'decklog:tabsStart', 'decklog:homeName', 'decklog:targets', 'decklog:noteEdits'];      // and the Trends targets, also set by hand
  try { Object.keys(localStorage).filter(k => k.startsWith('decklog:') && !stay.includes(k)).forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
  $('#s-clear').textContent = copy ? 'Cleared' : 'Cleared, but not the copy'; bkSettings();
  state.demo = false; state.ships = new Map(); state.shipsAt = 0; state.expected = null; state.expectedAt = null;
  drReset();
  RP.list = []; RP.unread = false; RP.cur = null; RP.desk.dismissed = new Set(); RP.desk.dismissedUnread = false; RP.trends = null;
  hoForget();
  frReset();
  render();
  loadExpected().then(render);
}
