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
