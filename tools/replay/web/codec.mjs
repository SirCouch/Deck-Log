// Replay container + decryption for Deck Log.
// A .wowsreplay is: magic, N JSON blocks, then a Blowfish-encrypted zlib stream.
// The Blowfish start tables are the hex digits of pi (computed at build time).
const PI = '__PI__';
const KEY = Uint8Array.of(0x29, 0xB7, 0xC9, 0x09, 0x38, 0x3F, 0x84, 0x88, 0xFA, 0x98, 0xEC, 0x4E, 0x13, 0x19, 0x79, 0xFB);

export function splitContainer(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || dv.getUint32(0, true) !== 0x11343212) throw new Error('This is not a World of Warships replay file.');
  const count = dv.getInt32(4, true);
  let off = 8, meta = null;
  for (let i = 0; i < count; i++) {
    const size = dv.getInt32(off, true);
    off += 4;
    if (i === 0) meta = new TextDecoder('utf-8').decode(bytes.subarray(off, off + size));
    off += size;
    if (size < 0 || off > bytes.length) throw new Error('The replay file is cut short.');
  }
  return { meta, payload: bytes.subarray(off) };
}

function schedule(key) {
  const raw = Uint8Array.from(atob(PI), c => c.charCodeAt(0));
  const dv = new DataView(raw.buffer);
  const P = new Uint32Array(18);
  const S = new Uint32Array(1024);
  for (let i = 0; i < 18; i++) P[i] = dv.getUint32(i * 4);
  for (let i = 0; i < 1024; i++) S[i] = dv.getUint32((18 + i) * 4);
  for (let i = 0, j = 0; i < 18; i++) {
    let d = 0;
    for (let k = 0; k < 4; k++, j = (j + 1) % key.length) d = ((d << 8) | key[j]) >>> 0;
    P[i] ^= d;
  }
  let L = 0, R = 0;
  const encrypt = () => {
    for (let i = 0; i < 16; i++) {
      L = (L ^ P[i]) >>> 0;
      R = (R ^ ((((S[L >>> 24] + S[256 + ((L >>> 16) & 255)]) ^ S[512 + ((L >>> 8) & 255)]) + S[768 + (L & 255)]) >>> 0)) >>> 0;
      const t = L; L = R; R = t;
    }
    const t = L; L = R; R = t;
    R = (R ^ P[16]) >>> 0;
    L = (L ^ P[17]) >>> 0;
  };
  for (let i = 0; i < 18; i += 2) { encrypt(); P[i] = L; P[i + 1] = R; }
  for (let i = 0; i < 1024; i += 2) { encrypt(); S[i] = L; S[i + 1] = R; }
  return { P, S };
}

// Blowfish-ECB per 8-byte block, each plaintext block XORed with the previous output block.
// The first 8 bytes of the payload are skipped, as the game does.
export function decryptPayload(payload) {
  const { P, S } = schedule(KEY);
  const n = Math.floor((payload.length - 8) / 8);
  const out = new Uint8Array(n * 8);
  const src = new DataView(payload.buffer, payload.byteOffset + 8, n * 8);
  const dst = new DataView(out.buffer);
  let pL = 0, pR = 0;
  for (let b = 0; b < n; b++) {
    let L = src.getUint32(b * 8), R = src.getUint32(b * 8 + 4);
    for (let i = 17; i > 1; i--) {
      L = (L ^ P[i]) >>> 0;
      R = (R ^ ((((S[L >>> 24] + S[256 + ((L >>> 16) & 255)]) ^ S[512 + ((L >>> 8) & 255)]) + S[768 + (L & 255)]) >>> 0)) >>> 0;
      const t = L; L = R; R = t;
    }
    const t = L; L = R; R = t;
    R = (R ^ P[1]) >>> 0;
    L = (L ^ P[0]) >>> 0;
    pL = (L ^ pL) >>> 0;
    pR = (R ^ pR) >>> 0;
    dst.setUint32(b * 8, pL);
    dst.setUint32(b * 8 + 4, pR);
  }
  return out;
}

export function versionKeys(metaJson) {
  const v = String(JSON.parse(metaJson).clientVersionFromXml || '').replace(/\s/g, '').split(',');
  return { label: v.slice(0, 3).join('.'), keys: [v.slice(0, 4).join('_'), v.slice(0, 3).join('_')] };
}
