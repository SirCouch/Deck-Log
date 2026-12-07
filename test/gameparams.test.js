const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/main/gameparams.js');

// pickle.dumps({'': {'A': GPData(id=7, name=..., typeinfo={'type': 'Ship'}), 'n': [1, -2, 3.5, 2**40, True, None, (1, 'x')], 'u': u'café', 3: 'int key'}})
const P1 = '7d7100580000000071017d710228580100000041710363636f70795f7265670a5f7265636f6e7374727563746f720a710428635f5f6d61696e5f5f0a4750446174610a7105635f5f6275696c74696e5f5f0a6f626a6563740a71064e7471075271087d71092858020000006964710a4b0758040000006e616d65710b580c000000505853423030315f54657374710c580800000074797065696e666f710d7d710e580400000074797065710f580400000053686970711073756258010000006e71115d7112284b014afeffffff47400c0000000000004c313039393531313632373737364c0a4930310a4e284b0158010000007871137471146558010000007571155805000000636166c3a971164b035807000000696e74206b6579711775732e';
const P2 = '80027d7100580000000071017d7102285801000000417103635f5f6d61696e5f5f0a4750446174610a7104298171057d7106285802000000696471074b0758040000006e616d657108580c000000505853423030315f546573747109580800000074797065696e666f710a7d710b580400000074797065710c580400000053686970710d73756258010000006e710e5d710f284b014afeffffff47400c0000000000008a06000000000001884e4b0158010000007871108671116558010000007571125805000000636166c3a971134b035807000000696e74206b6579711475732e';

test('unpickle builds plain data from protocol 1 and 2 pickles and never resolves a class', () => {
  const want = { '': { A: { id: 7, name: 'PXSB001_Test', typeinfo: { type: 'Ship' } }, n: [1, -2, 3.5, 2 ** 40, true, null, [1, 'x']], u: 'café', 3: 'int key' } };
  assert.deepEqual(G.unpickle(Buffer.from(P1, 'hex')), want);
  assert.deepEqual(G.unpickle(Buffer.from(P2, 'hex')), want);
  assert.equal(Object.getPrototypeOf(G.unpickle(Buffer.from(P2, 'hex'))[''].A), Object.prototype, 'an instance is only the object of its state');
  assert.throws(() => G.unpickle(Buffer.from('8002ff', 'hex')), /not supported/);
  assert.throws(() => G.unpickle(Buffer.from('80027d', 'hex')), /ended early/);
});

test('rangeMods keeps the range modifiers that change something', () => {
  assert.deepEqual(G.rangeMods({ GMMaxDist: 1.08, GMIdealRadius: 0.93, GSMaxDist: 1 }), { gm: 1.08 });
  assert.deepEqual(G.rangeMods({ visibilityDistCoeff: { Cruiser: 0.9, Battleship: 1 } }), { vis: { Cruiser: 0.9 } });
  assert.equal(G.rangeMods({ shootShift: 1.05 }), null);
  assert.equal(G.rangeMods(null), null);
});

test('abilityRadius reads metres from a consumable variant', () => {
  assert.equal(G.abilityRadius({ logic: { distShip: 400 } }), 12000);
  assert.equal(G.abilityRadius({ distShip: 250 }), 7500, 'older clients keep it on the variant');
  assert.equal(G.abilityRadius({ logic: { hydrophoneWaveRadius: 8000, distShip: 1 } }), 8000);
  assert.equal(G.abilityRadius({ logic: {} }), null);
});

test('extractParams cuts the parameters down to ranges, radii and range modifiers', () => {
  const P = {
    PXSC001_Test: { id: 42, typeinfo: { type: 'Ship', species: 'Cruiser' },
      ShipUpgradeInfo: { costXP: 1,
        H1: { ucType: '_Hull', prev: '', components: { hull: ['A_Hull'], artillery: ['A_Art'], atba: ['A_ATBA'] } },
        H2: { ucType: '_Hull', prev: 'H1', components: { hull: ['B_Hull'], artillery: ['A_Art'], atba: ['B_ATBA'] } },
        G2: { ucType: '_Artillery', prev: '', components: { artillery: ['B_Art'] } },
        T1: { ucType: '_Torpedoes', prev: '', components: { torpedoes: ['A_Torp'] } } },
      A_Hull: { visibilityFactor: 12.5, visibilityFactorByPlane: 8 }, B_Hull: { visibilityFactor: 11.234, visibilityFactorByPlane: 7.5, model: 'content/ship/X/X.model', armor: { 65574: 76, 7: 0, bad: 'x' } },
      A_Art: { maxDist: 15000, HP_XGM_1: { model: 'content/gun/G/G.model', armor: { 65568: 254, 9: 0 } }, HP_XGM_2: { model: 'content/gun/G/G.model' }, HP_XGM_3: { model: '', armor: { 1: 5 } } }, B_Art: { maxDist: 16500.4 }, A_ATBA: { maxDist: 5000 }, B_ATBA: { maxDist: 6600 },
      A_Torp: { numTubes: 3, HP_1: { ammoList: ['PXPT001', 'PXPT002'] } },
      ShipAbilities: { AbilitySlot0: { slot: 0, abils: [['PCY019_RLSSearch', 'USSR_10'], ['PCY008_SonarSearch', 'C_8_10']] }, AbilitySlot1: { slot: 1, abils: [['PCY001_CrashCrew', 'Default']] } } },
    PXPT001: { typeinfo: { type: 'Projectile' }, maxDist: 267 }, PXPT002: { typeinfo: { type: 'Projectile' }, maxDist: 400 },
    PCY019_RLSSearch: { typeinfo: { type: 'Ability' }, USSR_10: { consumableType: 'rls', logic: { distShip: 400 } } },
    PCY008_SonarSearch: { typeinfo: { type: 'Ability' }, C_8_10: { consumableType: 'sonar', logic: { distShip: 166.6666, distTorpedo: 100 } } },
    PCY001_CrashCrew: { typeinfo: { type: 'Ability' }, Default: { consumableType: 'crashCrew' } },
    PCM027_Concealment: { typeinfo: { type: 'Modernization' }, modifiers: { visibilityDistCoeff: { Cruiser: 0.9 } } },
    PCM001_Other: { typeinfo: { type: 'Modernization' }, modifiers: { GMShotDelay: 0.9 } },
    PXW900_Special: { typeinfo: { type: 'Crew' }, Skills: { AtbaRange: { modifiers: { GSMaxDist: 1.5 } } } },
    PAW001_DefaultCrew: { typeinfo: { type: 'Crew' }, Skills: { AtbaRange: { modifiers: { GSMaxDist: 1.2 } }, Other: { modifiers: { x: 2 } } } },
    PXPA001_AP: { id: 7001, name: 'PXPA001_AP', typeinfo: { type: 'Projectile', species: 'Artillery' }, ammoType: 'AP', bulletDiametr: 0.203, bulletMass: 118, bulletSpeed: 853, bulletAirDrag: 0.33, bulletKrupp: 2846,
      bulletCapNormalizeMaxAngle: 7, bulletRicochetAt: 45, bulletAlwaysRicochetAt: 60, bulletDetonator: 0.033, bulletDetonatorThreshold: 34, bulletCap: true, alphaPiercingHE: 0, alphaDamage: 5000 },
    PXPA002_HE: { id: 7002, name: 'PXPA002_HE', typeinfo: { type: 'Projectile', species: 'Artillery' }, ammoType: 'HE', bulletDiametr: 0.203, bulletMass: 118, bulletSpeed: 853, alphaPiercingHE: 33, alphaDamage: 2800 },
    Broken: null, NoType: { id: 1 },
  };
  assert.deepEqual(G.extractParams(P), {
    ships: { 42: { det: 11.23, air: 7.5, mb: 16500, sec: 6600, torp: 12000, cr: { rls: 12000, sonar: 5000 } } },
    mods: { PCM027_Concealment: { vis: { Cruiser: 0.9 } } },
    skills: { AtbaRange: { gs: 1.2 } },
    armor: { 42: { model: 'content/ship/X/X.model', th: { 65574: 76 }, mounts: [{ hp: 'HP_XGM_1', model: 'content/gun/G/G.model', th: { 65568: 254 } }] } },
    shells: { 7001: { n: 'PXPA001_AP', kind: 'AP', d: 0.203, m: 118, v: 853, cd: 0.33, k: 2846, norm: 7, ric: 45, aric: 60, fuse: 0.033, thr: 34, cap: 1, pen: null, dmg: 5000 },
      7002: { n: 'PXPA002_HE', kind: 'HE', d: 0.203, m: 118, v: 853, cd: null, k: null, norm: null, ric: null, aric: null, fuse: null, thr: null, cap: 0, pen: 33, dmg: 2800 } },
  });
  assert.deepEqual(G.extractParams(null), { ships: {}, mods: {}, skills: {}, armor: {}, shells: {} });
});

test('zoneOf names the part of the ship a collision material belongs to', () => {
  const want = { Cit_Belt: 'Citadel', Dual_Cit_Cas_Belt: 'Citadel', Dual_SSC_Bow_Side: 'Superstructure', Cas_Deck: 'Casemate', SS_Side: 'Superstructure', DeckSS: 'Superstructure', SGBarbetteSS: 'SteeringGear',
    Bow_ConstrSide: 'Bow', St_Deck: 'Stern', TurretSide: 'Turret', Tur4GkBar: 'Turret', Bulge: 'TorpedoProtection', Belt: 'Hull', Deck: 'Hull', common: 'Hull' };
  for (const [name, zone] of Object.entries(want)) assert.equal(G.zoneOf(name), zone, name);
});

test('armorTriangles reads plate keys and corners out of a geometry file', () => {
  // header (0x48), one armour model record (0x20), its data: 2 entries for the model, then one plate group of 2 heading entries and 6 corners
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 2], [1, 0, 2], [0, 1, 2]], data = Buffer.alloc(32 + 32 + corners.length * 16);
  data.writeUInt32LE((1 << 16) | 38, 32); data.writeUInt32LE(corners.length, 32 + 28);
  corners.forEach((c, i) => c.forEach((v, k) => data.writeFloatLE(v, 64 + i * 16 + k * 4)));
  const buf = Buffer.alloc(0x48 + 0x20 + data.length);
  buf.writeUInt32LE(1, 0x14); buf.writeBigInt64LE(0x48n, 0x40);
  buf.writeBigUInt64LE(BigInt(data.length), 0x48); buf.writeBigInt64LE(0x20n, 0x48 + 0x18);
  data.copy(buf, 0x48 + 0x20);
  assert.deepEqual(G.armorTriangles(buf), { keys: [65574, 65574], pos: corners.flat() });
  assert.deepEqual(G.armorTriangles(Buffer.alloc(8)), { keys: [], pos: [] });
});

test('placeMounts puts each mount on its hull hardpoint and drops the ones the hull lacks', () => {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 4.123456789, 1];
  const assets = { names: () => ['x.visual', 'x_bow.visual', 'xy.visual'], nodes: n => (n === 'x_bow.visual' ? { HP_XGM_1: I, Other: I } : n === 'xy.visual' ? { HP_XGM_2: I } : {}) };
  const armor = { 42: { model: 'content/ship/X/X.model', th: {}, mounts: [{ hp: 'HP_XGM_1', model: 'g.model', th: {} }, { hp: 'HP_XGM_2', model: 'g.model', th: {} }] }, 43: { model: 'a/B.model', th: {} } };
  G.placeMounts(armor, assets);
  assert.deepEqual(armor[42].mounts, [{ hp: 'HP_XGM_1', model: 'g.model', th: {}, m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 4.12346, 1] }]);
});

test('assetIndex refuses a file that is not an asset index', () => {
  assert.throws(() => G.assetIndex(Buffer.alloc(0x80)));
});
