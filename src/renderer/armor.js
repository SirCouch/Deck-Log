'use strict';
// The battle Armour tab: every shell that struck a ship, sent again through that ship's real armour.
// The armour model and thickness of the struck ship and the shell of the firing ship come from the game
// install (game/armor/<ship>.json, game/params.json); the range, the ship's heading, the impact point, the
// angle to the plate and the speed the shell left with come from the replay. The sums are in calc.js
// (shellTable, hitRun, armorGrid) and follow the armour viewer of landaire/wows-toolkit (MIT).
const AR = { all: false, shut: false, scene: null, e: null, dir: LS.get('arDir', 'in') === 'out' ? 'out' : 'in', sec: false, sel: null, armor: new Map(), aimed: new Map(), tables: new Map(), runs: new WeakMap() };
const AR_RES = ['pen', 'ricochet', 'citadel', 'shatter', 'overpen'];      // the server's result code -> the model's word
const AR_NAME = { pen: 'Penetration', ricochet: 'Ricochet', citadel: 'Citadel', shatter: 'No penetration', overpen: 'Overpenetration', miss: 'Off the model' };
const AR_ZONE = { Citadel: 'Citadel', Casemate: 'Casemate', Superstructure: 'Superstructure', Bow: 'Bow', Stern: 'Stern', Turret: 'Turret', SteeringGear: 'Steering gear', TorpedoProtection: 'Torpedo bulge', Hull: 'Hull plating' };
const AR_KIND = { AP: 'AP', HE: 'HE', CS: 'SAP' };
const arOn = () => state.view === 'replays' && RP.cur && spShows('armor');      // the view showing, or one of the two side by side
function arRefresh() { if (arOn()) render(); }
function arArmor(ship) {
  if (!AR.armor.has(ship)) {
    AR.armor.set(ship, null);
    (async () => {
      let got = false;
      try { const res = await fetch(`game/armor/${encodeURIComponent(ship)}.json`, { cache: 'no-store' }), j = res.ok ? await res.json() : null; if (j && j.found && j.keys) got = j; } catch (e) { got = false; }
      AR.armor.set(ship, got);
      arRefresh();
    })();
  }
  return AR.armor.get(ship);                        // null while loading, false when the install has none
}
// A ship's armour with its main turrets where they pointed (to the nearest 2 degrees); kept, a few at a time.
function arAimed(ship, ty) {
  const armor = AR.armor.get(ship);
  if (!armor || ty == null) return armor;
  const key = `${ship}:${Math.round(ty / 2) * 2}`;
  if (!AR.aimed.has(key)) { if (AR.aimed.size > 60) AR.aimed.clear(); AR.aimed.set(key, armorAimed(armor, Math.round(ty / 2) * 2)); }
  return AR.aimed.get(key);
}
function arTable(pid) {
  if (!AR.tables.has(pid)) AR.tables.set(pid, shellTable(GP.shells[pid]));
  return AR.tables.get(pid);
}
const arShell = sh => `${Math.round(sh.d * 1000)} mm ${AR_KIND[sh.kind] || sh.kind}`;
// One hit's whole analysis, kept with the battle: { sh, fl, run } or null when the shell or the armour is not known.
function arRun(cur, h) {
  let made = AR.runs.get(cur);
  if (!made) AR.runs.set(cur, made = new Map());
  if (made.has(h)) return made.get(h);
  const sh = GP.shells[h.pid], victim = cur.P.get(h.v), armor = victim && arAimed(victim.ship, h.ty), fl = sh && h.rng != null ? shellAt(arTable(h.pid), h.rng) : null;
  if (!sh || !armor || !fl || h.hx == null) return null;
  const got = { sh, fl, run: hitRun(armor, sh, fl, h) };
  made.set(h, got);
  return got;
}
// The hits of one ship (taken or given), as salvos: shells of one gun salvo on one target.
function arSalvos(cur) {
  const mine = cur.H.filter(h => (AR.dir === 'in' ? h.v : h.o) === AR.e && (AR.sec || !h.sec) && h.pid != null && h.hx != null).sort((a, b) => a.t - b.t), open = new Map(), out = [];
  for (const h of mine) {
    const key = `${h.o}:${h.v}:${h.pid}:${h.sv}`, g = open.get(key);
    if (g && h.t - g.t1 <= 4) { g.hits.push(h); g.t1 = h.t; }
    else { const n = { id: `${key}:${h.t}`, o: h.o, v: h.v, pid: h.pid, t: h.t, t1: h.t, hits: [h] }; open.set(key, n); out.push(n); }
  }
  return out;
}
const arChip = (kind, text) => `<span class="ar-chip ar-${kind}">${esc(text)}</span>`;
const arCounts = (list, of) => { const c = {}; for (const x of list) { const k = of(x); if (k) c[k] = (c[k] || 0) + 1; } return c; };
const arChips = c => ['citadel', 'pen', 'overpen', 'ricochet', 'shatter'].filter(k => c[k]).map(k => arChip(k, `${c[k]} ${AR_NAME[k].toLowerCase()}`)).join('');
// What the server said of a hit. High explosive is always reported with the plain code, which says nothing.
const arServer = (h, sh) => (sh && sh.kind === 'HE' ? null : AR_RES[h.r] || null);
function arGrid(cur, g, armor, sh, fl) {
  const mean = k => g.hits.reduce((s, h) => s + h[k], 0) / g.hits.length, d = shellDir(mean('bx'), mean('bz'), fl.fall), G = armorGrid(armor, sh, fl.v, d, 96), px = 9;
  let cells = '';
  for (let r = 0; r < G.rows; r++) for (let c = 0; c < G.cols;) {
    const k = G.cells[r * G.cols + c];
    let n = 1;
    while (c + n < G.cols && G.cells[r * G.cols + c + n] === k) n++;
    if (k) cells += `<rect class="ar-c-${k}" x="${c * px}" y="${r * px}" width="${n * px}" height="${px}"/>`;
    c += n;
  }
  const at = h => [(h.hx * G.right[0] + h.hz * G.right[2] - G.u0) / G.step * px, (G.w1 - (h.hx * G.up[0] + h.hy * G.up[1] + h.hz * G.up[2])) / G.step * px];
  const dots = g.hits.map((h, i) => { const [x, y] = at(h), s = arServer(h, sh) || 'hit'; return `<circle class="ar-dot ar-d-${s}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5"><title>Shell ${i + 1}: ${esc(AR_NAME[s] || 'Hit')}</title></circle>`; }).join('');
  // where a shell did most: the middle of the citadel cells, or of the penetrating ones when there are none
  const best = ['citadel', 'pen'].map(k => { let n = 0, x = 0, y = 0; G.cells.forEach((c, i) => { if (c === k) { n++; x += i % G.cols + 0.5; y += Math.floor(i / G.cols) + 0.5; } }); return n ? { k, n, x: x / n * px, y: y / n * px } : null; }).find(Boolean);
  const land = g.hits.map(at), lx = land.reduce((s, p) => s + p[0], 0) / land.length, ly = land.reduce((s, p) => s + p[1], 0) / land.length, m = v => Math.abs(v) / px * G.step * BAL.UNIT;
  const bowLeft = G.right[2] < 0, W = G.cols * px, Hh = G.rows * px;
  const aim = best ? `The ${best.k === 'citadel' ? 'citadel' : 'penetrating'} area lies around the cross. These shells landed on average ${m(lx - best.x) < 4 ? 'level with it' : `${int(m(lx - best.x))} m towards the ${(lx < best.x) === bowLeft ? 'bow' : 'stern'} of it`} and ${m(ly - best.y) < 2 ? 'at its height' : `${int(m(ly - best.y))} m ${ly < best.y ? 'above' : 'below'} it`}.` : 'From this direction no part of the ship lets this shell do full damage.';
  const svg = `<svg class="ar-grid" viewBox="-4 -4 ${W + 8} ${Hh + 8}" role="img" aria-label="The ship as the shell saw it, coloured by what a shell landing there does">${cells}
    ${best ? `<path class="ar-best" d="M${best.x - 12} ${best.y}h24M${best.x} ${best.y - 12}v24"/>` : ''}${dots}</svg>`;
  return { G, svg, aim, bowLeft };
}
// The hull from above with the way the shells came.
function arPlan(armor, g) {
  const P = armor.pos, N = 48;
  let z0 = Infinity, z1 = -Infinity;
  for (let i = 2; i < P.length; i += 3) { z0 = Math.min(z0, P[i]); z1 = Math.max(z1, P[i]); }
  const half = new Array(N).fill(0);
  const raw = new Array(N).fill(0);
  for (let i = 0; i < P.length; i += 3) { const s = Math.min(N - 1, Math.floor((P[i + 2] - z0) / (z1 - z0) * N)); raw[s] = Math.max(raw[s], Math.abs(P[i])); }
  for (let i = 0; i < N; i++) half[i] = Math.max(raw[i], Math.min(raw[i - 1] || 0, raw[i + 1] || 0), i > 1 && i < N - 2 ? Math.min(raw[i - 2], raw[i + 2]) : 0);      // a slice no corner falls in takes its neighbours' beam
  const k = 16, X = z => (z1 - z) * k, Y = x => x * k, zs = half.map((_, i) => z0 + (i + 0.5) * (z1 - z0) / N);
  const hull = `M${X(z1)} 0 ${zs.slice().reverse().map((z, i) => `L${X(z).toFixed(1)} ${Y(half[N - 1 - i]).toFixed(1)}`).join(' ')} L${X(z0)} 0 ${zs.map((z, i) => `L${X(z).toFixed(1)} ${Y(-half[i]).toFixed(1)}`).join(' ')}Z`;
  const h0 = g.hits[0], l = Math.hypot(h0.bx, h0.bz) || 1, ax = -h0.bz / l, ay = h0.bx / l, len = 48;      // on the page: bow to the left, starboard down
  const dots = g.hits.map(h => `<circle class="ar-dot ar-d-hit" cx="${X(h.hz).toFixed(1)}" cy="${Y(h.hx).toFixed(1)}" r="3.5"/>`).join('');
  const cx = X(h0.hz), cy = Y(h0.hx), w = (z1 - z0) * k, pad = len + 10;
  return `<svg class="ar-plan" viewBox="${-pad} ${-pad - 8} ${w + 2 * pad} ${2 * pad + 16}" role="img" aria-label="The ship from above with the direction the shells came from">
    <path class="ar-hull" d="${hull}"/><text class="ar-lbl" x="-6" y="4" text-anchor="end">Bow</text>
    <path class="ar-arrow" d="M${(cx - ax * len).toFixed(1)} ${(cy - ay * len).toFixed(1)}L${(cx - ax * 8).toFixed(1)} ${(cy - ay * 8).toFixed(1)}"/>
    <circle class="ar-from" cx="${(cx - ax * len).toFixed(1)}" cy="${(cy - ay * len).toFixed(1)}" r="4"/>${dots}</svg>`;
}
const arMm = v => (v >= 10000 ? 'over 10,000' : int(v)) + ' mm';
function arShellRow(cur, h, i) {
  const a = arRun(cur, h);
  if (!a) return '';
  const { sh, fl, run } = a, p0 = run.plates[0], r0 = run.first.plates && run.first.plates[0], server = arServer(h, sh);
  const leg = (plates, res) => plates.map((p, k) => { const r = res && res.plates[k]; return r ? `${p.th} mm ${esc(AR_ZONE[p.zone] || p.zone)} at ${p.ang.toFixed(0)}° (${r.out === 'pen' ? 'through' : r.out === 'overmatch' ? 'overmatched' : r.out === 'ricochet' ? 'glanced off' : 'stopped'}${r.fuse ? ', fuse armed' : ''})` : ''; }).filter(Boolean).join(', then ');
  let story = p0 ? leg(run.plates, run.first) : 'The line through this impact meets no plate of the hull’s armour model';
  if (run.bounce) story += `. ${run.bounce === 'server' ? `The server recorded it leaving at ${int(run.vOut)} m/s, turned ${run.defl.toFixed(0)}°: it glanced off` : 'It glanced off'}${run.second && run.second.plates.length ? ' and struck again: ' + leg(run.second.plates, run.second.run) : ' and left the ship'}`;
  const end = run.second && run.second.run || run.first;
  if (end && end.det != null && end.zone) story += `. Burst inside the ${esc((AR_ZONE[end.zone] || end.zone).toLowerCase())}`;
  else if (run.result === 'overpen') story += '. Went through without bursting inside';
  const fit = run.fit === 'server' ? '' : run.fit === 'differs' ? ' <span class="ar-warn" data-tip="The server’s angle matches no plate of the hull’s armour model beside this impact: the shell struck a part the model lacks (a turret or superstructure piece), or the ship’s recorded position is a little off.">part not in model</span>' : '';
  return `<tr><td class="num">${i + 1}</td><td class="num">${inTime(cur.raw.meta, h.t)}</td>
    <td>${server ? arChip(server, AR_NAME[server]) : '<span class="ar-chip">Hit</span>'}</td><td>${arChip(run.result, AR_NAME[run.result])}${server && run.result !== 'miss' ? (server === run.result ? ' <span class="ar-ok">agrees</span>' : ' <span class="ar-no">differs</span>') : ''}</td>
    <td>${p0 ? `${esc(AR_ZONE[p0.zone] || p0.zone)}, ${p0.th} mm${fit}<small>${esc(p0.name)}</small>` : '-'}</td>
    <td class="num">${h.ma != null ? h.ma.toFixed(1) + '°<small>server</small>' : p0 ? p0.ang.toFixed(1) + '°<small>traced</small>' : '-'}</td>
    <td class="num">${r0 ? arMm(r0.eff) : '-'}</td><td class="num">${r0 ? arMm(r0.raw) : '-'}</td>
    <td class="num">${run.first.chance > 0 && run.first.chance < 1 ? Math.round(run.first.chance * 100) + '%' : run.first.chance >= 1 || (r0 && r0.out === 'ricochet') ? '100%' : '0%'}</td>
    <td class="ar-story">${story}.</td></tr>`;
}
// One salvo: the 3D view, the chance of each result over the whole ship and every shell in the middle;
// its figures and how its shells ended in the inspector. -> { main, side }
function arDetail(cur, g) {
  const m = cur.raw.meta, sh = GP.shells[g.pid], O = cur.P.get(g.o), V = cur.P.get(g.v), armor = arAimed(V.ship, g.hits[0].ty), at = inTime(m, g.t);
  const head = sh => sdHead(`Salvo at ${at}`, `${esc(pship(O))} on ${esc(pship(V))}${sh ? ' · ' + arShell(sh) : ''}`, '', 'ar-x');
  const seek = `<button class="btn" data-act="in-seek" data-v="${g.t}">Show ${at} in Replay</button>`;
  if (!sh) return { main: '<p class="sub">This shell is not in the game files that were read.</p>', side: head() + sdActs([seek]) };
  const rng = g.hits.reduce((s, h) => s + h.rng, 0) / g.hits.length, fl = shellAt(arTable(g.pid), rng), tip = t => ` data-tip="${esc(t)}"`;
  if (!fl) return { main: '<p class="sub">The range of this salvo is beyond what the shell’s flight can be worked out for.</p>', side: head(sh) + sdActs([seek]) };
  const h0 = g.hits[0], keel = Math.acos(Math.min(1, Math.abs(h0.bz) / (Math.hypot(h0.bx, h0.bz) || 1))) * 180 / Math.PI, side = h0.bx > 0 ? 'port' : 'starboard', end = h0.bz < 0 ? 'bow' : 'stern';
  const pen = sh.kind === 'AP' ? rawPen(sh, fl.v) : sh.pen || 0;
  const figures = sdKv([['Range flown', (rng / 1000).toFixed(2) + ' km'], ['Flight time', fl.game.toFixed(1) + ' s'],
    [`<span${tip('How steeply the shell was coming down when it arrived, from its real range and the shell’s own drag.')}>Angle of fall</span>`, fl.fall.toFixed(1) + '°'],
    ['Arrival speed', `${int(fl.v)} m/s <small>left the gun at ${int(sh.v)}</small>`],
    [`<span${tip(sh.kind === 'AP' ? 'Armour the shell defeats head on at this speed. A plate struck at an angle counts as thicker.' : 'High explosive and SAP defeat any plate up to this thickness, at any range.')}>${sh.kind === 'AP' ? 'Penetration at this range' : 'Penetration (fixed)'}</span>`, int(pen) + ' mm'],
    [`<span${tip('90° is a flat broadside; near 0° the shells ran along the length of the ship.')}>Target angle</span>`, `${keel.toFixed(0)}° <small>into the ${side} ${keel > 60 ? 'side' : end + ' quarter'}</small>`]]);
  const sv = cur.S.filter(s => s.o === g.o && s.pid === g.pid && s.t <= g.t && g.t - s.t <= (s.T || 30) + 4).sort((a, b) => b.t - a.t)[0];
  const say = (v, plus, minus) => (Math.abs(v) < 5 ? null : `${int(Math.abs(v))} m ${v > 0 ? plus : minus}`);
  const fall = sv && sv.ahead != null ? [say(sv.ahead, 'ahead of the target along its course', 'behind the target along its course'), say(sv.long, 'long', 'short'), say(sv.side, 'right', 'left')].filter(Boolean) : [];
  const actual = arCounts(g.hits, h => arServer(h, sh)), n = g.hits.length;
  const said = Object.keys(actual).length ? `<p class="ar-said">${arChips(actual)}</p>` : sh.kind === 'HE' ? '<p class="pl-note">High explosive hits are all reported with one code, so the server says nothing of how they ended.</p>' : '';
  const sideOf = more => head(sh) + figures + (more || '') + sdSec(`What the server said of ${n === 1 ? 'its shell' : `its ${n} shells`}`, said) + sdActs([seek]);
  if (armor === null) return { main: `<p class="sub">Reading the armour of ${esc(pship(V))} from the game files…</p>`, side: sideOf() };
  if (!armor) return { main: `<p class="sub">The game files hold no armour model for ${esc(pship(V))}, or no World of Warships install was found beside the replay folder.</p>`, side: sideOf() };
  const grid = arGrid(cur, g, armor, sh, fl), S = grid.G.share, pct = v => (v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0) + '%';
  const bars = ['citadel', 'pen', 'overpen', 'ricochet', 'shatter'].filter(k => S[k] > 0.0005).map(k => `<span class="ar-bar ar-c-${k}" style="flex-grow:${(S[k] * 1000).toFixed(0)}" data-tip="${AR_NAME[k]}: ${pct(S[k])} of the ship’s area seen from the gun"></span>`).join('');
  const legend = ['citadel', 'pen', 'overpen', 'ricochet', 'shatter'].map(k => `<span class="ar-key"><i class="ar-c-${k}"></i>${AR_NAME[k]} ${pct(S[k])}</span>`).join('');
  const rows = g.hits.map((h, i) => arShellRow(cur, h, i)).join('');
  const dmg = S.citadel + S.pen;
  // the 3D scene: this salvo's shells, or every recorded hit on the ship in the list
  const pool = AR.all ? arSalvos(cur).filter(s => s.v === g.v).flatMap(s => s.hits).slice(0, 400) : g.hits;
  const shells = pool.map(h => ({ h, a: arRun(cur, h) })).filter(s => s.a).map(s => Object.assign(s, { server: arServer(s.h, s.a.sh) }));
  const avg = k => g.hits.reduce((s, h) => s + h[k], 0) / g.hits.length;
  AR.scene = { id: `${g.id}:${AR.all}`, ship: V.ship, armor, shells, dir: shellDir(avg('bx'), avg('bz'), fl.fall), focus: [avg('hx') * 0.5, Math.max(0.2, avg('hy')), avg('hz') * 0.5] };
  const zones = [...new Set(armor.keys.map(k => (armor.mat[k] || ['', 'Hull'])[1]))].sort();
  const main = `<div class="ar-3dbar"><div class="seg" role="group" aria-label="View">${[['beside', 'Beside the shells'], ['gun', 'From the gun'], ['side', 'Side'], ['top', 'Above'], ['bow', 'Bow'], ['stern', 'Stern']].map(x => `<button data-act="a3-view" data-v="${x[0]}">${x[1]}</button>`).join('')}</div>
      <div class="seg" role="group" aria-label="Shells shown"><button data-act="ar-all" data-v="0" aria-pressed="${!AR.all}">This salvo</button><button data-act="ar-all" data-v="1" aria-pressed="${AR.all}">Every hit on the ship</button></div>
      <label class="ar-chk">See through <input type="range" id="a3-alpha" min="10" max="100" value="${Math.round(A3.alpha * 100)}"></label></div>
    <div class="ar-zones">${zones.map(z => `<button class="ar-zone" data-act="a3-zone" data-v="${esc(z)}" aria-pressed="${A3.zones[z] !== false}">${esc(AR_ZONE[z] || z)}</button>`).join('')}</div>
    <div class="ar-3d" id="ar-3d"><div id="ar-3d-lbl" class="ar-3d-lbl"></div><div id="ar-3d-tip" class="ar-3d-tip" hidden></div></div>${a3Legend()}
    <p class="pl-note">The armour of ${esc(pship(V))} from the game files: hull, superstructure, turrets and secondary mounts, coloured by plate thickness${g.hits[0].ty != null ? `, main turrets turned to where it was aiming (${Math.abs(Math.round(g.hits[0].ty))}° to ${g.hits[0].ty < 0 ? 'port' : 'starboard'} of the bow)` : ''}. Each numbered line is a shell coming in at its real angle of fall (the grey line under it is level); the markers are the plates it struck, and the line carries on to where it stopped, burst or left. Drag to turn, wheel to zoom, right drag to move, double click to reset. Point at a plate for its thickness.</p>
    <h3>Chance of each result</h3>
    <p class="pl-note">Every point of ${esc(pship(V))} as this ${arShell(sh)} shell from ${esc(pship(O))} saw it, at this range and target angle. Dots are where this salvo’s ${n} shell${n === 1 ? '' : 's'} really struck.</p>
    <div class="ar-view"><div class="ar-side"><span>${grid.bowLeft ? 'Bow' : 'Stern'}</span><span>${grid.bowLeft ? 'Stern' : 'Bow'}</span></div>${grid.svg}</div>
    <h3>Each shell</h3>
    <div class="in-scroll"><table class="bl ar-tbl"><thead><tr><th class="num">#</th><th class="num">Time</th><th>Server</th><th>Armour model</th><th>Plate struck</th><th class="num">Angle to plate</th><th class="num" data-tip="The plate’s thickness along the shell’s path, after normalisation.">Armour to defeat</th><th class="num">Shell brings</th><th class="num" data-tip="Chance of glancing off the first plate: none below the shell’s ricochet angle, certain above its always-ricochet angle.">Ricochet</th><th>Path</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const chance = `<p class="ar-big"><b>${pct(dmg)}</b> to penetrate${S.citadel > 0.0005 ? `, <b>${pct(S.citadel)}</b> into the citadel` : ''}</p><div class="ar-bars">${bars}</div><div class="ar-keys">${legend}</div>`;
  return { main, side: sideOf(sdSec('Chance of each result', chance) + sdSec('Aim', `<p class="ar-aim">${grid.aim}${fall.length ? ` The salvo as a whole fell ${fall.join(', ')} of the ship’s centre.` : ''}</p>`)) };
}
// The Armour tab: the ship and its salvos in the left pane, the salvo picked in the middle, its figures in
// the inspector. -> { left, leftLabel, main, side, sideKey, sideLabel }
function arTab(cur) {
  const m = cur.raw.meta;
  gpLoad();
  if (cur.raw.v < 8 || !cur.H.some(h => h.hx != null)) return { main: `<section class="panel"><h2>Armour</h2><p class="sub">${cur.raw.v < 8
    ? 'This battle was analysed before impact points and shells were read. Deck Log analyses such battles again by itself when their replay file is still in the replay folder; if this one’s file is elsewhere, add it again by hand.'
    : 'No shell hits were recorded in this battle.'}</p></section>` };
  if (!GP.found) return { main: `<section class="panel"><h2>Armour</h2><p class="sub">${GP.done ? 'Armour and shell data come from the game’s own files, and no World of Warships install was found beside the replay folder.' : 'Reading shells and armour from the game files. The first time after a game update this takes a few seconds…'}</p></section>` };
  if (AR.e == null || !cur.P.has(AR.e)) AR.e = m.me;
  const opt = p => `<option value="${p.e}"${p.e === AR.e ? ' selected' : ''}>${esc(pname(p))}, ${esc(pship(p))}</option>`;
  const groups = [['Recording player’s team', p => p.team === m.myTeam], ['Enemy team', p => p.team !== m.myTeam]].map(([label, f]) => `<optgroup label="${label}">${cur.raw.players.filter(f).map(opt).join('')}</optgroup>`).join('');
  const salvos = arSalvos(cur), ships = new Set(salvos.map(g => cur.P.get(g.v).ship));
  let waiting = 0;
  for (const s of ships) if (arArmor(s) === null) waiting++;
  let g = salvos.find(x => x.id === AR.sel);
  if (!g && salvos.length) { g = salvos.slice().sort((a, b) => b.hits.length - a.hits.length)[0]; AR.sel = g.id; }
  // every hit of this selection against the server's word
  let agree = 0, judged = 0; const all = { server: {}, model: {} };
  if (!waiting) for (const s of salvos) for (const h of s.hits) {
    const a = arRun(cur, h), server = a && arServer(h, a.sh);
    if (!a || !server || a.run.result === 'miss') continue;
    judged++; if (server === a.run.result) agree++;
    all.server[server] = (all.server[server] || 0) + 1; all.model[a.run.result] = (all.model[a.run.result] || 0) + 1;
  }
  const list = salvos.map(s => { const sh = GP.shells[s.pid], who = cur.P.get(AR.dir === 'in' ? s.o : s.v), c = arCounts(s.hits, h => arServer(h, sh));
    return `<button class="ar-sal" data-act="ar-sel" data-v="${esc(s.id)}" aria-current="${!!g && s.id === g.id}"><b>${inTime(m, s.t)}</b><span>${esc(pship(who))}${sh ? ', ' + arShell(sh) : ''}, ${(s.hits[0].rng / 1000).toFixed(1)} km</span><span>${s.hits.length} hit${s.hits.length === 1 ? '' : 's'} ${arChips(c)}</span></button>`; }).join('');
  const P = cur.P.get(AR.e);
  AR.scene = null;
  const left = `<div class="ar-pick"><label class="ar-shipl">Ship <select class="ctl" id="ar-ship">${groups}</select></label>
      <div class="seg bl-wide" role="group" aria-label="Direction"><button data-act="ar-dir" data-v="in" aria-pressed="${AR.dir === 'in'}">Hits taken</button><button data-act="ar-dir" data-v="out" aria-pressed="${AR.dir === 'out'}">Hits dealt</button></div>
      <label class="check"><input type="checkbox" id="ar-sec"${AR.sec ? ' checked' : ''}> Secondary guns too</label></div>
    ${waiting ? '<p class="pl-note">Reading armour from the game files…</p>' : judged ? `<p class="pl-note">Of ${judged} AP and SAP hits ${AR.dir === 'in' ? 'on' : 'by'} ${esc(pship(P))}, the armour model ends as the server did for <b>${agree}</b> (${Math.round(agree / judged * 100)}%).</p><p class="ar-said"><span>Server</span> ${arChips(all.server)}</p><p class="ar-said"><span>Model</span> ${arChips(all.model)}</p>` : ''}
    ${salvos.length ? `<div class="ar-list" role="list" aria-label="Salvos">${list}</div>` : `<p class="pl-note">${esc(pship(P))} ${AR.dir === 'in' ? 'took' : 'dealt'} no ${AR.sec ? '' : 'main battery '}shell hits that the replay recorded. A replay holds only what the recording player’s client was sent, so ships far from that player are thin.</p>`}`;
  const d = g ? arDetail(cur, g) : null;
  if (AR.scene) requestAnimationFrame(() => { if (AR.scene && arOn()) a3Mount(AR.scene); });
  const main = `<div class="ar">${g ? `<h2 class="ar-h">${inTime(m, g.t)}, ${esc(pship(cur.P.get(g.o)))} on ${esc(pship(cur.P.get(g.v)))}</h2>${d.main}` : '<p class="pl-note">Pick a ship with recorded hits on the left.</p>'}
    <p class="pl-note">Every shell that struck a ship, sent again through that ship’s real armour from the game files: the firing ship’s own shell at the range it really flew, arriving at the heading the target really held, on the spot the server recorded. The result is set beside what the server said happened.
    Limits: the armour is the hull’s own model, with the main turrets turned to where the ship was aiming when the salvo landed (all together, to the nearest couple of degrees, each within its arc) and secondary mounts as built; a shell whose recorded angle fits no plate is marked. A ship’s position between two position reports is estimated, which moves an impact by up to a few metres. The game does not say which ship a shell struck; it is the enemy whose hull the impact lies on. High explosive hits are all reported with one code, so they have no server result to compare. Flight uses the toolkit’s ballistics, without the roll and pitch of the target.</p></div>`;
  return { left, leftLabel: 'Ship and salvos', main, side: d && !AR.shut ? d.side : '', sideKey: g ? 'armor:' + g.id : '', sideLabel: 'Salvo' };
}
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="ar-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v || '';
  if (act === 'ar-sel') { AR.sel = v; AR.shut = false; render(); }
  else if (act === 'ar-x') { AR.shut = true; render(); }
  else if (act === 'ar-all') { AR.all = v === '1'; render(); }
  else if (act === 'ar-dir') { AR.dir = v === 'out' ? 'out' : 'in'; AR.sel = null; LS.set('arDir', AR.dir); render(); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'ar-ship') { AR.e = +e.target.value; AR.sel = null; render(); }
  else if (e.target.id === 'ar-sec') { AR.sec = !!e.target.checked; AR.sel = null; render(); }
});
