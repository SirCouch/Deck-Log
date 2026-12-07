// Ship ranges from the World of Warships install, for the range and radar circles of the Replay tab.
// content/GameParams.data is one pickle of every game parameter: the file's bytes reversed, then
// zlib. It is read here with a pickle reader that builds only plain data (see unpickle), then cut
// down to what the page draws: each ship's detection, gun, secondary and torpedo range and the
// radius of its radar, hydro and hydrophone, and the range modifiers of upgrades and captain
// skills. The paths follow landaire/wows-toolkit (MIT). Plain Node with no Electron, so the tests
// can load it; main.js runs readParams in a worker thread because the pickle is about 90 MB.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { parseIdx, readEntry, latestIdxDir } = require('./gamefiles');

// A pickle reader that builds only plain data: dicts become objects, lists and tuples arrays,
// class instances the object of their state. Globals are never looked up or called.
function unpickle(buf) {
  const stack = [], marks = [], memo = new Map();
  let p = 0;
  const pop = () => stack.pop(), top = () => stack[stack.length - 1], toMark = () => stack.splice(marks.pop());
  const str = n => { const s = buf.latin1Slice(p, p + n); p += n; return s; };
  const line = () => { const e = buf.indexOf(10, p), s = buf.latin1Slice(p, e); p = e + 1; return s; };
  const key = k => (typeof k === 'string' ? k : Array.isArray(k) ? k.join(',') : String(k));
  const long = n => { let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[p + i]); if (n && buf[p + n - 1] & 0x80) v -= 1n << BigInt(n * 8); p += n; return Number(v); };
  const build = (obj, state) => { if (Array.isArray(state) && state.length === 2 && !Array.isArray(obj)) { build(obj, state[0]); build(obj, state[1]); } else if (state && typeof state === 'object' && !Array.isArray(state) && obj && typeof obj === 'object') Object.assign(obj, state); };
  for (;;) {
    if (p >= buf.length) throw new Error('pickle ended early');
    const op = buf[p++];
    switch (op) {
      case 0x80: p++; break;                                             // PROTO
      case 0x2e: return pop();                                            // STOP
      case 0x28: marks.push(stack.length); break;                         // MARK
      case 0x30: pop(); break;                                            // POP
      case 0x31: toMark(); break;                                         // POP_MARK
      case 0x32: stack.push(top()); break;                                // DUP
      case 0x4e: stack.push(null); break;                                 // NONE
      case 0x88: stack.push(true); break;
      case 0x89: stack.push(false); break;
      case 0x4a: stack.push(buf.readInt32LE(p)); p += 4; break;           // BININT
      case 0x4b: stack.push(buf[p++]); break;                             // BININT1
      case 0x4d: stack.push(buf.readUInt16LE(p)); p += 2; break;          // BININT2
      case 0x49: { const s = line(); stack.push(s === '01' ? true : s === '00' ? false : Number(s)); break; }   // INT
      case 0x4c: stack.push(Number(line().replace(/L$/, ''))); break;     // LONG
      case 0x46: stack.push(Number(line())); break;                       // FLOAT
      case 0x8a: stack.push(long(buf[p++])); break;                       // LONG1
      case 0x8b: { const n = buf.readInt32LE(p); p += 4; stack.push(long(n)); break; }
      case 0x47: stack.push(buf.readDoubleBE(p)); p += 8; break;          // BINFLOAT
      case 0x55: stack.push(str(buf[p++])); break;                        // SHORT_BINSTRING
      case 0x54: { const n = buf.readInt32LE(p); p += 4; stack.push(str(n)); break; }                           // BINSTRING
      case 0x53: { const s = line(); stack.push(s.slice(1, -1)); break; }                                       // STRING
      case 0x58: { const n = buf.readUInt32LE(p); p += 4; stack.push(buf.utf8Slice(p, p + n)); p += n; break; } // BINUNICODE
      case 0x56: stack.push(line()); break;                               // UNICODE
      case 0x5d: case 0x29: stack.push([]); break;                        // EMPTY_LIST, EMPTY_TUPLE
      case 0x7d: stack.push({}); break;                                   // EMPTY_DICT
      case 0x6c: case 0x74: stack.push(toMark()); break;                  // LIST, TUPLE
      case 0x85: stack.push([pop()]); break;
      case 0x86: { const b = pop(), a = pop(); stack.push([a, b]); break; }
      case 0x87: { const c = pop(), b = pop(), a = pop(); stack.push([a, b, c]); break; }
      case 0x64: { const it = toMark(), d = {}; for (let i = 0; i + 1 < it.length; i += 2) d[key(it[i])] = it[i + 1]; stack.push(d); break; }   // DICT
      case 0x61: { const v = pop(), l = top(); if (Array.isArray(l)) l.push(v); break; }                         // APPEND
      case 0x65: { const it = toMark(), l = top(); if (Array.isArray(l)) for (const v of it) l.push(v); break; } // APPENDS
      case 0x73: { const v = pop(), k = pop(), d = top(); if (d && typeof d === 'object') d[key(k)] = v; break; } // SETITEM
      case 0x75: { const it = toMark(), d = top(); if (d && typeof d === 'object') for (let i = 0; i + 1 < it.length; i += 2) d[key(it[i])] = it[i + 1]; break; }   // SETITEMS
      case 0x71: memo.set(buf[p++], top()); break;                        // BINPUT
      case 0x72: memo.set(buf.readUInt32LE(p), top()); p += 4; break;     // LONG_BINPUT
      case 0x70: memo.set(Number(line()), top()); break;                  // PUT
      case 0x68: stack.push(memo.get(buf[p++])); break;                   // BINGET
      case 0x6a: stack.push(memo.get(buf.readUInt32LE(p))); p += 4; break;
      case 0x67: stack.push(memo.get(Number(line()))); break;             // GET
      case 0x63: line(); line(); stack.push(null); break;                 // GLOBAL: never resolved
      case 0x52: { const args = pop(); pop(); stack.push(Array.isArray(args) && args.length === 1 && Array.isArray(args[0]) ? args[0].slice() : {}); break; }   // REDUCE: a set or list of items stays a list, anything else is an empty object for BUILD to fill
      case 0x81: pop(); pop(); stack.push({}); break;                     // NEWOBJ
      case 0x6f: { toMark(); stack.push({}); break; }                     // OBJ
      case 0x69: { line(); line(); toMark(); stack.push({}); break; }     // INST
      case 0x62: { const state = pop(); build(top(), state); break; }     // BUILD
      default: throw new Error('pickle opcode ' + op + ' at ' + (p - 1) + ' is not supported');
    }
  }
}

const BW_M = 30;                          // GameParams distances in BigWorld units are 30 m each
const RANGE_MODS = { visibilityDistCoeff: 'vis', GMMaxDist: 'gm', GSMaxDist: 'gs' };
const CIRCLE_TYPES = new Set(['rls', 'sonar', 'hydrophone', 'submarineLocator']);
const round = v => Math.round(v * 100) / 100;
// A modifier is one number or a number per ship class; only values other than 1 are kept.
function rangeMods(modifiers) {
  const out = {};
  for (const [k, short] of Object.entries(RANGE_MODS)) {
    const v = modifiers && modifiers[k];
    if (typeof v === 'number' && v !== 1) out[short] = v;
    else if (v && typeof v === 'object') { const by = {}; for (const [cls, n] of Object.entries(v)) if (typeof n === 'number' && n !== 1) by[cls] = n; if (Object.keys(by).length) out[short] = by; }
  }
  return Object.keys(out).length ? out : null;
}
// The metres a consumable reaches: a hydrophone's wave radius, or the distance it detects ships at.
function abilityRadius(variant) {
  if (!variant || typeof variant !== 'object') return null;
  const get = k => (variant.logic && typeof variant.logic[k] === 'number' ? variant.logic[k] : typeof variant[k] === 'number' ? variant[k] : null);
  const wave = get('hydrophoneWaveRadius'), dist = get('distShip');
  return wave ? wave : dist ? dist * BW_M : null;
}
// What the ballistics need of a gun shell (Projectile, species Artillery), under short names:
// kind AP | HE | CS, d calibre m, m mass kg, v muzzle velocity m/s, cd air drag, k Krupp, norm normalisation deg,
// ric and aric the angles from the plate normal where a ricochet may and must happen, fuse s, thr mm of armour
// that arm the fuse, cap, pen the flat penetration of HE and SAP in mm, dmg.
function shellOf(p) {
  if (!p || !(p.bulletDiametr > 0) || !(p.bulletMass > 0) || !(p.bulletSpeed > 0)) return null;
  const n = k => (typeof p[k] === 'number' ? p[k] : null), kind = String(p.ammoType || '');
  return { n: p.name || '', kind, d: p.bulletDiametr, m: p.bulletMass, v: p.bulletSpeed, cd: n('bulletAirDrag'), k: n('bulletKrupp'), norm: n('bulletCapNormalizeMaxAngle'),
    ric: n('bulletRicochetAt'), aric: n('bulletAlwaysRicochetAt'), fuse: n('bulletDetonator'), thr: n('bulletDetonatorThreshold'), cap: p.bulletCap ? 1 : 0,
    pen: kind === 'HE' ? n('alphaPiercingHE') : kind === 'CS' ? n('alphaPiercingCS') : null, dmg: n('alphaDamage') };
}
// P: { name: param }. -> { ships: { id: { det, air (km), mb, sec, torp (m), cr: { consumable type: m } } },
//   mods: { upgrade name: { vis, gm, gs } }, skills: { skill name: { vis, gm, gs } } }
function extractParams(P) {
  const ships = {}, mods = {}, skills = {}, armor = {}, shells = {};
  let crew = null;
  for (const [name, p] of Object.entries(P || {})) {
    const type = p && p.typeinfo && p.typeinfo.type;
    try {
      if (type === 'Modernization') { const m = rangeMods(p.modifiers); if (m) mods[name] = m; }
      else if (type === 'Projectile' && p.typeinfo.species === 'Artillery' && typeof p.id === 'number') { const sh = shellOf(p); if (sh) shells[p.id] = sh; }
      else if (type === 'Crew' && p.Skills && (!crew || /DefaultCrew/i.test(name) && !/DefaultCrew/i.test(crew[0]))) crew = [name, p];
      else if (type === 'Ship' && typeof p.id === 'number') {
        const ups = Object.entries(p.ShipUpgradeInfo || {}).filter(([, u]) => u && typeof u === 'object' && u.ucType && u.components), s = { cr: {} };
        const comp = (u, kind) => { const n = u.components[kind]; return n && n.length ? p[n[0]] : null; };
        const hulls = ups.filter(([, u]) => u.ucType === '_Hull'), later = new Set(hulls.map(([, u]) => u.prev).filter(Boolean));
        const top = (hulls.find(([k]) => !later.has(k)) || hulls[hulls.length - 1] || [])[1], hull = top && comp(top, 'hull');
        if (hull && typeof hull.model === 'string' && hull.armor && typeof hull.armor === 'object') {        // the hull's armour model and the mm of each plate key
          const th = {};
          for (const [k, v] of Object.entries(hull.armor)) if (typeof v === 'number' && v > 0) th[k] = v;
          // the armoured mounts of that hull (turrets, secondary guns): each has its own model and plate thicknesses
          const mounts = [];
          for (const names of Object.values(top.components)) for (const cn of names || []) {
            const c = p[cn];
            if (!c || typeof c !== 'object') continue;
            for (const [hp, m] of Object.entries(c)) {
              if (!/^HP_/.test(hp) || !m || typeof m !== 'object' || typeof m.model !== 'string' || !m.model || !m.armor || typeof m.armor !== 'object') continue;
              const mth = {};
              for (const [k, v] of Object.entries(m.armor)) if (typeof v === 'number' && v > 0) mth[k] = v;
              if (!Object.keys(mth).length) continue;
              const mt = { hp, model: m.model, th: mth };
              if (m.typeinfo && m.typeinfo.species === 'Main') {          // main turrets follow the ship's aim, within their arc
                mt.main = 1;
                if (Array.isArray(m.horizSector) && m.horizSector.length === 2 && m.horizSector.every(v => typeof v === 'number')) mt.sec = m.horizSector;
              }
              mounts.push(mt);
            }
          }
          armor[p.id] = { model: hull.model, th, mounts };
        }
        if (hull && hull.visibilityFactor > 0) s.det = round(hull.visibilityFactor);
        if (hull && hull.visibilityFactorByPlane > 0) s.air = round(hull.visibilityFactorByPlane);
        let mb = 0, sec = 0, torp = 0;
        for (const [, u] of ups) {
          if (u.ucType === '_Hull' || u.ucType === '_Artillery') { const a = comp(u, 'artillery'); if (a && a.maxDist > mb) mb = a.maxDist; }
          if (u.ucType === '_Hull') { const a = comp(u, 'atba'); if (a && a.maxDist > sec) sec = a.maxDist; }
          if (u.ucType === '_Torpedoes') { const t = comp(u, 'torpedoes'); for (const l of Object.values(t || {})) for (const ammo of (l && l.ammoList) || []) { const d = P[ammo] && P[ammo].maxDist; if (d * BW_M > torp) torp = d * BW_M; } }
        }
        if (mb) s.mb = Math.round(mb); if (sec) s.sec = Math.round(sec); if (torp) s.torp = Math.round(torp);
        for (const slot of Object.values(p.ShipAbilities || {})) for (const pair of (slot && slot.abils) || []) {
          const ab = P[pair[0]], v = ab && ab[pair[1]], kind = v && v.consumableType, r = CIRCLE_TYPES.has(kind) ? abilityRadius(v) : null;
          if (r) s.cr[kind] = Math.round(r);
        }
        if (!Object.keys(s.cr).length) delete s.cr;
        if (Object.keys(s).length) ships[p.id] = s;
      }
    } catch (e) { /* one odd parameter does not stop the rest */ }
  }
  if (crew) for (const [name, sk] of Object.entries(crew[1].Skills)) { const m = rangeMods(sk && sk.modifiers); if (m) skills[name] = m; }
  return { ships, mods, skills, armor, shells };
}
// The part of the ship a plate belongs to, from the game's name for its collision material
// (after zone_from_material_name in landaire/wows-toolkit, MIT).
function zoneOf(name) {
  const n = String(name || ''), st = p => n.startsWith(p), en = p => n.endsWith(p);
  if (st('Dual_')) {
    const r = n.slice(5);
    return r.startsWith('Cit') || r.startsWith('OCit') ? 'Citadel' : r.startsWith('Cas') ? 'Casemate' : r.startsWith('SSC') || r.startsWith('SS_') ? 'Superstructure'
      : r.startsWith('Bow') ? 'Bow' : r.startsWith('St_') ? 'Stern' : 'Other';
  }
  if (en('Cit')) return 'Citadel';
  if (en('Cas')) return 'Casemate';
  if (en('SSC')) return 'Superstructure';
  if (en('Bow')) return 'Bow';
  if (en('Stern')) return 'Stern';
  if (en('SS')) return st('SG') ? 'SteeringGear' : 'Superstructure';
  if (st('Bow')) return 'Bow';
  if (st('St_')) return 'Stern';
  if (st('Cit') || st('OCit')) return 'Citadel';
  if (st('Cas')) return 'Casemate';
  if (st('SSC') || st('SS_')) return 'Superstructure';
  if (st('Tur') || st('AuTurret') || st('Art')) return 'Turret';
  if (st('Rudder') || st('SG')) return 'SteeringGear';
  if (st('Bulge')) return 'TorpedoProtection';
  if (st('Bridge') || st('Funnel')) return 'Superstructure';
  return 'Hull';                                   // plain plating: Deck, Belt, Trans, ConstrSide
}
// The game's asset index (content/assets.bin, a BigWorld prototype database; layout after docs/MODELS.md of
// landaire/wows-toolkit). Only what placing mounts needs: the named nodes of a .visual with their transforms
// in the model's space. -> { nodes(name) -> { node name: 16 numbers, column-major } } for a file name such as
// 'BSB009_Conqueror_1949_Bow.visual'.
function assetIndex(A) {
  if (A.length < 0x70 || A.readUInt32LE(0) !== 0x42574442) throw new Error('not an asset index');
  const B = 0x10, rel = (base, off) => base + Number(A.readBigInt64LE(off));
  const sCap = A.readUInt32LE(B), sBuckets = rel(B, B + 8), sValues = rel(B, B + 0x10), sData = rel(B, B + 0x20);
  const rCap = A.readUInt32LE(B + 0x28), rBuckets = rel(B + 0x28, B + 0x30), rValues = rel(B + 0x28, B + 0x38);
  const pCount = A.readUInt32LE(B + 0x40), pData = rel(B + 0x40, B + 0x48), dCount = A.readUInt32LE(B + 0x50), dPtr = rel(B, B + 0x58);
  let visuals = -1;
  for (let i = 0; i < dCount; i++) { const e = dPtr + i * 0x18; if (A.readUInt32LE(e) === 0x480DC57B) visuals = rel(e, e + 0x10) + 0x10; }
  const str = id => {
    for (let n = 0, slot = id % sCap; n < sCap; n++, slot = (slot + 1) % sCap) {
      const key = A.readUInt32LE(sBuckets + slot * 8);
      if (!key && !A.readUInt32LE(sBuckets + slot * 8 + 4)) return null;
      if (key === id) { const o = sData + A.readUInt32LE(sValues + slot * 4); return A.toString('utf8', o, A.indexOf(0, o)); }
    }
    return null;
  };
  const where = id => {
    for (let n = 0, slot = Number(id % BigInt(rCap)); n < rCap; n++, slot = (slot + 1) % rCap) {
      if (!A.readBigUInt64LE(rBuckets + slot * 16 + 8)) return null;
      if (A.readBigUInt64LE(rBuckets + slot * 16) === id) return A.readUInt32LE(rValues + slot * 4);
    }
    return null;
  };
  const byName = new Map();
  for (let i = 0; i < pCount; i++) {
    const e = pData + i * 32, n = A.readUInt32LE(e + 0x10), o = rel(e + 0x10, e + 0x18);
    if (n < 8 || A.toString('latin1', o + n - 8, o + n - 1) !== '.visual') continue;
    const name = A.toString('latin1', o, o + n - 1).toLowerCase();
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(A.readBigUInt64LE(e));
  }
  const mul = (a, c) => { const o = new Array(16).fill(0); for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) { let v = 0; for (let k = 0; k < 4; k++) v += a[k * 4 + row] * c[col * 4 + k]; o[col * 4 + row] = v; } return o; };
  function nodes(name) {
    const out = {};
    for (const id of byName.get(String(name).toLowerCase()) || []) {
      const v = where(id);
      if (v == null || (v & 0xff) !== 4 || visuals < 0) continue;          // blob 1: a visual
      const b = visuals + (v >>> 8) * 0x70, n = A.readUInt32LE(b), names = rel(b, b + 8), index = rel(b, b + 0x10), mats = rel(b, b + 0x20), parents = rel(b, b + 0x28);
      const mat = k => { const m = new Array(16); for (let j = 0; j < 16; j++) m[j] = A.readFloatLE(mats + k * 64 + j * 4); return m; };
      for (let k = 0; k < n; k++) {
        const nm = str(A.readUInt32LE(names + k * 4));
        let at = A.readUInt16LE(index + k * 2);
        if (!nm || at >= n) continue;
        let m = mat(at);
        for (let guard = 0; guard < n; guard++) { const up = A.readUInt16LE(parents + at * 2); if (up === 0xffff || up >= n) break; m = mul(mat(up), m); at = up; }
        out[nm] = m;
      }
    }
    return out;
  }
  return { nodes, names: () => [...byName.keys()] };
}
// Gives each mount of each ship the place of its hardpoint on the hull: the HP_ node of that name in the
// hull's visuals (the hull's own and its parts, 'X.visual', 'X_Bow.visual', ...). A mount whose hardpoint the
// hull does not carry (one that sits on another mount) is dropped.
function placeMounts(armor, assets) {
  const all = assets.names();
  for (const entry of Object.values(armor)) {
    if (!entry.mounts || !entry.mounts.length) continue;
    const base = path.posix.basename(String(entry.model)).replace(/\.model$/i, '').toLowerCase(), hp = {};
    for (const name of all) if (name === base + '.visual' || name.startsWith(base + '_')) Object.assign(hp, Object.fromEntries(Object.entries(assets.nodes(name)).filter(([k]) => k.startsWith('HP_'))));
    entry.mounts = entry.mounts.filter(m => hp[m.hp]).map(m => Object.assign(m, { m: hp[m.hp].map(v => Math.round(v * 1e5) / 1e5) }));
  }
  return armor;
}
// The armour triangles of one .geometry file: { keys: [plate key per triangle], pos: [x, y, z per corner] } in
// the ship model's own space (starboard +x, up +y, bow +z; one unit is 15 m, and one world unit of the replay).
// Each armour model is a list of 16-byte entries: two for the whole model, then per plate group two heading
// entries (the plate key (layer << 16 | material) first, the corner count last) and its corners.
function armorTriangles(buf) {
  const keys = [], pos = [];
  if (buf.length < 0x48) return { keys, pos };
  const count = buf.readUInt32LE(0x14), base = Number(buf.readBigInt64LE(0x40));
  for (let i = 0; i < count; i++) {
    const s = base + i * 0x20;
    if (s + 0x20 > buf.length) break;
    const size = Number(buf.readBigUInt64LE(s)), data = s + Number(buf.readBigInt64LE(s + 0x18)), end = data + size;
    if (data < 0 || end > buf.length) continue;
    for (let o = data + 32; o + 32 <= end;) {
      const key = buf.readUInt32LE(o), n = buf.readUInt32LE(o + 28);
      o += 32;
      if (o + n * 16 > end) break;
      for (let v = 0; v + 2 < n; v += 3) { keys.push(key); for (let c = 0; c < 3; c++) { const q = o + (v + c) * 16; pos.push(buf.readFloatLE(q), buf.readFloatLE(q + 4), buf.readFloatLE(q + 8)); } }
      o += n * 16;
    }
  }
  return { keys, pos };
}
function files2(idxDir) {
  let out = [];
  for (const f of fs.readdirSync(idxDir).filter(f => /\.idx$/i.test(f))) { try { out = out.concat(parseIdx(fs.readFileSync(path.join(idxDir, f))).filter(r => /assets\.bin$/i.test(r.path))); } catch (e) { /* next */ } }
  return out;
}
// Every .geometry record of the install's newest build, by the folder it is in (lower case).
function geometryIndex(root) {
  const idxDir = latestIdxDir(root), dirs = new Map();
  if (!idxDir) return dirs;
  for (const f of fs.readdirSync(idxDir).filter(f => /\.idx$/i.test(f))) {
    let files;
    try { files = parseIdx(fs.readFileSync(path.join(idxDir, f))); } catch (e) { continue; }
    for (const rec of files) if (/\.geometry$/i.test(rec.path)) { const d = path.posix.dirname(rec.path).toLowerCase(); if (!dirs.has(d)) dirs.set(d, []); dirs.get(d).push(rec); }
  }
  return dirs;
}
// One ship's hull armour: entry is { model, th } from extractParams, dirs from geometryIndex.
// -> { keys, pos (rounded to millimetres of the model), th, mat: { key: [material name, zone, mount] }, hull (how
// many triangles are the hull's), parts: [{ hp, from, n, p, rest, main, sec }] one per mount } or null when the
// install has no such model.
async function shipArmor(root, entry, dirs) {
  const recs = entry && dirs.get(path.posix.dirname(String(entry.model)).toLowerCase());
  if (!recs) return null;
  const keys = [], pos = [], th = Object.assign({}, entry.th), mat = {}, r3 = v => Math.round(v * 1000) / 1000;
  for (const rec of recs) {
    const part = armorTriangles(await readEntry(path.join(root, 'res_packages'), rec));
    for (const k of part.keys) keys.push(k);
    for (const v of part.pos) pos.push(r3(v));
  }
  for (const k of new Set(keys)) { const name = MATERIALS[k & 0xff] || ''; mat[k] = [name, zoneOf(name)]; }
  // each mount's own armour model, moved to its hardpoint. Its plates get keys of their own (the mount's
  // number above bit 24) because every mount has its own thicknesses; a plate the mount does not list
  // falls back to the hull's.
  const models = new Map(), parts = [];
  let hullTris = keys.length, n = 0;
  for (const mt of entry.mounts || []) {
    if (!mt.m) continue;
    const want = String(mt.model).replace(/\.model$/i, '.geometry').toLowerCase();
    if (!models.has(want)) {
      const rec = (dirs.get(path.posix.dirname(want)) || []).find(x => x.path.toLowerCase() === want);
      models.set(want, rec ? armorTriangles(await readEntry(path.join(root, 'res_packages'), rec)) : null);
    }
    const part = models.get(want), m = mt.m, base = ++n * 0x1000000;
    if (!part || !part.keys.length) continue;
    // what turning it needs: its triangles, its pivot, and where it points as built (degrees from the bow towards starboard)
    parts.push({ hp: mt.hp, from: keys.length, n: part.keys.length, p: [r3(m[12]), r3(m[13]), r3(m[14])], rest: Math.round(Math.atan2(m[8], m[10]) * 1800 / Math.PI) / 10, main: mt.main ? 1 : 0, sec: mt.sec || null });
    for (const k of part.keys) {
      const key = base + k;
      keys.push(key);
      if (!(key in mat)) { const name = MATERIALS[k & 0xff] || ''; mat[key] = [name, zoneOf(name), mt.hp]; const t = mt.th[k] != null ? mt.th[k] : entry.th[k]; if (t > 0) th[key] = t; }
    }
    for (let i = 0; i < part.pos.length; i += 3) {
      const x = part.pos[i], y = part.pos[i + 1], z = part.pos[i + 2];
      pos.push(r3(m[0] * x + m[4] * y + m[8] * z + m[12]), r3(m[1] * x + m[5] * y + m[9] * z + m[13]), r3(m[2] * x + m[6] * y + m[10] * z + m[14]));
    }
  }
  return keys.length ? { keys, pos, th, mat, hull: hullTris, parts } : null;
}
// Reads and cuts down the newest build's parameters of one install. -> { build, ships, mods, skills }
async function readParams(root) {
  const idxDir = latestIdxDir(root);
  if (!idxDir) throw new Error('no game index found');
  let rec = null;
  for (const f of fs.readdirSync(idxDir).filter(f => /\.idx$/i.test(f)).sort((a, b) => (/^system_data/i.test(b) ? 1 : 0) - (/^system_data/i.test(a) ? 1 : 0))) {
    let files;
    try { files = parseIdx(fs.readFileSync(path.join(idxDir, f))); } catch (e) { continue; }
    rec = files.find(r => /^content\/GameParams\.data$/i.test(r.path));
    if (rec) break;
  }
  if (!rec) throw new Error('the install has no GameParams.data');
  const packed = Buffer.from(await readEntry(path.join(root, 'res_packages'), rec)).reverse();
  let all = unpickle(zlib.inflateSync(packed));
  if (Array.isArray(all)) all = all[0];
  const out = extractParams(all && all[''] && typeof all[''] === 'object' ? all[''] : all);
  all = null;
  try {                                             // where each armoured mount sits on its hull
    const rec2 = files2(idxDir).find(r => /^content\/assets\.bin$/i.test(r.path));
    if (rec2) placeMounts(out.armor, assetIndex(Buffer.from(await readEntry(path.join(root, 'res_packages'), rec2))));
    else for (const e of Object.values(out.armor)) e.mounts = [];
  } catch (e) { for (const a of Object.values(out.armor)) a.mounts = []; }
  out.build = path.basename(path.dirname(idxDir));
  return out;
}

module.exports = { unpickle, rangeMods, abilityRadius, shellOf, zoneOf, extractParams, armorTriangles, assetIndex, placeMounts, geometryIndex, shipArmor, readParams };

const MATERIALS = require('./armor_materials.json');      // the game's collision material names by id, from wows-toolkit

// As a worker thread: read the install named in workerData and post the result.
const wt = require('worker_threads');
if (!wt.isMainThread && wt.workerData && wt.workerData.decklogParams) {
  readParams(wt.workerData.decklogParams).then(v => wt.parentPort.postMessage({ ok: true, v }), e => wt.parentPort.postMessage({ ok: false, error: String(e && e.message || e) }));
}
