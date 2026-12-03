import test from 'node:test';
import assert from 'node:assert/strict';
import { splitContainer, decryptPayload, versionKeys } from '../replay/codec.mjs';

const hex = s => Uint8Array.from(s.match(/../g), b => parseInt(b, 16));

function container(blocks, payload) {
  const parts = blocks.map(b => new TextEncoder().encode(b));
  const out = new Uint8Array(8 + parts.reduce((t, p) => t + 4 + p.length, 0) + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x11343212, true);
  dv.setInt32(4, parts.length, true);
  let off = 8;
  for (const p of parts) { dv.setInt32(off, p.length, true); out.set(p, off + 4); off += 4 + p.length; }
  out.set(payload, off);
  return out;
}

test('splitContainer returns the first JSON block and the encrypted payload', () => {
  const meta = JSON.stringify({ clientVersionFromXml: '15, 11, 0, 9876543', mapName: 'x' });
  const r = splitContainer(container([meta, '{"second":true}'], Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9)));
  assert.equal(r.meta, meta);
  assert.deepEqual([...r.payload], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('splitContainer rejects other files and replays that are cut short', () => {
  assert.throws(() => splitContainer(new TextEncoder().encode('PK\x03\x04 this is a zip, not a replay')), /not a World of Warships replay/);
  const whole = container(['{"a":1}'], new Uint8Array(0));
  assert.throws(() => splitContainer(whole.subarray(0, whole.length - 3)), /cut short/);
});

test('versionKeys turns the client version into parser data names', () => {
  assert.deepEqual(versionKeys(JSON.stringify({ clientVersionFromXml: '15, 11, 0, 9876543' })),
    { label: '15.11.0', keys: ['15_11_0_9876543', '15_11_0'] });
});

// The ciphertext was made by an independent Python Blowfish (checked against Schneier's published
// test vectors) with the game's key, chaining each block with the previous plaintext as the game does.
test('decryptPayload undoes the game\'s Blowfish layer', () => {
  const payload = hex('aaaaaaaaaaaaaaaa54d5a99aa93237468dbcc70ea68d024687a8f5eb494642edcdcf6743099f39189a3b7fed6df538b93cbe16004ff9cc71');
  const plain = hex('0b30557a9fc4e90e33587da2c7ec11365b80a5caef14395e83a8cdf2173c6186abd0f51a3f6489aed3f81d42678cb1d6');
  assert.deepEqual([...decryptPayload(payload)], [...plain]);
});

test('decryptPayload ignores a trailing partial block', () => {
  const payload = hex('aaaaaaaaaaaaaaaa54d5a99aa9323746ffff');
  assert.deepEqual([...decryptPayload(payload)], [...hex('0b30557a9fc4e90e')]);
});
