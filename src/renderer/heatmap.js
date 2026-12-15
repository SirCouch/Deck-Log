'use strict';
/* Deck Log: the Maps tab under Replays. Every analysed battle's ship tracks added up by map into a
   heatmap of where ships spend their time, one layer per ship type. Each battle keeps one small
   record (rp:hm:<id>, built by heatRecord in calc.js); the sums (heatMaps, heatSum, heatBlur,
   heatTop, heatSquares) are in calc.js too. Raise HM_V when heatRecord changes; older records are
   rebuilt from the stored summaries. Loaded last. */
const HM_V = 1;
const HM_COLORS = { DD: [0, 158, 115], CA: [61, 143, 209], BB: [213, 94, 0], CV: [204, 121, 167], SS: [230, 159, 0] };
const HM_RAMP = [[255, 220, 80], [245, 130, 30], [200, 25, 45]];           // all types together: light to strong
const HM = { recs: null, job: null, broken: '', map: LS.get('hmMap', ''), on: Object.assign(Object.fromEntries(TYPE_ORDER.map(c => [c, true])), LS.get('hmOn', {})),
  who: 'all', mode: '', split: LS.get('hmSplit', true) !== false, mpKey: null, mp: null, shown: null, tmp: null };
const hmOpen = () => state.view === 'replays' && !RP.cur && RP.tab === 'maps';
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
  const head = `${rpTop()}
    <p class="sub">Where ships spend their time on each map, added up over every battle you have analysed, with a layer for each ship type. A replay holds only what its recorder’s game client saw: the recorder’s team for the whole battle, the other team only while it was spotted.</p>`;
  if (HM.broken) return `${head}<p class="count">The map records could not be read: ${esc(HM.broken)}</p>`;
  if (!HM.recs || hmNeedWork()) { hmPrepare(); return `${head}<p class="count" id="hm-prep">Adding up the battles</p>`; }
  const live = new Set(RP.list.map(r => r.id)), recs = [...HM.recs].filter(([id]) => live.has(id)).map(x => x[1]), maps = heatMaps(recs);
  if (!maps.length) { HM.shown = null; return `${head}<p class="count">${RP.list.length ? 'None of the analysed battles has ship tracks on a known map.' : 'Analyse a battle and its map appears here.'}</p>`; }
  const map = maps.find(x => x.map === HM.map) || maps[0];
  const modes = [...new Set(recs.filter(r => r.map === map.map && r.ps && r.ps.length).map(r => r.mode || ''))].sort(), mode = modes.includes(HM.mode) ? HM.mode : '';
  const S = heatSum(recs, { map: map.map, mode, who: HM.who }), any = heatSum(recs, { map: map.map }).layers, types = TYPE_ORDER.filter(c => any[c]);
  const shown = types.filter(c => HM.on[c] && S.layers[c]), squares = Object.fromEntries(shown.map(c => [c, heatSquares(S.layers[c])]));
  HM.shown = { S, shown, squares };
  if (HM.mpKey !== map.map) {                       // the islands, from the game install
    HM.mpKey = map.map; HM.mp = null;
    rpLoadMap(map.map).then(v => { if (v && HM.mpKey === v.key) { HM.mp = v; if (hmOpen()) render(); } });
  }
  requestAnimationFrame(hmDraw);
  const sel = (id, cur, opts, label) => `<select class="ctl" id="${id}" aria-label="${label}">${opts.map(o => `<option value="${esc(o[0])}"${o[0] === cur ? ' selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`;
  let g = '', labels = '';
  for (let i = 1; i < 10; i++) g += `<line x1="${i * 100}" y1="0" x2="${i * 100}" y2="1000"/><line x1="0" y1="${i * 100}" x2="1000" y2="${i * 100}"/>`;
  for (let i = 0; i < 10; i++) labels += `<text x="${i * 100 + 50}" y="22" text-anchor="middle">${i + 1}</text><text x="10" y="${i * 100 + 56}">${'ABCDEFGHIJ'[i]}</text>`;
  const key = c => `<i class="hm-key" style="background:rgb(${HM_COLORS[c].join(',')})"></i>`;
  const layer = c => `<label class="check"><input type="checkbox" data-hmcls="${c}"${HM.on[c] ? ' checked' : ''}>${HM.split ? key(c) : ''}${TYPE_NAMES[c]} <small>${S.layers[c] ? hmHours(S.layers[c]).toFixed(1) + ' h' : 'none'}</small></label>`;
  const busiest = c => [...squares[c]].map((v, i) => [v, i]).sort((x, y) => y[0] - x[0]).slice(0, 5).filter(x => x[0] > 0);
  const table = shown.length ? `<table class="hm-top5"><thead><tr><th>Ship type</th><th colspan="5">Busiest map squares, share of that type’s time</th></tr></thead><tbody>${shown.map(c => `<tr><td>${HM.split ? key(c) : ''}${TYPE_NAMES[c]}</td>
      ${[0, 1, 2, 3, 4].map(k => { const x = busiest(c)[k]; return `<td>${x ? `<b>${hmSquareName(x[1])}</b> ${pct(x[0] * 100, 1)}` : ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table>` : '';
  return `${head}
    <div class="sh-ctl">${sel('hm-map', map.map, maps.map(x => [x.map, `${x.name} (${x.n} battle${x.n === 1 ? '' : 's'})`]), 'Map')}
      ${sel('hm-who', HM.who, [['all', 'Every player'], ['ally', 'Recording player’s team'], ['enemy', 'Enemy team, while spotted'], ['me', 'Recording player only']], 'Players')}
      ${modes.length > 1 ? sel('hm-mode', mode, [['', 'All game modes']].concat(modes.map(x => [x, libMode(x) || 'Unknown mode'])), 'Game mode') : ''}</div>
    <div class="sh-ctl hm-layers" role="group" aria-label="Ship type layers">${types.map(layer).join('')}
      <label class="check hm-split"><input type="checkbox" id="hm-split"${HM.split ? ' checked' : ''}> One colour per ship type</label></div>
    <div class="hm-two"><div>
      <div class="hm-stage" id="hm-stage"><canvas id="hm-canvas" width="900" height="900"></canvas>
        <svg class="rp-map" viewBox="0 0 1000 1000" role="img" aria-label="Heatmap of ${esc(map.name)}: ${shown.map(c => TYPE_NAMES[c]).join(', ') || 'no layer shown'}">
          ${HM.mp ? `<image class="land" href="${HM.mp.href}" width="1000" height="1000" preserveAspectRatio="none"/>` : ''}<g class="grid">${g}</g><g class="glab">${labels}</g></svg></div>
      <p class="count" id="hm-read">Point at the map for the share of time spent in a square.</p>
    </div><div>
      <p class="count">${int(S.n)} battle${S.n === 1 ? '' : 's'} on ${esc(map.name)}${mode ? ', ' + esc(libMode(mode)) : ''}. ${HM.split ? 'Each type is drawn in its own colour, stronger where its ships spent more time, against that type’s own busiest water.' : 'The shown types are added together: pale where ships passed, strong red where they stayed.'} Bots and the countdown before the battle are left out.</p>
      ${table}
      ${HM.mp ? '' : '<p class="count">Islands appear when the replay folder is inside a World of Warships install that has this map.</p>'}
    </div></div>`;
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
document.addEventListener('change', e => {
  const t = e.target, c = t.dataset && t.dataset.hmcls;
  if (c) { HM.on[c] = t.checked; LS.set('hmOn', HM.on); }
  else if (t.id === 'hm-map') { HM.map = t.value; LS.set('hmMap', HM.map); }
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
