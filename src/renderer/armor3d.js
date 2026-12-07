'use strict';
// The 3D armour view of the Armour tab: the struck ship's armour model (hull, superstructure, turrets and
// secondary mounts) coloured by thickness as the game and the armour viewer of landaire/wows-toolkit (MIT)
// colour it, with each shell drawn the way that viewer draws one: the line it came in on at its real angle
// of fall, a marker on every plate it struck coloured by the strike angle, its path through the ship and
// the point its fuse fired. Drag to turn, wheel to zoom, right drag or Shift drag to move, double click to reset.
// Model space is the game's (starboard +x, up +y, bow +z, left-handed); it is drawn with z turned over.
const A3_SCALE = [[14, 110, 209, 176], [16, 149, 210, 127], [24, 170, 201, 102], [26, 192, 193, 80], [28, 226, 195, 62], [33, 225, 171, 54], [75, 227, 144, 49], [160, 230, 115, 49], [399, 220, 78, 48], [999, 185, 47, 48]];
const A3_ARCS = [[0.20, 0.80, 1.00], [1.00, 0.55, 0.10], [0.60, 1.00, 0.20], [1.00, 0.30, 0.80], [1.00, 0.92, 0.20], [0.62, 0.45, 1.00], [0.95, 0.95, 0.95], [0.20, 1.00, 0.70]];
const A3_ANGLE = [[0.35, 0.85, 0.35], [0.95, 0.80, 0.25], [0.95, 0.35, 0.30]];          // strike angle: shallow, medium, steep
const A3_RESULT = { citadel: [0.70, 0.15, 0.12], pen: [0.88, 0.54, 0.12], overpen: [0.50, 0.65, 0.77], ricochet: [0.55, 0.42, 0.72], shatter: [0.42, 0.47, 0.50], hit: [0.1, 0.1, 0.1] };
const A3 = { canvas: null, gl: null, prog: {}, mesh: null, armor: null, scene: null, cam: { yaw: 0.9, pitch: 0.35, dist: 24, t: [0, 0.5, 0] }, alpha: LS.get('arAlpha', 0.9), zones: {}, drag: null, tip: null, lines: null, points: null, labels: [], raf: 0 };
const a3Color = mm => { if (!(mm > 0)) return [0.8, 0.8, 0.8]; const row = A3_SCALE.find(r => mm <= r[0]) || A3_SCALE[A3_SCALE.length - 1]; return [row[1] / 255, row[2] / 255, row[3] / 255]; };
const a3Band = (ang, sh) => A3_ANGLE[ang < (sh && sh.ric != null ? sh.ric - 15 : 30) ? 0 : ang < (sh && sh.ric != null ? sh.ric : 45) ? 1 : 2];

// ---- small matrix maths (column-major) ----
function a3Mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let v = 0; for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = v; } return o; }
function a3Persp(fov, aspect, near, far) { const f = 1 / Math.tan(fov / 2), o = new Float32Array(16); o[0] = f / aspect; o[5] = f; o[10] = (far + near) / (near - far); o[11] = -1; o[14] = 2 * far * near / (near - far); return o; }
function a3Look(eye, at) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], nrm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const f = nrm(sub(at, eye)), s = nrm(cross(f, [0, 1, 0])), u = cross(s, f), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return { m: new Float32Array([s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1]), f, s, u };
}
function a3Camera() {
  const c = A3.cam, cp = Math.cos(c.pitch), eye = [c.t[0] + c.dist * cp * Math.sin(c.yaw), c.t[1] + c.dist * Math.sin(c.pitch), c.t[2] + c.dist * cp * Math.cos(c.yaw)];
  const w = A3.canvas.width, h = A3.canvas.height, view = a3Look(eye, c.t), fov = 0.6, proj = a3Persp(fov, w / h, Math.max(0.05, c.dist / 100), c.dist * 4 + 80);
  return { eye, view, fov, mvp: a3Mul(proj, view.m), w, h };
}

// ---- WebGL ----
function a3Program(gl, vs, fs) {
  const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
function a3Init() {
  if (A3.canvas) return !!A3.gl;
  const cv = A3.canvas = document.createElement('canvas');
  cv.className = 'ar-gl';
  let gl = null;
  try { gl = cv.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: false }); } catch (e) { gl = null; }
  if (!gl) return false;
  A3.gl = gl;
  A3.prog.mesh = a3Program(gl, `attribute vec3 a_pos; attribute vec3 a_nrm; attribute vec3 a_col; uniform mat4 u_mvp; varying vec3 v_col; varying vec3 v_n;
    void main() { v_col = a_col; v_n = a_nrm; gl_Position = u_mvp * vec4(a_pos, 1.0); }`,
    `precision mediump float; varying vec3 v_col; varying vec3 v_n; uniform float u_alpha; uniform vec3 u_light;
    void main() { float l = 0.42 + 0.58 * abs(dot(normalize(v_n), u_light)); gl_FragColor = vec4(v_col * l, u_alpha); }`);
  A3.prog.line = a3Program(gl, `attribute vec3 a_p; attribute vec3 a_q; attribute float a_side; attribute vec4 a_col; uniform mat4 u_mvp; uniform vec2 u_view; uniform float u_w; varying vec4 v_col;
    void main() { vec4 cp = u_mvp * vec4(a_p, 1.0); vec4 cq = u_mvp * vec4(a_q, 1.0); vec2 d = (cq.xy / cq.w - cp.xy / cp.w) * u_view; float l = length(d); d = l > 0.0001 ? d / l : vec2(1.0, 0.0);
      cp.xy += vec2(-d.y, d.x) * a_side * u_w / u_view * cp.w; v_col = a_col; gl_Position = cp; }`,
    `precision mediump float; varying vec4 v_col; uniform float u_fade; void main() { gl_FragColor = vec4(v_col.rgb, v_col.a * u_fade); }`);
  A3.prog.point = a3Program(gl, `attribute vec3 a_pos; attribute vec3 a_col; attribute float a_size; uniform mat4 u_mvp; varying vec3 v_col;
    void main() { v_col = a_col; gl_Position = u_mvp * vec4(a_pos, 1.0); gl_PointSize = a_size; }`,
    `precision mediump float; varying vec3 v_col; uniform float u_fade; void main() { float r = length(gl_PointCoord - 0.5); if (r > 0.5) discard; gl_FragColor = vec4(r > 0.36 ? vec3(0.04) : v_col, u_fade); }`);
  // input
  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); A3.drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey }; a3Tip(null); });
  cv.addEventListener('pointerup', () => { A3.drag = null; });
  cv.addEventListener('pointermove', e => {
    const g = A3.drag;
    if (!g) { a3Hover(e); return; }
    const dx = e.clientX - g.x, dy = e.clientY - g.y, c = A3.cam;
    g.x = e.clientX; g.y = e.clientY;
    if (g.pan) { const cam = a3Camera(), k = c.dist * 0.0016; for (let i = 0; i < 3; i++) c.t[i] += (-cam.view.s[i] * dx + cam.view.u[i] * dy) * k; }
    else { c.yaw -= dx * 0.008; c.pitch = Math.max(-1.5, Math.min(1.5, c.pitch + dy * 0.008)); }
    a3Draw();
  });
  cv.addEventListener('pointerleave', () => a3Tip(null));
  cv.addEventListener('wheel', e => { e.preventDefault(); A3.cam.dist = Math.max(1.5, Math.min(80, A3.cam.dist * Math.exp(e.deltaY * 0.0012))); a3Draw(); }, { passive: false });
  cv.addEventListener('dblclick', () => a3View('beside'));
  window.addEventListener('resize', () => { if (A3.canvas && A3.canvas.isConnected) a3Draw(); });
  return true;
}
function a3Buffer(gl, data) { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); return b; }
// The armour as one buffer of flat-shaded triangles; plates of a hidden zone are left out.
function a3Mesh() {
  const gl = A3.gl, a = A3.armor, data = [];
  for (let i = 0; i < a.keys.length; i++) {
    const key = a.keys[i], m = a.mat[key] || ['', 'Hull'];
    if (A3.zones[m[1]] === false) continue;
    const q = i * 9, P = a.pos, c = a3Color(a.th[key]);
    const e1 = [P[q + 3] - P[q], P[q + 4] - P[q + 1], -(P[q + 5] - P[q + 2])], e2 = [P[q + 6] - P[q], P[q + 7] - P[q + 1], -(P[q + 8] - P[q + 2])];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (let v = 0; v < 3; v++) data.push(P[q + v * 3], P[q + v * 3 + 1], -P[q + v * 3 + 2], n[0] / l, n[1] / l, n[2] / l, c[0], c[1], c[2]);
  }
  if (A3.mesh) gl.deleteBuffer(A3.mesh.buf);
  A3.mesh = { buf: a3Buffer(gl, data), n: data.length / 9 };
}
// The shells of the scene as lines, points and labels. scene: { armor, shells: [{ h, a }], fall }
function a3Shells() {
  const gl = A3.gl, L = [], Pt = [], labels = [], flip = p => [p[0], p[1], -p[2]], along = (p, d, s) => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
  const seg = (a, b, col, alpha) => { const A = flip(a), B = flip(b); for (const [p, q, s] of [[A, B, 1], [A, B, -1], [B, A, -1], [A, B, -1], [B, A, 1], [B, A, -1]]) L.push(p[0], p[1], p[2], q[0], q[1], q[2], s, col[0], col[1], col[2], alpha); };
  const dot = (p, col, size) => { const f = flip(p); Pt.push(f[0], f[1], f[2], col[0], col[1], col[2], size); };
  (A3.scene.shells || []).forEach((s, i) => {
    const run = s.a.run, d = run.d, col = A3_ARCS[i % A3_ARCS.length], at = run.at || [s.h.hx, s.h.hy, s.h.hz], reach = 7;
    // the way in, at the real angle of fall, and a level line under it that the angle is read against
    const start = along(at, d, -reach);
    seg(start, at, col, 1);
    seg([start[0], at[1], start[2]], at, [0.55, 0.6, 0.65], 0.55);
    labels.push({ p: flip(start), text: String(i + 1), cls: 'n', col });
    if (i === 0 || (A3.scene.shells.length <= 4)) labels.push({ p: flip(along(at, [d[0], 0, d[2]], -reach * 0.55)), text: s.a.fl.fall.toFixed(1) + '°', cls: 'a' });
    const walk = (from, dir, plates, res, sh) => {
      if (!plates.length) { seg(from, along(from, dir, 3), col, 0.35); return; }
      const done = res && res.plates ? res.plates.length : 0;
      for (let k = 0; k < done; k++) dot(along(from, dir, plates[k].dist), a3Band(plates[k].ang, sh), 13);
      const last = done ? plates[done - 1].dist : 0, bounced = res && res.plates && res.plates[done - 1] && res.plates[done - 1].out === 'ricochet';
      const end = res && res.det != null ? res.det : res && res.stopped != null ? last : last + 2;
      if (!bounced || res.det != null) seg(from, along(from, dir, end), col, res && res.det == null && res.stopped == null ? 0.45 : 1);
      if (res && res.det != null && !(res.plates[done - 1] && res.plates[done - 1].out === 'shatter')) dot(along(from, dir, res.det), [1, 1, 1], 17);
    };
    const firstDone = run.bounce ? Object.assign({}, run.first, { plates: (run.first.plates || []).slice(0, 1), det: null, stopped: 0 }) : run.first;
    if (run.bounce) { if (run.plates.length) dot(at, a3Band(run.plates[0].ang, s.a.sh), 13); }
    else walk(at, d, run.plates, firstDone, s.a.sh);
    if (run.bounce && run.from && run.e) walk(run.from, run.e, run.second ? run.second.plates : [], run.second && run.second.run, s.a.sh);
    dot([s.h.hx, s.h.hy, s.h.hz], A3_RESULT[s.server || 'hit'], 9);          // where the server put the impact, in its result's colour
  });
  if (A3.lines) gl.deleteBuffer(A3.lines.buf);
  if (A3.points) gl.deleteBuffer(A3.points.buf);
  A3.lines = { buf: a3Buffer(gl, L), n: L.length / 11 };
  A3.points = { buf: a3Buffer(gl, Pt), n: Pt.length / 7 };
  A3.labels = labels;
}
function a3Draw() {
  if (A3.raf) return;
  A3.raf = requestAnimationFrame(() => { A3.raf = 0; a3Paint(); });
}
function a3Paint() {
  const gl = A3.gl, cv = A3.canvas;
  if (!gl || !cv.isConnected || !A3.mesh) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.max(200, Math.round(cv.clientWidth * dpr)), h = Math.max(200, Math.round(cv.clientHeight * dpr));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const cam = a3Camera(), dark = document.documentElement.dataset.theme === 'dark', attr = (p, name, size, stride, off) => { const l = gl.getAttribLocation(p, name); if (l < 0) return; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride * 4, off * 4); };
  gl.viewport(0, 0, w, h);
  gl.clearColor(dark ? 0.07 : 0.93, dark ? 0.09 : 0.95, dark ? 0.11 : 0.96, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  // armour
  let p = A3.prog.mesh;
  const use = prog => { for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i); gl.useProgram(prog); };
  use(p); gl.bindBuffer(gl.ARRAY_BUFFER, A3.mesh.buf);
  attr(p, 'a_pos', 3, 9, 0); attr(p, 'a_nrm', 3, 9, 3); attr(p, 'a_col', 3, 9, 6);
  gl.uniformMatrix4fv(gl.getUniformLocation(p, 'u_mvp'), false, cam.mvp);
  gl.uniform1f(gl.getUniformLocation(p, 'u_alpha'), A3.alpha);
  const lg = [cam.view.f[0] * -0.6 + cam.view.u[0] * 0.5 + cam.view.s[0] * 0.3, cam.view.f[1] * -0.6 + cam.view.u[1] * 0.5 + cam.view.s[1] * 0.3, cam.view.f[2] * -0.6 + cam.view.u[2] * 0.5 + cam.view.s[2] * 0.3], ll = Math.hypot(lg[0], lg[1], lg[2]);
  gl.uniform3f(gl.getUniformLocation(p, 'u_light'), lg[0] / ll, lg[1] / ll, lg[2] / ll);
  gl.enable(gl.DEPTH_TEST); gl.depthMask(A3.alpha > 0.97);
  if (A3.alpha <= 0.97) { gl.depthMask(true); gl.colorMask(false, false, false, false); gl.drawArrays(gl.TRIANGLES, 0, A3.mesh.n); gl.colorMask(true, true, true, true); gl.depthFunc(gl.LEQUAL); gl.depthMask(false); }
  gl.drawArrays(gl.TRIANGLES, 0, A3.mesh.n);
  gl.depthMask(true); gl.depthFunc(gl.LESS);
  // shells: once where they are in sight, once faintly through the armour
  for (const pass of [0, 1]) {
    if (pass) gl.disable(gl.DEPTH_TEST);
    const fade = pass ? (A3.alpha > 0.97 ? 0.28 : 0.6) : 1;
    if (A3.lines && A3.lines.n) {
      p = A3.prog.line; use(p); gl.bindBuffer(gl.ARRAY_BUFFER, A3.lines.buf);
      attr(p, 'a_p', 3, 11, 0); attr(p, 'a_q', 3, 11, 3); attr(p, 'a_side', 1, 11, 6); attr(p, 'a_col', 4, 11, 7);
      gl.uniformMatrix4fv(gl.getUniformLocation(p, 'u_mvp'), false, cam.mvp); gl.uniform2f(gl.getUniformLocation(p, 'u_view'), w, h); gl.uniform1f(gl.getUniformLocation(p, 'u_w'), 2.2 * dpr); gl.uniform1f(gl.getUniformLocation(p, 'u_fade'), fade);
      gl.drawArrays(gl.TRIANGLES, 0, A3.lines.n);
    }
    if (A3.points && A3.points.n) {
      p = A3.prog.point; use(p); gl.bindBuffer(gl.ARRAY_BUFFER, A3.points.buf);
      attr(p, 'a_pos', 3, 7, 0); attr(p, 'a_col', 3, 7, 3); attr(p, 'a_size', 1, 7, 6);
      gl.uniformMatrix4fv(gl.getUniformLocation(p, 'u_mvp'), false, cam.mvp); gl.uniform1f(gl.getUniformLocation(p, 'u_fade'), pass ? 0.75 : 1);
      gl.drawArrays(gl.POINTS, 0, A3.points.n);
    }
  }
  // labels over the picture
  const box = document.getElementById('ar-3d-lbl');
  if (box) {
    const m = cam.mvp;
    box.innerHTML = A3.labels.map(l => {
      const x = m[0] * l.p[0] + m[4] * l.p[1] + m[8] * l.p[2] + m[12], y = m[1] * l.p[0] + m[5] * l.p[1] + m[9] * l.p[2] + m[13], ww = m[3] * l.p[0] + m[7] * l.p[1] + m[11] * l.p[2] + m[15];
      if (ww <= 0) return '';
      const sx = (x / ww * 0.5 + 0.5) * 100, sy = (0.5 - y / ww * 0.5) * 100;
      if (sx < 0 || sx > 100 || sy < 0 || sy > 100) return '';
      return `<span class="ar-l3 ${l.cls}" style="left:${sx.toFixed(2)}%;top:${sy.toFixed(2)}%${l.col ? `;background:rgb(${l.col.map(v => Math.round(v * 255)).join(',')})` : ''}">${esc(l.text)}</span>`;
    }).join('');
  }
}
// The plate under the pointer: the same line through the armour the shells are sent along.
function a3Hover(e) {
  if (!A3.armor) return;
  const r = A3.canvas.getBoundingClientRect(), cam = a3Camera(), nx = (e.clientX - r.left) / r.width * 2 - 1, ny = 1 - (e.clientY - r.top) / r.height * 2, t = Math.tan(cam.fov / 2), asp = cam.w / cam.h;
  const d = [0, 1, 2].map(i => cam.view.f[i] + cam.view.s[i] * nx * t * asp + cam.view.u[i] * ny * t), l = Math.hypot(d[0], d[1], d[2]);
  const hit = rayPlates(A3.armor, [cam.eye[0], cam.eye[1], -cam.eye[2]], [d[0] / l, d[1] / l, -d[2] / l]).find(p => A3.zones[p.zone] !== false);
  a3Tip(hit ? { x: e.clientX - r.left, y: e.clientY - r.top, html: `<b>${hit.th} mm</b> ${esc(AR_ZONE[hit.zone] || hit.zone)}<small>${esc(hit.name)}${A3.armor.mat[hit.key] && A3.armor.mat[hit.key][2] ? ', ' + esc(A3.armor.mat[hit.key][2]) : ''}, seen at ${hit.ang.toFixed(0)}°</small>` } : null);
}
function a3Tip(t) {
  const el = document.getElementById('ar-3d-tip');
  if (!el) return;
  if (!t) { el.hidden = true; return; }
  el.hidden = false; el.innerHTML = t.html; el.style.left = (t.x + 14) + 'px'; el.style.top = (t.y + 14) + 'px';
}
// Ready-made views: from the gun along the shells, the side they struck, from above, and the ends.
function a3View(kind) {
  const c = A3.cam, s = A3.scene, d = s && s.dir || [1, 0, 0], P = A3.armor.pos;
  let lo = [9e9, 9e9, 9e9], hi = [-9e9, -9e9, -9e9];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i + k]); hi[k] = Math.max(hi[k], P[i + k]); }
  c.t = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, -(lo[2] + hi[2]) / 2];
  const len = hi[2] - lo[2];
  c.dist = len * 1.05;
  if (kind === 'gun' || kind === 'beside') { c.yaw = Math.atan2(-d[0], d[2]) + (kind === 'beside' ? 0.75 : 0); c.pitch = Math.max(0.05, Math.asin(Math.min(1, -d[1])) + (kind === 'beside' ? 0.32 : 0.12)); c.dist = kind === 'beside' ? len * 1.0 : len * (0.65 + 0.6 * Math.abs(d[0]) / (Math.hypot(d[0], d[2]) || 1)); if (s && s.focus) c.t = [s.focus[0], s.focus[1], -s.focus[2]]; }
  else if (kind === 'side') { c.yaw = d[0] > 0 ? -Math.PI / 2 : Math.PI / 2; c.pitch = 0.08; }
  else if (kind === 'top') { c.yaw = Math.PI / 2; c.pitch = 1.5; }
  else if (kind === 'bow') { c.yaw = Math.PI; c.pitch = 0.2; c.dist = len * 0.7; }
  else if (kind === 'stern') { c.yaw = 0; c.pitch = 0.2; c.dist = len * 0.7; }
  a3Draw();
}
// Puts the one canvas into the page that was just drawn and shows the scene. Called after every render of the tab.
function a3Mount(scene) {
  const host = document.getElementById('ar-3d');
  if (!host) return;
  if (!a3Init()) { host.innerHTML = '<p class="sub">This computer’s graphics driver does not offer WebGL, so the 3D view cannot be drawn.</p>'; return; }
  host.insertBefore(A3.canvas, host.firstChild);
  const fresh = A3.armor !== scene.armor, moved = !A3.scene || A3.scene.ship !== scene.ship;
  A3.scene = scene;
  if (fresh) { A3.armor = scene.armor; a3Mesh(); }
  a3Shells();
  if (fresh || moved) a3View('beside'); else a3Draw();
}
function a3Legend() {
  const bands = A3_SCALE.map((r, i) => `<span class="ar-th"><i style="background:rgb(${r[1]},${r[2]},${r[3]})"></i>${i ? A3_SCALE[i - 1][0] + 1 : 1}${i === A3_SCALE.length - 1 ? '+' : '–' + r[0]}</span>`).join('');
  const ang = [['Strikes well inside the ricochet angle', 0], ['Near it', 1], ['Past it', 2]].map(([t, i]) => `<span class="ar-th"><i class="round" style="background:rgb(${A3_ANGLE[i].map(v => Math.round(v * 255)).join(',')})"></i>${t}</span>`).join('');
  return `<div class="ar-ths"><b>Plate, mm</b>${bands}</div><div class="ar-ths"><b>Markers</b>${ang}<span class="ar-th"><i class="round" style="background:#fff"></i>Fuse fired</span><span class="ar-th"><i class="round small" style="background:#666"></i>Impact the server recorded, in its result’s colour</span></div>`;
}
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-act^="a3-"]');
  if (!t || !A3.armor) return;
  const act = t.dataset.act, v = t.dataset.v || '';
  if (act === 'a3-view') a3View(v);
  else if (act === 'a3-zone') { A3.zones[v] = A3.zones[v] === false; t.setAttribute('aria-pressed', String(A3.zones[v] !== false)); a3Mesh(); a3Draw(); }
});
document.addEventListener('input', e => {
  if (e.target.id === 'a3-alpha') { A3.alpha = Math.max(0.1, Math.min(1, +e.target.value / 100)); LS.set('arAlpha', A3.alpha); a3Draw(); }
});
