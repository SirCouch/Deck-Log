// A replay as the game leaves it when its recorder goes back to port before the battle ends, and the same file once the game
// has added the results (kind 0x22) to it, when the battle ends, minutes later: leftAt(bytes, at) cuts a whole battle at
// `at` seconds of its recording. For the tests only: the reverse of replay/codec.mjs, whose Blowfish tables it reads, and
// checked against it (decrypt reads a file as the worker does).
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const KEY = Buffer.from([0x29, 0xB7, 0xC9, 0x09, 0x38, 0x3F, 0x84, 0x88, 0xFA, 0x98, 0xEC, 0x4E, 0x13, 0x19, 0x79, 0xFB]);
const MAGIC = 0x11343212, RESULTS = 0x22;

let cipher = null;
function tables() {
  if (cipher) return cipher;
  const src = fs.readFileSync(path.join(__dirname, '..', 'replay', 'codec.mjs'), 'utf8');
  const raw = Buffer.from(/const PI = '([^']+)'/.exec(src)[1], 'base64');
  const P = new Uint32Array(18), S = new Uint32Array(1024);
  for (let i = 0; i < 18; i++) P[i] = raw.readUInt32BE(i * 4);
  for (let i = 0; i < 1024; i++) S[i] = raw.readUInt32BE((18 + i) * 4);
  for (let i = 0, j = 0; i < 18; i++) {
    let d = 0;
    for (let k = 0; k < 4; k++, j = (j + 1) % KEY.length) d = ((d << 8) | KEY[j]) >>> 0;
    P[i] = (P[i] ^ d) >>> 0;
  }
  const F = L => ((((S[L >>> 24] + S[256 + ((L >>> 16) & 255)]) >>> 0) ^ S[512 + ((L >>> 8) & 255)]) + S[768 + (L & 255)]) >>> 0;
  const run = (L, R, order) => {
    for (let i = 0; i < 16; i++) { L = (L ^ P[order[i]]) >>> 0; R = (R ^ F(L)) >>> 0; const t = L; L = R; R = t; }
    const t = L; L = R; R = t;
    return [(L ^ P[order[17]]) >>> 0, (R ^ P[order[16]]) >>> 0];
  };
  const up = [...Array(18).keys()], down = up.slice().reverse();
  let L = 0, R = 0;
  for (let i = 0; i < 18; i += 2) { [L, R] = run(L, R, up); P[i] = L; P[i + 1] = R; }
  for (let i = 0; i < 1024; i += 2) { [L, R] = run(L, R, up); S[i] = L; S[i + 1] = R; }
  return (cipher = { enc: (L, R) => run(L, R, up), dec: (L, R) => run(L, R, down) });
}

// -> { meta (the first JSON block, as bytes), stream (the packets) }
function decrypt(bytes) {
  const b = Buffer.from(bytes);
  if (b.readUInt32LE(0) !== MAGIC) throw new Error('not a replay');
  let off = 8, meta = null;
  for (let i = 0, n = b.readInt32LE(4); i < n; i++) { const size = b.readInt32LE(off); if (i === 0) meta = b.subarray(off + 4, off + 4 + size); off += 4 + size; }
  const body = b.subarray(off + 8), n = Math.floor(body.length / 8), out = Buffer.alloc(n * 8), { dec } = tables();
  let pL = 0, pR = 0;
  for (let i = 0; i < n; i++) {
    const [L, R] = dec(body.readUInt32BE(i * 8), body.readUInt32BE(i * 8 + 4));
    pL = (L ^ pL) >>> 0; pR = (R ^ pR) >>> 0;
    out.writeUInt32BE(pL, i * 8); out.writeUInt32BE(pR, i * 8 + 4);
  }
  return { meta, stream: zlib.inflateSync(out, { finishFlush: zlib.constants.Z_SYNC_FLUSH }) };
}

function encrypt(meta, stream) {
  const z = zlib.deflateSync(stream, { level: 9 }), body = Buffer.concat([z, Buffer.alloc(-z.length % 8 & 7)]), out = Buffer.alloc(body.length), { enc } = tables();
  let pL = 0, pR = 0;
  for (let i = 0; i < body.length; i += 8) {
    const L = body.readUInt32BE(i), R = body.readUInt32BE(i + 4), [cL, cR] = enc((L ^ pL) >>> 0, (R ^ pR) >>> 0);
    out.writeUInt32BE(cL, i); out.writeUInt32BE(cR, i + 4);
    pL = L; pR = R;
  }
  const head = Buffer.alloc(12);
  head.writeUInt32LE(MAGIC, 0); head.writeInt32LE(1, 4); head.writeInt32LE(meta.length, 8);
  return Buffer.concat([head, meta, Buffer.alloc(8), out]);
}

// -> { early: the packets up to `at` seconds, later: the same and the results }
function leftAt(bytes, at) {
  const { meta, stream } = decrypt(bytes), kept = [], results = [];
  for (let off = 0; off + 12 <= stream.length;) {
    const size = stream.readUInt32LE(off), kind = stream.readUInt32LE(off + 4), t = stream.readFloatLE(off + 8), packet = stream.subarray(off, off + 12 + size);
    if (kind === RESULTS) results.push(packet); else if (t <= at) kept.push(packet);
    off += 12 + size;
  }
  if (!results.length) throw new Error('this replay has no results');
  return { early: encrypt(meta, Buffer.concat(kept)), later: encrypt(meta, Buffer.concat(kept.concat(results))) };
}

// The same battle with another date in its header, as in the second replay the game writes when the player rejoins a battle
// they were disconnected from: its own date, and so its own id, and the battle's number (meta.arena) of the first.
function retimed(bytes, dateTime) {
  const { meta, stream } = decrypt(bytes), head = JSON.parse(meta.toString('utf8'));
  head.dateTime = dateTime;
  return encrypt(Buffer.from(JSON.stringify(head)), stream);
}

module.exports = { leftAt, retimed, decrypt, encrypt };
