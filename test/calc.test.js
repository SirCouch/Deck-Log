const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/renderer/calc.js');

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('derive turns battle totals into averages', () => {
  const d = C.derive([10, 6, 500000, 8, 12000, 4]);
  assert.equal(d.b, 10);
  assert.equal(d.wr, 60);
  assert.equal(d.dmg, 50000);
  assert.equal(d.fr, 0.8);
  assert.equal(d.xp, 1200);
  assert.equal(d.sv, 40);
  close(d.kd, 8 / 6);
  assert.deepEqual(C.derive(C.Z()), { b: 0 });
  assert.equal(C.derive([3, 3, 1, 2, 1, 3]).kd, null, 'never died: no kills per death');
});

test('parseExpected keeps complete ships and turns win rate into a fraction', () => {
  const m = C.parseExpected({ data: {
    '100': { average_damage_dealt: 50000, average_frags: 1, win_rate: 50 },
    '200': { average_damage_dealt: 0, average_frags: 1, win_rate: 50 },
    '300': [],
    '400': null,
  } });
  assert.deepEqual([...m], [[100, [50000, 1, 0.5]]]);
  assert.equal(C.parseExpected(null).size, 0);
});

const expected = new Map([[1, [50000, 1, 0.5]], [2, [30000, 0.5, 0.5]]]);

test('Personal Rating is 1150 for exactly the server average', () => {
  close(C.prFrom(expected, [{ id: 1, s: [10, 5, 500000, 10, 0, 0] }]), 1150);
});

test('Personal Rating weights ships by battles and skips ships without averages', () => {
  const items = [{ id: 1, s: [10, 6, 600000, 12, 0, 0] }, { id: 2, s: [30, 15, 900000, 15, 0, 0] }, { id: 99, s: [500, 0, 0, 0, 0, 0] }];
  // expected over both known ships: damage 500k + 900k, frags 10 + 15, wins 5 + 15
  const nD = (1500000 / 1400000 - 0.4) / 0.6, nF = (27 / 25 - 0.1) / 0.9, nW = (21 / 20 - 0.7) / 0.3;
  close(C.prFrom(expected, items), 700 * nD + 300 * nF + 150 * nW);
});

test('Personal Rating parts never go below zero', () => {
  // a quarter of the expected damage, no kills, no wins
  close(C.prFrom(expected, [{ id: 1, s: [10, 0, 125000, 0, 0, 0] }]), 0);
});

test('Personal Rating is null without averages or known ships', () => {
  assert.equal(C.prFrom(null, [{ id: 1, s: [1, 1, 1, 1, 0, 0] }]), null);
  assert.equal(C.prFrom(expected, [{ id: 99, s: [10, 5, 1, 1, 0, 0] }]), null);
  assert.equal(C.prFrom(expected, []), null);
});

test('rating bands', () => {
  assert.equal(C.PR_BANDS[C.bandOf(0)].name, 'Bad');
  assert.equal(C.PR_BANDS[C.bandOf(1349)].name, 'Average');
  assert.equal(C.PR_BANDS[C.bandOf(1350)].name, 'Good');
  assert.equal(C.PR_BANDS[C.bandOf(9999)].name, 'Super unicum');
  assert.equal(C.wrBand(46.9), 0);
  assert.equal(C.wrBand(65), 7);
});

test('normDays reads both response shapes, ignores failed requests, sorts by date', () => {
  const day = n => ({ battles: n, wins: 1, damage_dealt: 2, frags: 3, xp: 4, survived_battles: 5 });
  const days = C.normDays([
    { data: { 42: { pvp: { 20261201: day(100), 20261130: day(90), 20261128: null } } } },
    null,
    { data: { 42: { pvp: Object.assign({ date: 20261129 }, day(80)) } } },
    { data: { 42: null } },
  ], 42);
  assert.deepEqual(days.map(d => [d.date, d.s[0]]), [['20261129', 80], ['20261130', 90], ['20261201', 100]]);
});

test('defaultBase starts the session after the last gap of four hours or more', () => {
  const H = C.HOUR, bases = [{ t: 0 }, { t: 1 * H }, { t: 6 * H }];
  assert.equal(C.defaultBase(bases, 7 * H), bases[1]);
  assert.equal(C.defaultBase(bases, 11 * H), bases[2]);
  const noGap = [{ t: 0 }, { t: H }, { t: 2 * H }];
  assert.equal(C.defaultBase(noGap, 3 * H), noGap[0]);
});

test('recentModel splits daily snapshots into days and periods', () => {
  const s = n => [n, 0, 0, 0, 0, 0];
  const p = { totals: s(125), days: [{ date: C.ymd(-3), s: s(100) }, { date: C.ymd(-2), s: s(110) }, { date: C.ymd(-1), s: s(110) }] };
  const m = C.recentModel(p);
  assert.deepEqual([...m.acts].map(([d, v]) => [d, v[0]]).sort(), [[C.ymd(-2), 10], [C.ymd(0), 15]].sort());
  assert.deepEqual(m.periods.map(x => [x.label, x.s[0]]), [['Since yesterday', 15], ['Since ' + C.ymdLabel(C.ymd(-3)), 25]]);
});

test('landBetween sees an island across the line, but not one a ship is touching', () => {
  // a 100 x 100 map image over a 1000-unit battle area: one pixel is 10 units
  const w = 100, h = 100, mask = new Uint8Array(w * h);
  for (let y = 40; y < 60; y++) for (let x = 45; x < 55; x++) mask[y * w + x] = 1;      // an island in the middle
  const land = { w, h, mask };
  assert.equal(C.landBetween(land, 1000, [-400, 0], [400, 0]), true, 'straight through the island');
  assert.equal(C.landBetween(land, 1000, [-400, 300], [400, 300]), false, 'passes north of it');
  assert.equal(C.landBetween(land, 1000, [-400, 0], [-60, 0]), false, 'stops short of it');
  assert.equal(C.landBetween(land, 1000, [-60, 0], [-400, 0]), false, 'either direction');
  assert.equal(C.landBetween(land, 1000, [-20, 0], [-400, 0]), false, 'a ship moored on the shore is not hidden by it');
  const pin = { w, h, mask: new Uint8Array(w * h) };
  pin.mask[50 * w + 50] = 1;
  assert.equal(C.landBetween(pin, 1000, [-400, 0], [400, 0]), false, 'one stray pixel is not an island');
});

const at = hoursAgo => {                          // a local 'YYYY-MM-DDTHH:MM:SS' like the replay engine writes
  const d = new Date(Date.now() - hoursAgo * C.HOUR), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const battle = (hoursAgo, o = {}) => Object.assign({
  date: at(hoursAgo), result: 'win', damage: 60000, survived: true, salvos: 10, shells: 90, hits: 30,
  range: [[40, 20], [50, 10], [0, 0], [0, 0]], lead: [-20, -10, 0, 10, 20], miss: [50, 60, 70, 80, 90], steady: [40, 40, 40], turn: [100, 100], inside: [5, 5],
  taken: [6, 2, 2], ap: [[1, 4, 0], [0, 0, 0], [2, 0, 1]], inc: 20, incBroad: 5, near: 100, nearN: 10, cover: 3, coverN: 10, push: 40,
}, o);

test('trendStats pools battles: rates from totals, typical values from every salvo', () => {
  const s = C.trendStats([battle(1), battle(2, { result: 'loss', damage: 20000, survived: false, shells: 10, hits: 10, lead: [100, 100, 100, 100, 100], miss: [], cover: 7, coverN: 10, push: null })]);
  assert.equal(s.n, 2);
  assert.equal(s.winRate, 50);
  assert.equal(s.damage, 40000);
  assert.equal(s.survived, 50);
  assert.equal(s.hitRate, 40, '40 hits of 100 shells');
  assert.equal(s.lead, 60, 'median of all ten salvos: (20 + 100) / 2');
  assert.equal(s.miss, 70, 'five salvos are enough');
  assert.deepEqual(s.range[0], { shells: 80, hits: 40, rate: 50 });
  assert.equal(s.range[2].rate, null);
  assert.equal(s.reviewed, 10);
  assert.equal(s.turnShare, 40);
  assert.equal(s.steady, 40);
  assert.equal(s.turning, null, 'four turning salvos are too few for a median');
  assert.equal(s.takenPer, 10);
  assert.equal(s.angled, 60);
  assert.equal(s.broad, 20);
  assert.equal(s.apDamaging, 37.5, '3 damaging of 8 AP hits');
  assert.equal(s.incBroad, 25);
  assert.equal(s.near, 10);
  assert.equal(s.cover, 50);
  assert.equal(s.push, 40, 'a battle without a push value is left out of the average');
});

test('trendStats of nothing is empty, not zero', () => {
  const s = C.trendStats([]);
  assert.equal(s.n, 0);
  for (const k of ['winRate', 'damage', 'hitRate', 'lead', 'miss', 'broad', 'cover', 'near', 'push', 'takenPer']) assert.equal(s[k], null, k);
});

test('trendPeriods counts back from now', () => {
  const recs = [battle(2), battle(30), battle(24 * 10), battle(24 * 40)];
  const p = C.trendPeriods(recs, Date.now());
  assert.deepEqual(p.map(x => [x.label, x.s.n]), [['Last 24 hours', 1], ['Last 7 days', 2], ['Last 14 days', 3], ['Last 30 days', 3], ['All analysed battles', 4]]);
});

test('trendDays groups by local calendar day, newest first', () => {
  const recs = [{ ...battle(0), date: '2026-12-02T23:05:47' }, { ...battle(0), date: '2026-12-02T00:10:00' }, { ...battle(0), date: '2026-12-01T13:24:33' }];
  const days = C.trendDays(recs);
  assert.deepEqual([...days].map(([d, s]) => [d, s.n]), [['2026-12-02', 2], ['2026-12-01', 1]]);
});

test('localDay steps whole calendar days', () => {
  const noon = new Date(2026, 2, 8, 12).getTime();             // across a daylight-saving change in many zones
  assert.equal(C.localDay(0, noon), '2026-03-08');
  assert.equal(C.localDay(-1, noon), '2026-03-07');
  assert.equal(C.localDay(-29, noon), '2026-02-07');
  assert.equal(C.dayLabel('2026-12-02', true), 'Wed, Dec 2');
});

test('win rate leaves out battles that ended without a result', () => {
  const s = C.trendStats([battle(1), battle(2, { result: 'loss' }), battle(3, { result: null }), battle(4, { result: null })]);
  assert.equal(s.n, 4);
  assert.equal(s.winRate, 50, 'one win of two battles with a result');
  assert.equal(C.trendStats([battle(1, { result: null })]).winRate, null);
});

test('trendDays leaves out battles whose date could not be read', () => {
  const days = C.trendDays([battle(0, { date: '2026-12-02T23:05:47' }), battle(0, { date: '02.12.2026 23:05:47x' }), battle(0, { date: '' }), battle(0, { date: undefined })]);
  assert.deepEqual([...days.keys()], ['2026-12-02']);
});
