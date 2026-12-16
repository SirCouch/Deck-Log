'use strict';
/* Deck Log: the Replay tab, the battle played back on the map in the manner of the WoWs Toolkit
   replay renderer (landaire/wows-toolkit, MIT): score bar and clock, capture areas with their
   progress, smoke, aircraft, consumables in use, where guns point, trails, shells by ammunition,
   torpedoes, kill feed, chat, the result, team advantage, transport controls with keys, zoom and
   pan, a menu per ship and drawing tools. It reads the format 7 summary; older battles show what
   they have. Loaded after replays.js and inspect.js. */
// [key, label, on by default]: the toolkit's display toggles, in its order
const RV_OPTS = [['hp', 'HP Bars', 1], ['tracers', 'Tracers', 1], ['torps', 'Torpedoes', 1], ['planes', 'Planes', 1], ['smoke', 'Smoke', 1], ['cons', 'Consumables', 1], ['caps', 'Capture Points', 1],
  ['names', 'Player Names', 1], ['ships', 'Ship Names', 0], ['dead', 'Dead Ships', 1], ['aim', 'Camera Direction', 1], ['score', 'Score', 1], ['timer', 'Timer', 1], ['feed', 'Kill Feed', 1], ['chat', 'Chat', 1],
  ['result', 'Battle Result', 1], ['heat', 'Heat Trail', 0], ['speed', 'Speed Trails', 0], ['adv', 'Team Advantage', 1], ['rosters', 'Team Rosters', 1], ['sight', 'Sightlines', 0]];
const RV_SPEEDS = [1, 5, 10, 20, 40, 60];
const RV_TOOLS = [['', 'Select'], ['arrow', 'Arrow'], ['free', 'Freehand'], ['line', 'Line'], ['circle', 'Circle'], ['rect', 'Rectangle'], ['tri', 'Triangle'], ['measure', 'Measurement'], ['ship', 'Ship'], ['erase', 'Eraser']];
const RV_COLORS = ['#FFD700', '#FF5A36', '#4CE8AA', '#5AA6FF', '#FFFFFF', '#111111'];
const RV_CONS = { rls: 'RADAR', sonar: 'HYDRO', hydrophone: 'PHONE', smokeGenerator: 'SMOKE', crashCrew: 'DCP', regenCrew: 'HEAL', speedBoosters: 'SPEED', airDefenseDisp: 'DFAA', artilleryBoosters: 'RELOAD',
  torpedoReloader: 'TORP', scout: 'SPOT', fighter: 'FTR', callFighters: 'FTR', submarineLocator: 'SUBLOC', fastRudders: 'RUDDER', depthCharges: 'DC', regenerateHealth: 'HEAL', healForsage: 'COOL' };
const RV = { opt: Object.assign(Object.fromEntries(RV_OPTS.map(o => [o[0], !!o[2]])), LS.get('rvOpt', {})), zoom: 1, cx: 500, cy: 500, tool: '', color: RV_COLORS[0], width: 3, shapes: [], draft: null, pan: null,
  trails: new Set(), panel: ['events', 'display', 'draw', ''].includes(LS.get('rvPanel', 'events')) ? LS.get('rvPanel', 'events') : 'events', ev: null, evFor: null, heat: new Map(), ranges: new Map() };
// Ship ranges from the game install (game/params.json, read by the desktop shell from GameParams.data):
// asked for when the Replay tab first opens, since the first read after a game update takes a few seconds.
const GP = { found: false, done: false, job: null, ships: {}, mods: {}, skills: {}, shells: {} };
const RV_SPECIES = { BB: 'Battleship', CA: 'Cruiser', DD: 'Destroyer', CV: 'AirCarrier', SS: 'Submarine' };
// [key, label, colour, dashed]: the range circles of the toolkit, in its colours
const RV_RANGES = [['det', 'Detection Range', 'rgb(135,206,235)', 1], ['mb', 'Main Battery Range', 'rgb(180,180,180)', 0], ['sec', 'Secondary Range', 'rgb(255,165,0)', 0], ['torp', 'Torpedo Range', 'rgb(0,200,200)', 0],
  ['radar', 'Radar Range', 'rgb(255,255,100)', 0], ['hydro', 'Hydro Range', 'rgb(100,255,100)', 0]];
// consumable type -> [friendly, enemy] colour of the circle drawn while it is in use
const RV_CIRCLES = { rls: ['rgb(40,80,200)', 'rgb(180,40,50)'], sonar: ['rgb(40,180,170)', 'rgb(200,90,30)'], hydrophone: ['rgb(70,110,180)', 'rgb(170,70,50)'], submarineLocator: ['rgb(60,60,190)', 'rgb(160,30,60)'] };
function gpLoad() {
  if (GP.job) return;
  GP.job = (async () => {
    try { const res = await fetch('game/params.json', { cache: 'no-store' }), j = res.ok ? await res.json() : null; if (j && j.found && j.ships) { Object.assign(GP, { found: true, ships: j.ships, mods: j.mods || {}, skills: j.skills || {}, shells: j.shells || {} }); if (rvOn()) rpShowTime(); } }
    catch (e) { /* no install: no circles */ }
    GP.done = true;
    arRefresh();
  })();
}
// A ship's ranges in metres with its upgrades and captain skills applied, as the toolkit does: detection
// by the concealment modifiers, guns and secondaries by their range modifiers; torpedoes, radar and hydro as they are.
function rvRanges(p) {
  const s = GP.ships[p.ship];
  if (!s) return null;
  const sp = RV_SPECIES[p.cls], b = p.build || {};
  const coef = k => { let c = 1; for (const [list, table] of [[b.up, GP.mods], [b.sk, GP.skills]]) for (const n of list || []) { const v = table[n] && table[n][k]; c *= typeof v === 'number' ? v : v && typeof v[sp] === 'number' ? v[sp] : 1; } return c; };
  return { det: s.det ? s.det * 1000 * coef('vis') : null, mb: s.mb ? s.mb * coef('gm') : null, sec: s.sec ? s.sec * coef('gs') : null, torp: s.torp || null, radar: (s.cr && s.cr.rls) || null, hydro: (s.cr && s.cr.sonar) || null, cr: s.cr || {} };
}
if (!RV_SPEEDS.includes(RP.speed)) RP.speed = 20;
const rvT = cur => (RP.t != null ? RP.t : cur.raw.meta.end);
const rvClock = (m, t) => `${clockOf(Math.max(0, t - m.start))} / ${clockOf(m.end - m.start)}`;
const rvKind = (cur, p) => { const m = cur.raw.meta, me = cur.P.get(m.me); return p.e === m.me ? 'self' : p.team !== m.myTeam ? 'enemy' : me && me.div > 0 && p.div === me.div ? 'mate' : 'ally'; };
const rvEvents = cur => { if (RV.evFor !== cur) { RV.evFor = cur; RV.ev = matchTimeline(cur.raw, inShip); RV.heat = new Map(); } return RV.ev; };
// the last fix at or before t, however old: [x, z, yaw, age in seconds]
function rvLast(tr, t) {
  const n = tr.length >> 2;
  if (!n || tr[0] > t) return null;
  let lo = 0, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tr[mid * 4] <= t) lo = mid; else hi = mid - 1; }
  return [tr[lo * 4 + 1], tr[lo * 4 + 2], tr[lo * 4 + 3], t - tr[lo * 4]];
}

/* ---------- the map at one moment ---------- */
function rvNow(cur, t) {
  const a = cur.raw, m = a.meta, W = rpSize(cur), X = x => (x / W + 0.5) * 1000, Y = z => (0.5 - z / W) * 1000, f1 = v => v.toFixed(1), o = RV.opt, k = 1 / Math.sqrt(RV.zoom), U = 1000 / W;
  const me = cur.P.get(m.me), st = a.capT || a.score ? battleState(a, t) : null;
  let h = '';
  if (o.caps) for (const c of st ? st.caps : (a.caps || []).map((c, i) => ({ x: c[0], z: c[1], r: c[2], owner: -1, invader: -1, progress: 0, i, type: 0 }))) {
    const x = X(c.x), y = Y(c.z), r = c.r * U, side = c.owner < 0 ? 'none' : c.owner === m.myTeam ? 'ally' : 'enemy', inv = c.invader === m.myTeam ? 'ally' : 'enemy';
    h += `<circle class="rv-cap ${side}${c.both ? ' both' : ''}" cx="${f1(x)}" cy="${f1(y)}" r="${f1(r)}"/>`;
    if (c.has && c.invader >= 0 && c.progress > 0) {            // the part already captured, as a pie from twelve o'clock
      const ang = Math.min(0.9999, c.progress) * 2 * Math.PI, ex = x + r * Math.sin(ang), ey = y - r * Math.cos(ang);
      h += `<path class="rv-capp ${inv}" d="M${f1(x)} ${f1(y)}L${f1(x)} ${f1(y - r)}A${f1(r)} ${f1(r)} 0 ${ang > Math.PI ? 1 : 0} 1 ${f1(ex)} ${f1(ey)}Z"/>`;
    }
    h += `<text class="rv-capl ${side}" x="${f1(x)}" y="${f1(y + 9 * k)}" text-anchor="middle" font-size="${f1(26 * k)}">${[2, 3, 5].includes(c.type) ? '⚑' : String.fromCharCode(65 + c.i)}</text>`;
  }
  if (o.smoke) for (const s of a.smoke || []) {
    if (s[2] > t || s[1] < t) continue;
    let at = -1;
    for (let i = 2; i < s.length; i += 2 + s[i + 1] * 2) { if (s[i] > t) break; at = i; }
    if (at < 0) continue;
    for (let j = 0; j < s[at + 1]; j++) h += `<circle class="rv-smoke" cx="${f1(X(s[at + 2 + j * 2]))}" cy="${f1(Y(s[at + 3 + j * 2]))}" r="${f1(s[0] * U)}"/>`;
  }
  // trails: the whole way so far (heat), the last half minute (speed), or all of it for ships picked from their menu
  if (o.heat || o.speed || RV.trails.size) for (const p of a.players) {
    const tr = a.tracks[p.e] || [], whole = o.heat || RV.trails.has(p.e), from = whole ? -1 : t - 30;
    if (!whole && !o.speed) continue;
    let d = '', last = -99;
    for (let i = 0; i < tr.length && tr[i] <= t; i += 4) { if (tr[i] < from) continue; d += (tr[i] - last > 8 ? 'M' : 'L') + f1(X(tr[i + 1])) + ' ' + f1(Y(tr[i + 2])); last = tr[i]; }
    if (d) h += `<path class="rv-trail ${rvKind(cur, p)}${RV.trails.has(p.e) ? ' pick' : o.heat ? ' heat' : ''}" d="${d}" stroke-width="${f1((RV.trails.has(p.e) ? 2.5 : o.heat ? 5 : 2) * k)}"/>`;
  }
  const myPos = o.sight && me && !(me.died != null && t > me.died) ? rpPosLerp(a.tracks[me.e] || [], t, 6) : null, mp = rpMapOf(cur);
  const ring = spRing();                                     // side by side, linked: the player picked on the other side
  const ships = [];
  for (const p of a.players) {
    const tr = a.tracks[p.e] || [], dead = p.died != null && t > p.died, kind = rvKind(cur, p);
    if (dead) { const q = rvLast(tr, p.died + 1); if (q && p.e === ring) h += `<circle class="rv-ring" cx="${f1(X(q[0]))}" cy="${f1(Y(q[1]))}" r="${f1(27 * k)}" stroke-width="${f1(2.5 * k)}"><title>Picked on the other side</title></circle>`; if (q && o.dead) h += `<path class="rv-wreck ${kind}" d="M-8 -8L8 8M8 -8L-8 8" transform="translate(${f1(X(q[0]))} ${f1(Y(q[1]))}) scale(${f1(k)})"><title>${esc(p.name)} was destroyed here</title></path>`; continue; }
    let q = rpPosLerp(tr, t, 6), seen = true;
    if (!q) { q = rvLast(tr, t); seen = false; if (!q) continue; }
    ships.push({ p, q, seen, kind, x: X(q[0]), y: Y(q[1]) });
  }
  if (myPos && mp) for (const s of ships) if (s.kind === 'enemy' && s.seen) h += `<path class="sight${landBetween(mp, W, myPos, s.q) ? ' blocked' : ''}" d="M${f1(X(myPos[0]))} ${f1(Y(myPos[1]))}L${f1(s.x)} ${f1(s.y)}"/>`;
  const active = new Map();
  if (o.cons) for (const c of a.cons || []) { if (c[0] > t) break; if (c[0] + Math.max(1.5, c[3]) >= t) { const l = active.get(c[1]) || []; l.push(c); active.set(c[1], l); } }
  if (GP.found) for (const s of ships) {                     // radar, hydro and hydrophone in use, and the range circles picked from a ship's menu
    if (!s.seen) continue;
    const R = rvRanges(s.p), picked = RV.ranges.get(s.p.e);
    if (!R) continue;
    for (const c of active.get(s.p.e) || []) { const col = RV_CIRCLES[c[2]], m = R.cr[c[2]]; if (col && m) h += `<circle class="rv-conc" cx="${f1(s.x)}" cy="${f1(s.y)}" r="${f1(m / 30 * U)}" fill="${col[s.kind === 'enemy' ? 1 : 0]}" stroke="${col[s.kind === 'enemy' ? 1 : 0]}"/>`; }
    if (picked) for (const [key, , col, dashed] of RV_RANGES) { const m = picked.has(key) && R[key]; if (m) h += `<circle class="rv-range${dashed ? ' dash' : ''}" cx="${f1(s.x)}" cy="${f1(s.y)}" r="${f1(m / 30 * U)}" stroke="${col}"/><text class="rv-rangel" x="${f1(s.x)}" y="${f1(s.y - m / 30 * U - 4 * k)}" text-anchor="middle" font-size="${f1(11 * k)}" fill="${col}">${(m / 1000).toFixed(1)} km</text>`; }
  }
  if (o.aim) for (const s of ships) {                        // where the guns point: a wedge from the ship
    const deg = s.seen ? seriesAt(a.aim && a.aim[s.p.e], t, -1) : -1;
    if (deg == null || deg < 0) continue;
    const r = 70 * k, w = 9 * Math.PI / 180, b = deg * Math.PI / 180, px = ang => f1(s.x + r * Math.sin(ang)) + ' ' + f1(s.y - r * Math.cos(ang));
    h += `<path class="rv-aim ${s.kind}" d="M${f1(s.x)} ${f1(s.y)}L${px(b - w)}A${f1(r)} ${f1(r)} 0 0 1 ${px(b + w)}Z"/>`;
  }
  if (o.tracers || o.torps) h += rvFire(cur, t, X, Y, k);
  if (o.planes) for (const s of a.planes || []) {
    if (s[4] > t || s[3] < t) continue;
    let i = 4;
    while (i + 3 < s.length && s[i + 3] <= t) i += 3;
    const n = i + 3 < s.length ? i + 3 : i, f = n > i ? (t - s[i]) / (s[n] - s[i]) : 0, x = s[i + 1] + (s[n + 1] - s[i + 1]) * f, z = s[i + 2] + (s[n + 2] - s[i + 2]) * f;
    const hdg = n > i ? Math.atan2(s[n + 1] - s[i + 1], s[n + 2] - s[i + 2]) * 180 / Math.PI : 0, owner = cur.P.get(s[0]);
    h += `<path class="rv-plane ${s[1] === m.myTeam ? 'ally' : 'enemy'}" d="M0 -9L7 6L0 2L-7 6Z" transform="translate(${f1(X(x))} ${f1(Y(z))}) rotate(${f1(hdg)}) scale(${f1(k)})"><title>Aircraft${owner ? ' of ' + esc(owner.name) : ''}</title></path>`;
  }
  for (const s of ships) {
    const p = s.p, x = f1(s.x), y = f1(s.y), vis = s.seen && s.kind === 'enemy' ? seriesAt(a.vis && a.vis[p.e], t, 0) : 0, fire = s.seen ? seriesAt(a.burn && a.burn[p.e], t, 0) : 0;
    if (p.e === ring) h += `<circle class="rv-ring" cx="${x}" cy="${y}" r="${f1(27 * k)}" stroke-width="${f1(2.5 * k)}"><title>Picked on the other side</title></circle>`;
    h += `<path class="rv-hull ${s.kind}${s.seen ? '' : ' lost'}${vis ? ' spotted' : ''}" data-ship="${p.e}" d="M0 -15L9 11L0 6L-9 11Z" transform="translate(${x} ${y}) rotate(${f1(s.q[2])}) scale(${f1(k)})"><title>${esc(p.name)}, ${esc(pship(p))}${s.seen ? '' : ', last seen ' + Math.round(s.q[3]) + ' s ago'}</title></path>`;
    if (!s.seen) continue;
    let ty = s.y - 20 * k;
    const hp = o.hp ? rpHealthAt(cur, p, t) : null;
    if (hp != null) { const w = 38 * k; h += `<rect class="rv-hpb" x="${f1(s.x - w / 2)}" y="${f1(ty)}" width="${f1(w)}" height="${f1(4 * k)}"/><rect class="rv-hp ${hp > 0.66 ? 'hi' : hp > 0.33 ? 'mid' : 'lo'}" x="${f1(s.x - w / 2)}" y="${f1(ty)}" width="${f1(w * hp)}" height="${f1(4 * k)}"/>`; ty -= 4 * k; }
    const label = [o.names ? inName(p) : '', o.ships ? inShip(p) : ''].filter(Boolean).join(' · ');
    if (label) h += `<text class="rv-tag ${s.kind}" x="${x}" y="${f1(ty)}" text-anchor="middle" font-size="${f1(13 * k)}">${fire ? '<tspan class="rv-fire">▲ </tspan>' : ''}${esc(label)}</text>`;
    const on = active.get(p.e);
    if (on) h += `<text class="rv-con" x="${x}" y="${f1(s.y + 26 * k)}" text-anchor="middle" font-size="${f1(11 * k)}">${on.map(c => RV_CONS[c[2]] || '').filter(Boolean).join(' ')}</text>`;
  }
  return h;
}
// Shells in flight, coloured at the tip by ammunition, and torpedoes with their wakes.
function rvFire(cur, t, X, Y, k) {
  const f1 = v => v.toFixed(1), m = cur.raw.meta, side = o => ((cur.P.get(o) || {}).team === m.myTeam ? 'ally' : 'enemy');
  let h = '';
  if (RV.opt.torps) for (const tp of cur.T) {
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
    if (!done) h += `<path class="rv-wake ${c}" d="${d}" stroke-width="${f1(1.6 * k)}"/><circle class="rv-torp ${c}" cx="${cx}" cy="${cy}" r="${f1(4 * k)}"/>`;
    else if (tp.kind === 3) h += `<path class="rv-boom ${c}" d="M-9 0h18m-9 -9v18m-6 -15l12 12m0 -12l-12 12" transform="translate(${cx} ${cy}) scale(${f1(k)})"/>`;
  }
  if (RV.opt.tracers) {
    const F = cur.F, from = t - cur.flight - 2;
    let lo = 0, hi = F.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (F[mid].t < from) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < F.length && F[i].t <= t; i++) {
      const s = F[i];
      if (t > s.t1) continue;
      const x0 = X(s.ox), y0 = Y(s.oz), x1 = X(s.lx), y1 = Y(s.lz), len = Math.hypot(x1 - x0, y1 - y0) || 1, f = (t - s.t) / (s.t1 - s.t), g = Math.max(0, f - (s.sec ? 10 : 22) * k / len), tip = Math.max(g, f - 6 * k / len);
      const pt = v => f1(x0 + (x1 - x0) * v) + ' ' + f1(y0 + (y1 - y0) * v);
      h += `<path class="rv-shell ${side(s.o)}${s.sec ? ' sec' : ''}" d="M${pt(g)}L${pt(f)}" stroke-width="${f1((s.sec ? 1.6 : 3) * k)}"/>${s.sec ? '' : `<path class="rv-tip ${s.ap ? 'ap' : 'he'}" d="M${pt(tip)}L${pt(f)}" stroke-width="${f1(3 * k)}"/>`}`;
    }
  }
  return h;
}

/* ---------- what lies over the map: score, clock, advantage, kill feed, chat, the result ---------- */
function rvOverlay(cur, t) {
  const a = cur.raw, m = a.meta, o = RV.opt, st = a.score || a.capT ? battleState(a, t) : null, other = [...new Set(a.players.map(p => p.team))].find(x => x !== m.myTeam);
  let top = '';
  if (st && (o.score || o.timer || o.adv)) {
    const rules = { win: m.winScore || 1000, reward: m.hold ? m.hold[0] : 3, period: m.hold ? m.hold[1] : 5 }, A = st.teams.get(m.myTeam), E = st.teams.get(other);
    const adv = A && E ? teamAdvantage(A, E, rules, st.left) : null, sa = (A && A.score) || 0, se = (E && E.score) || 0;
    const ttw = i => adv && adv.pps[i] > 0 && [sa, se][i] < rules.win ? clockOf(Math.ceil((rules.win - [sa, se][i]) / adv.pps[i])) : '';
    if (o.score) top += `<div class="rv-score"><span class="ally" style="width:${Math.min(50, sa / rules.win * 50).toFixed(1)}%"></span><span class="enemy" style="width:${Math.min(50, se / rules.win * 50).toFixed(1)}%"></span>
      <b class="l">${sa}${ttw(0) ? ` <small>wins in ${ttw(0)}</small>` : ''}</b><b class="r">${ttw(1) ? `<small>wins in ${ttw(1)}</small> ` : ''}${se}</b></div>`;
    if (o.timer) top += `<div class="rv-timer">${st.left != null ? clockOf(Math.ceil(st.left)) : ''} <small>${clockOf(Math.max(0, t - m.start))} played</small></div>`;
    if (o.adv && adv && adv.level) top += `<div class="rv-adv ${adv.team === 0 ? 'ally' : 'enemy'}" title="Score ${adv.parts.score.map(v => v.toFixed(1)).join(' : ')}, fleet ${adv.parts.fleet.map(v => v.toFixed(1)).join(' : ')}, threat ${adv.parts.threat.map(v => v.toFixed(1)).join(' : ')}">${adv.level} advantage: ${adv.team === 0 ? 'allies' : 'enemies'}</div>`;
  } else if (o.timer) top += `<div class="rv-timer">${clockOf(Math.max(0, t - m.start))} <small>played</small></div>`;
  let feed = '';
  if (o.feed) feed = (a.deaths || []).filter(d => d[0] <= t && t - d[0] <= 10).slice(-5).map(d => { const v = cur.P.get(d[1]), kl = cur.P.get(d[2]);
    return `<p><b class="${kl ? rvKind(cur, kl) : ''}">${kl ? esc(inName(kl)) + ' <small>' + esc(inShip(kl)) + '</small>' : 'Unknown'}</b> <i>${esc(sbCause(d[3])) || 'destroyed'}</i> <b class="${v ? rvKind(cur, v) : ''}">${v ? esc(inName(v)) + ' <small>' + esc(inShip(v)) + '</small>' : 'a ship'}</b></p>`; }).join('');
  let chat = '';
  if (o.chat) chat = (a.chat || []).filter(c => c[0] <= t && t - c[0] <= 35).slice(-10).map(c => { const p = cur.P.get(c[1]);
    return `<p${t - c[0] > 30 ? ` style="opacity:${(1 - (t - c[0] - 30) / 5).toFixed(2)}"` : ''}><b class="${p ? rvKind(cur, p) : ''}">${p ? esc(inName(p)) : 'Unknown'}</b>: ${esc(c[3])}</p>`; }).join('');
  const done = o.result && m.result && t >= m.end - 0.5 ? `<div class="rv-result ${m.result}">${m.result === 'win' ? 'Victory' : m.result === 'loss' ? 'Defeat' : 'Draw'}</div>` : '';
  return `<div class="rv-top">${top}</div><div class="rv-feed">${feed}</div><div class="rv-chat">${chat}</div>${done}`;
}
let rvOverShown = '';
function rvShowOverlay() {
  const cur = RP.cur, el = $('#rv-over');
  if (!cur || !el) return;
  const h = rvOverlay(cur, rvT(cur));
  if (h !== rvOverShown || !el.firstChild) { rvOverShown = h; el.innerHTML = h; }
  const ck = $('#rp-clock'); if (ck) ck.textContent = rvClock(cur.raw.meta, rvT(cur));
}

/* ---------- drawings on the map ---------- */
function rvShape(s, i, k) {
  const f1 = v => v.toFixed(1), a = s.pts[0], b = s.pts[s.pts.length - 1], at = ` data-shape="${i}" stroke="${s.color}" stroke-width="${f1(s.w * k)}"`, cls = 'rv-draw';
  if (s.type === 'free') return `<path class="${cls}"${at} fill="none" d="${s.pts.map((p, j) => (j ? 'L' : 'M') + f1(p[0]) + ' ' + f1(p[1])).join('')}"/>`;
  if (s.type === 'ship') return `<path class="${cls} fill" data-shape="${i}" fill="${s.color}" d="M0 -15L9 11L0 6L-9 11Z" transform="translate(${f1(a[0])} ${f1(a[1])}) scale(${f1(1.2 * k)})"/>`;
  if (s.type === 'circle') return `<circle class="${cls}"${at} fill="none" cx="${f1(a[0])}" cy="${f1(a[1])}" r="${f1(Math.hypot(b[0] - a[0], b[1] - a[1]))}"/>`;
  if (s.type === 'rect') return `<rect class="${cls}"${at} fill="none" x="${f1(Math.min(a[0], b[0]))}" y="${f1(Math.min(a[1], b[1]))}" width="${f1(Math.abs(b[0] - a[0]))}" height="${f1(Math.abs(b[1] - a[1]))}"/>`;
  if (s.type === 'tri') return `<path class="${cls}"${at} fill="none" d="M${f1((a[0] + b[0]) / 2)} ${f1(a[1])}L${f1(b[0])} ${f1(b[1])}L${f1(a[0])} ${f1(b[1])}Z"/>`;
  const line = `<path class="${cls}"${at} fill="none" d="M${f1(a[0])} ${f1(a[1])}L${f1(b[0])} ${f1(b[1])}"/>`, len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
  if (s.type === 'arrow') { const h = Math.min(len, 16 * k + s.w * k * 2); return line + `<path class="${cls} fill" data-shape="${i}" fill="${s.color}" d="M${f1(b[0])} ${f1(b[1])}L${f1(b[0] - ux * h - uy * h * 0.45)} ${f1(b[1] - uy * h + ux * h * 0.45)}L${f1(b[0] - ux * h + uy * h * 0.45)} ${f1(b[1] - uy * h - ux * h * 0.45)}Z"/>`; }
  if (s.type === 'measure') {                                  // a ruler: a tick every half kilometre and the length
    const W = RP.cur ? rpSize(RP.cur) : 1000, per = 1000 / W / 0.03 * 0.5, km = len / (1000 / W) * 0.03;
    let ticks = '';
    for (let d = per; d < len; d += per) ticks += `M${f1(a[0] + ux * d - uy * 5 * k)} ${f1(a[1] + uy * d + ux * 5 * k)}L${f1(a[0] + ux * d + uy * 5 * k)} ${f1(a[1] + uy * d - ux * 5 * k)}`;
    return line + `<path class="${cls}"${at} fill="none" d="${ticks}"/><text class="rv-ruler" x="${f1(b[0] + 8 * k)}" y="${f1(b[1] - 8 * k)}" font-size="${f1(15 * k)}" fill="${s.color}">${km.toFixed(2)} km</text>`;
  }
  return line;
}
function rvShowDraw() {
  const g = $('#rv-draw'), k = 1 / Math.sqrt(RV.zoom);
  if (g) g.innerHTML = RV.shapes.concat(RV.draft ? [RV.draft] : []).map((s, i) => rvShape(s, i, k)).join('');
}
function rvView() { const s = 1000 / RV.zoom; RV.cx = Math.min(1000 - s / 2, Math.max(s / 2, RV.cx)); RV.cy = Math.min(1000 - s / 2, Math.max(s / 2, RV.cy)); return `${(RV.cx - s / 2).toFixed(1)} ${(RV.cy - s / 2).toFixed(1)} ${s.toFixed(1)} ${s.toFixed(1)}`; }
function rvApplyView() { const svg = $('#rv-map'); if (svg) { svg.setAttribute('viewBox', rvView()); rpShowTime(); rvShowDraw(); const z = $('#rv-zoom'); if (z) z.textContent = RV.zoom.toFixed(1) + '×'; } }
function rvPoint(e) { const svg = $('#rv-map'), r = svg.getBoundingClientRect(), s = 1000 / RV.zoom; return [RV.cx - s / 2 + (e.clientX - r.left) / r.width * s, RV.cy - s / 2 + (e.clientY - r.top) / r.height * s]; }

/* ---------- the tab ---------- */
// The inspector: the event timeline, what the map shows, or the drawing tools (RV.panel; '' when closed by ✕).
const RV_PANELS = [['events', 'Events'], ['display', 'Display'], ['draw', 'Draw']];
function rvPanel(cur) {
  const m = cur.raw.meta, head = (title, sub) => sdHead(title, sub, '', 'rv2-x');
  if (RV.panel === 'display') return `${head('Display', 'What the map shows')}<div class="rv-opts">${RV_OPTS.map(o => `<label class="check"><input type="checkbox" data-rvopt="${o[0]}"${RV.opt[o[0]] ? ' checked' : ''}> ${o[1]}</label>`).join('')}</div>
    ${sdActs(['<button class="btn quiet" data-act="rv2-defaults">Reset to defaults</button>'])}`;
  if (RV.panel === 'events') { const ev = rvEvents(cur);
    return `${head('Events', 'Click one to go to that moment')}<ul class="in-tl">${ev.length ? ev.map(e => `<li class="${e.team === m.myTeam ? 'ours' : e.team != null && e.team >= 0 ? 'theirs' : ''} k-${e.kind}"><button data-act="rv2-seek" data-v="${e.t}"><span>${inTime(m, e.t).padStart(5, '0')}</span>${esc(e.text)}</button></li>`).join('') : '<li class="pl-note">No significant events detected.</li>'}</ul>`; }
  if (RV.panel === 'draw') return `${head('Draw', 'On the map, for this battle only')}<div class="rv-tools">${RV_TOOLS.map(x => `<button class="btn${RV.tool === x[0] ? ' primary' : ''}" data-act="rv2-tool" data-v="${x[0]}" aria-pressed="${RV.tool === x[0]}">${x[1]}</button>`).join('')}</div>
    <p class="rv-colors">${RV_COLORS.map(c => `<button data-act="rv2-color" data-v="${c}" aria-pressed="${RV.color === c}" aria-label="Colour ${c}" style="background:${c}"></button>`).join('')}</p>
    <label class="rv-width">Stroke width <input type="range" id="rv-width" min="1" max="10" step="1" value="${RV.width}"></label>
    ${sdActs(['<button class="btn quiet" data-act="rv2-undo">Undo</button>', '<button class="btn quiet" data-act="rv2-clear">Clear all</button>'])}`;
  return '';
}
// The Replay tab: the rosters in the left pane, the map and its controls in the middle, a panel in the
// inspector. -> { left, leftLabel, main, side, sideKey, sideLabel }
function rvTab(cur) {
  const m = cur.raw.meta, t = rvT(cur), mp = rpMapOf(cur), old = !cur.raw.capT;
  rvEvents(cur); gpLoad();
  rpRosterShown = [rpRosterHtml(cur, true, t), rpRosterHtml(cur, false, t)];
  let g = '', labels = '';
  for (let i = 1; i < 10; i++) g += `<line x1="${i * 100}" y1="0" x2="${i * 100}" y2="1000"/><line x1="0" y1="${i * 100}" x2="1000" y2="${i * 100}"/>`;
  for (let i = 0; i < 10; i++) labels += `<text x="${i * 100 + 50}" y="22" text-anchor="middle">${i + 1}</text><text x="10" y="${i * 100 + 56}">${'ABCDEFGHIJ'[i]}</text>`;
  const b = (act, label, title, v) => `<button class="btn" type="button" data-act="${act}"${v != null ? ` data-v="${v}"` : ''} title="${title}">${label}</button>`;
  rvOverShown = rvOverlay(cur, t);
  const main = `<div class="rv-fit"><div class="rv-stage${RV.tool ? ' tool' : ''}"><svg class="rp-map rv-map" id="rv-map" viewBox="${rvView()}" role="img" aria-label="The battle on the map of ${esc(m.mapName)}">
          <rect class="sea" width="1000" height="1000"/>${mp ? `<image class="land" href="${mp.href}" width="1000" height="1000" preserveAspectRatio="none"/>` : ''}<g class="grid">${g}</g><g class="glab">${labels}</g>
          <g id="rp-now">${rvNow(cur, t)}</g><g id="rv-draw"></g></svg><div class="rv-over" id="rv-over">${rvOverShown}</div></div></div>
        <div class="rv-under"><div class="scrub rv-scrub"><input type="range" id="rp-scrub" min="${Math.ceil(m.start)}" max="${Math.floor(m.end)}" step="1" value="${Math.round(t)}" aria-label="Battle time"><output id="rp-clock">${rvClock(m, t)}</output></div>
        <div class="rv-bar2">${b('rv2-jump', 'Start', 'Jump to start', 'start')}${b('rv2-event', '◀ Event', 'Previous event (Shift+Left)', -1)}${b('rv2-step', '−10s', 'Back 10 seconds (Left)', -10)}
          <button class="btn primary" type="button" id="rp-play" data-act="rp-play" aria-pressed="${RP.playing}" title="Play or pause (Space)">${RP.playing ? 'Pause' : 'Play'}</button>
          ${b('rv2-step', '+10s', 'Forward 10 seconds (Right)', 10)}${b('rv2-event', 'Event ▶', 'Next event (Shift+Right)', 1)}${b('rv2-jump', 'End', 'Jump to end', 'end')}</div>
        <div class="rv-bar2 rv-bar3"><select class="ctl" id="rp-speed" aria-label="Playback speed (Up and Down)">${RV_SPEEDS.map(x => `<option value="${x}"${x === RP.speed ? ' selected' : ''}>${x}×</option>`).join('')}</select><span class="in-links">${RV_PANELS.map(x => `<button type="button" class="bt-link" data-act="rv2-panel" data-v="${x[0]}" aria-pressed="${RV.panel === x[0]}">${x[1]}</button>`).join('')}</span>
          <span class="in-sp"></span><span class="pl-note rv-zoomn">Zoom <b id="rv-zoom">${RV.zoom.toFixed(1)}×</b></span>${b('rv2-zoom', '−', 'Zoom out', -1)}${b('rv2-zoom', '+', 'Zoom in', 1)}${b('rv2-zoom', 'Reset', 'Reset the view (double-click the map)', 0)}</div></div>
    <p class="legend"><span><i class="lg rvk self"></i>${esc((cur.P.get(m.me) || {}).name || 'Recording player')}</span><span><i class="lg rvk mate"></i>Division</span><span><i class="lg rvk ally"></i>Allies</span><span><i class="lg rvk enemy"></i>Enemies</span>
      <span><i class="lg rvk lost"></i>Not detected: last known position</span><span><i class="lg rvt ap"></i>AP shell</span><span><i class="lg rvt he"></i>HE or SAP shell</span><span><i class="lg rvs"></i>Smoke</span></p>
    <p class="pl-note">Space plays and pauses, Left and Right step ten seconds, Shift with them goes to the previous or next event, Up and Down change the speed. Wheel to zoom, drag to pan, double-click to reset, right-click a ship for its menu.
      The replay holds what the recorder’s client saw: an enemy that is not detected stays, dimmed, where it was last seen.${old ? ' This battle was analysed by an older version of Deck Log: the score, capture progress, smoke, aircraft and consumables appear once it has been analysed again.' : ''}${mp ? '' : ' Islands appear when the replay folder is inside a World of Warships install that has this map.'}
      ${GP.found ? 'Radar, hydro and hydrophone circles appear while the consumable is in use; a ship’s menu adds its range circles.' : 'Radar, hydro and range circles need a World of Warships install: they appear once its ship data has been read.'}</p>`;
  const side = rvPanel(cur);
  return { main, side: side ? `<div class="rv-pop">${side}</div>` : '', sideKey: 'replay:' + RV.panel, sideLabel: (RV_PANELS.find(x => x[0] === RV.panel) || [])[1] || '',
    left: RV.opt.rosters ? `<div class="rpl-team" id="rpl-ours">${rpRosterShown[0]}</div><div class="rpl-team" id="rpl-theirs">${rpRosterShown[1]}</div>` : '', leftLabel: 'The two teams' };
}

/* ---------- controls ---------- */
function rvSeek(t) {
  const cur = RP.cur; if (!cur) return;
  const m = cur.raw.meta;
  RP.t = Math.min(m.end, Math.max(m.start, t));
  const sc = $('#rp-scrub'); if (sc) sc.value = RP.t;
  rpShowTime();
}
function rvEvent(dir) {
  const cur = RP.cur; if (!cur) return;
  const t = rvT(cur), times = [...new Set(rvEvents(cur).filter(e => e.kind !== 'adv' && e.kind !== 'capping').map(e => e.t))];
  const next = dir > 0 ? times.find(x => x > t + 0.5) : times.reverse().find(x => x < t - 1.5);
  rvSeek(next != null ? next - (dir > 0 ? 1 : 1) : dir > 0 ? cur.raw.meta.end : cur.raw.meta.start);
}
function rvSpeed(dir) { const i = Math.min(RV_SPEEDS.length - 1, Math.max(0, RV_SPEEDS.indexOf(RP.speed) + dir)); RP.speed = RV_SPEEDS[i]; LS.set('rpSpeed', RP.speed); const s = $('#rp-speed'); if (s) s.value = RP.speed; }
function rvZoom(z, at) {
  const old = RV.zoom, nz = Math.min(10, Math.max(1, z));
  if (at) { RV.cx = at[0] + (RV.cx - at[0]) * old / nz; RV.cy = at[1] + (RV.cy - at[1]) * old / nz; }
  RV.zoom = nz; if (nz === 1) { RV.cx = 500; RV.cy = 500; }
  rvApplyView();
}
const rvOn = () => RP.cur && RP.btab === 'replay' && state.view === 'replays' && $('#rv-map');
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="rv2-"]');
  if (!t || !RP.cur) return;
  const act = t.dataset.act, v = t.dataset.v, cur = RP.cur, m = cur.raw.meta;
  if (act === 'rv2-jump') rvSeek(v === 'start' ? m.start : m.end);
  else if (act === 'rv2-step') rvSeek(rvT(cur) + +v);
  else if (act === 'rv2-event') rvEvent(+v);
  else if (act === 'rv2-seek') rvSeek(+v - 1);
  else if (act === 'rv2-zoom') rvZoom(+v ? RV.zoom * (+v > 0 ? 1.5 : 1 / 1.5) : 1);
  else if (act === 'rv2-panel') { RV.panel = RV.panel === v ? '' : v; LS.set('rvPanel', RV.panel); render(); rvShowDraw(); }
  else if (act === 'rv2-x') { RV.panel = ''; LS.set('rvPanel', ''); render(); rvShowDraw(); }
  else if (act === 'rv2-defaults') { RV.opt = Object.fromEntries(RV_OPTS.map(o => [o[0], !!o[2]])); LS.set('rvOpt', RV.opt); render(); rvShowDraw(); }
  else if (act === 'rv2-tool') { RV.tool = v; render(); rvShowDraw(); }
  else if (act === 'rv2-color') { RV.color = v; render(); rvShowDraw(); }
  else if (act === 'rv2-undo') { RV.shapes.pop(); rvShowDraw(); }
  else if (act === 'rv2-clear') { RV.shapes = []; rvShowDraw(); }
  else if (act === 'rv2-trail') { const e2 = +t.dataset.e; if (RV.trails.has(e2)) RV.trails.delete(e2); else RV.trails.add(e2); inMenuHide(); rpShowTime(); }
  else if (act === 'rv2-range') { const e2 = +t.dataset.e, set = RV.ranges.get(e2) || new Set(); if (v === 'all') { if (set.size) set.clear(); else for (const x of RV_RANGES) set.add(x[0]); } else if (set.has(v)) set.delete(v); else set.add(v); RV.ranges.set(e2, set); inMenuHide(); rpShowTime(); }
  else if (act === 'rv2-row') { inMenuHide(); IN.open = +t.dataset.e; RP.playing = false; RP.btab = 'score'; LS.set('rpBtab', 'score'); IN.shut = false; IN.panel = ''; render(); const r = $('.in-row[aria-current="true"]'); if (r) r.scrollIntoView({ block: 'center' }); }
  else if (act === 'rv2-cmp') { inMenuHide(); RP.b = +t.dataset.e; RP.playing = false; RP.btab = 'compare'; LS.set('rpBtab', 'compare'); render(); }
});
document.addEventListener('change', e => {
  const k = e.target.dataset && e.target.dataset.rvopt;
  if (!k) return;
  RV.opt[k] = e.target.checked; LS.set('rvOpt', RV.opt);
  if (k === 'rosters') { render(); rvShowDraw(); } else { rpShowTime(); }
});
document.addEventListener('input', e => {
  if (e.target.id === 'rv-width') RV.width = +e.target.value || 3;
  else if (e.target.id === 'rp-scrub' && rvOn()) rvShowOverlay();
});
document.addEventListener('keydown', e => {
  if (!rvOn() || e.ctrlKey || e.altKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range') return;
  const cur = RP.cur;
  if (e.key === ' ') rpPlay(!RP.playing);
  else if (e.key === 'ArrowLeft') e.shiftKey ? rvEvent(-1) : rvSeek(rvT(cur) - 10);
  else if (e.key === 'ArrowRight') e.shiftKey ? rvEvent(1) : rvSeek(rvT(cur) + 10);
  else if (e.key === 'ArrowUp') rvSpeed(1);
  else if (e.key === 'ArrowDown') rvSpeed(-1);
  else if (e.key === 'Escape' && RV.tool) { RV.tool = ''; RV.draft = null; render(); rvShowDraw(); }
  else return;
  e.preventDefault();
});
document.addEventListener('wheel', e => {
  if (!rvOn() || !e.target.closest || !e.target.closest('#rv-map')) return;
  e.preventDefault();
  rvZoom(RV.zoom * (e.deltaY < 0 ? 1.25 : 0.8), rvPoint(e));
}, { passive: false });
document.addEventListener('dblclick', e => { if (rvOn() && e.target.closest && e.target.closest('#rv-map') && !RV.tool) rvZoom(1); });
document.addEventListener('pointerdown', e => {
  if (!rvOn() || e.button !== 0 || !e.target.closest || !e.target.closest('#rv-map')) return;
  const p = rvPoint(e);
  if (RV.tool === 'erase') { const el = e.target.closest('[data-shape]'); if (el) { RV.shapes.splice(+el.dataset.shape, 1); rvShowDraw(); } return; }
  if (RV.tool === 'ship') { RV.shapes.push({ type: 'ship', pts: [p], color: RV.color, w: RV.width }); rvShowDraw(); return; }
  if (RV.tool) { RV.draft = { type: RV.tool, pts: [p, p], color: RV.color, w: RV.width }; e.preventDefault(); return; }
  if (RV.zoom > 1) { RV.pan = { x: e.clientX, y: e.clientY, cx: RV.cx, cy: RV.cy }; e.preventDefault(); }
});
document.addEventListener('pointermove', e => {
  if (RV.draft) { const p = rvPoint(e); if (RV.draft.type === 'free') RV.draft.pts.push(p); else RV.draft.pts[1] = p; rvShowDraw(); }
  else if (RV.pan) { const svg = $('#rv-map'); if (!svg) { RV.pan = null; return; } const r = svg.getBoundingClientRect(), s = 1000 / RV.zoom; RV.cx = RV.pan.cx - (e.clientX - RV.pan.x) / r.width * s; RV.cy = RV.pan.cy - (e.clientY - RV.pan.y) / r.height * s; svg.setAttribute('viewBox', rvView()); }
});
document.addEventListener('pointerup', () => {
  if (RV.draft) { const d = RV.draft, a = d.pts[0], b = d.pts[d.pts.length - 1]; RV.draft = null; if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 2 || d.pts.length > 3) RV.shapes.push(d); rvShowDraw(); }
  RV.pan = null;
});
document.addEventListener('contextmenu', e => {
  if (!rvOn() || !e.target.closest) return;
  const el = e.target.closest('#rv-map [data-ship]');
  if (!el) return;
  e.preventDefault();
  const p = RP.cur.P.get(+el.dataset.ship); if (!p) return;
  const it = (act, label) => `<button data-act="${act}" data-e="${p.e}">${label}</button>`;
  const R = GP.found ? rvRanges(p) : null, set = RV.ranges.get(p.e) || new Set();
  const ranges = R ? '<hr>' + RV_RANGES.filter(x => R[x[0]]).map(x => `<button data-act="rv2-range" data-e="${p.e}" data-v="${x[0]}">${set.has(x[0]) ? '\u2713 ' : ''}${x[1]} <small>${(R[x[0]] / 1000).toFixed(1)} km</small></button>`).join('') + `<button data-act="rv2-range" data-e="${p.e}" data-v="all">${set.size ? 'Hide All Ranges' : 'Show All Ranges'}</button><hr>` : '';
  inMenuShow(`<div class="in-menu-h">${esc(pname(p))}, ${esc(pship(p))}</div>${it('rv2-trail', RV.trails.has(p.e) ? 'Hide Trail' : 'Show Trail')}${ranges}${it('rv2-row', 'Show on the Scoreboard')}${p.e !== RP.a ? it('rv2-cmp', 'Compare with ' + esc((RP.cur.P.get(RP.a) || {}).name || 'player A')) : ''}`, e.clientX, e.clientY);
});
