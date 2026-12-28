'use strict';
/* Deck Log: the battle inspector's scoreboard, laid out like the Replay Inspector of WoWs Toolkit
   (landaire/wows-toolkit, MIT): its columns, bars, hover breakdowns, row details, menus, copy and
   export, the credits tile, the chat panel and the match timeline. The sums are in calc.js; this
   file draws them. Loaded after replays.js and match.js, whose helpers it uses. */
// [key, heading, shown by default, sortable]
const IN_COLS = [['name', 'Player Name', 1, 1], ['ship', 'Ship Name', 1, 1], ['skills', 'Skills', 1, 0], ['pr', 'PR', 1, 1], ['mc', 'MC', 1, 1], ['bxp', 'Base XP', 1, 1], ['rxp', 'Raw XP', 0, 1],
  ['kills', 'Kills', 1, 1], ['odmg', 'Observed Damage', 0, 1], ['dmg', 'Actual Damage', 1, 1], ['recv', 'Received Damage', 1, 1], ['spot', 'Spotting Damage', 1, 1], ['pot', 'Potential Damage', 1, 1],
  ['hits', 'Hits', 1, 1], ['heals', 'Heals', 1, 1], ['dist', 'Distance Traveled', 1, 1], ['life', 'Time Lived', 1, 0]];
const IN_SHARE = { dmg: 1, recv: 1, pot: 1, spot: 1 };                 // columns with a share-of-team bar behind the figure
const IN_CLS = { CV: 0, AUX: 1, BB: 2, CA: 3, DD: 4, SS: 5 };          // the default order: ship class by its English name
const IN_CLS_NAME = { CV: 'Aircraft carrier', BB: 'Battleship', CA: 'Cruiser', DD: 'Destroyer', SS: 'Submarine' };
const IN_HOSTS = { eu: 'wows-numbers.com', na: 'na.wows-numbers.com', asia: 'asia.wows-numbers.com', ru: 'ru.wows-numbers.com' };
const IN_CHANNEL = { battle_common: 'Global', battle_team: 'Team', battle_prebattle: 'Division' };
const IN_CONS = { crashCrew: 'Damage Control Party', regenCrew: 'Repair Party', rls: 'Surveillance Radar', sonar: 'Hydroacoustic Search', smokeGenerator: 'Smoke Generator', speedBoosters: 'Engine Boost',
  scout: 'Spotting Aircraft', fighter: 'Fighter', airDefenseDisp: 'Defensive AA Fire', artilleryBoosters: 'Main Battery Reload Booster', torpedoReloader: 'Torpedo Reload Booster', hydrophone: 'Hydrophone',
  submarineLocator: 'Submarine Surveillance', depthCharges: 'Depth Charges', callFighters: 'Patrol Fighters', regenerateHealth: 'Repair', healForsage: 'Engine Cooling', fastRudders: 'Enhanced Rudder Gears',
  subsEnergyFreeze: 'Reserve Battery Unit', invulnerable: 'Invulnerability', weaponReloadBooster: 'Reload Booster', planeSmokeGenerator: 'Smoke Curtain', minefield: 'Minefield' };
function inLoadCols() {
  const saved = LS.get('inCols', null), known = new Map(IN_COLS.map(c => [c[0], c]));
  const out = Array.isArray(saved) ? saved.filter(x => Array.isArray(x) && known.has(x[0])).map(x => [x[0], !!x[1]]) : [];
  for (const c of IN_COLS) if (!out.some(x => x[0] === c[0])) out.push([c[0], !!c[2]]);
  out.find(x => x[0] === 'name')[1] = true;
  return out;
}
const IN = { cols: inLoadCols(), sort: LS.get('inSort', null), open: null, shut: false, panel: LS.get('inPanel', ''), tlOff: new Set(LS.get('inTlOff', [])), tlQ: '', nick: LS.get('inNick', {}), tipKey: '', drag: '' };
const inCols = () => IN.cols.filter(c => c[1]).map(c => IN_COLS.find(x => x[0] === c[0]));
const inShip = p => (state.ships.get(p.ship) || {}).n || gameName(GN.names, 'ship', p.si) || p.shipName || 'Ship ' + p.ship;
const inNickKey = p => (p.acc ? 'a' + p.acc : 'n' + String(p.name).toLowerCase());
const inName = p => IN.nick[inNickKey(p)] || p.name;
const inConsName = c => gameName(GN.names, 'cons', c) || IN_CONS[c] || tidyName(String(c).replace(/([a-z])([A-Z])/g, '$1 $2'));
const inRel = (m, p) => p.e === m.me ? 'self' : p.team === m.myTeam ? 'ally' : 'enemy';
const inTime = (m, t) => clockOf(Math.max(0, t - m.start));

/* ---------- the figures of one battle, worked out once per opened battle ---------- */
function inSkills(p) {
  const sk = p.build && p.build.sk;
  if (!sk) return null;
  const grid = SKILL_GRID[p.cls] || {}, costs = sk.map(s => (grid[s] || [])[0]).filter(Boolean);
  const pts = costs.reduce((t, x) => t + x, 0), hi = costs.length ? Math.max(...costs) : 0, t1 = costs.filter(c => c === 1).length;
  const extras = [sk.some(s => /^Dazzle|ArtilleryAlert.*Dazzle|EvasiveDazzle/i.test(s)) ? 'Dazzle' : '', sk.includes('ArtilleryAlert') || sk.includes('IncomingFireAlert') ? 'IFA' : ''].filter(Boolean);
  const warn = t1 === 6 ? 'Player is playing tower defense with their skills' : hi <= 2 && pts >= 6 ? 'Player has no skills above tier 2' : '';
  const hover = warn ? warn + (extras.length ? ' and has ' + extras.join(', ') : '') : extras.length ? 'Player has ' + extras.join(', ') : '';
  return { pts, n: sk.length, hi, t1, warn, hover, tone: skillTone(pts, warn), known: costs.length === sk.length };
}
function inData(cur) {
  if (cur.inD && cur.inD.ex === state.expected) return cur.inD;     // PR and MC with the averages of now, as the list has them (libMc)
  const a = cur.raw, m = a.meta, any = a.players.some(p => p.res), full = a.players.some(p => p.res && p.res.dx);
  const rated = ratedBattle(m.gameType || m.mode), ended = m.ended != null || !!m.hasResults, won = m.result === 'win', lost = m.result === 'loss';
  const ctx = mcContext(a.players), div = divisionLetters(a.players), myDiv = (cur.P.get(m.me) || {}).div || 0;
  const heals = new Map(), used = new Map();
  for (const c of a.cons || []) { const u = used.get(c[1]) || {}; u[c[2]] = (u[c[2]] || 0) + 1; used.set(c[1], u); if (c[2] === 'regenCrew') heals.set(c[1], (heals.get(c[1]) || 0) + 1); }
  const rows = a.players.map(p => {
    const r = p.res, rel = inRel(m, p), sk = inSkills(p);
    const canHeal = (p.cn && 'regenCrew' in p.cn) || (p.build && (p.build.co || []).some(c => /RegenCrew/i.test(c))) || heals.has(p.e);
    const teamWon = m.winner != null ? m.winner === p.team : (rel === 'enemy' ? lost : won);
    const pr = r && rated ? prParts(state.expected, p.ship, r.dmg, r.kills, teamWon) : null;      // PR is of the player's own damage, kills and result
    const mi = full ? mcInputs(p, ctx, { rated, ended, seen: m.seen, shipName: inShip }) : { none: '' }, mc = mcFrom(mi, p.ship, state.expected);   // the list keeps mi (libExtra)
    const kills = r ? r.kills : (a.deaths || []).filter(d => d[2] === p.e).length;
    return { p, rel, mate: rel === 'ally' && myDiv > 0 && p.div === myDiv, div: div.get(p.e) || '', sk, pr, mc, mi, used: used.get(p.e) || {},
      v: { name: inName(p), ship: inShip(p), pr: pr ? pr.total : null, mc: mc.total != null ? mc.total : null, bxp: r && r.bxp != null ? r.bxp : null, rxp: r ? r.xp : null, kills,
        odmg: p.od != null ? p.od : null, dmg: r ? r.dmg : null, recv: r && r.rx ? detailSum(r.rx, true) : r && r.rd ? sum(Object.values(r.rd), x => x) : null, spot: r ? r.spot : null, pot: r ? r.pot : null,
        hits: r && r.hx ? relevantHits(r.hx, p.cls) : r ? r.hits : null, heals: canHeal ? heals.get(p.e) || 0 : null, dist: r && r.dist != null ? r.dist : null,
        life: p.died != null ? (r && r.life ? r.life : Math.max(0, p.died - m.start)) : null } };
  });
  const teams = {};
  for (const side of ['ally', 'enemy']) {
    const list = rows.filter(x => (x.rel === 'enemy') === (side === 'enemy')), t = { n: list.length };
    for (const k of Object.keys(IN_SHARE)) { t[k] = sum(list, x => x.v[k] || 0); t[k + 'Max'] = Math.max(0, ...list.map(x => x.v[k] || 0)); }
    teams[side] = t;
  }
  return cur.inD = { rows, teams, any, full, rated, ended, won, by: new Map(rows.map(x => [x.p.e, x])), eco: economics(a.eco), tl: null, ex: state.expected };
}
const inTeam = (D, row) => D.teams[row.rel === 'enemy' ? 'enemy' : 'ally'];
function inSorted(D, enemy) {
  const s = IN.sort, list = D.rows.filter(x => (x.rel === 'enemy') === enemy);
  const key = x => !s ? IN_CLS[x.p.cls] != null ? IN_CLS[x.p.cls] : 9 : x.v[s.k];
  return list.sort((x, y) => {
    const u = key(x), v = key(y), d = s ? s.d : 1;
    if (typeof u === 'string' || typeof v === 'string') return d * String(u || '').localeCompare(String(v || '')) || x.p.acc - y.p.acc;
    return (u == null) - (v == null) || d * ((u || 0) - (v || 0)) || x.p.acc - y.p.acc;
  });
}

/* ---------- cells ---------- */
// What a cell says as plain text: the copy and export commands use the same words as the table.
function inText(row, k) {
  const v = row.v[k], p = row.p;
  if (k === 'name') return [row.div ? `(${row.div})` : '', p.clan ? `[${p.clan}]` : '', row.v.name].filter(Boolean).join(' ');
  if (k === 'ship') return row.v.ship;
  if (k === 'skills') return row.sk ? `${row.sk.pts}pts (${row.sk.n} skills)` : '-';
  if (v == null) return '-';
  if (k === 'pr' || k === 'mc') return v.toFixed(0);
  if (k === 'dist') return v.toFixed(2) + 'km';
  if (k === 'life') return clockOf(v);
  return int(v);
}
const inChip = (v, est, title) => { if (v == null) return `<span class="chip none">-</span>`; const b = PR_BANDS[bandOf(v)]; return `<span class="chip" style="--c:${b.c};--ink:${b.ink}"${title ? ` title="${esc(title)}"` : ''}>${est ? '~' : ''}${v.toFixed(0)}</span>`; };
function inMixBar(r, received, scale) {
  const mix = damageMix(received ? r.rx : r.dx, received);
  return mix.length ? `<span class="mixbar" style="width:${Math.max(4, Math.round(scale * 100))}%">${mix.map(s => `<i style="width:${(s.share * 100).toFixed(1)}%;background:${s.c}"></i>`).join('')}</span>` : '';
}
function inCell(cur, D, row, k) {
  const p = row.p, m = cur.raw.meta, v = row.v[k], T = inTeam(D, row), tip = ` data-tip="${k}"`;
  if (k === 'name') {
    const cls = row.mate ? 'mate' : row.rel, note = (typeof MT !== 'undefined' && MT.notes[mtId(p.name)]) || '', left = (p.conn || []).find(c => !c[1] && c[0] > 0 && (p.died == null || c[0] < p.died));
    const nick = IN.nick[inNickKey(p)];
    return `<td class="in-name"${tip}><span class="in-nl"><span class="cls ${cls}" title="${IN_CLS_NAME[p.cls] || 'Ship'}">${p.cls || '?'}</span>${row.div ? `<span class="in-div">(${row.div})</span>` : ''}${
      p.clan ? `<span class="in-clan"${p.cc ? ` style="--cc:#${p.cc.toString(16).padStart(6, '0')}"` : ''}>[${esc(p.clan)}]</span>` : ''}<span class="nm${p.abuser ? ' abuser' : ''}"${nick ? ` title="${esc(p.name)}"` : ''}>${esc(row.v.name)}</span>${
      p.hid ? '<span class="in-flag" title="Player has a hidden profile">hidden</span>' : ''}${note ? `<span class="in-flag note" title="${esc(note)}">note</span>` : ''}${
      left ? `<span class="in-flag off" title="Disconnected at ${inTime(m, left[0])}">offline ${inTime(m, left[0])}</span>` : ''}</span></td>`;
  }
  if (k === 'ship') return `<td class="in-ship"><span class="tier">${ROMAN[p.tier] || ''}</span> ${esc(row.v.ship)}</td>`;
  if (k === 'skills') return row.sk ? `<td class="tone-${row.sk.tone}"${tip}>${row.sk.warn ? '<span class="in-warn" aria-hidden="true">!</span> ' : ''}${row.sk.pts}pts <small>(${row.sk.n} skills)</small></td>` : `<td${tip}>-</td>`;
  if (k === 'pr') return `<td${tip}>${inChip(row.pr ? row.pr.total : null)}</td>`;
  if (k === 'mc') return `<td${tip}>${inChip(row.mc.total != null ? row.mc.total : null)}</td>`;
  if (v == null) return `<td${tip}>-</td>`;
  if (IN_SHARE[k]) {
    const share = T[k] > 0 && v > 0 ? v / T[k] : 0, r = p.res, scale = T[k + 'Max'] > 0 ? v / T[k + 'Max'] : 0;
    return `<td class="in-bar"${tip} style="--w:${(share * 100).toFixed(1)}%"><span class="in-fig">${int(v)}</span>${k === 'dmg' && r.dx ? inMixBar(r, false, scale) : k === 'recv' && r.rx ? inMixBar(r, true, scale) : ''}</td>`;
  }
  return `<td${tip}>${esc(inText(row, k))}</td>`;
}

/* ---------- what a cell shows on hover ---------- */
const inLines = rows => `<table class="tipt">${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td>${r[2] != null ? `<td>${r[2]}</td>` : ''}</tr>`).join('')}</table>`;
function inRating(title, x) {
  const dyn = x.parts.some(l => l.basis === 'Dynamic'), stat = x.parts.some(l => l.basis === 'Static');
  return `<b>${title} ${x.total.toFixed(0)}</b>, ${PR_BANDS[bandOf(x.total)].name}${inLines(x.parts.map(l => [esc(l.label), l.pts.toFixed(0) + (l.avg != null ? ` <small>(${l.pts - l.avg >= 0 ? '+' : ''}${(l.pts - l.avg).toFixed(0)} vs average)</small>` : ''), `<small>${l.basis}: ${esc(l.detail)}</small>`]))}
    ${dyn ? '<p><small>Dynamic: measured against wows-numbers expected values or the other players in this battle</small></p>' : ''}${stat ? '<p><small>Static: measured against a fixed constant or a class baseline</small></p>' : ''}`;
}
function inTip(cur, D, row, k) {
  const p = row.p, r = p.res, a = cur.raw, m = a.meta, T = inTeam(D, row), side = row.rel === 'enemy' ? 'Enemies' : 'Allies';
  const shareLine = key => T[key] > 0 && row.v[key] > 0 ? `<p>${(row.v[key] / T[key] * 100).toFixed(0)}% of the team total (${side})</p>` : '';
  if (k === 'name') {
    const d = (a.deaths || []).find(x => x[1] === p.e), by = d && cur.P.get(d[2]);
    return `<b>${esc(pname(p))}</b>${IN.nick[inNickKey(p)] ? ` <small>shown as ${esc(row.v.name)}</small>` : ''}<p>${IN_CLS_NAME[p.cls] || ''}${row.div ? `, division ${row.div}` : ''}${p.hid ? ', hidden profile' : ''}</p>${
      d ? `<p>Destroyed by ${by ? `${esc(inShip(by))} (${esc(by.name)})` : 'something outside the roster'}${d[3] ? ', ' + esc(sbCause(d[3])) : ''}, at ${inTime(m, d[0])}</p>` : ''}${
      (p.conn || []).length > 1 ? `<p>Connection: ${p.conn.slice(1).map(c => `${c[1] ? 'connected' : 'disconnected'} @ ${inTime(m, c[0])}`).join(', ')}</p>` : ''}`;
  }
  if (k === 'skills') {
    if (!row.sk) return p.build ? '' : 'This ship was never spotted. Build info unavailable.';
    const grid = SKILL_GRID[p.cls] || {}, tiers = [1, 2, 3, 4].map(t => [t, p.build.sk.filter(s => (grid[s] || [])[0] === t)]).filter(x => x[1].length), rest = p.build.sk.filter(s => !grid[s]);
    return `${row.sk.hover ? `<p><b>${esc(row.sk.hover)}</b></p>` : ''}${inLines(tiers.map(x => [`${x[0]} pt`, x[1].map(s => esc(buildLabel(GN.names, 'sk', s))).join('<br>')]).concat(rest.length ? [['', rest.map(s => esc(buildLabel(GN.names, 'sk', s))).join('<br>')]] : []))}`;
  }
  if (k === 'pr') return row.pr ? inRating('Personal Rating', row.pr) : !D.rated ? 'Personal rating applies only to Random and Ranked battles.' : '';
  if (k === 'mc') return row.mc.total != null ? inRating('Match Contribution', row.mc) : row.mc.none ? 'No MC: ' + esc(row.mc.none.charAt(0).toLowerCase() + row.mc.none.slice(1)) : '';
  if (k === 'kills') {
    const list = (a.deaths || []).filter(x => x[2] === p.e);
    return list.length ? `<b>Ships destroyed</b>${inLines(list.map(x => { const v = cur.P.get(x[1]); return [v ? esc(inShip(v)) : 'A ship', v ? esc(v.name) : '', `${esc(sbCause(x[3])) || ''} <small>${inTime(m, x[0])}</small>`]; }))}` : '';
  }
  if (!r) return '';
  if (k === 'dmg' || k === 'recv') {
    const lines = detailLines(k === 'dmg' ? r.dx : r.rx, k === 'recv'), tot = sum(lines, x => x[1]);
    return lines.length ? inLines(lines.map(x => [`<i class="sw" style="background:${(MIX.find(c => c[0] === mixKind(x[2])) || MIX[9])[2]}"></i>${esc(x[0])}`, int(x[1]), `${(x[1] / tot * 100).toFixed(0)}%`])) + shareLine(k) : shareLine(k);
  }
  if (k === 'pot') return (r.ag ? inLines([['Artillery', r.ag[0]], ['Torpedo', r.ag[1]], ['Planes', r.ag[2]], ['Depth Charge', r.ag[3]]].filter(x => x[1] > 0).map(x => [x[0], int(x[1])])) : '') + shareLine('pot');
  if (k === 'spot') return shareLine('spot');
  if (k === 'hits') return r.hx ? inLines(detailLines(r.hx).map(x => [esc(x[0]), int(x[1])])) : '';
  if (k === 'heals') return row.v.heals == null ? 'This ship does not have a Repair Party consumable.' : 'Number of Repair Party activations observed for this player. May be inaccurate for ships not rendered on screen (i.e. enemy ships that were never spotted).';
  if (k === 'bxp' && p.e === m.me && D.eco && D.eco.experience) { const x = D.eco.experience; return inLines([['Base XP', int(x.base)], ['Ship XP', int(x.ship)], x.free != null ? ['Free XP', int(x.free)] : null, ['Commander XP', int(x.commander)]].filter(Boolean)); }
  return '';
}

/* ---------- the player picked, in the inspector: figures, damage, accuracy, fate, build, then the rest ---------- */
const inPick = (cur, D) => D.by.get(IN.open) || D.by.get(cur.raw.meta.me) || D.rows[0] || null;
const inRelName = row => row.rel === 'self' ? 'Recording player' : row.mate ? 'Division mate' : row.rel === 'ally' ? 'Ally' : 'Enemy';
function inPlayer(cur, D, row) {
  const p = row.p, r = p.res, a = cur.raw, m = a.meta, b = p.build || {}, T = inTeam(D, row);
  const chips = items => items.length ? `<p class="ribs">${items.map(x => `<span class="rib"><b>${int(x[1])}</b> ${esc(x[0])}</span>`).join('')}</p>` : '';
  const ofTeam = k => T[k] > 0 && row.v[k] > 0 ? ` <small>${(row.v[k] / T[k] * 100).toFixed(0)}% of team</small>` : '';
  const fig = k => row.v[k] != null ? int(row.v[k]) + ofTeam(k) : null, died = (a.deaths || []).find(x => x[1] === p.e);
  const kv = sdKv([
    ['Damage', fig('dmg') || dash], ['Base XP', row.v.bxp != null ? int(row.v.bxp) : dash], ['Kills', int(row.v.kills || 0)],
    row.v.spot != null ? ['Spotting damage', fig('spot')] : null, row.v.pot != null ? ['Potential damage', fig('pot')] : null, row.v.recv != null ? ['Damage received', fig('recv')] : null,
    died ? ['Sunk at', inTime(m, died[0])] : D.ended ? ['Survived', 'to the end'] : null,
    D.rated ? [`<span data-tip="pr">PR</span>`, inChip(row.pr ? row.pr.total : null)] : null, D.full ? [`<span data-tip="mc">MC</span>`, inChip(row.mc.total != null ? row.mc.total : null)] : null]);
  let dealt = '', taken = '', guns = '', ribs = '', ach = '', events = '', vsTo = '', vsFrom = '';
  if (r) {
    const rib = r.rib || {}, known = new Set(SB_RIBBONS.map(x => x[0]));
    ribs = chips(SB_RIBBONS.filter(x => rib[x[0]]).map(x => [x[1], rib[x[0]]]).concat(Object.keys(rib).filter(k => !known.has(k)).map(k => [tidyName(k), rib[k]])));
    ach = chips((r.ach || []).map(x => [sbAward(x[0]), x[1]]));
    const vs = r.vs || [], tot = i => sum(vs, x => x[i] || 0);
    events = r.vs || r.ev ? chips([['Fires', r.vs ? tot(3) : r.ev[0]], ['Floods', r.vs ? tot(4) : r.ev[1]], ['Citadels', r.vs ? tot(5) : r.ev[2]], ['Crits', r.vs && vs.some(x => x.length > 6) ? tot(6) : (r.ev || [])[3] || 0]].filter(x => x[1])) : '';
    const mix = (obj, received) => { const lines = detailLines(obj, received), t = sum(lines, x => x[1]);
      return lines.length ? `<span class="mixbar in-mix">${damageMix(obj, received).map(x => `<i style="width:${(x.share * 100).toFixed(1)}%;background:${x.c}"></i>`).join('')}</span>
        <dl class="sd-kv in-kv">${lines.map(x => `<div><dt><i class="sw" style="background:${(MIX.find(c => c[0] === mixKind(x[2])) || MIX[9])[2]}"></i>${esc(x[0])}</dt><dd>${int(x[1])} <small>${(x[1] / t * 100).toFixed(0)}%</small></dd></div>`).join('')}</dl>` : ''; };
    dealt = mix(r.dx, false); taken = mix(r.rx, true);
    const acc = (label, hit, of, what) => of ? `<div class="in-acc"><span>${label} <b>${int(hit)} of ${int(of)}</b> ${what}</span><em>${share(hit, of)}</em><i><b style="width:${Math.min(100, hit / of * 100).toFixed(1)}%"></b></i></div>` : '';
    guns = acc('Main battery', r.hits, r.shots, 'shells hit') + (r.sec ? acc('Secondary guns', r.sec[1], r.sec[0], 'hit') : '') + (r.tp ? acc('Torpedoes', r.tp[1], r.tp[0], 'hit') : '');
    // the share of this player's damage that went into each ship, and of the damage taken that came from each
    const line = (q, amount, of, x) => `<tr><td>${q ? `${esc(inShip(q))} <small>${esc(q.name)}</small>` : 'A ship outside the roster'}<small class="in-what">${[x[3] ? x[3] + ' fires' : '', x[4] ? x[4] + ' floods' : '', x[5] ? x[5] + ' citadels' : '', x[2] ? 'sank it' : ''].filter(Boolean).join(', ')}</small></td><td>${int(amount)}</td><td>${of ? (amount / of * 100).toFixed(0) + '%' : ''}</td></tr>`;
    const to = vs.filter(x => x[1] > 0 || x[2]), from = a.players.filter(q => q.res && q.res.vs).map(q => [q, q.res.vs.find(x => x[0] === p.e)]).filter(x => x[1] && (x[1][1] > 0 || x[1][2])).sort((x, y) => y[1][1] - x[1][1]);
    const fromTot = sum(from, x => x[1][1]);
    vsTo = to.length ? `<table class="mini vs"><tbody>${to.map(x => line(cur.P.get(x[0]), x[1], r.dmg, x)).join('')}</tbody></table>` : '';
    vsFrom = from.length ? `<table class="mini vs"><tbody>${from.map(x => line(x[0], x[1][1], fromTot, x[1])).join('')}</tbody></table>` : '';
  }
  const who = q => q ? `<b class="${q.team === m.myTeam ? 'al' : 'en'}">${esc(q.name)}</b> ${esc(inShip(q))}` : 'a ship outside the roster';
  const fate = (a.deaths || []).filter(x => x[1] === p.e || x[2] === p.e).map(x => `<li><span class="t">${inTime(m, x[0])}</span>${x[2] === p.e ? 'destroyed' : 'destroyed by'} ${who(cur.P.get(x[2] === p.e ? x[1] : x[2]))}${x[3] ? ` <small>${esc(sbCause(x[3]))}</small>` : ''}</li>`).join('');
  // the build: skills by point cost, upgrades by slot, signals, consumables with what was left of them
  const grid = SKILL_GRID[p.cls] || {};
  const skills = b.sk && b.sk.length ? `${row.sk ? `<p class="in-pts tone-${row.sk.tone}">${row.sk.pts} skill points${row.sk.hover ? ` <small>${esc(row.sk.hover)}</small>` : ''}</p>` : ''}<p class="ribs">${b.sk.map(x => [x, (grid[x] || [])[0] || 0]).sort((x, y) => (x[1] || 9) - (y[1] || 9))
    .map(x => `<span class="rib">${esc(buildLabel(GN.names, 'sk', x[0]))}${x[1] ? ` <b>${x[1]}</b>` : ''}</span>`).join('')}</p>` : '';
  const ups = b.up && b.up.length ? `<ol class="plain slots">${b.up.map(u => `<li>${u ? esc(buildLabel(GN.names, 'up', u)) : '<small>Empty slot</small>'}</li>`).join('')}</ol>` : '';
  const sigs = b.sg && b.sg.length ? `<p class="ribs">${b.sg.map(x => `<span class="rib">${esc(gameName(GN.names, 'sg', x) || buildLabel(GN.names, 'sg', x).replace(/ Signal Flag$/, ''))}</span>`).join('')}</p>` : '';
  const types = Object.keys(Object.assign({}, p.cn || {}, row.used));
  const cons = types.length ? `<table class="mini"><thead><tr><th></th><th>Used</th><th>Left</th><th>Carried</th></tr></thead><tbody>${types.map(c => { const n = (p.cn || {})[c], u = row.used[c] || 0;
    return `<tr><td>${esc(inConsName(c))}</td><td>${u}</td><td>${n == null ? '-' : n < 0 ? '∞' : Math.max(0, n - u)}</td><td>${n == null ? '-' : n < 0 ? '∞' : n}</td></tr>`; }).join('')}</tbody></table>`
    : b.co && b.co.length ? `<p class="ribs">${b.co.map(x => `<span class="rib">${esc(buildLabel(GN.names, 'co', x))}</span>`).join('')}</p>` : '';
  const none = !r ? '<p class="pl-note">No results were recorded for this player.</p>' : !r.dx ? '<p class="pl-note">This battle was analysed by an older version of Deck Log; the full breakdown appears once it has been analysed again.</p>' : '';
  const A = cur.P.get(RP.a), eco = p.e === m.me ? inEcoTip(D) : '';
  return `<div class="in-pl" data-e="${p.e}">${sdHead(`${row.div ? `<span class="in-div">(${row.div})</span> ` : ''}${esc(row.v.name)}`, `<span class="${row.rel === 'enemy' ? 'en' : 'al'}">${inRelName(row)}</span> · ${ROMAN[p.tier] || ''} ${esc(row.v.ship)} · ${IN_CLS_NAME[p.cls] || 'Ship'}`, '', 'in-x')}
    ${none}${kv}${sdSec('Damage dealt', dealt)}${sdSec('Accuracy', guns)}${sdSec('Sank and sunk by', fate ? `<ul class="plain in-fate">${fate}</ul>` : '')}
    ${sdSec('Captain skills', skills)}${sdSec('Upgrades, slot 1 to 6', ups)}${sdSec('Consumables', cons)}${sdSec('Signals', sigs)}${!p.build ? sdSec('Build', '<p class="pl-note">This ship was never spotted, so the replay does not hold its build.</p>') : ''}
    ${sdSec('Ribbons', ribs)}${sdSec('Achievements', ach)}${sdSec('Damage events', events)}${sdSec('Damage received', taken)}${sdSec('Damage dealt to each ship', vsTo)}${sdSec('Damage received from each ship', vsFrom)}${sdSec('Credits and experience', eco)}
    ${sdActs([A && p.e !== A.e ? `<button class="btn" data-act="rp-cmp" data-v="${p.e}">Compare with ${esc(A.name)}</button>` : '', `<button class="btn" data-act="in-note" data-e="${p.e}">Note</button>`,
      p.acc && !p.bot ? `<button class="btn" data-act="in-player" data-e="${p.e}">Player card in a tab</button>` : '', `<button class="btn" data-act="in-menu" data-v="${p.e}">More…</button>`])}</div>`;
}

/* ---------- above the table: a warning when results are missing, the team damage, chat, timeline, export ---------- */
function inTop(cur, D) {
  const A = D.teams.ally.dmg, E = D.teams.enemy.dmg, strip = A + E > 0 ? `<div class="in-strip" title="Team damage: ${int(A)} against ${int(E)}"><span class="ours" style="width:${(A / (A + E) * 100).toFixed(1)}%">${int(A)}</span><span class="theirs">${int(E)}</span></div>` : '<span></span>';
  const link = (act, v, label, on) => `<button type="button" class="bt-link" data-act="${act}" data-v="${v}"${on != null ? ` aria-pressed="${!!on}"` : ''}>${label}</button>`;
  return `${!D.any ? '<p class="in-warnline">Incomplete match results: the recording stopped before the results screen, so only what the recorder’s client saw is listed.</p>' : ''}
    <div class="in-top">${strip}<span class="in-links">${link('in-panel', 'chat', 'Chat', IN.panel === 'chat')}${link('in-panel', 'timeline', 'Timeline', IN.panel === 'timeline')}${link('in-exp', '', 'Export ▾')}</span></div>`;
}
function inEcoTip(D) {
  const e = D.eco, c = e && e.credits, x = e && e.experience;
  if (!c) return '';
  const neg = (label, v) => v > 0 ? [label, '-' + int(v)] : null;
  return inLines([['Premium account', e.premium.replace(' Premium', '') === 'None' ? 'None' : e.premium], ['Base credits', int(c.base)], ['With premium', int(c.battle)], ['Bonuses', int(c.bonuses)], c.compensation > 0 ? ['Compensation', int(c.compensation)] : null, neg('Penalty', c.penalty),
    ['<b>Credits earned</b>', `<b>${int(c.gross)}</b>`], neg('Service', c.costs.service), neg('Ammunition and consumables', c.costs.resupply), neg('Camouflage', c.costs.camouflage), neg('Signals', c.costs.signals),
    neg('Economic bonuses', c.costs.economic_bonuses), neg('Doubloons spent', c.costs.doubloons), ['<b>Battle cost</b>', `<b>-${int(c.battle_cost)}</b>`], ['<b>Net credits</b>', `<b>${int(c.net)}</b>`],
    x ? ['Base XP', int(x.base)] : null, x ? ['Ship XP', int(x.ship)] : null, x && x.free != null ? ['Free XP', int(x.free)] : null, x ? ['Commander XP', int(x.commander)] : null].filter(Boolean));
}

/* ---------- side panels: game chat and the match timeline ---------- */
const inChatLines = cur => (cur.raw.chat || []).map(c => { const p = cur.P.get(c[1]); return { t: c[0], p, ch: IN_CHANNEL[c[2]] || 'System', text: c[3] }; });
const inChatText = cur => inChatLines(cur).map(c => `${c.p && c.p.clan ? `[${c.p.clan}] ` : ''}${c.p ? c.p.name : 'Unknown'} (${c.ch}): ${c.text}`).join('\n');
function inTimeline(cur, D) { return D.tl || (D.tl = matchTimeline(cur.raw, inShip)); }
function inTimelineShown(cur, D) {
  const q = IN.tlQ.trim().toLowerCase();
  return inTimeline(cur, D).filter(e => !IN.tlOff.has(e.kind) && (!q || e.text.toLowerCase().includes(q)));
}
const inTlLine = (m, e) => `[${inTime(m, e.t).padStart(5, '0')}] ${e.text}`;
function inTimelineRows(cur, D) {
  const m = cur.raw.meta, list = inTimelineShown(cur, D);
  return list.length ? list.map(e => `<li class="${e.team === m.myTeam ? 'ours' : e.team != null && e.team >= 0 ? 'theirs' : ''} k-${e.kind}"><button data-act="in-seek" data-v="${e.t}" title="Show this moment on the map"><span>${inTime(m, e.t).padStart(5, '0')}</span>${esc(e.text)}</button></li>`).join('')
    : `<li class="count">${inTimeline(cur, D).length ? 'No events match the current filter.' : 'No significant events detected.'}</li>`;
}
// The inspector: the game chat or the match timeline when one is open, else the player picked.
// -> { side, sideKey, sideLabel }, as rpSide (replays.js) draws it.
function inSidePane(cur, D) {
  const m = cur.raw.meta, close = `<button class="sd-x" data-act="in-x" aria-label="Close" title="Close">✕</button>`;
  if (IN.panel === 'chat') {
    const lines = inChatLines(cur);
    return { sideKey: 'score:chat', sideLabel: 'Game chat', side: `<div class="sd-head"><div class="sd-title"><h2>Game chat</h2><p>${plural(lines.length, 'line')}</p></div>${close}</div>
      ${sdActs(['<button class="btn" data-act="in-chatcopy">Copy</button>', '<button class="btn" data-act="in-chatsave">Save</button>'])}
      <ul class="in-chat">${lines.length ? lines.map(c => `<li><span class="t">${inTime(m, c.t)}</span>${c.p && c.p.clan ? `<span class="in-clan"${c.p.cc ? ` style="--cc:#${c.p.cc.toString(16).padStart(6, '0')}"` : ''}>[${esc(c.p.clan)}]</span> ` : ''}<b class="${c.p ? (c.p.e === m.me ? 'self' : c.p.team === m.myTeam ? 'ours' : 'theirs') : ''}">${c.p ? esc(c.p.name) : 'Unknown'}</b> <span class="ch ch-${c.ch.toLowerCase()}">(${c.ch}): ${esc(c.text)}</span></li>`).join('')
        : `<li class="pl-note">${cur.raw.chat ? 'Nobody typed in chat.' : 'Chat is recorded for battles analysed from now on.'}</li>`}</ul>` };
  }
  if (IN.panel === 'timeline') {
    return { sideKey: 'score:timeline', sideLabel: 'Match timeline', side: `<div class="sd-head"><div class="sd-title"><h2>Match timeline</h2><p>Click an event to see it in Replay</p></div>${close}</div>
      ${sdActs(['<button class="btn" data-act="in-tlcopy">Copy</button>'])}
      <input class="ctl" id="in-tlq" type="search" placeholder="Search ship or player" value="${esc(IN.tlQ)}" aria-label="Search ship or player">
      <p class="in-kinds"><button class="btn quiet" data-act="in-tlall" data-v="1">All</button><button class="btn quiet" data-act="in-tlall" data-v="0">None</button>${TL_KINDS.map(k => `<label class="check"><input type="checkbox" data-tlk="${k[0]}"${IN.tlOff.has(k[0]) ? '' : ' checked'}> ${k[1]}</label>`).join('')}</p>
      <ul class="in-tl" id="in-tl">${inTimelineRows(cur, D)}</ul>` };
  }
  const row = IN.shut ? null : inPick(cur, D);
  return row ? { sideKey: 'score:' + row.p.e, sideLabel: 'Player', side: inPlayer(cur, D, row) } : { sideKey: '', side: '' };
}
function inSideDraw() { const cur = RP.cur; if (cur && RP.btab === 'score') rpSide(inSidePane(cur, inData(cur))); }

/* ---------- the scoreboard ---------- */
// The scoreboard: the table in the middle, the inspector on the right. -> { main, side, sideKey, sideLabel }
function inView(cur) {
  const D = inData(cur), cols = inCols(), s = IN.sort, pick = IN.shut ? null : inPick(cur, D);
  const th = c => `<th data-col="${c[0]}" draggable="true">${c[3] ? `<button data-act="in-sort" data-v="${c[0]}"${s && s.k === c[0] ? ` aria-sort="${s.d < 0 ? 'descending' : 'ascending'}"` : ''}>${c[1]}</button>` : c[1]}</th>`;
  const team = enemy => {
    const list = inSorted(D, enemy), T = D.teams[enemy ? 'enemy' : 'ally'];
    if (!list.length) return '';
    const won = cur.raw.meta.winner == null ? '' : cur.raw.meta.winner === list[0].p.team ? 'won' : cur.raw.meta.winner < 0 ? 'draw' : 'lost';
    return `<tr class="in-team ${enemy ? 'enemy' : 'ally'}"><th colspan="${cols.length}"><span>${enemy ? 'Enemies' : 'Allies'}</span>${won ? ` <small>${won}</small>` : ''}${T.dmg ? ` <small title="Team damage: ${int(T.dmg)}">team damage ${int(T.dmg)}</small>` : ''}</th></tr>`
      + list.map(row => `<tr class="row in-row ${row.rel}" data-act="in-open" data-v="${row.p.e}" data-e="${row.p.e}" tabindex="0" aria-current="${pick === row}">${cols.map(c => inCell(cur, D, row, c[0])).join('')}</tr>`).join('');
  };
  const main = `${inTop(cur, D)}<div class="in-scroll"><table class="rp-sb sb in-sb"><thead><tr>${cols.map(th).join('')}</tr></thead><tbody>${team(false)}${team(true)}</tbody></table></div>
    <p class="pl-note">Click a row for that player in the inspector; ↑ and ↓ move along the rows. Right-click a row for its actions, and a heading to choose the columns; drag a heading to move its column.
      PR and MC use the WoWS Numbers averages; PR rates each player on their own damage, kills and team result. Observed damage, heals and bursts hold only what the recorder’s client saw.</p>`;
  return Object.assign({ main }, inSidePane(cur, D));
}

/* ---------- menus ---------- */
function inMenuEl() {
  let el = $('#in-menu');
  if (!el) { el = document.createElement('div'); el.id = 'in-menu'; el.className = 'in-menu'; el.hidden = true; document.body.appendChild(el); }
  return el;
}
function inMenuShow(html, x, y) {
  const el = inMenuEl();
  el.innerHTML = html; el.hidden = false;
  const w = el.offsetWidth, h = el.offsetHeight;
  el.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 6)) + 'px';
  el.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 6)) + 'px';
}
const inMenuHide = () => { const el = $('#in-menu'); if (el) el.hidden = true; };
function inRowMenu(cur, row, colKey) {
  const p = row.p, it = (act, label, v) => `<button data-act="${act}" data-e="${p.e}" data-v="${v == null ? '' : v}">${label}</button>`, sep = '<hr>';
  const build = !!(p.build && p.idx), ally = row.rel !== 'enemy';
  return `<div class="in-menu-h">${esc(pname(p))}</div>
    ${build ? it('in-link', 'Open Build in ShipTool', 'shiptool') + it('in-link', 'Open Build in WoWs ShipBuilder', 'wowssb') + it('in-link', 'Copy Build Link', 'copy') + (ally ? it('in-link', 'Copy Short Build Link', 'short') : '') + sep : ''}
    ${p.acc && !p.bot ? it('in-link', 'Open WoWS Numbers Page', 'numbers') + it('in-player', 'Open in Deck Log') + sep : ''}
    ${it('in-nick', 'Set Nickname…')}${IN.nick[inNickKey(p)] ? it('in-nickclear', 'Clear Nickname') : ''}${it('in-note', 'Add Note…')}${sep}
    ${colKey ? it('in-copycell', 'Copy Cell', colKey) : ''}${it('in-copyrow', 'Copy Row', 'tsv')}${it('in-copy', 'Copy Table', 'tsv')}${it('in-copyrow', 'Copy Row as Markdown', 'md')}${it('in-copy', 'Copy Table as Markdown', 'md')}`;
}
const inColMenu = () => `<div class="in-menu-h">Visible Columns</div>${IN.cols.filter(c => c[0] !== 'name').map(c => `<label class="check"><input type="checkbox" data-incol="${c[0]}"${c[1] ? ' checked' : ''}> ${IN_COLS.find(x => x[0] === c[0])[1]}</label>`).join('')}
  <hr><button data-act="in-colreset">Reset to Default Columns</button>`;
function inAsk(e, kind, label, value, x, y) {
  inMenuShow(`<div class="in-menu-h">${label}</div><form class="in-ask" data-kind="${kind}" data-e="${e}"><input class="ctl" name="v" maxlength="${kind === 'nick' ? 40 : 200}" value="${esc(value)}"><button class="btn primary" type="submit">Save</button></form>`, x, y);
  const box = $('#in-menu input'); if (box) { box.focus(); box.select(); }
}

/* ---------- copy, links and export ---------- */
function inToast(text) {
  let el = $('#in-toast');
  if (!el) { el = document.createElement('div'); el.id = 'in-toast'; el.className = 'in-toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = text; el.hidden = false;
  clearTimeout(inToast.timer); inToast.timer = setTimeout(() => { el.hidden = true; }, 1800);
}
async function inClip(text, said) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } finally { ta.remove(); } }
  inToast(said || 'Copied');
}
function inTableRows(cur, only) {
  const D = inData(cur), cols = inCols();
  return [cols.map(c => c[1])].concat((only ? [only] : inSorted(D, false).concat(inSorted(D, true))).map(row => cols.map(c => inText(row, c[0]))));
}
function inSave(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type })), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
// The parts of a build that the build sites take: indices are the short codes before the first underscore.
function inBuild(p) {
  const b = p.build || {}, code = s => String(s).split('_')[0];
  return { ship: code(p.idx || p.si), upgrades: (b.up || []).filter(Boolean).map(code), skills: b.ski || [], signals: (b.sg || []).map(code), consumables: (b.co || []).map(code), name: 'replay_' + p.name };
}
function inShipTool(p) {
  const b = inBuild(p);
  return `https://shiptool.st/link?ship=${b.ship}${b.upgrades.length ? '&upgrades=' + b.upgrades.join(',') : ''}${b.skills.length ? '&skills=' + b.skills.join(',') : ''}${b.signals.length ? '&signals=' + b.signals.join(',') : ''}&utm_source=deck_log`;
}
const IN_NATION = { A: 'USA', B: 'UnitedKingdom', F: 'France', G: 'Germany', H: 'Netherlands', I: 'Italy', J: 'Japan', R: 'Russia', S: 'Spain', U: 'Commonwealth', V: 'PanAmerica', W: 'Europe', Z: 'PanAsia' };
async function inWowsSb(p, short) {
  const b = inBuild(p), base = 'https://app.wowssb.com/ship?shipIndexes=' + b.ship + '&build=';
  if (short) return base + [b.ship, '', b.upgrades.join(','), 'PCW001', b.skills.join(','), b.consumables.join(','), b.signals.join(','), 2, b.name].join(';');
  const json = JSON.stringify({ BuildName: b.name, ShipIndex: b.ship, Nation: IN_NATION[b.ship.charAt(1)] || '', Modules: [], Upgrades: b.upgrades, Captain: 'PCW001', Skills: b.skills, Consumables: b.consumables, Signals: b.signals, BuildVersion: 2 });
  const packed = new Uint8Array(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  let bin = ''; for (const x of packed) bin += String.fromCharCode(x);
  return base + btoa(bin).replace(/\//g, '%2F').replace(/\+/g, '%2B');
}
function inExportName(cur, ext) {
  const m = cur.raw.meta, me = cur.P.get(m.me);
  return [me ? inShip(me) : 'spectator', m.mapName, (m.common || {}).scenario_name || '', m.gameType || m.mode || '', m.date].filter(Boolean).join('_').replace(/[.: ]/g, '-').replace(/[\\/*?"<>|]/g, '') + '.' + ext;
}
// The toolkit's export shapes: one object per vehicle, with the same field names where Deck Log has the figure.
function inExport(cur, kind) {
  const a = cur.raw, m = a.meta, D = inData(cur), cls = { CV: 'AirCarrier', BB: 'Battleship', CA: 'Cruiser', DD: 'Destroyer', SS: 'Submarine' };
  const rows = D.rows, n = (o, k) => (o && o[k]) || 0, label = (kind, x) => buildLabel(GN.names, kind, x);
  if (kind === 'csv') {
    const head = ['player_name', 'player_clan', 'player_id', 'player_realm', 'index', 'ship_name', 'ship_nation', 'ship_class', 'ship_tier', 'is_test_ship', 'is_enemy', 'modules', 'abilities', 'captain_id', 'captain_skills', 'xp', 'raw_xp',
      'damage', 'ap', 'sap', 'he', 'he_secondaries', 'sap_secondaries', 'torps', 'deep_water_torps', 'fire', 'flooding', 'hits_ap', 'hits_sap', 'hits_he', 'hits_he_secondaries', 'hits_sap_secondaries', 'hits_ap_secondaries_manual',
      'hits_he_secondaries_manual', 'hits_sap_secondaries_manual', 'hits_torps', 'spotting_damage', 'potential_damage', 'potential_damage_artillery', 'potential_damage_torpedoes', 'potential_damage_planes',
      'received_damage', 'received_damage_ap', 'received_damage_sap', 'received_damage_he', 'received_damage_he_secondaries', 'received_damage_sap_secondaries', 'received_damage_torps',
      'received_damage_deep_water_torps', 'received_damage_fire', 'received_damage_flooding', 'fires_dealt', 'floods_dealt', 'citadels_dealt', 'crits_dealt', 'distance_traveled', 'kills', 'observed_damage',
      'observed_kills', 'skill_points_allocated', 'num_skills', 'highest_tier_skill', 'num_tier_1_skills', 'time_lived_secs', 'relation', 'division_label', 'personal_rating', 'personal_rating_category',
      'achievement_count', 'ribbon_count'];
    const body = rows.map(row => { const p = row.p, r = p.res, b = p.build || {}, dx = r && r.dx, hx = r && r.hx, rx = r && r.rx, vs = (r && r.vs) || [], tot = i => sum(vs, x => x[i] || 0), nine = o => o ? [n(o, 'main_ap'), n(o, 'main_cs'), n(o, 'main_he'), n(o, 'atba_he'), n(o, 'atba_cs'), n(o, 'tpd_normal'), n(o, 'tpd_deep'), n(o, 'fire'), n(o, 'flood')] : Array(9).fill('');
      return [p.name, p.clan, p.acc, m.realm || '', p.si, row.v.ship, IN_NATION[String(p.si).charAt(1)] || '', cls[p.cls] || p.cls, p.tier || '', false, row.rel === 'enemy', (b.up || []).filter(Boolean).map(x => label('up', x)).join(','), (b.co || []).map(x => label('co', x)).join(','), '',
        (b.sk || []).map(x => label('sk', x)).join(','), r ? r.bxp : '', r ? r.xp : '', r ? r.dmg : ''].concat(nine(dx), hx ? [n(hx, 'main_ap'), n(hx, 'main_cs'), n(hx, 'main_he'), n(hx, 'atba_he'), n(hx, 'atba_cs'), n(hx, 'atba_ap_manual'), n(hx, 'atba_he_manual'), n(hx, 'atba_cs_manual'), n(hx, 'tpd')] : Array(9).fill(''),
        [r ? r.spot : '', r ? r.pot : '', r && r.ag ? r.ag[0] : '', r && r.ag ? r.ag[1] : '', r && r.ag ? r.ag[2] : '', row.v.recv == null ? '' : row.v.recv], nine(rx), [r ? tot(3) : '', r ? tot(4) : '', r ? tot(5) : '', r ? tot(6) : '', r && r.dist != null ? r.dist : '', r ? r.kills : '', p.od == null ? '' : p.od,
          (a.deaths || []).filter(d => d[2] === p.e).length, row.sk ? row.sk.pts : '', row.sk ? row.sk.n : '', row.sk ? row.sk.hi : '', row.sk ? row.sk.t1 : '', row.v.life == null ? '' : Math.round(row.v.life), row.rel, row.div ? `(${row.div})` : '',
          row.pr ? row.pr.total : '', row.pr ? PR_BANDS[bandOf(row.pr.total)].name : '', r && r.ach ? r.ach.length : 0, r && r.rib ? Object.keys(r.rib).length : 0]); });
    return inSave(inExportName(cur, 'csv'), toCsv([head].concat(body)), 'text/csv');
  }
  const ver = String(m.ver || '').split(/[.,]/).map(Number);
  const vehicles = rows.map(row => { const p = row.p, r = p.res, b = p.build, nineObj = o => ({ ap: n(o, 'main_ap'), sap: n(o, 'main_cs'), he: n(o, 'main_he'), he_secondaries: n(o, 'atba_he'), sap_secondaries: n(o, 'atba_cs'), torps: n(o, 'tpd_normal'), deep_water_torps: n(o, 'tpd_deep'), fire: n(o, 'fire'), flooding: n(o, 'flood') });
    const vs = (r && r.vs) || [], tot = i => sum(vs, x => x[i] || 0), inter = {};
    for (const x of vs) { const q = cur.P.get(x[0]); if (q && q.acc) inter[q.acc] = { damage_dealt: x[1], damage_dealt_percentage: r.dmg ? x[1] / r.dmg * 100 : 0 }; }
    return { player: { db_id: p.acc, realm: m.realm || null, name: p.name, clan: p.clan, clan_color_rgb: p.cc != null ? p.cc : null, division_id: p.div || null, team_id: p.team, is_replay_perspective: p.e === m.me },
      index: p.si, name: row.v.ship, nation: IN_NATION[String(p.si).charAt(1)] || '', class: cls[p.cls] || p.cls, tier: p.tier, is_test_ship: false, is_enemy: row.rel === 'enemy',
      translated_build: b ? { modernization_slots: (b.up || []).map(x => x ? { name: label('up', x), game_params_name: x } : null), signals: (b.sg || []).map(x => ({ name: gameName(GN.names, 'sg', x) || label('sg', x), game_params_name: x })),
        abilities: (b.co || []).map(x => ({ name: label('co', x), game_params_name: x })), captain_skills: (b.sk || []).map(x => ({ internal_name: x, name: label('sk', x), point_cost: ((SKILL_GRID[p.cls] || {})[x] || [null])[0], learned: true })) } : null,
      server_results: r ? { xp: r.bxp, raw_xp: r.xp, damage: r.dmg, damage_details: nineObj(r.dx), damage_interactions: inter, hits_details: r.hx ? { ap: n(r.hx, 'main_ap'), sap: n(r.hx, 'main_cs'), he: n(r.hx, 'main_he'), he_secondaries: n(r.hx, 'atba_he'), sap_secondaries: n(r.hx, 'atba_cs'),
        ap_secondaries_manual: n(r.hx, 'atba_ap_manual'), he_secondaries_manual: n(r.hx, 'atba_he_manual'), sap_secondaries_manual: n(r.hx, 'atba_cs_manual'), torps: n(r.hx, 'tpd') } : null, spotting_damage: r.spot, potential_damage: r.pot,
        potential_damage_details: r.ag ? { artillery: r.ag[0], torpedoes: r.ag[1], planes: r.ag[2] } : null, received_damage: row.v.recv, received_damage_details: nineObj(r.rx), fires_dealt: tot(3), floods_dealt: tot(4), citadels_dealt: tot(5), crits_dealt: tot(6),
        distance_traveled: r.dist, kills: r.kills } : null,
      observed_results: { damage: p.od != null ? p.od : 0, kills: (a.deaths || []).filter(d => d[2] === p.e).length },
      skill_meta_info: row.sk ? { skill_points: row.sk.pts, num_skills: row.sk.n, highest_tier: row.sk.hi, num_tier_1_skills: row.sk.t1 } : null, time_lived_secs: row.v.life == null ? null : Math.round(row.v.life), relation: row.rel, division_label: row.div ? `(${row.div})` : null,
      achievements: ((r && r.ach) || []).map(x => ({ name: sbAward(x[0]), count: x[1] })), ribbons: Object.entries((r && r.rib) || {}).map(([k, c]) => ({ name: 'RIBBON_' + k, display_name: (SB_RIBBONS.find(x => x[0] === k) || [0, tidyName(k)])[1], count: c })),
      personal_rating: row.pr ? row.pr.total : null, personal_rating_category: row.pr ? PR_BANDS[bandOf(row.pr.total)].name : null, match_contribution: row.mc.total != null ? row.mc.total : null };
  });
  const doc = { vehicles, metadata: { map: m.mapName, game_mode: (m.common || {}).scenario_name || '', game_type: m.gameType || '', match_group: m.mode || '', version: { major: ver[0] || 0, minor: ver[1] || 0, patch: ver[2] || 0, build: ver[3] || null },
      played_duration: m.end - m.start, timestamp: m.date, battle_result: m.result ? (m.result === 'draw' ? { type: 'Draw' } : { type: m.result === 'win' ? 'Win' : 'Loss', team_id: m.winner }) : null },
    game_chat: inChatLines(cur).filter(c => c.p).map(c => ({ sender_db_id: c.p.acc, channel: c.ch, message: c.text })) };
  if (D.eco) doc.economics = { premium: D.eco.premium.replace(' Premium', ''), credits: D.eco.credits, experience: D.eco.experience };
  inSave(inExportName(cur, 'json'), JSON.stringify(doc), 'application/json');
}

/* ---------- hover card ---------- */
function inTipEl() {
  let el = $('#in-tip');
  if (!el) { el = document.createElement('div'); el.id = 'in-tip'; el.className = 'in-tip'; el.hidden = true; el.setAttribute('role', 'tooltip'); document.body.appendChild(el); }
  return el;
}
function inTipMove(e) {
  const cell = e.target.closest && e.target.closest('[data-tip]'), el = inTipEl(), cur = RP.cur;
    const menu = $('#in-menu');
  if (!cell || !cur || !spShows('score') || !cell.dataset.tip || (menu && !menu.hidden)) { if (!el.hidden) { el.hidden = true; IN.tipKey = ''; } return; }
  const tr = cell.closest('[data-e]'), D = inData(cur), k = cell.dataset.tip, key = k + ':' + (tr ? tr.dataset.e : '');
  if (key !== IN.tipKey) {
    const row = tr ? D.by.get(+tr.dataset.e) : D.by.get(cur.raw.meta.me);
    const html = k === 'eco' ? inEcoTip(D) : k === 'xp' ? (row ? inTip(cur, D, row, 'bxp') : '') : k === 'mypr' ? (row ? inTip(cur, D, row, 'pr') : '') : k === 'mymc' ? (row ? inTip(cur, D, row, 'mc') : '') : row ? inTip(cur, D, row, k) : '';
    IN.tipKey = key; el.innerHTML = html; el.hidden = !html;
  }
  if (el.hidden) return;
  const w = el.offsetWidth, h = el.offsetHeight;
  el.style.left = Math.max(4, Math.min(e.clientX + 14, window.innerWidth - w - 8)) + 'px';
  el.style.top = Math.max(4, e.clientY + 18 + h > window.innerHeight ? e.clientY - h - 10 : e.clientY + 18) + 'px';
}

/* ---------- wiring ---------- */
const inSaveCols = () => LS.set('inCols', IN.cols);
function inRedraw() { const cur = RP.cur; if (cur) cur.inD = null; render(); }
document.addEventListener('pointermove', inTipMove);
document.addEventListener('scroll', () => { const el = $('#in-tip'); if (el) { el.hidden = true; IN.tipKey = ''; } }, true);
document.addEventListener('contextmenu', e => {
  const cur = RP.cur;
  if (!cur || !spShows('score') || !e.target.closest) return;
  const head = e.target.closest('.in-sb thead'), tr = e.target.closest('.in-sb tr[data-e]');
  if (!head && !tr) return;
  e.preventDefault(); inTipEl().hidden = true;
  if (head) return inMenuShow(inColMenu(), e.clientX, e.clientY);
  const row = inData(cur).by.get(+tr.dataset.e), cell = e.target.closest('td'), idx = cell ? [...tr.children].indexOf(cell) : -1, col = inCols()[idx];
  if (row) inMenuShow(inRowMenu(cur, row, col ? col[0] : ''), e.clientX, e.clientY);
});
document.addEventListener('pointerdown', e => { const el = $('#in-menu'); if (el && !el.hidden && !el.contains(e.target)) inMenuHide(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') inMenuHide(); });
document.addEventListener('submit', e => {
  const f = e.target.closest && e.target.closest('.in-ask');
  if (!f) return;
  e.preventDefault();
  const cur = RP.cur, row = cur && inData(cur).by.get(+f.dataset.e), text = String(new FormData(f).get('v') || '').trim();
  if (!row) return inMenuHide();
  if (f.dataset.kind === 'nick') { const k = inNickKey(row.p); if (text) IN.nick[k] = text.slice(0, 40); else delete IN.nick[k]; LS.set('inNick', IN.nick); }
  else mtSaveNote(row.p.name, text);
  inMenuHide(); inRedraw();
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset && t.dataset.incol) { const c = IN.cols.find(x => x[0] === t.dataset.incol); if (c) { c[1] = t.checked; inSaveCols(); render(); } }
  else if (t.dataset && t.dataset.tlk) { if (t.checked) IN.tlOff.delete(t.dataset.tlk); else IN.tlOff.add(t.dataset.tlk); LS.set('inTlOff', [...IN.tlOff]); const el = $('#in-tl'); if (el && RP.cur) el.innerHTML = inTimelineRows(RP.cur, inData(RP.cur)); }
});
document.addEventListener('input', e => { if (e.target.id === 'in-tlq' && RP.cur) { IN.tlQ = e.target.value; const el = $('#in-tl'); if (el) el.innerHTML = inTimelineRows(RP.cur, inData(RP.cur)); } });
// dragging a heading onto another moves its column there
document.addEventListener('dragstart', e => { const th = e.target.closest && e.target.closest('.in-sb th[data-col]'); if (th) { IN.drag = th.dataset.col; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', IN.drag); } });
document.addEventListener('dragover', e => { if (IN.drag && e.target.closest && e.target.closest('.in-sb th[data-col]')) e.preventDefault(); });
document.addEventListener('dragend', () => { IN.drag = ''; });
document.addEventListener('drop', e => {
  const th = IN.drag && e.target.closest && e.target.closest('.in-sb th[data-col]');
  if (!th) return;
  e.preventDefault(); e.stopPropagation();
  const from = IN.cols.findIndex(c => c[0] === IN.drag), to = IN.cols.findIndex(c => c[0] === th.dataset.col);
  IN.drag = '';
  if (from < 0 || to < 0 || from === to) return;
  IN.cols.splice(to, 0, IN.cols.splice(from, 1)[0]); inSaveCols(); render();
}, true);
document.addEventListener('click', async e => {
  const t = e.target.closest && e.target.closest('[data-act^="in-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v, cur = RP.cur;
  if (!cur) return;
  const D = inData(cur), row = t.dataset.e ? D.by.get(+t.dataset.e) : null, box = t.getBoundingClientRect(), inMenu = !!t.closest('#in-menu');
  if (act === 'in-open') { if (e.target.closest('button,a,input')) return; IN.open = +v; IN.shut = false; if (IN.panel) { IN.panel = ''; LS.set('inPanel', ''); render(); return; } plMark(act, v); inSideDraw(); return; }
  if (act === 'in-x') { if (IN.panel) { IN.panel = ''; LS.set('inPanel', ''); render(); } else { IN.shut = true; inSideDraw(); const back = $('#app tr[data-act="in-open"][aria-current="true"]'); if (back) back.focus({ preventScroll: true }); } return; }
  if (act === 'in-exp') return inMenuShow(`<div class="in-menu-h">Export</div><button data-act="in-copy" data-v="tsv">Copy Table</button><button data-act="in-copy" data-v="md">Copy Table as Markdown</button><hr><button data-act="in-export" data-v="json">Save Results as JSON</button><button data-act="in-export" data-v="csv">Save Results as CSV</button>`, box.left, box.bottom + 4);
  if (act === 'in-sort') { const s = IN.sort; IN.sort = !s || s.k !== v ? { k: v, d: v === 'name' || v === 'ship' ? 1 : -1 } : (s.d < 0) === (v !== 'name' && v !== 'ship') ? { k: v, d: -s.d } : null; LS.set('inSort', IN.sort); render(); return; }
  if (act === 'in-panel') { IN.panel = IN.panel === v ? '' : v; LS.set('inPanel', IN.panel); render(); return; }
  if (act === 'in-menu') { const r = D.by.get(+v); if (r) inMenuShow(inRowMenu(cur, r, ''), box.left, box.bottom + 4); return; }
  if (act === 'in-colreset') { IN.cols = IN_COLS.map(c => [c[0], !!c[2]]); IN.sort = null; inSaveCols(); LS.set('inSort', null); inMenuHide(); render(); return; }
  if (act === 'in-tlall') { IN.tlOff = new Set(v === '1' ? [] : TL_KINDS.map(k => k[0])); LS.set('inTlOff', [...IN.tlOff]); inSideDraw(); return; }
  if (act === 'in-seek') { RP.t = Math.max(cur.raw.meta.start, +v - 2); RP.playing = false; RP.btab = 'replay'; LS.set('rpBtab', 'replay'); render(); frTop(); return; }
  if (act === 'in-copy') { const rows = inTableRows(cur); inMenuHide(); return inClip(v === 'md' ? toMarkdown(rows) : toTsv(rows), 'Table copied'); }
  if (act === 'in-export') { inMenuHide(); return inExport(cur, v); }
  if (act === 'in-chatcopy') return inClip(inChatText(cur), 'Chat copied');
  if (act === 'in-chatsave') return inSave(inExportName(cur, 'txt').replace(/\.txt$/, '_chat.txt'), inChatText(cur), 'text/plain');
  if (act === 'in-tlcopy') return inClip(inTimelineShown(cur, D).map(x => inTlLine(cur.raw.meta, x)).join('\n'), 'Timeline copied');
  if (!row) return;
  const at = inMenu ? $('#in-menu').getBoundingClientRect() : box;
  if (act === 'in-copyrow') { const rows = inTableRows(cur, row); inMenuHide(); return inClip(v === 'md' ? toMarkdown(rows) : toTsv(rows), 'Row copied'); }
  if (act === 'in-copycell') { inMenuHide(); return inClip(inText(row, v), 'Cell copied'); }
  if (act === 'in-nick') return inAsk(row.p.e, 'nick', 'Nickname for ' + esc(row.p.name), IN.nick[inNickKey(row.p)] || '', at.left, at.top);
  if (act === 'in-nickclear') { delete IN.nick[inNickKey(row.p)]; LS.set('inNick', IN.nick); inMenuHide(); return inRedraw(); }
  if (act === 'in-note') return inAsk(row.p.e, 'note', 'Note on ' + esc(row.p.name), (typeof MT !== 'undefined' && MT.notes[mtId(row.p.name)]) || '', at.left, at.top);
  if (act === 'in-player') { inMenuHide(); const region = String(cur.raw.meta.realm || state.region).toLowerCase(); return openPlayer(REGIONS[region] ? region : state.region, row.p.acc, row.p.name); }
  if (act === 'in-link') {
    inMenuHide();
    if (v === 'numbers') return window.open(`https://${IN_HOSTS[String(cur.raw.meta.realm || state.region).toLowerCase()] || IN_HOSTS.eu}/player/${row.p.acc},${encodeURIComponent(row.p.name)}`);
    if (v === 'shiptool') return window.open(inShipTool(row.p));
    if (v === 'wowssb') return window.open(await inWowsSb(row.p, false));
    return inClip(await inWowsSb(row.p, v === 'short'), 'Build link copied');
  }
});
