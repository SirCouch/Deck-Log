'use strict';
/* Deck Log: the Maps view of the Battles tab. Every analysed battle's ship tracks added up by map into a
   heatmap of where ships spend their time, one layer per ship type: the maps in the left pane, the
   heatmap in the middle, the layers and their busiest squares in the inspector. Each battle keeps one small
   record (rp:hm:<id>, built by heatRecord in calc.js); the sums (heatMaps, heatSum, heatBlur,
   heatTop, heatSquares) are in calc.js too. Raise HM_V when heatRecord changes; older records are
   rebuilt from the stored summaries. Loaded last. */
const HM_V = 1;
const HM_COLORS = { DD: [0, 158, 115], CA: [61, 143, 209], BB: [213, 94, 0], CV: [204, 121, 167], SS: [230, 159, 0] };
const HM_RAMP = [[255, 220, 80], [245, 130, 30], [200, 25, 45]];           // all types together: light to strong
const HM = { recs: null, job: null, broken: '', map: LS.get('hmMap', ''), on: Object.assign(Object.fromEntries(TYPE_ORDER.map(c => [c, true])), LS.get('hmOn', {})),
  who: 'all', mode: '', split: LS.get('hmSplit', true) !== false, box: LS.get('hmBox', true) !== false, order: LS.get('hmOrder', 'az') === 'most' ? 'most' : 'az', q: '',
  mpKey: null, mp: null, shown: null, v: null, tmp: null };          // v: what the view worked out, for the left pane and the inspector
const hmOpen = () => rpHost() && RP.tab === 'maps';
async function hmFor(a) {
  const m = a.meta, mp = rpMapUsable(await rpLoadMap(m.map), m);
  return Object.assign(heatRecord(a, (mp && mp.size) || m.size), { v: HM_V });
}
// Called by rpStore for each battle as it is analysed.
async function hmStore(a) {
  let rec = { v: HM_V, ps: [] };
  try { rec = await hmFor(a); } catch (e) { /* a battle it cannot read is left out */ }
  await DB.put('rp:hm:' + a.id, rec);
  if (HM.recs) HM.recs.set(a.id, rec);
}
const hmNeedWork = () => !HM.broken && (!HM.recs || !RP.list.every(r => { const x = HM.recs.get(r.id); return x && x.v === HM_V; }));
function hmPrepare() {
  if (HM.job) return HM.job;
  HM.job = (async () => {
    try {
      await rpBoot();
      const recs = HM.recs || new Map((await DB.range('rp:hm:')).map(([k, v]) => [k.slice('rp:hm:'.length), v]));
      HM.recs = recs;
      const stale = RP.list.filter(r => { const x = recs.get(r.id); return !x || x.v !== HM_V; });
      for (let i = 0; i < stale.length; i++) {
        const el = $('#hm-prep'); if (el) el.textContent = `Adding ${int(stale.length - i)} battle${stale.length - i === 1 ? '' : 's'}`;
        const a = await DB.read('rp:' + stale[i].id).catch(() => null);
        let rec = { v: HM_V, ps: [] };
        try { if (rpKnown(a)) rec = await hmFor(a); } catch (e) { /* a battle it cannot read is left out */ }
        recs.set(stale[i].id, rec);
        await DB.put('rp:hm:' + stale[i].id, rec);
      }
    } catch (e) { HM.broken = String((e && e.message) || e); }
  })().finally(() => { HM.job = null; if (hmOpen()) render(); });
  return HM.job;
}

/* ---------- the view ---------- */
const hmSquareName = i => 'ABCDEFGHIJ'[Math.floor(i / 10)] + (i % 10 + 1);
const hmHours = g => { let n = 0; for (let i = 0; i < g.length; i++) n += g[i]; return n * 2 / 3600; };
function hmView() {
  HM.v = null; HM.shown = null;
  const head = '<div class="bl-mh"><h1>Maps</h1><span>Where ships spend their time</span></div>';
  if (HM.broken) return `${head}<p class="pl-note">The map records could not be read: ${esc(HM.broken)}</p>`;
  if (!HM.recs || hmNeedWork()) { hmPrepare(); return `${head}<p class="pl-note" id="hm-prep">Adding up the battles</p>`; }
  const live = new Set(RP.list.map(r => r.id)), recs = [...HM.recs].filter(([id]) => live.has(id)).map(x => x[1]), maps = heatMaps(recs);
  if (!maps.length) return `${head}<p class="pl-note">${RP.list.length ? 'None of the analysed battles has ship tracks on a known map.' : 'Analyse a battle and its map appears here.'}</p>`;
  const map = maps.find(x => x.map === HM.map) || maps[0];
  const modes = [...new Set(recs.filter(r => r.map === map.map && r.ps && r.ps.length).map(r => r.mode || ''))].sort(), mode = modes.includes(HM.mode) ? HM.mode : '';
  const S = heatSum(recs, { map: map.map, mode, who: HM.who }), any = heatSum(recs, { map: map.map }).layers, types = TYPE_ORDER.filter(c => any[c]);
  const shown = types.filter(c => HM.on[c] && S.layers[c]), squares = Object.fromEntries(shown.map(c => [c, heatSquares(S.layers[c])]));
  HM.shown = { S, shown, squares };
  HM.v = { maps, map, S, types, squares };
  if (HM.mpKey !== map.map) {                       // the islands, from the game install
    HM.mpKey = map.map; HM.mp = null;
    rpLoadMap(map.map).then(v => { if (v && HM.mpKey === v.key) { HM.mp = v; if (hmOpen()) render(); } });
  }
  requestAnimationFrame(hmDraw);
  const sel = (id, cur, opts, label) => `<select class="ctl" id="${id}" aria-label="${label}">${opts.map(o => `<option value="${esc(o[0])}"${o[0] === cur ? ' selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`;
  let g = '', labels = '', boxes = '';
  for (let i = 1; i < 10; i++) g += `<line x1="${i * 100}" y1="0" x2="${i * 100}" y2="1000"/><line x1="0" y1="${i * 100}" x2="1000" y2="${i * 100}"/>`;
  for (let i = 0; i < 10; i++) labels += `<text x="${i * 100 + 50}" y="22" text-anchor="middle">${i + 1}</text><text x="10" y="${i * 100 + 56}">${'ABCDEFGHIJ'[i]}</text>`;
  if (HM.box) for (const c of shown) {                // each type's busiest square, outlined in its colour
    const top = hmBusiest(c, 1)[0];
    if (!top) continue;
    const x = top[1] % 10 * 100, y = Math.floor(top[1] / 10) * 100, colour = HM.split ? `rgb(${HM_COLORS[c].join(',')})` : 'currentColor';
    boxes += `<rect x="${x + 3}" y="${y + 3}" width="94" height="94" rx="4" stroke="${colour}"><title>${TYPE_NAMES[c]}: ${hmSquareName(top[1])}, ${pct(top[0] * 100, 1)} of their time</title></rect><text x="${x + 10}" y="${y + 26}">${hmSquareName(top[1])}</text>`;
  }
  const hours = TYPE_ORDER.reduce((t, c) => t + (S.layers[c] ? hmHours(S.layers[c]) : 0), 0);
  const key = c => `<span><i class="hm-key" style="background:rgb(${HM_COLORS[c].join(',')})"></i>${TYPE_NAMES[c]}</span>`;
  return `<div class="bl-mh"><h1>${esc(map.name)}</h1><span>${plural(S.n, 'battle')}${mode ? ' · ' + esc(libMode(mode)) : ''} · ${hours.toFixed(1)} ship-hours</span>
      <span class="end">${sel('hm-who', HM.who, [['all', 'Every player'], ['ally', 'Recording player’s team'], ['enemy', 'Enemy team, while spotted'], ['me', 'Recording player only']], 'Whose tracks')}
      ${modes.length > 1 ? sel('hm-mode', mode, [['', 'All game modes']].concat(modes.map(x => [x, libMode(x) || 'Unknown mode'])), 'Game mode') : ''}</span></div>
    <div class="hm-stage" id="hm-stage"><canvas id="hm-canvas" width="900" height="900"></canvas>
      <svg class="rp-map" viewBox="0 0 1000 1000" role="img" aria-label="Heatmap of ${esc(map.name)}: ${shown.map(c => TYPE_NAMES[c]).join(', ') || 'no layer shown'}${HM.box && shown.length ? ', with the busiest square of each outlined' : ''}">
        ${HM.mp ? `<image class="land" href="${HM.mp.href}" width="1000" height="1000" preserveAspectRatio="none"/>` : ''}<g class="grid">${g}</g><g class="glab">${labels}</g><g class="hm-box">${boxes}</g></svg></div>
    <p class="hm-legend">${HM.split ? shown.map(key).join('') + '<span>Brighter means more time</span>' : '<span>The types shown added together: pale where ships passed, strong red where they stayed</span>'}</p>
    <p class="pl-note">A replay holds only what its recorder’s game client saw: the recorder’s team for the whole battle, the other team only while it was spotted. Bots and the countdown before the battle are left out.${HM.mp ? '' : ' Islands appear when the replay folder is inside a World of Warships install that has this map.'}</p>`;
}
// A type's busiest map squares, [[share, square]], most first.
const hmBusiest = (c, n) => HM.shown && HM.shown.squares[c] ? [...HM.shown.squares[c]].map((v, i) => [v, i]).sort((x, y) => y[0] - x[0]).slice(0, n).filter(x => x[0] > 0) : [];
// The left pane: the maps that have tracks, by name or most played, with how many battles each.
function hmLeft() {
  const v = HM.v, seg = (k, l, t) => `<button data-act="hm-order" data-v="${k}" aria-pressed="${HM.order === k}" title="${t}">${l}</button>`;
  const head = `<input class="ctl" id="hm-q" type="search" placeholder="Filter by map name" aria-label="Filter by map name" value="${esc(HM.q)}" autocomplete="off" spellcheck="false">
    <div class="bl-line"><span class="bl-count" title="The number beside each map is how many battles were played on it">${v ? plural(v.maps.length, 'map') : ''}</span><div class="seg" role="group" aria-label="Map order">${seg('az', 'A–Z', 'By name')}${seg('most', 'Most', 'Most played first')}</div></div>`;
  return { head, list: `<nav class="bl-list" id="hm-maps" aria-label="Map list">${hmMaps()}</nav>` };
}
function hmMaps() {
  const v = HM.v;
  if (!v) return '';
  const q = HM.q.trim().toLowerCase(), most = Math.max(1, ...v.maps.map(m => m.n)), list = v.maps.filter(m => !q || m.name.toLowerCase().includes(q));
  if (HM.order === 'az') list.sort((a, b) => a.name.localeCompare(b.name));
  return list.length ? list.map(m => `<button type="button" class="bl-item" data-act="hm-map" data-v="${esc(m.map)}" aria-current="${m.map === v.map.map}" title="${plural(m.n, 'battle')}">
    <b>${esc(m.name)}</b><span class="bl-bar"><i style="width:${(m.n / most * 100).toFixed(0)}%"></i></span><span class="bl-n">${int(m.n)}</span></button>`).join('') : '<p class="bl-none">No map matches.</p>';
}
// The inspector: each layer with its hours and its five busiest squares, how the map is drawn, and the battles on it.
function hmSide() {
  const v = HM.v;
  if (!v) return null;
  const key = c => HM.split ? `<i class="hm-key" style="background:rgb(${HM_COLORS[c].join(',')})"></i>` : '';
  const layer = c => `<div class="hm-layer"><label class="hm-on"><input type="checkbox" data-hmcls="${c}"${HM.on[c] ? ' checked' : ''}>${key(c)}<b>${TYPE_NAMES[c]}</b><span>${v.S.layers[c] ? hmHours(v.S.layers[c]).toFixed(1) + ' h' : 'none for these players'}</span></label>
    ${v.squares[c] ? `<ol class="hm-top" aria-label="Busiest squares for ${TYPE_NAMES[c].toLowerCase()}, share of their time">${hmBusiest(c, 5).map(([x, i]) => `<li><b>${hmSquareName(i)}</b><span>${pct(x * 100, 1)}</span></li>`).join('')}</ol>` : ''}</div>`;
  const absent = TYPE_ORDER.filter(c => !v.types.includes(c));
  const ids = new Set([...HM.recs].filter(([, r]) => r.map === v.map.map).map(x => x[0])), battles = RP.list.filter(r => ids.has(r.id)), few = battles.slice(0, 6);
  const words = v.map.name.toLowerCase().split(/\s+/).filter(Boolean).map(w => 'map:' + w).join(' ');
  const html = `<div class="sd-head"><div class="sd-title"><h2>Layers</h2><p>Time on the map by ship type, and each type’s five busiest squares as a share of its time.</p></div></div>
    <div class="hm-layers">${v.types.map(layer).join('')}</div>
    ${absent.length ? `<div class="hm-opts">${absent.map(c => `<label class="hm-on none"><input type="checkbox" disabled><i class="hm-key"></i>${TYPE_NAMES[c]}<span>none in these battles</span></label>`).join('')}</div>` : ''}
    <div class="hm-opts"><label class="hm-on"><input type="checkbox" id="hm-split"${HM.split ? ' checked' : ''}>One colour per ship type</label>
      <label class="hm-on"><input type="checkbox" id="hm-box"${HM.box ? ' checked' : ''}>Outline each type’s busiest square</label></div>
    <p class="hm-read" id="hm-read">Point at the map for the share of time spent in a square.</p>
    ${sdSec('Battles on this map', few.map(libCard).join('') + (battles.length > few.length ? `<button class="btn" data-act="hm-list" data-v="${esc(words)}">All ${int(battles.length)} in the battle list</button>` : ''))}`;
  return { key: v.map.map, html, label: 'Layers and busiest squares' };
}
// The layers painted onto the canvas under the islands: each grid smoothed, scaled against its
// 98th percentile and stretched over the map.
function hmDraw() {
  const cv = $('#hm-canvas'), sh = HM.shown;
  if (!cv || !sh) return;
  const g = cv.getContext('2d'), tmp = HM.tmp || (HM.tmp = Object.assign(document.createElement('canvas'), { width: HEAT_N, height: HEAT_N })), tg = tmp.getContext('2d');
  g.clearRect(0, 0, cv.width, cv.height);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  const paint = (grid, color) => {
    const b = heatBlur(grid), top = heatTop(b);
    if (!top) return;
    const im = tg.createImageData(HEAT_N, HEAT_N), d = im.data;
    for (let i = 0; i < b.length; i++) {
      const v = Math.min(1, b[i] / top);
      if (v <= 0) continue;
      const c = color(v);
      d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = Math.round(Math.pow(v, 0.6) * 225);
    }
    tg.putImageData(im, 0, 0);
    g.drawImage(tmp, 0, 0, cv.width, cv.height);
  };
  if (HM.split) { for (const c of sh.shown) paint(sh.S.layers[c], () => HM_COLORS[c]); return; }
  if (!sh.shown.length) return;
  const all = new Float64Array(HEAT_N * HEAT_N);
  for (const c of sh.shown) { const l = sh.S.layers[c]; for (let i = 0; i < all.length; i++) all[i] += l[i]; }
  paint(all, v => { const k = v < 0.5 ? 0 : 1, f = v * 2 - k, a = HM_RAMP[k], z = HM_RAMP[k + 1]; return [0, 1, 2].map(j => Math.round(a[j] + (z[j] - a[j]) * f)); });
}

/* ---------- controls ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="hm-"]');
  if (!t) return;
  const act = t.dataset.act, v = t.dataset.v || '';
  if (act === 'hm-map') { HM.map = v; LS.set('hmMap', v); render(); frTop(); }
  else if (act === 'hm-order') { HM.order = v === 'most' ? 'most' : 'az'; LS.set('hmOrder', HM.order); render(); }
  else if (act === 'hm-list') { RP.q = v; rpTabTo('list'); }
});
document.addEventListener('input', e => { if (e.target.id === 'hm-q') { HM.q = e.target.value; const el = $('#hm-maps'); if (el) el.innerHTML = hmMaps(); } });
document.addEventListener('change', e => {
  const t = e.target, c = t.dataset && t.dataset.hmcls;
  if (c) { HM.on[c] = t.checked; LS.set('hmOn', HM.on); }
  else if (t.id === 'hm-box') { HM.box = t.checked; LS.set('hmBox', HM.box); }
  else if (t.id === 'hm-who') HM.who = ['ally', 'enemy', 'me'].includes(t.value) ? t.value : 'all';
  else if (t.id === 'hm-mode') HM.mode = t.value;
  else if (t.id === 'hm-split') { HM.split = t.checked; LS.set('hmSplit', HM.split); }
  else return;
  render();
});
document.addEventListener('pointermove', e => {
  const st = e.target.closest && e.target.closest('#hm-stage'), out = $('#hm-read'), sh = HM.shown;
  if (!st || !out || !sh) return;
  const b = st.getBoundingClientRect(), col = Math.floor((e.clientX - b.left) / b.width * 10), row = Math.floor((e.clientY - b.top) / b.height * 10);
  if (col < 0 || row < 0 || col > 9 || row > 9) return;
  const i = row * 10 + col;
  out.textContent = sh.shown.length ? `Square ${hmSquareName(i)}: ${sh.shown.map(c => `${TYPE_NAMES[c].toLowerCase()} ${pct(sh.squares[c][i] * 100, 1)}`).join(', ')} of their time on this map.` : 'No layer is shown.';
});
