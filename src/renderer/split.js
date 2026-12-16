/* =====================================================================
   Side by side: two views of one battle, or two players, in the middle
   of one tab. The tab strip says what is beside what (a tab's side,
   calc.js); this file draws both sides and keeps the page's state
   pointed at the side being worked on, the live one (SP.live).
   Each side is drawn with the state pointed at it: a player's context
   (state.ctx), a battle's view (RP.btab) and, when the sides are not
   linked, the battle's pick and moment. A pointer or the focus going
   into the other side makes it the live one before anything else runs,
   and $() looks in the live side first (app.js), so the code that draws
   a view and answers its clicks runs as it does in a tab of its own.
   Linked, the sorting, the filters and what is picked follow from the
   live side to the other. There is no inspector: a battle says what is
   picked in the bar above the sides, two players have the ship picked
   compared in a bar under them. Loaded last.
   ===================================================================== */
'use strict';
const SP = {
  tab: '',               // the split tab entered: its id, or '' when the tab showing is not split
  live: 'a',             // the side being worked on: 'a' on the left, 'b' on the right
  cur: 'a',              // the side the page's state points at just now: the live one, or the one being drawn
  own: { a: null, b: null },        // a battle: the view, pick and moment of the side the state is not pointed at
  linked: LS.get('spLinked', true) !== false,
  w: Math.max(25, Math.min(75, +LS.get('spW', 50) || 50)),      // the left side's share of the width, in %
  root: null,            // the .sp element drawn in #app
  sig: null, was: '',    // what was linked, and the battle's view, when an event began on this split (null: not on it)
  drawing: false,
  bar: '',               // the toolbar as last written
  join: '',              // a player tab waiting for the next player opened, to be set beside it (frPlayer)
};
const spTabNow = () => SP.tab ? tabFind(FR.strip, SP.tab) : null;
// The tab showing is split and can be drawn so: two players, or a battle that has been read.
const spShow = () => { const t = spTabNow(); return !!t && !!t.side && (t.kind === 'player' || !!RP.cur); };
const spOther = () => SP.live === 'a' ? 'b' : 'a';
const spCtx = k => { const t = spTabNow(); return t ? FR.ctx.get(k === 'a' ? t.id : tabSideId(t)) : null; };
// The views of a battle's two sides, [left, right]; one view when it is not split.
function spViews() {
  const t = spTabNow();
  if (!t || t.kind !== 'battle' || !t.side) return [RP.btab];
  return ['a', 'b'].map(k => SP.cur === k ? RP.btab : SP.own[k] ? SP.own[k].btab : k === 'a' ? t.view : t.side.view);
}
const spShows = v => spViews().includes(v);
// The right side's charts have ids of their own (trendChart in app.js).
const spTag = () => SP.tab && SP.cur === 'b' ? '-b' : '';
// The player picked on the other side, ringed on the Replay map while the sides are linked.
const spRing = () => { const t = spTabNow(); return t && t.kind === 'battle' && spShow() && SP.linked ? (IN.open != null ? IN.open : RP.cur.raw.meta.me) : null; };

/* ---------- entering and leaving a split tab (frame.js) ---------- */
function spEnter(t) {
  SP.tab = t && t.side ? t.id : ''; SP.live = SP.cur = 'a'; SP.own = { a: null, b: null }; SP.bar = ''; SP.sig = null;
  if (!SP.tab || t.kind !== 'battle') return;
  if (RP_VIEWS.includes(t.view)) RP.btab = t.view;
  SP.own.b = { btab: RP_VIEWS.includes(t.side.view) && t.side.view !== RP.btab ? t.side.view : RP_VIEWS.find(v => v !== RP.btab), open: RP.cur ? IN.open : null, t: RP.cur ? RP.t : null };
}
// The tab stops showing: the state goes back to the left side, which is what the tab keeps of a battle.
function spLeave() {
  if (SP.tab) { if (RP.playing) rpPlay(false); spPoint('a'); SP.live = 'a'; }
  spDone();
}
function spDone() { app = APP; LIVE = null; SP.root = null; }
// The page's state is pointed at side k, and so are app and $().
function spPoint(k) {
  const t = spTabNow();
  if (!t || !t.side) return;
  if (k !== SP.cur) {
    if (t.kind === 'battle') {
      const o = SP.own[k] || { btab: RP.btab, open: IN.open, t: RP.t };
      SP.own[SP.cur] = { btab: RP.btab, open: IN.open, t: RP.t };
      SP.own[k] = null;
      RP.btab = o.btab;
      if (!SP.linked) { IN.open = o.open; RP.t = o.t; }
    } else {
      const c = spCtx(k);
      if (c) state.ctx = c;
    }
    SP.cur = k;
  }
  const el = SP.root && SP.root.querySelector(`.sp-side[data-side="${k}"]`);
  LIVE = el || null; app = el ? el.querySelector('.sp-body') : APP;
}
function spLiveTo(k) {
  if (k === SP.live) return;
  if (RP.playing) rpPlay(false);                   // the battle plays in the side it was started in only
  SP.live = k; spPoint(k);
  spLiveMark(); spBarDraw(); spPickDraw();
}
const spLiveMark = () => { if (SP.root) SP.root.querySelectorAll('.sp-side').forEach(s => s.classList.toggle('live', s.dataset.side === SP.live)); };

/* ---------- drawing ---------- */
function spDraw() {
  const t = spTabNow(), two = t.kind === 'player', key = `${t.id} ${t.kind}`;
  SP.drawing = true;
  frPanes({ fit: true });
  if (!SP.root || SP.root.dataset.key !== key || !APP.contains(SP.root)) {        // the frame of both sides, made again only for another tab
    const side = k => `<section class="sp-side sp-k${k}" data-side="${k}"><div class="sp-h"></div><div class="sp-body"></div></section>`;
    APP.innerHTML = `<div class="sp ${two ? 'sp-pl' : 'sp-bt'}" data-key="${esc(key)}">
      <div class="sp-bar" role="toolbar" aria-label="Side by side"></div>
      <div class="sp-two" style="--sp-w:${SP.w}%">${side('a')}<div class="sp-grip" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Width of the left side" aria-valuemin="25" aria-valuemax="75" aria-valuenow="${SP.w}" title="Drag to share the width · double-click for halves"><i></i></div>${side('b')}</div>
      ${two ? '<div class="sp-pick" hidden></div>' : ''}</div>`;
    SP.root = APP.firstElementChild; SP.bar = '';
  }
  if (two) {
    const A = spCtx('a'), B = spCtx('b'), nick = c => c && c.player ? c.player.nick : '';
    document.title = `${nick(A)} and ${nick(B)} - Deck Log`;
  } else {
    document.title = `${RP.cur.raw.meta.mapName} replay - Deck Log`;
    RP.charts = {};
    spSettle();
  }
  spSideDraw('a', true); spSideDraw('b', true);
  spPoint(SP.live);
  spBarDraw(); spLiveMark();
  SP.drawing = false;
  spPickDraw();
}
// Two sides of a battle never show the same view: picking the other side's view gives it the one this side had.
function spSettle() {
  const o = SP.own[spOther()];
  if (o && o.btab === RP.btab) o.btab = SP.was && SP.was !== RP.btab ? SP.was : RP_VIEWS.find(v => v !== RP.btab);
}
// One side drawn again, its heading and its view. all: spDraw draws both and points the state back itself.
function spSideDraw(k, all) {
  const was = SP.drawing;
  SP.drawing = true;
  spPoint(k);
  const t = spTabNow(), sec = LIVE;
  if (sec) {
    if (t.kind === 'battle') {
      const v = rpViewParts(RP.cur), name = (RP_VIEW_NAMES.find(x => x[0] === RP.btab) || [])[1] || '';
      sec.querySelector('.sp-h').innerHTML = spBattleHead();
      sec.setAttribute('aria-label', `${k === 'a' ? 'Left' : 'Right'} side: ${name}`);
      app.innerHTML = v.left ? `<div class="bt-in v-${RP.btab}"><aside class="bt-l" aria-label="${esc(v.leftLabel || '')}">${v.left}</aside><div class="bt-m">${v.main}</div></div>` : v.main;
    } else {
      const p = state.player;
      sec.querySelector('.sp-h').innerHTML = spPlayerHead(k);
      sec.setAttribute('aria-label', `${k === 'a' ? 'Left' : 'Right'} side: ${p ? p.nick : 'a player'}`);
      if (!p || p.pending) app.innerHTML = plWaiting(p);
      else renderTab();
    }
  }
  if (!all) spPoint(SP.live);
  SP.drawing = was;
}
// Both headings again, for a load that has moved on (renderStatus in app.js).
function spHeads() {
  const t = spTabNow();
  if (!t || t.kind !== 'player' || !SP.root) return;
  for (const k of ['a', 'b']) { spPoint(k); if (LIVE) LIVE.querySelector('.sp-h').innerHTML = spPlayerHead(k); }
  spPoint(SP.live);
  spBarDraw();
}
function spBattleHead() {
  const m = RP.cur.raw.meta, badge = m.result ? `<span class="in-badge ${m.result}">${m.result === 'win' ? 'Victory' : m.result === 'loss' ? 'Defeat' : 'Draw'}</span>` : '';
  return `<div class="sp-who bt-id">${badge}<h2>${esc(m.mapName)}</h2></div>${rpViewTabs()}`;
}
function spPlayerHead(k) {
  const p = state.player;
  if (!p) return '';
  const others = FR.strip.list.filter(x => x.kind === 'player' && !x.side && x.key !== DEMO_KEY);
  const change = others.length ? `<select class="ctl sp-chg" data-side="${k}" aria-label="Put another open player on the ${k === 'a' ? 'left' : 'right'}"><option value="">Change</option>${others.map(x => `<option value="${esc(x.id)}">${esc(x.title)}</option>`).join('')}</select>` : '';
  const meta = p.pending ? [state.loading ? '<span><i class="spin"></i>Loading</span>' : '<span>Not loaded</span>']
    : [`<span>${p.replay ? 'From your replays' : REGIONS[p.region].label}</span>`, p.last ? `<span>Last battle ${ago(p.last)}</span>` : '', state.loading ? '<span><i class="spin"></i>Refreshing</span>' : ''];
  const who = `<div class="sp-who"><i class="sp-key sp-k${k}" aria-hidden="true"></i><div class="sp-nm"><h2>${p.clan ? `<span class="tag" title="${esc(p.clan.name)}">[${esc(p.clan.tag)}]</span>` : ''}${esc(p.nick)}</h2><p class="sp-meta">${meta.filter(Boolean).join('')}</p></div>${change}</div>`;
  if (p.pending || p.hidden) return who;
  const F = plFigures(p);
  return `${who}<div class="sp-rates rl-rates">${F.rates}</div><dl class="sp-stats rl-stats">${F.stats}</dl><nav class="sp-nav rl-nav" aria-label="Views of ${esc(p.nick)}">${F.nav}</nav>`;
}
// The toolbar above both sides.
function spBarDraw() {
  const t = spTabNow(), el = SP.root && SP.root.querySelector('.sp-bar');
  if (!t || !el) return;
  const link = `<button type="button" class="sp-link" data-act="sp-link" aria-pressed="${SP.linked}" title="Sorting, filters and what is picked follow each other">${SP.linked ? '✓ ' : ''}Linked</button>`;
  const ends = '<span class="sp-end"><button type="button" class="btn" data-act="sp-swap" title="The two sides change places">Swap sides</button><button type="button" class="btn" data-act="sp-close" title="Back to one  Ctrl \\">Close split</button></span>';
  let mid;
  if (t.kind === 'battle') {
    const cur = RP.cur, P = cur.P.get(IN.open != null ? IN.open : cur.raw.meta.me) || cur.P.get(cur.raw.meta.me);
    mid = SP.linked ? (P ? `<span class="sp-said">Picked: <b>${esc(pname(P))}</b>, ${esc(pship(P))} · row and ship marked on both sides</span>` : '') : '<span class="sp-said">Each side keeps its own pick and moment</span>';
  } else {
    const f = state.filter;
    mid = `<input class="ctl sp-q" id="sp-q" type="search" placeholder="Filter both by ship name" value="${esc(f.q)}" aria-label="Filter both by ship name" autocomplete="off">
      <div class="seg" role="group" aria-label="Ship class, both sides"><button data-act="sp-cls" data-v="" aria-pressed="${!f.type}">All</button>${TYPE_ORDER.map(x => `<button data-act="sp-cls" data-v="${x}" aria-pressed="${f.type === x}" title="${TYPE_NAMES[x]}">${x}</button>`).join('')}</div>
      <div class="seg" role="group" aria-label="Random battles, grouping, both sides">${Object.entries(MODES).map(([k, v]) => `<button data-act="sp-mode" data-v="${k}" aria-pressed="${state.mode === k}">${v}</button>`).join('')}</div>`;
  }
  const html = `<span class="sp-lbl"><span class="fr-two" aria-hidden="true"><i></i><i></i></span>Side by side</span>${link}${mid}${ends}`;
  if (html === SP.bar) return;
  const f = document.activeElement, keep = f && el.contains(f) && f.id === 'sp-q' ? [f.selectionStart, f.selectionEnd] : null;
  SP.bar = html; el.innerHTML = html;
  if (keep) { const q = el.querySelector('#sp-q'); q.focus({ preventScroll: true }); q.setSelectionRange(keep[0], keep[1]); }
}
// Two players: the ship picked on the live side, both players' figures in it, under both sides.
const SP_PAIR = [['Battles', d => d.b, v => int(v), int], ['Win rate', d => d.wr, v => pct(v), v => dec(v, 1) + ' pts'], ['Avg damage', d => d.dmg, int, int], ['Avg kills', d => d.fr, v => dec(v), v => dec(v)]];
function spPickDraw() {
  const t = spTabNow(), el = SP.root && SP.root.querySelector('.sp-pick');
  if (!t || !el || SP.drawing) return;
  const A = spCtx('a'), B = spCtx('b'), ok = c => c && c.player && !c.player.pending && !c.player.hidden;
  const it = ok(A) && ok(B) && state.tab === 'ships' ? shipsList(state.player).pick : null;
  el.hidden = !it;
  if (!it) { el.innerHTML = ''; return; }
  const id = it.id, i = shipInfo(id);
  const of = c => { const s = c.player.ships.find(x => x.id === id), st = s && s[c.mode]; return st && st[0] > 0 ? { d: derive(st), pr: prFrom(state.expected, [{ id, s: st }]) } : null; };
  const X = [of(A), of(B)], names = [A.player.nick, B.player.nick];
  const said = X[0] && X[1] ? 'Picked in both lists' : `Only ${esc(names[X[0] ? 0 : 1])} has battles in it${A.mode !== 'all' || B.mode !== 'all' ? ' in this grouping' : ''}`;
  const rows = SP_PAIR.map(([label, get, fmt, diff]) => {
    const v = X.map(x => x ? get(x.d) : null), bar = pairBar(v[0], v[1]);
    if (!bar) return '';
    return `<div class="sp-pr"><span class="sp-pl">${label}</span><b class="sp-ka">${v[0] != null ? fmt(v[0]) : dash}</b><span class="sp-pb" aria-hidden="true"><i class="sp-ka" style="width:${bar.a.toFixed(1)}%"></i><i class="sp-kb" style="width:${bar.b.toFixed(1)}%"></i></span><b class="sp-kb">${v[1] != null ? fmt(v[1]) : dash}</b><span class="sp-pd${bar.lead ? ' sp-k' + bar.lead : ''}">${bar.lead ? '+' + diff(bar.diff) : ''}</span></div>`;
  }).join('');
  const chip = (x, k) => `<div class="sd-chip"><span class="sd-lbl"><i class="sp-key sp-k${k}"></i>PR</span>${prChip(x ? x.pr : null)}${x && x.pr != null ? `<small>${PR_BANDS[bandOf(Math.max(0, x.pr))].name}</small>` : ''}</div>`;
  el.innerHTML = `<div class="sp-pk-h"><h3>The picked ship, side by side</h3><span class="sp-ship">${shipLine(i)}</span><span class="sp-note">${said}</span>
      <span class="sp-leg"><span><i class="sp-key sp-ka"></i>${esc(names[0])}</span><span><i class="sp-key sp-kb"></i>${esc(names[1])}</span></span></div>
    <div class="sp-pk-g"><div class="sp-prs">${rows}</div><div class="sp-chips">${chip(X[0], 'a')}${chip(X[1], 'b')}</div></div>`;
}

/* ---------- linked: what changed on the live side follows to the other ---------- */
function spSig() {
  const t = spTabNow();
  if (!t) return '';
  if (t.kind === 'battle') return JSON.stringify([IN.open, RP.t]);
  const c = state.ctx;
  return JSON.stringify([c.sort, c.filter, c.mode, c.open, c.ovPick, c.dayPick, c.sessPick]);
}
// Two players: the other side takes the live side's sorting, filters, grouping and picks. A battle's
// sides share them already while linked.
function spCopy() {
  const t = spTabNow(), L = state.ctx, O = t && t.kind === 'player' ? spCtx(spOther()) : null;
  if (O) Object.assign(O, { sort: Object.assign({}, L.sort), filter: Object.assign({}, L.filter), mode: L.mode, open: L.open, ovPick: L.ovPick, dayPick: L.dayPick, sessPick: L.sessPick });
}
function spFollow() {
  spCopy();
  spSideDraw(spOther());
  spReveal(spOther());
  spBarDraw(); spPickDraw();
  SP.sig = spSig();
}
// The row picked on one side, scrolled into the other side's view (that side alone: nothing around it moves).
function spReveal(k) {
  const b = SP.root && SP.root.querySelector(`.sp-side[data-side="${k}"] .sp-body`), r = b && b.querySelector('tr[aria-current="true"]');
  if (!r) return;
  const B = b.getBoundingClientRect(), R = r.getBoundingClientRect(), t = r.closest('table'), top = B.top + (t && t.tHead ? t.tHead.offsetHeight : 0);
  if (R.top < top) b.scrollTop -= top - R.top + 8;
  else if (R.bottom > B.bottom) b.scrollTop += R.bottom - B.bottom + 8;
}
// Before anything else, the side an event happens in becomes the live one, and what is linked is noted.
function spTouch(e) {
  if (!spShow() || !SP.root || !e.target.closest) return;
  const s = e.target.closest('.sp-side');
  if (s && SP.root.contains(s)) spLiveTo(s.dataset.side);
}
for (const type of ['pointerdown', 'focusin', 'wheel', 'contextmenu']) window.addEventListener(type, spTouch, { capture: true, passive: true });
for (const type of ['click', 'change', 'keydown']) window.addEventListener(type, () => { const on = spShow() && !SP.drawing; SP.sig = on ? spSig() : null; SP.was = RP.btab; }, true);

/* ---------- starting, ending and changing a split ---------- */
// Ctrl \ and the strip's button: a battle shows a second view beside the one it shows, a player the player
// whose tab was shown last; on a split tab, back to one.
function spToggle() {
  const t = tabFind(FR.strip, FR.strip.on);
  if (!t) return;
  if (t.side) { frTurn(S => tabPart(S, t.id)); return; }
  if (t.kind === 'battle') { if (RP.cur) frTurn(S => tabTwo(S, t.id, RP.btab === 'score' ? 'replay' : 'score')); return; }
  if (t.key === DEMO_KEY) { findSay('The sample player stays on their own. Add an application ID in Settings to open real players.'); qEl.focus(); return; }
  const other = FR.strip.list.filter(x => x.kind === 'player' && x.id !== t.id && !x.side && x.key !== DEMO_KEY).sort((x, y) => y.t - x.t)[0];
  if (!other) { SP.join = t.id; findSay(`Find a player to set beside ${esc(t.title)}.`); qEl.focus(); return; }
  frTurn(S => tabJoin(S, t.id, other.id));
}
function spWidth(v, keep) {
  SP.w = Math.round(Math.max(25, Math.min(75, v)));
  const two = SP.root && SP.root.querySelector('.sp-two'), g = two && two.querySelector('.sp-grip');
  if (two) { two.style.setProperty('--sp-w', SP.w + '%'); g.setAttribute('aria-valuenow', SP.w); }
  if (keep) LS.set('spW', SP.w);
}

document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-act^="sp-"]');
  if (!b || !spShow()) return;
  const act = b.dataset.act, v = b.dataset.v, t = spTabNow();
  if (act === 'sp-close') spToggle();
  else if (act === 'sp-swap') frTurn(S => tabSwap(S, t.id));
  else if (act === 'sp-link') {
    SP.linked = !SP.linked; LS.set('spLinked', SP.linked);
    if (SP.linked) spCopy();                                       // the other side takes this one's
    else if (t.kind === 'battle') SP.own[spOther()] = Object.assign({}, SP.own[spOther()], { open: IN.open, t: RP.t });     // and from now keeps its own
    render();
  } else if (act === 'sp-cls' || act === 'sp-mode') {             // both sides, linked or not
    for (const k of ['a', 'b']) { const c = spCtx(k); if (c) { if (act === 'sp-cls') c.filter = Object.assign({}, c.filter, { type: v }); else c.mode = MODES[v] ? v : 'all'; } }
    render();
  }
  SP.sig = null;                                                   // nothing more to follow
});
document.addEventListener('input', e => {
  if (e.target.id !== 'sp-q' || !spShow()) return;
  for (const k of ['a', 'b']) { const c = spCtx(k); if (c) c.filter = Object.assign({}, c.filter, { q: e.target.value }); }
  for (const k of ['a', 'b']) { spPoint(k); if (state.player && !state.player.pending && state.tab === 'ships') renderShipRows(); }
  spPoint(SP.live); spPickDraw();
});
document.addEventListener('change', e => {
  if (!e.target.classList || !e.target.classList.contains('sp-chg') || !spShow() || !e.target.value) return;
  const t = spTabNow(), k = e.target.dataset.side, other = e.target.value;
  frTurn(S => tabTrade(S, t.id, k, other));
});
// The grip between the sides: dragged, or moved with the arrow keys; a double click shares the width in halves.
document.addEventListener('pointerdown', e => {
  const g = e.target.closest && e.target.closest('.sp-grip');
  if (!g || e.button !== 0) return;
  e.preventDefault(); g.setPointerCapture(e.pointerId); g.classList.add('drag');
  const box = g.parentNode.getBoundingClientRect(), move = ev => spWidth((ev.clientX - box.left) / box.width * 100);
  const up = () => { g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up); g.classList.remove('drag'); spWidth(SP.w, true); };
  g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
});
document.addEventListener('dblclick', e => { if (e.target.closest && e.target.closest('.sp-grip')) spWidth(50, true); });
document.addEventListener('keydown', e => {
  if (!e.target.classList || !e.target.classList.contains('sp-grip')) return;
  const d = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
  if (d) { e.preventDefault(); spWidth(SP.w + d, true); }
  else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); spWidth(e.key === 'Home' ? 25 : 75, true); }
});
// Registered after every other listener of the page: once a click, a change or a key has done its work on
// the live side, what is linked follows to the other.
for (const type of ['click', 'change', 'keydown']) document.addEventListener(type, () => { if (SP.sig != null && spShow() && SP.linked && !SP.drawing && spSig() !== SP.sig) spFollow(); });
