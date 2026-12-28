'use strict';
/* =====================================================================
   Home: one account at a glance, in the middle pane. The account is the
   one named in Settings, or else the player who recorded the newest
   analysed replay (hoName). Its career comes from Wargaming when there is
   an application ID, loaded as a player's tab loads one (fetchPlayer), and
   from its own replays otherwise (replayPlayer). Its last four weeks come
   from the daily totals Deck Log keeps at each load, or from its replays
   when they know more of them (fullerModel). The session, the latest battles and the Match card ask
   nothing of Wargaming: they are the Battles tab's session, the battle
   list and the Match tab's line-up.
   With no account to show yet, Home is the welcome: how to get started.
   ===================================================================== */
const HO_METRICS = [['wr', 'Win rate'], ['dmg', 'Damage'], ['fr', 'Kills']];
const HO = { metric: LS.get('hoMetric', 'wr'), key: '', player: null, loading: false, error: null, at: 0, seq: 0 };
const HO_FRESH = 15 * 60 * 1000;            // how long a load of the account stands before Home shows asks again
const hoOn = () => state.view === 'stats' && FR.strip.on === 'home';
const hoLow = s => String(s || '').toLowerCase();
// Whose Home it is: the name in Settings, or the player who recorded the newest analysed replay.
function hoAuto() {
  let best = null;
  for (const r of RP.list) if (r.name && (!best || String(r.date) > String(best.date))) best = r;
  return best ? best.name : '';
}
const hoName = () => String(LS.get('homeName', '') || '').trim() || hoAuto();
// Clear saved stats: the account is loaded afresh.
function hoForget() { Object.assign(HO, { key: '', player: null, error: null, at: 0, loading: false }); HO.seq++; }
const hoMine = name => RP.list.filter(r => r.name && hoLow(r.name) === hoLow(name));
// When a battle was played, short: its time today, its day before.
function hoAt(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return localDay(0, d.getTime()) === localDay(0, Date.now()) ? libWhen(iso, true) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/* ---------- loading the account ---------- */
// A name's account id on a server: from the players opened before, from the last lookup, or from Wargaming.
// 0 when the server has no such player.
async function hoAccount(region, name) {
  const known = LS.get('recent', []).find(r => !r.replay && r.region === region && hoLow(r.nick) === hoLow(name));
  if (known) return known.id;
  const kept = LS.get('homeId', null);
  if (kept && kept.id > 0 && kept.region === region && kept.name === hoLow(name)) return kept.id;
  const r = await wg('account/list', { search: name, type: 'exact' }, region);
  const id = (r.data && r.data[0] && r.data[0].account_id) || 0;
  if (id > 0) LS.set('homeId', { region, name: hoLow(name), id });
  return id;
}
// The account's card, into HO. Wargaming first when there is an application ID; the replays when there is
// none, when Wargaming has no such player, or when it could not be asked (the reason is kept and shown).
async function hoLoad(force) {
  const name = hoName(), region = state.region, wgOk = !!state.appId && !state.demo;
  const key = name ? `${region}:${hoLow(name)}:${wgOk ? 'wg' : 'rp'}` : '';
  if (key !== HO.key) { HO.key = key; HO.player = null; HO.error = null; HO.at = 0; HO.seq++; HO.loading = false; }
  if (!key || HO.loading || (!force && HO.at && Date.now() - HO.at < HO_FRESH)) return;
  const seq = ++HO.seq, live = () => seq === HO.seq, draw = () => { if (live() && hoOn()) render(); };
  HO.loading = true;
  let p = null, err = null;
  if (wgOk) {
    try {
      const id = await hoAccount(region, name);
      if (!live()) return;
      if (id) {
        const cached = !HO.player && await DB.cached(`player:${region}:${id}`);
        if (!live()) return;
        if (cached) { HO.player = cached; draw(); }
        if (!state.ships.size) await refreshShips(region).catch(() => null);
        p = await fetchPlayer(region, id).then(keepHistory);
        if (!live()) return;
        if (!p.hidden) drLearn(region, id, p.ships.map(s => ({ id: s.id, s: s.all, r: s.r.all })));
        DB.set(`player:${region}:${id}`, p);
      }
    } catch (e) { err = e; }
  }
  if (!p && (!HO.player || HO.player.replay)) p = await replayPlayer(region, name).catch(() => null);
  if (!live()) return;
  if (p) HO.player = p;
  HO.error = err; HO.at = Date.now(); HO.loading = false;
  draw();
}

// Wargaming gives no past days, so a day is known only when the totals are read before the next day's battles. The
// account is therefore loaded when Deck Log starts and every half hour, whatever tab shows.
function hoWatch() { if (state.appId && !state.demo && hoName()) hoLoad(false); }
setInterval(hoWatch, 30 * 60e3);

/* ---------- the cards ---------- */
const hoCard = (cls, title, sub, link, body) => `<section class="ho-card ${cls}"><div class="ho-h"><h2>${title}</h2><span class="ho-sub">${sub || ''}</span>${link ? `<span class="ho-link">${link}</span>` : ''}</div>${body}</section>`;
const hoFig = (label, v, band) => `<div><b>${v}${band ? `<i class="dot" style="--c:${band.c}" title="${band.name}"></i>` : ''}</b><span>${label}</span></div>`;
const hoWhen = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
// The Battles tab's session, for this account's battles only.
function hoSessionItems(name) { return libSessionItems().filter(x => hoLow(x.name) === hoLow(name)); }
function hoSession(name, items, S) {
  const manual = LIB.ses.mode === 'manual', first = items.reduce((a, x) => (!a || String(x.date) < a ? String(x.date) : a), '');
  const sub = !manual ? `since Deck Log opened at ${libSince()}` : first ? `since ${hoWhen(first)}` : 'the battles you play while Deck Log is open';
  const link = manual && LIB.ses.ids.length ? '<button class="btn" data-act="ho-new" title="Empty the session; the battles stay in the list">Start a new session</button>' : '';
  if (!S.n) return hoCard('ho-ses', 'This session', sub, link, `<p class="ho-none">No battles in it yet. ${manual ? 'Battles you play join it as they finish.' : `Battles that start after ${libSince()} join it as they finish.`}</p>`);
  const band = v => v != null ? PR_BANDS[bandOf(v)] : null, R = !LIB.allModes && S.ratedOnly ? S.ratedOnly : S;
  const modeNote = unratedSay(S.unrated, S.ratedN, LIB.allModes);
  return hoCard('ho-ses', 'This session', sub, link, `<div class="ho-figs">${hoFig('Battles', int(S.n))}${hoFig('Wins and losses', `${R.w}${dash}${R.l}`)}${hoFig('Win rate', R.wr != null ? pct(R.wr) : dash, R.wr != null ? PR_BANDS[wrBand(R.wr)] : null)}
    ${hoFig('Avg damage', R.dmg != null ? int(R.dmg) : dash)}${hoFig('Avg kills', R.kills != null ? dec(R.kills) : dash)}${hoFig('PR', S.pr != null ? int(S.pr) : dash, band(S.pr))}${hoFig('MC', mcNum(S.mcs), band(S.mc))}</div>${modeNote ? `<p class="ho-q">${modeNote}</p>` : ''}${R.open ? `<p class="ho-q">${openSay(R.open)}</p>` : ''}${mcSay(S.mcs) ? `<p class="ho-q">${mcSay(S.mcs)}</p>` : ''}`);
}
function hoShips(items, S) {
  if (!S.n) return '';
  const meta = new Map(items.map(x => [x.ship, x]));
  const rows = S.ships.map(x => { const m = meta.get(x.ship) || {};
    return `<tr><td class="ho-ship"><span class="tier">${ROMAN[m.tier] || ''}</span>${m.cls ? `<span class="cls">${esc(m.cls)}</span>` : ''}${esc(x.name)}</td><td>${int(x.n)}</td><td>${x.wr != null ? wrCell(x.wr) : dash}</td><td>${x.dmg != null ? int(x.dmg) : dash}</td><td class="wd">${x.kills != null ? dec(x.kills) : dash}</td><td>${prChip(x.pr)}</td><td>${mcChip(x.mcs)}</td></tr>`; }).join('');
  return hoCard('ho-byship', 'Session by ship', '', '<button class="bt-link" data-act="ho-session">Session view</button>',
    `<table class="pl-t ho-t"><thead><tr><th>Ship</th><th>Battles</th><th>Win rate</th><th>Damage</th><th class="wd">Kills</th><th>PR</th><th>MC</th></tr></thead><tbody>${rows}</tbody></table>`);
}
// The battle being played, from the Match tab's line-up: each team's average win rate and PR.
function hoMatch() {
  const a = MT.arena, link = '<button class="bt-link" data-act="fr-show" data-v="match">Open line-up</button>';
  if (!a) return hoCard('ho-match', 'Match', '', link, `<p class="ho-none">${RP.desk.folder ? 'No battle is being played. When one loads, everyone in it is in the Match tab with their stats.' : 'Choose the replay folder in Settings, and the battle being played shows here and in the Match tab.'}</p>`);
  const rows = mtRows(), sub = `${MT.live ? '<span class="ho-live">In battle now</span>' : 'The last battle played'} · ${esc(mapTitle(a.map))} · ${esc(mtMode(a))}`;
  const line = (label, cls, M) => `<div class="ho-team"><b class="${cls}">${label}</b><span>${M.wr != null ? `<span class="ho-q">avg win rate</span><b>${wrCell(M.wr)}</b>` : ''}${M.pr != null ? `<span class="ho-q">avg PR</span>${prChip(M.pr)}` : ''}${M.wr == null && M.pr == null ? `<span class="ho-q">${plural(rows.filter(x => (cls === 'al') === x.ours).length, 'player')}</span>` : ''}</span></div>`;
  return hoCard('ho-match', 'Match', sub, link, line('Your team', 'al', mtMeans(rows.filter(x => x.ours))) + line('Enemy team', 'en', mtMeans(rows.filter(x => !x.ours)))
    + (!state.appId ? '<p class="ho-none">Add a Wargaming application ID in Settings for each team’s stats.</p>' : ''));
}
// The account's last four weeks: one figure, each day and pooled over a week, and the battles each day.
function hoTrend(p) {
  const seg = `<div class="seg" role="group" aria-label="Figure shown">${HO_METRICS.map(([k, l]) => `<button data-act="ho-metric" data-v="${k}" aria-pressed="${HO.metric === k}">${l}</button>`).join('')}</div>`;
  const title = (HO_METRICS.find(x => x[0] === HO.metric) || HO_METRICS[0])[1] + ', four weeks';
  if (!p || p.hidden) return hoCard('ho-trend', title, '', seg, `<p class="ho-none">${!p ? (HO.loading ? '<i class="spin"></i>Loading' : 'Nothing to plot yet.') : 'This account’s stats are hidden.'}</p>`);
  let m = null;
  if (p.replay) { const got = recentReplays(p); if (!got) return hoCard('ho-trend', title, '', seg, '<p class="ho-none"><i class="spin"></i>Reading the analysed replays</p>'); m = replayModel(got.recs); }
  else { const F = fullerModel(p); if (F.wait) return hoCard('ho-trend', title, '', seg, '<p class="ho-none"><i class="spin"></i>Reading the analysed replays</p>'); m = F.m; }
  if (!m.days.length || ![...m.acts.keys()].some(k => k >= ymd(-26))) return hoCard('ho-trend', title, '', seg, `<p class="ho-none">${p.replay ? 'No Random battles in the last four weeks.' : noDays(p)}</p>`);
  const S = trendSet(p, m, 27, HO.metric), refName = p.replay ? 'All replays' : 'Career';
  const width = Math.max(420, Math.min(900, Math.round((app.clientWidth || 900) * (app.clientWidth >= 900 ? 0.58 : 1) - 34)));
  const chart = S.dom ? `<div class="trend">${trendChart('ho', Object.assign({}, S.M, { pts: S.pts, dom: S.dom, span: S.span, ref: S.ref != null ? { v: S.ref, name: refName } : null, when: ymdLabel, today: ymd(0), width }))}</div>` : '<p class="ho-none">No battles in these four weeks.</p>';
  const days = Array.from({ length: 27 }, (_, i) => ymd(i - 26)), max = Math.max(1, ...days.map(d => (m.acts.get(d) || [0])[0]));
  const bars = days.map(d => { const n = (m.acts.get(d) || [0])[0]; return `<span class="day" title="${esc(ymdLabel(d, true))}: ${plural(n, 'battle')}">${n ? `<i style="height:${Math.max(4, n / max * 100).toFixed(1)}%"></i>` : ''}</span>`; }).join('');
  return hoCard('ho-trend', title, m.replay ? 'from the analysed replays' : `Random battles, by day (UTC)${m.days[0].date > ymd(-26) ? `, since ${ymdLabel(m.days[0].date)}` : ''}`, seg,
    `${chart}<p class="ho-q ho-dh">Battles per day, at most ${int(max)}</p><div class="days ho-days" aria-hidden="true">${bars}</div><div class="axis"><span>${ymdLabel(days[0])}</span><span>${ymdLabel(days[13])}</span><span>Today</span></div>`);
}
// The career: the three ratings on their band scale, the main figures, and the way to the whole card.
function hoCareer(p, name) {
  const open = !p ? '' : p.replay ? `<button class="bt-link" data-act="open-rp" data-nick="${esc(p.nick)}">Open card</button>`
    : `<button class="bt-link" data-act="open" data-region="${p.region}" data-id="${p.id}" data-nick="${esc(p.nick)}">Open card</button>`;
  const who = p ? `${p.clan ? `[${esc(p.clan.tag)}] ` : ''}${esc(p.nick)}` : esc(name);
  if (!p) return hoCard('ho-career', 'Career', who, '', `<p class="ho-none">${HO.loading ? '<i class="spin"></i>Loading' : HO.error ? esc(explain(HO.error)) : 'None of this player’s Random battles is analysed yet.'}</p>`);
  if (p.hidden) return hoCard('ho-career', 'Career', who, open, '<p class="ho-none">This account’s stats are hidden.</p>');
  const items = p.ships.filter(s => s.all[0] > 0).map(s => ({ id: s.id, s: s.all, r: s.r ? s.r.all : null })), d = derive(items.reduce((t, it) => add(t, it.s), Z()));
  const pr = prOf(items), dr = p.replay ? null : drFrom(state.expected, state.extra, items), mc = mcMean(mcBattles(p), 'all');
  const sub = `${who}${d.b ? ` · ${plural(d.b, 'battle')} · ${pct(d.wr, 2)} · ${int(d.dmg)} avg damage` : ''}`;
  const note = p.replay ? `<p class="ho-q">Counted from the analysed replays${state.appId ? '' : '; add a Wargaming application ID in Settings for the whole career'}.</p>` : HO.error ? `<p class="ho-q">${esc(explain(HO.error))}</p>` : '';
  return hoCard('ho-career', 'Career', sub, open, `<div class="ho-rates">${rlRate(pr, 'PR', '')}${p.replay ? '' : rlRate(dr ? dr.total : null, 'DR', '')}${rlRate(mc.mc, 'MC', mc.mc != null ? mcOver(mc) : '', mc.est)}</div>${note}`);
}
function hoLatest(name) {
  const mine = hoMine(name).slice().sort((a, b) => (String(a.date) < String(b.date) ? 1 : -1)), top = mine.slice(0, 10);
  if (!top.length) return '';
  const rows = top.map(r => { const pr = libPr(r);
    return `<tr class="row" data-act="rp-open" data-v="${esc(r.id)}" tabindex="0" title="Open this battle in a tab"><td class="ho-map ${r.result === 'win' ? 'win' : r.result === 'loss' ? 'loss' : ''}">${esc(r.mapName || '')}</td><td class="ho-sh">${esc(rpShipName(r))}</td><td>${r.damage != null ? int(r.damage) : dash}</td><td class="wd">${r.kills != null ? int(r.kills) : dash}</td><td>${prChip(pr)}</td><td class="ho-at" title="${esc(libWhen(r.date))}">${esc(hoAt(r.date))}</td></tr>`; }).join('');
  return hoCard('ho-latest', 'Latest battles', '', `<button class="bt-link" data-act="ho-battles">All ${int(mine.length)}</button>`,
    `<table class="pl-t ho-t"><thead><tr><th>Map</th><th>Ship</th><th>Damage</th><th class="wd">Kills</th><th>PR</th><th>When</th></tr></thead><tbody>${rows}</tbody></table>`);
}
function hoOpened() {
  const recent = LS.get('recent', []);
  if (!recent.length) return '';
  return hoCard('ho-opened', 'Opened before', '', '', `<div class="recent">${recent.map(r => r.replay ? `<button class="btn" data-act="open-rp" data-nick="${esc(r.nick)}">${esc(r.nick)}</button>`
    : `<button class="btn" data-act="open" data-region="${r.region}" data-id="${r.id}" data-nick="${esc(r.nick)}">${r.tag ? '[' + esc(r.tag) + '] ' : ''}${esc(r.nick)}</button>`).join('')}</div>`);
}

/* ---------- with no account yet: the welcome ---------- */
function hoWelcome() {
  const recent = LS.get('recent', []), names = replayNames().slice(0, 6);
  const mine = `<section class="empty"><h2>Stats from your replays</h2>${names.length
    ? `<p>No application ID needed: these cards are counted from the replays Deck Log has analysed.</p><div class="recent">${names.map(x => `<button class="btn" data-act="open-rp" data-nick="${esc(x.nick)}">${esc(x.nick)} <small>${plural(x.n, 'replay')}</small></button>`).join('')}</div>`
    : '<p>Once some of your battles are analysed in the Battles tab, Home shows your session, your latest battles and your trend, counted from them with no application ID.</p>'}</section>`;
  if (!state.appId) {
    return mine + `<section class="empty"><h2>Three steps to your full stats</h2>
      <p>Deck Log reads straight from Wargaming’s public API, so it needs a free application ID. It takes about two minutes.</p>
      <ol><li>Sign in at <a href="https://developers.wargaming.net/applications/" target="_blank" rel="noopener">developers.wargaming.net</a> with your Wargaming account.</li>
      <li>Add an application and choose the <b>Mobile</b> type. The Server type only works from fixed IP addresses.</li>
      <li>Copy the application ID into Settings here. It is saved on this computer only.</li></ol>
      <div class="acts"><button class="btn primary" data-act="settings">Open Settings</button><button class="btn" data-act="demo">Look around with sample data</button></div></section>`;
  }
  return `<section class="empty"><h2>Find a player</h2><p>Type at least three letters of a name in the box at the top right, or press Ctrl K first. Each player opens in a tab of its own, and the tabs are there again next time. Name your own account in Settings and Home is about it.</p>
    ${recent.some(r => !r.replay) ? `<p style="margin-bottom:4px">Opened before</p><div class="recent">${recent.filter(r => !r.replay).map(r => `<button class="btn" data-act="open" data-region="${r.region}" data-id="${r.id}" data-nick="${esc(r.nick)}">${r.tag ? '[' + esc(r.tag) + '] ' : ''}${esc(r.nick)}</button>`).join('')}</div>` : ''}</section>` + (names.length ? mine : '');
}

/* ---------- drawing ---------- */
function hoDraw() {
  frPanes({ fit: true });
  document.title = 'Deck Log';
  const name = hoName();
  if (!name) { app.innerHTML = `<div class="ho-welcome">${bkNote()}${rpUnread()}${hoWelcome()}</div>`; return; }
  hoLoad(false);
  const p = HO.player, items = hoSessionItems(name), S = sessionStats(items, state.expected);
  if (p && !p.replay && !p.hidden && recentMine(p).length) libBackfill();
  app.innerHTML = `${bkNote()}${rpUnread()}<div class="ho">
    <div class="ho-col"><div class="ho-part">${hoSession(name, items, S)}${hoShips(items, S)}</div><div class="ho-part">${hoTrend(p)}</div></div>
    <div class="ho-col">${hoMatch()}${hoCareer(p, name)}${hoLatest(name)}${hoOpened()}</div></div>`;
}

/* ---------- wiring ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="ho-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v;
  if (act === 'ho-metric') { HO.metric = HO_METRICS.some(x => x[0] === v) ? v : 'wr'; LS.set('hoMetric', HO.metric); render(); }
  else if (act === 'ho-new') { LIB.ses.ids = []; libSaveSes(); render(); }
  else if (act === 'ho-session') { frShow('battles'); rpTabTo('session'); }
  else if (act === 'ho-battles') { RP.q = ''; frShow('battles'); rpTabTo('list'); }
});
