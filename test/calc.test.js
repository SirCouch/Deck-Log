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
  assert.deepEqual(m.periods.map(x => [x.label, x.s[0]]), [['Recent', 15], ['Since ' + C.ymdLabel(C.ymd(-3)), 25]]);
  assert.deepEqual(m.periods[0].before, s(110), 'the totals when the period began');
});

test('mergeHistory adds fresh days to the stored ones and joins the stretches they cover', () => {
  const s = n => [n, 0, 0, 0, 0, 0];
  const first = C.mergeHistory(null, [{ date: '20260102', s: s(10) }, { date: '20260105', s: s(20) }], ['20260101', '20260128']);
  assert.deepEqual(first.spans, [['20260101', '20260128']]);
  // the next refresh overlaps: one stretch, and the fresh value of a shared day wins
  const next = C.mergeHistory(first, [{ date: '20260105', s: s(22) }, { date: '20260210', s: s(30) }], ['20260115', '20260211']);
  assert.deepEqual(next.days.map(d => [d.date, d.s[0]]), [['20260102', 10], ['20260105', 22], ['20260210', 30]]);
  assert.deepEqual(next.spans, [['20260101', '20260211']]);
  // a stretch that starts the day after the last one ends joins it; a later one leaves a hole
  assert.deepEqual(C.mergeHistory(next, [], ['20260212', '20260220']).spans, [['20260101', '20260220']]);
  const holed = C.mergeHistory(next, [{ date: '20260501', s: s(90) }], ['20260420', '20260517']);
  assert.deepEqual(holed.spans, [['20260101', '20260211'], ['20260420', '20260517']]);
  // a refresh whose daily request failed adds its days but claims no cover
  assert.deepEqual(C.mergeHistory(next, [{ date: '20260301', s: s(40) }], null).spans, next.spans);
  assert.equal(C.ymdNext('20261231'), '20270101');
});

test('recentModel reaches back through saved history, but not across a hole in it', () => {
  const s = n => [n, 0, 0, 0, 0, 0];
  const days = [{ date: C.ymd(-200), s: s(100) }, { date: C.ymd(-100), s: s(300) }, { date: C.ymd(-20), s: s(380) }, { date: C.ymd(-2), s: s(395) }];
  const whole = C.recentModel({ totals: s(400), days, spans: [[C.ymd(-210), C.ymd(0)]] });
  assert.deepEqual(whole.periods.map(x => [x.label, x.s[0]]), [['Recent', 5], ['Last 7 days', 20], ['Last 30 days', 100], ['Last 90 days', 100], ['Last 180 days', 300]]);
  // not opened between day -95 and day -28: what was played in the hole is unknown, so 30 and 90 days cannot be told
  const holed = C.recentModel({ totals: s(400), days, spans: [[C.ymd(-210), C.ymd(-95)], [C.ymd(-27), C.ymd(0)]] });
  assert.deepEqual(holed.periods.map(x => x.label), ['Recent', 'Last 7 days', 'Last 180 days']);
});

test('replayModel builds days and periods from recorded battles alone', () => {
  const now = Date.UTC(2026, 11, 4, 12), at = days => new Date(now - days * C.DAY).toISOString().slice(0, 19);
  const b = (days, win, damage, kills, survived) => ({ date: at(days), win, damage, kills, survived });
  const m = C.replayModel([b(0, true, 100000, 2, true), b(0, false, 50000, 0, false), b(3, true, 80000, 1, true), b(40, false, 20000, 0, false), { date: 'not a date' }], now);
  assert.deepEqual(m.acts.get('20261204'), [2, 1, 150000, 2, 0, 1]);
  assert.deepEqual(m.periods.map(x => [x.label, x.s[0]]), [['Recent', 2], ['Last 7 days', 3], ['Last 30 days', 3], ['All replays', 4]]);
  assert.deepEqual(m.periods[1].before, [1, 0, 20000, 0, 0, 0], 'compared with the replays before the period');
  assert.equal(m.periods[3].before, null);
  assert.equal(m.days[0].date, '20261024', 'the day before the first recorded battle');
  assert.equal(m.replay, true);
  assert.deepEqual(C.replayModel([], now).days, []);
});

test('periodChange marks a period as better or worse than the battles before it', () => {
  const before = [1000, 500, 50e6, 800, 1.2e6, 400];           // 50% wins, 50,000 damage, 0.8 kills, 1,200 XP, 40% survived
  const c = C.periodChange([20, 12, 20 * 50500, 12, 20 * 1100, 8], before);
  assert.equal(c.wr.dir, 1); close(c.wr.diff, 10); close(c.wr.was, 50);
  assert.equal(c.dmg.dir, 0, '1% more damage is within the margin');
  assert.equal(c.fr.dir, -1);
  assert.equal(c.xp.dir, -1);
  assert.equal(c.sv.dir, 0);
  assert.equal(C.periodChange([9, 9, 9e6, 30, 9e4, 9], before).wr, null, 'too few battles to say');
  assert.equal(C.periodChange([20, 12, 1e6, 12, 2e4, 8], C.Z()).wr, null, 'nothing before the period');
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

// one value per day: pool() sums battles and averages the days' values, weighted by battles
const pooled = data => ks => {
  let n = 0, t = 0;
  for (const k of ks) if (data[k]) { n += data[k][0]; t += data[k][0] * data[k][1]; }
  return { n, v: n ? t / n : null };
};

test('trendSeries gives each day its own value and the value over the days up to it', () => {
  const data = { d1: [2, 40], d3: [2, 60], d4: [1, 100] };
  const pts = C.trendSeries(['d0', 'd1', 'd2', 'd3', 'd4'], 3, pooled(data));
  assert.deepEqual(pts.map(p => p.key), ['d2', 'd3', 'd4'], 'plotting starts once a whole window fits');
  assert.deepEqual(pts.map(p => p.day.v), [null, 60, 100]);
  assert.deepEqual(pts.map(p => p.roll.n), [2, 4, 3]);
  close(pts[1].roll.v, 50);                     // d1..d3: (2*40 + 2*60) / 4
  close(pts[2].roll.v, (2 * 60 + 100) / 3);     // d2..d4
});

test('trendSeries leaves the line out when the window is thin or reaches before the data', () => {
  const data = { d2: [1, 50], d3: [4, 50], d4: [1, 50] };
  const keys = ['d0', 'd1', 'd2', 'd3', 'd4'];
  const thin = C.trendSeries(keys, 2, pooled(data), { min: 3 });
  assert.deepEqual(thin.map(p => p.roll.v), [null, null, 50, 50], 'd0-d1 and d1-d2 hold fewer than 3 battles');
  assert.equal(thin[1].roll.n, 1);
  const known = C.trendSeries(keys, 2, pooled(data), { known: 2 });
  assert.deepEqual(known.map(p => !!p.roll.early), [true, true, false, false], 'windows that start before day 2 are not known');
  assert.deepEqual(known.map(p => p.day.v), [null, 50, 50, 50], 'days themselves are still shown');
});

test('trendSpan smooths longer stretches over more days', () => {
  assert.deepEqual([27, 30, 45, 46, 90, 150, 151, 400].map(C.trendSpan), [7, 7, 7, 14, 14, 14, 30, 30]);
});

test('niceStep rounds up to 1, 2, 2.5 or 5 times a power of ten', () => {
  assert.deepEqual([0.7, 1, 1.3, 2.2, 3, 7, 12, 0.031, 2400].map(C.niceStep), [1, 1, 2, 2.5, 5, 10, 20, 0.05, 2500]);
});

const pt = (roll, day) => ({ roll: { v: roll }, day: { v: day } });
test('trendDomain fits the line and the reference, on round steps', () => {
  const d = C.trendDomain([pt(50, 50), pt(52, 52), pt(54, 54)], 51, { minSpan: 1 });
  assert.ok(d.lo <= 50 && d.hi >= 54 && d.lo > 45 && d.hi < 60, JSON.stringify(d));
  close(d.lo / d.step, Math.round(d.lo / d.step));
  close(d.hi / d.step, Math.round(d.hi / d.step));
});

test('trendDomain keeps a lucky day from flattening the line', () => {
  const d = C.trendDomain([pt(50, 0), pt(51, 100), pt(52, 50)], 51, { minSpan: 4, floor: 0, ceil: 100 });
  assert.ok(d.lo > 0 && d.hi < 100, 'the days at 0% and 100% are drawn at the edge, ' + JSON.stringify(d));
  assert.ok(d.hi - d.lo <= 4 * 3 * 2, 'three times the line, then padding and rounding to whole steps: ' + JSON.stringify(d));
});

test('trendDomain honours the smallest range, the limits and zero', () => {
  const flat = C.trendDomain([pt(50, 50), pt(50, 50)], 50, { minSpan: 10 });
  assert.ok(flat.hi - flat.lo >= 10 && flat.lo <= 45 && flat.hi >= 55, 'a flat line is not blown up');
  const low = C.trendDomain([pt(1, 1), pt(2, 2)], null, { minSpan: 10, floor: 0, ceil: 100 });
  assert.equal(low.lo, 0, 'a share never goes below zero');
  const signed = C.trendDomain([pt(30, 30), pt(40, 40)], 35, { minSpan: 10, zero: true });
  assert.ok(signed.lo <= 0 && signed.hi >= 40);
  const days = C.trendDomain([pt(null, 10), pt(null, 30)], null, { minSpan: 1 });
  assert.ok(days.lo <= 10 && days.hi >= 30, 'without a line, the days are what is fitted');
  assert.equal(C.trendDomain([pt(null, null)], null), null);
});

test('trendByDay groups records by local day and skips unreadable dates', () => {
  const by = C.trendByDay([{ date: '2026-12-01T21:00:00' }, { date: '2026-12-01T09:00:00' }, { date: '01.12.2026 21:00:00' }, {}]);
  assert.deepEqual([...by.keys()], ['2026-12-01']);
  assert.equal(by.get('2026-12-01').length, 2);
});

test('replayCard builds per-ship totals, solo and division, and records from battles', () => {
  const c = C.replayCard([
    { date: '2026-12-01T20:00:00', ship: 7, win: true, damage: 90000, kills: 2, survived: true, div: 0, shells: 100, hits: 30 },
    { date: '2026-12-02T20:00:00', ship: 7, win: false, damage: 30000, kills: 0, survived: false, div: 1, shells: 50, hits: 10 },
    { date: '2026-11-30T20:00:00', ship: 9, win: true, damage: 120000, kills: 1, survived: true, div: 0 },
  ]);
  assert.deepEqual(c.totals, [3, 2, 240000, 3, 0, 2]);
  const a = c.ships.find(s => s.id === 7);
  assert.deepEqual(a.all, [2, 1, 120000, 2, 0, 1]);
  assert.deepEqual(a.solo, [1, 1, 90000, 2, 0, 1]);
  assert.deepEqual(a.div, [1, 0, 30000, 0, 0, 0]);
  assert.deepEqual(a.x, [0, 90000, 2, 0, 40, 150, 0, 0]);
  assert.equal(a.last, Math.round(Date.parse('2026-12-02T20:00:00') / 1000));
  assert.equal(c.last, a.last);
  assert.deepEqual(c.records, [['Most damage', 120000, 9], ['Most kills', 2, 7]]);
  assert.deepEqual(C.replayCard([]), { totals: [0, 0, 0, 0, 0, 0], ships: [], last: 0, records: [] });
});
