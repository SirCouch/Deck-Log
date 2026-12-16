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

test('bandPos puts a rating on the eight-band scale, an eighth to a band', () => {
  close(C.bandPos(0), 0);
  close(C.bandPos(375), 6.25);                                  // halfway through Bad (0 to 750)
  close(C.bandPos(1350), 37.5);                                 // the start of Good, the fourth band
  close(C.bandPos(1450), 43.75);                                // halfway through Good (1350 to 1550)
  close(C.bandPos(2450), 87.5);
  close(C.bandPos(5000), 100, 'past 3000 stays at the end');
  close(C.bandPos(-200), 0, 'below zero stays at the start');
  assert.equal(C.bandPos(null), 0);
});

test('vsBar keeps the server average at 62% of the bar', () => {
  assert.deepEqual(C.vsBar(50, 50), { mine: 62, avg: 62 });
  close(C.vsBar(75, 50).mine, 93);
  assert.equal(C.vsBar(200, 50).mine, 100, 'four times the average is cut at the end');
  assert.equal(C.vsBar(0, 50).mine, 0);
  assert.equal(C.vsBar(50, 0), null, 'no average, no bar');
  assert.equal(C.vsBar(NaN, 50), null);
});

test('sessionShare says how much of a session one ship took', () => {
  const S = [{ name: 'Shimakaze', b: 3 }, { name: 'Gearing', b: 3 }, { name: 'Yamato', b: 2 }, { name: 'Zao', b: 1 }];
  assert.equal(C.sessionShare(S, 0), 'A third of the battles, tied with Gearing for the most played.');
  assert.equal(C.sessionShare(S, 2), '2 of the 9 battles.');
  assert.equal(C.sessionShare(S, 3), '1 of the 9 battles.');
  assert.equal(C.sessionShare([{ name: 'A', b: 2 }, { name: 'B', b: 1 }, { name: 'C', b: 1 }], 0), 'Half the battles, the most played.');
  assert.equal(C.sessionShare([{ name: 'A', b: 3 }, { name: 'B', b: 1 }], 0), 'Three quarters of the battles, the most played.');
  assert.equal(C.sessionShare([{ name: 'A', b: 1 }, { name: 'B', b: 1 }, { name: 'C', b: 1 }], 2), 'A third of the battles, tied with A and B for the most played.');
  assert.equal(C.sessionShare([{ name: 'A', b: 1 }, { name: 'B', b: 1 }, { name: 'C', b: 1 }, { name: 'D', b: 1 }], 0), 'A quarter of the battles, tied with 3 others for the most played.');
  assert.equal(C.sessionShare([{ name: 'A', b: 4 }], 0), 'Every battle so far.');
  assert.equal(C.sessionShare([{ name: 'A', b: 1 }], 0), 'The only battle so far.');
  assert.equal(C.sessionShare(S, 9), '', 'no such ship');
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

test('scoreValue reads a scoreboard figure from a replay player, null when it was not recorded', () => {
  const p = { res: { dmg: 90000, xp: 1500, kills: 2, shots: 120, hits: 30, life: 600, rd: { ap: 20000, fire: 5000 }, rib: { BURN: 3 }, planes: 0 } };
  assert.equal(C.scoreValue(p, 'dmg'), 90000);
  assert.equal(C.scoreValue(p, 'taken'), 25000);
  assert.equal(C.scoreValue(p, 'fires'), 3);
  assert.equal(C.scoreValue(p, 'cits'), 0, 'ribbons recorded, none of this kind');
  assert.equal(C.scoreValue(p, 'planes'), 0);
  assert.equal(C.scoreValue(p, 'hit'), 25);
  const old = { res: { dmg: 10, shots: 0, hits: 0 } };            // a summary from before the full scoreboard
  assert.equal(C.scoreValue(old, 'taken'), null);
  assert.equal(C.scoreValue(old, 'fires'), null);
  assert.equal(C.scoreValue(old, 'hit'), null, 'no shells fired');
  assert.equal(C.scoreValue({}, 'dmg'), null, 'no results for this player');
});

test('tidyName makes a label from a game constant', () => {
  assert.equal(C.tidyName('BASE_CAPTURE_ASSIST'), 'Base capture assist');
  assert.equal(C.tidyName('TORPEDO'), 'Torpedo');
  assert.equal(C.tidyName(null), '');
});

test('mapTitle names a map from its key, like the replay engine', () => {
  assert.equal(C.mapTitle('47_Sleeping_Giant'), 'Sleeping Giant');
  assert.equal(C.mapTitle('15_NE_north'), 'North');
  assert.equal(C.mapTitle('00_CO_ocean'), 'Ocean');
  assert.equal(C.mapTitle('s01_NavalBase'), 'NavalBase');
  assert.equal(C.mapTitle(''), '');
});

test('metLog adds up the battles each name was in, newest first, with the side they were on', () => {
  const m = C.metLog([{ id: 'r1', d: '2026-12-01T10:00:00', n: ['a', 'b', 'b'], x: ['b'] }, { id: 'r2', d: '2026-12-04T10:00:00', n: ['b'] }, null, { d: 'x' }]);
  assert.deepEqual(m.get('a'), { n: 1, last: '2026-12-01T10:00:00', games: [{ id: 'r1', d: '2026-12-01T10:00:00', foe: false }] });
  const b = m.get('b');
  assert.equal(b.n, 2, 'a name listed twice in one battle counts once');
  assert.equal(b.last, '2026-12-04T10:00:00');
  assert.deepEqual(b.games.map(g => [g.id, g.foe]), [['r2', null], ['r1', true]], 'newest first; a roster with no x cannot say');
  assert.equal(m.size, 2);
});

test('classMeans averages a figure by class on each team, in the order asked', () => {
  const rows = [{ cls: 'DD', ours: true, v: 1000 }, { cls: 'DD', ours: true, v: 2000 }, { cls: 'DD', ours: false, v: 900 },
    { cls: 'BB', ours: false, v: 1200 }, { cls: 'BB', ours: true, v: null }, { cls: 'XX', ours: true, v: 5 }, null];
  const out = C.classMeans(rows, ['BB', 'CA', 'DD']);
  assert.deepEqual(out.map(r => r.cls), ['BB', 'DD', 'XX'], 'classes nobody sails are left out; one not in the order comes last');
  assert.deepEqual(out[0], { cls: 'BB', ours: { v: null, n: 0 }, theirs: { v: 1200, n: 1 } });
  assert.deepEqual(out[1], { cls: 'DD', ours: { v: 1500, n: 2 }, theirs: { v: 900, n: 1 } });
  assert.deepEqual(C.classMeans([], ['BB']), []);
});

test('teamBars sets two figures against each other, the larger as the full bar', () => {
  assert.deepEqual(C.teamBars(52.7, 48.7).ours, 100);
  close(C.teamBars(52.7, 48.7).theirs, 48.7 / 52.7 * 100);
  close(C.teamBars(52.7, 48.7).diff, 4);
  assert.deepEqual(C.teamBars(1000, 1500), { ours: 1000 / 1500 * 100, theirs: 100, diff: -500 });
  assert.deepEqual(C.teamBars(0, 0), { ours: 0, theirs: 0, diff: 0 });
  assert.equal(C.teamBars(null, 3), null);
  assert.equal(C.teamBars(3, NaN), null);
});

test('battlePr rates one battle on damage and kills, with the win term at the average', () => {
  const exp = new Map([[7, [50000, 1, 0.5]]]);
  close(C.battlePr(exp, 7, 50000, 1), 700 + 300 + 150);          // exactly the ship's averages
  close(C.battlePr(exp, 7, 20000, 0), 150);                        // below the floors: only the fixed win term
  close(C.battlePr(exp, 7, 80000, 2), 700 * 2 + 300 * (1.9 / 0.9) + 150);
  assert.equal(C.battlePr(exp, 8, 50000, 1), null, 'no averages for this ship');
  assert.equal(C.battlePr(null, 7, 50000, 1), null);
  assert.equal(C.battlePr(exp, 7, null, 1), null, 'no damage recorded');
});

test('replayQuery filters battles by words, fields and comparisons', () => {
  const list = [
    { map: 'North', ship: 'Conqueror', name: 'Me', cls: 'BB', tier: 10, result: 'win', damage: 140568, kills: 1, hit: 36, pr: 1900, date: '2026-12-05T17:57:56' },
    { map: 'Sleeping Giant', ship: 'New Jersey', name: 'Me', cls: 'BB', tier: 9, result: 'loss', damage: 63745, kills: 0, hit: 38, pr: 700, date: '2026-12-05T17:47:54' },
    { map: 'Okinawa', ship: 'Shimakaze', name: 'Other', cls: 'DD', tier: 10, result: null, damage: null, kills: null, hit: null, pr: null, date: '2026-12-04T17:48:04' },
  ];
  const find = q => list.filter(C.replayQuery(q)).map(r => r.map);
  assert.deepEqual(find(''), ['North', 'Sleeping Giant', 'Okinawa']);
  assert.deepEqual(find('win'), ['North']);
  assert.deepEqual(find('result:loss'), ['Sleeping Giant']);
  assert.deepEqual(find('bb damage>=100k'), ['North']);
  assert.deepEqual(find('damage<100000'), ['Sleeping Giant'], 'a battle with no damage recorded matches no comparison');
  assert.deepEqual(find('map:giant'), ['Sleeping Giant']);
  assert.deepEqual(find('JERSEY'), ['Sleeping Giant']);
  assert.deepEqual(find('tier:10 class:dd'), ['Okinawa']);
  assert.deepEqual(find('date:2026-12-04'), ['Okinawa']);
  assert.deepEqual(find('player:other'), ['Okinawa']);
  assert.deepEqual(find('pr>1000 kills=1'), ['North']);
  assert.deepEqual(find('colour:red'), [], 'an unknown field matches nothing');
});

test('gameName finds the game text for ships, upgrades, consumables, skills and achievements', () => {
  const names = { IDS_PBSB110: 'Conqueror', IDS_TITLE_PCM030_MAINWEAPON_MOD_I: 'Main Armaments Modification 1', IDS_DOCK_CONSUME_TITLE_PCY009_CRASHCREWPREMIUM: 'Damage Control Party',
    IDS_SKILL_AP_DAMAGE_BB: 'Super-Heavy AP Shells', IDS_ACHIEVEMENT_FIRST_BLOOD: 'First Blood' };
  assert.equal(C.gameName(names, 'ship', 'PBSB110'), 'Conqueror');
  assert.equal(C.gameName(names, 'up', 'PCM030_MainWeapon_Mod_I'), 'Main Armaments Modification 1');
  assert.equal(C.gameName(names, 'co', 'PCY009_CrashCrewPremium'), 'Damage Control Party');
  assert.equal(C.gameName(names, 'sk', 'ApDamageBb'), 'Super-Heavy AP Shells');
  assert.equal(C.gameName(names, 'ach', 'FIRST_BLOOD'), 'First Blood');
  assert.equal(C.gameName(names, 'sk', 'GmTurn'), '');
  assert.equal(C.gameName(null, 'ship', 'PBSB110'), '');
  assert.equal(C.gameName(names, 'ship', ''), '');
  assert.equal(C.buildLabel(names, 'sk', 'ApDamageBb'), 'Super-Heavy AP Shells');
  assert.equal(C.buildLabel({}, 'up', 'PCM030_MainWeapon_Mod_I'), 'Main Weapon Mod I');
  assert.equal(C.buildLabel({}, 'sk', 'TriggerBurnGmReload'), 'Trigger Burn Gm Reload');
  assert.equal(C.buildLabel({}, 'sk', ''), 'Unknown');
});

test('buildCode makes a short code from the initials of an item name', () => {
  assert.equal(C.buildCode('Main Battery Modification 3'), 'MBM3');
  assert.equal(C.buildCode('Main Weapon Mod I'), 'MWM1');
  assert.equal(C.buildCode('Damage Control System Modification 1'), 'DCSM1');
  assert.equal(C.buildCode('Super-Heavy AP Shells'), 'SHAS');
  assert.equal(C.buildCode('Concealment System Modification 1'), 'CSM1');
  assert.equal(C.buildCode('Adrenaline Rush'), 'AR');
  assert.equal(C.buildCode('Gun Fire Control System Modification 2'), 'GFCSM2');
  assert.equal(C.buildCode('Repair of the Steering Gears'), 'RSG');
  assert.equal(C.buildCode('Engine Room Protection IX'), 'ERP9');
  assert.equal(C.buildCode(''), '?');
  assert.equal(C.buildCode(null), '?');
});

test('shipTable adds battles up by ship and counts what was fitted', () => {
  const row = (o = {}) => Object.assign({ si: 'PBSB110', id: 1, sn: 'Conqueror', c: 'BB', t: 10, me: 0, w: 1, dmg: 100000, k: 1, sh: 100, h: 30, ld: 10, ln: 5, ms: 40, mn: 5, tk: [2, 2, 1],
    b: { up: ['A', 'B'], sk: ['S1', 'S2'], co: ['C1'] } }, o);
  const recs = [{ ps: [row(), row({ me: 1, w: 0, dmg: 50000, k: 0, sh: 100, h: 20, ld: -10, ln: 15, tk: [0, 0, 5], b: { up: ['A', ''], sk: ['S1'], co: ['C1', 'C2'] } })] },
    { ps: [row({ w: null, dmg: null, sh: 0, ld: null, ln: 0, ms: null, mn: 0, tk: null, b: null }), row({ si: 'PASD021', id: 2, sn: 'Fletcher', c: 'DD', t: 9, b: { sk: ['D1'] } })] }, null, {}];
  const t = C.shipTable(recs);
  assert.deepEqual(t.map(s => [s.key, s.n]), [['PBSB110', 3], ['PASD021', 1]]);
  const c = t[0];
  assert.equal(c.win, 50); assert.equal(c.dmg, 75000); assert.equal(c.kills, 0.5); assert.equal(c.hit, 25);
  assert.equal(c.lead, -5); assert.equal(c.leadN, 20); assert.equal(c.miss, 40); assert.equal(c.broad, 60); assert.equal(c.takenN, 10);
  assert.equal(c.builds, 2); assert.equal(c.upN, 2); assert.equal(c.skN, 2);
  assert.deepEqual(c.ups, [[['A', 2]], [['', 1], ['B', 1]]]);
  assert.deepEqual(c.sks, [['S1', 2], ['S2', 1]]);
  assert.deepEqual(c.cos, [['C1', 2], ['C2', 1]]);
  assert.deepEqual([t[1].upN, t[1].skN, t[1].ups], [0, 1, []]);
  const mine = C.shipTable(recs, { me: true });
  assert.deepEqual(mine.map(s => [s.key, s.n, s.win, s.lead]), [['PBSB110', 1, 0, -10]]);
  assert.deepEqual(C.shipTable(null), []);
  const few = C.shipTable([{ ps: [row({ ln: 2, mn: 2, tk: [1, 0, 1] })] }])[0];
  assert.deepEqual([few.lead, few.miss, few.broad], [null, null, null], 'too few salvos or hits to say');
});

test('shipTable keeps who sailed each ship, newest battle first', () => {
  const recs = [
    { id: 'a', d: '2026-05-20T10:00:00', ps: [{ si: 'X', nm: 'Recorder', me: 1, tm: 1, w: 1, dmg: 90000, k: 2 }, { si: 'X', nm: 'Rival', tm: 0, w: 0, dmg: null }] },
    { id: 'b', d: '2026-05-23T00:32:00', ps: [{ si: 'X', nm: 'Mate', tm: 1, w: null, dmg: 40000, k: 1 }] }];
  assert.deepEqual(C.shipTable(recs)[0].games, [
    { id: 'b', d: '2026-05-23T00:32:00', nm: 'Mate', me: false, tm: 1, w: null, dmg: 40000, k: 1 },
    { id: 'a', d: '2026-05-20T10:00:00', nm: 'Recorder', me: true, tm: 1, w: 1, dmg: 90000, k: 2 },
    { id: 'a', d: '2026-05-20T10:00:00', nm: 'Rival', me: false, tm: 0, w: 0, dmg: null, k: 0 }]);
  assert.deepEqual(C.shipTable(recs, { me: true })[0].games.map(g => g.nm), ['Recorder']);
  assert.deepEqual(C.shipTable([{ ps: [{ si: 'Y' }] }])[0].games, [{ id: '', d: '', nm: '', me: false, tm: 0, w: null, dmg: null, k: 0 }], 'a record from before names were kept');
});

test('buildMatrix gives each ship its share of builds carrying each item', () => {
  const t = C.shipTable([{ ps: [
    { si: 'A', c: 'BB', b: { up: ['U1', 'U2'], sk: ['S1', 'S2'] } }, { si: 'A', c: 'BB', b: { up: ['U1', ''], sk: ['S1'] } },
    { si: 'B', c: 'BB', b: { up: ['U3', 'U2'], sk: ['S2'] } }, { si: 'C', c: 'BB' }] }]);
  const sk = C.buildMatrix(t, 'sk');
  assert.deepEqual(sk.cols, ['S1', 'S2']);
  assert.deepEqual(sk.rows.map(r => [r.ship.key, r.n, r.cells]), [['A', 2, [100, 50]], ['B', 1, [null, 100]]]);
  const up = C.buildMatrix(t, 'up');
  assert.deepEqual(up.cols, ['U1', 'U2', 'U3']);
  assert.deepEqual(up.rows.map(r => r.cells), [[100, 50, null], [null, 100, 100]]);
  assert.deepEqual(C.buildMatrix([], 'sk'), { cols: [], rows: [] });
});

/* ---------- the inspector scoreboard ---------- */
test('detailLines lists damage by the game\'s fields and leaves out its own sub-totals', () => {
  const dx = { main_ap: 100, fire: 40, bomb: 30, bomb_avia: 30, airdefense: 999, dbomb: 12, dbomb_direct: 7, dbomb_splash: 5, odd_new_gun: 3 };
  assert.deepEqual(C.detailLines(dx).map(x => [x[0], x[1]]), [['AP', 100], ['HE Bomb', 30], ['Fire', 40], ['Depth Charge (Direct)', 7], ['Depth Charge (Splash)', 5], ['Odd new gun', 3]]);
  assert.equal(C.detailSum(dx), 185);
  assert.deepEqual(C.detailLines({ dbomb: 12, dbomb_direct: 7 }, true).map(x => x[0]), ['Depth Charge'], 'damage taken has depth charges as one figure');
  assert.deepEqual(C.detailLines(null), []);
});

test('damageMix sorts shells, secondaries, aircraft and ramming by size and keeps torpedoes, fire, flooding and other last', () => {
  const mix = C.damageMix({ main_ap: 10, main_he: 30, atba_he: 5, ram: 50, tpd_normal: 100, fire: 4, flood: 1, sea_mine: 2, rocket_avia: 20 });
  assert.deepEqual(mix.map(x => x.k), ['ram', 'he', 'plane', 'ap', 'sec', 'torp', 'fire', 'flood', 'other']);
  close(mix.reduce((t, x) => t + x.share, 0), 1);
  assert.deepEqual(C.damageMix({}), []);
  assert.equal(C.mixKind('main_cs'), 'sap');
  assert.equal(C.mixKind('dbomb_airsupport'), 'plane');
  assert.equal(C.mixKind('dbomb_direct'), 'other');
});

test('relevantHits counts main battery shells, or rockets and skip bombs for a carrier', () => {
  const hx = { main_ap: 4, main_he: 6, main_cs: 1, atba_he: 50, rocket_avia: 9, skip_alt: 2 };
  assert.equal(C.relevantHits(hx, 'BB'), 11);
  assert.equal(C.relevantHits(hx, 'CV'), 11);
  assert.equal(C.relevantHits({ rocket_avia: 9 }, 'CV'), 9);
  assert.equal(C.relevantHits(null, 'BB'), null);
});

test('divisionLetters letters each team\'s divisions in the order of their numbers', () => {
  const m = C.divisionLetters([{ e: 1, team: 0, div: 900 }, { e: 2, team: 0, div: 500 }, { e: 3, team: 0, div: 900 }, { e: 4, team: 1, div: 700 }, { e: 5, team: 1, div: 0 }]);
  assert.deepEqual([...m], [[1, 'B'], [2, 'A'], [3, 'B'], [4, 'A']]);
});

test('skillTone and ratedBattle', () => {
  assert.deepEqual([9, 10, 12, 13, 16, 17, 21].map(n => C.skillTone(n)), ['bad', 'warn', 'warn', 'caution', 'caution', 'good', 'good']);
  assert.equal(C.skillTone(21, 'tower defense'), 'bad');
  assert.deepEqual(['RandomBattle', 'pvp', 'RankedBattle', 'ranked', 'CooperativeBattle', 'pve', 'ClanBattle', ''].map(C.ratedBattle), [true, true, true, true, false, false, false, false]);
});

test('prParts is the Personal Rating formula with the win counted', () => {
  const exp = new Map([[7, [50000, 1, 0.5]]]);
  const won = C.prParts(exp, 7, 50000, 1, true), lost = C.prParts(exp, 7, 50000, 1, false);
  close(won.total, 700 + 300 + 150 * ((2 - 0.7) / 0.3));
  close(lost.total, 1000);
  assert.deepEqual(won.parts.map(x => x.label), ['Damage', 'Kills', 'Win']);
  assert.equal(C.prParts(exp, 8, 1, 1, true), null);
});

test('matchContribution adds the toolkit\'s parts and says why there is none', () => {
  const res = (dmg, pot, extra) => Object.assign({ dmg, kills: 1, pot, spot: 35000, ssd: 35000 / 65000 }, extra);
  const players = [
    { e: 1, team: 0, cls: 'BB', hp: 80000, ship: 7, res: res(100000, 1000000, { vs: [[4, 50000, 0, 0, 0, 0]], obj: { cp_neutral_capture: 2000, cp_hold: 4000 }, aa: [2, 4, 4000] }), cb: [[4, 0.6, 5]] },
    { e: 2, team: 0, cls: 'BB', hp: 80000, ship: 7, res: res(100000, 1000000) },
    { e: 3, team: 1, cls: 'BB', hp: 80000, ship: 7, res: res(50000, 1000000) },
    { e: 4, team: 1, cls: 'DD', hp: 20000, ship: 7, res: res(50000, 0) },
  ];
  const ctx = C.mcContext(players), exp = new Map([[7, [100000, 1, 0.5]]]), opt = { rated: true, ended: true, seen: 1 };
  assert.deepEqual(ctx.team.get(0), { dmg: 200000, dealers: 2, players: 2, pot: 2000000 });
  const mc = C.matchContribution(players[0], ctx, exp, opt), by = Object.fromEntries(mc.parts.map(x => [x.label, x.pts]));
  close(by.Damage, 550 * ((1.1 - 0.4) / 0.6));           // 50,000 into a destroyer counts 1.2 times
  close(by.Kills, 150);
  close(by['Share of team damage'], 200);
  close(by['Fire drawn'], 0);
  close(by.Spotting, 230);
  close(by.Objectives, 20 + 0.25 * 40);
  close(by['Anti-air'], 6 + 3 + 2);
  close(by['Critical bursts'], 25);
  close(mc.total, Object.values(by).reduce((t, x) => t + x, 0));
  assert.ok(!C.matchContribution(players[1], ctx, exp, opt).parts.some(x => x.label === 'Objectives'), 'a bonus worth nothing is not listed');
  assert.match(C.matchContribution(players[0], ctx, exp, { rated: false, ended: true }).none, /Random and Ranked/);
  assert.match(C.matchContribution(players[0], ctx, exp, { rated: true, ended: false }).none, /ended before/);
  assert.equal(C.matchContribution(players[0], ctx, new Map(), opt).total, undefined);
  close(C.spotScore(2), 1750); close(C.spotScore(7 / 3), 2450);
});

test('economics repeats the game client\'s credits and experience sums', () => {
  const eco = { prem: 2, init: { credits: 309633, credits_compensation: 0, credits_penalty: 0, exp: 1822, exp_penalty: 0 },
    com: { wows_premium_credits_factor: 1.5, wows_premium_exp_factor: 1.65, premium_exp_factor: 1.5, premium_credits_factor: 1.5, free_exp_factor: 0.1, auto_repair_credits: 51000, auto_load_credits: 12490, auto_signals_credits: 168000, aogas_factor: 1 },
    sub: { credits: [['mod', 'x', 0.1, 0]], ship_exp: [['base', 'FIRST_WIN', 0.5, 0], ['base', 'CLAN', 0.05, 0], ['mod', 'x', 1, 0]], free_exp: [['base', 'a', 0.5, 0], ['base', 'b', 0.5, 0], ['mod', 'x', 1, 0]], crew_exp: [['base', 'a', 0.5, 0], ['base', 'b', 0.15, 0], ['mod', 'x', 1, 0]] } };
  const e = C.economics(eco);
  assert.deepEqual([e.credits.battle, e.credits.bonuses, e.credits.gross, e.credits.battle_cost, e.credits.net], [464450, 46445, 510895, 231490, 279405]);
  assert.deepEqual(e.experience, { base: 1822, ship: 7669, free: 904, commander: 7970 });
  assert.equal(C.economics(Object.assign({}, eco, { prem: 1 })).experience.ship, 6970);
  assert.equal(C.economics(Object.assign({}, eco, { com: Object.assign({}, eco.com, { signals_applied: false }) })).credits.battle_cost, 63490, 'a cost that was not charged is left out');
  assert.equal(C.economics(Object.assign({}, eco, { sub: Object.assign({}, eco.sub, { credits: [['base', 'fixed', 0, 500]] }) })).credits.bonuses, 500, 'a fixed bonus');
  assert.equal(C.economics(null), null);
  assert.equal(C.economics({ prem: 0, init: {}, com: {}, sub: {} }), null);
});

test('toTsv, toMarkdown and toCsv', () => {
  const rows = [['Name', 'Dmg'], ['a|b', '1,200'], ['c\td', null]];
  assert.equal(C.toTsv(rows), 'Name\tDmg\na|b\t1,200\nc d\t');
  assert.equal(C.toMarkdown(rows), '| Name | Dmg |\n| --- | --- |\n| a\\|b | 1,200 |\n| c\td |  |');
  assert.equal(C.toCsv([['a', 'b'], ['x,y', 'say "hi"']]), 'a,b\r\n"x,y","say ""hi"""\r\n');
});

test('battleState reads score, capture areas, health and the clock at a moment', () => {
  const a = { meta: { start: 30, end: 600, myTeam: 0, clock: [40, 1200] }, score: [[100, 0, 50], [200, 1, 30], [300, 0, 90]], caps: [[0, 0, 100, 0, 1]], capT: [[0, -1, -1, 0, 0, 0, 150, -1, 0, 0.5, 1, 0, 250, 0, -1, 0, 0, 0]],
    players: [{ e: 1, team: 0, cls: 'BB', hp: 1000, died: null }, { e: 2, team: 1, cls: 'DD', hp: 500, died: 220 }], health: { 1: [0, 1000, 210, 600], 2: [0, 500, 220, 0] } };
  const s = C.battleState(a, 260);
  assert.deepEqual(s.score, { 0: 50, 1: 30 });
  assert.equal(s.left, 980);
  assert.deepEqual([s.caps[0].owner, s.caps[0].has, s.caps[0].progress], [0, false, 0]);
  assert.deepEqual([s.teams.get(0).alive, s.teams.get(0).hp, s.teams.get(0).caps, s.teams.get(1).alive], [1, 600, 1, 0]);
  assert.equal(C.battleState(a, 160).caps[0].progress, 0.5);
  assert.equal(C.seriesAt([10, 5, 20, 7], 15, 0), 5);
});

test('teamAdvantage weighs score, fleet and threat', () => {
  const team = (score, caps, alive) => ({ score, caps, total: 3, known: 3, alive, cls: { DD: { alive: Math.min(1, alive), hp: 100, max: 100 }, BB: { alive: Math.max(0, alive - 1), hp: 100, max: 100 } } });
  const rules = { win: 1000, reward: 3, period: 5 };
  assert.equal(C.teamAdvantage(team(300, 1, 3), team(300, 1, 3), rules, 600).level, '');
  const ahead = C.teamAdvantage(team(700, 2, 3), team(300, 1, 1), rules, 600);
  assert.equal(ahead.team, 0);
  assert.ok(['Strong', 'Absolute'].includes(ahead.level), ahead.level);
  assert.deepEqual([C.teamAdvantage(team(0, 0, 0), team(0, 0, 2), rules, 600).team, C.teamAdvantage(team(0, 0, 0), team(0, 0, 2), rules, 600).level], [1, 'Absolute']);
  assert.equal(C.teamAdvantage(null, team(0, 0, 1), rules, 1).team, -1);
});

test('matchTimeline finds heavy damage, sinkings, captures, radar and disconnections', () => {
  const a = { meta: { start: 0, end: 60, myTeam: 0 }, caps: [[0, 0, 100, 1, 1]], capT: [[0, -1, -1, 0, 0, 0, 10, -1, 0, 0.1, 1, 0, 20, -1, 0, 0.5, 1, 1, 30, 0, -1, 0, 0, 0]],
    players: [{ e: 1, team: 0, name: 'Ann', shipName: 'Alpha', cls: 'BB', hp: 1000, died: null, conn: [[0, 1], [40, 0]] }, { e: 2, team: 1, name: 'Bob', shipName: 'Beta', cls: 'DD', hp: 1000, died: 50 }],
    health: { 1: [0, 1000], 2: [0, 1000, 13, 600, 50, 0] }, deaths: [[50, 2, 1, 'AP_SHELL']], cons: [[25, 1, 'rls', 20], [26, 1, 'sonar', 20]] };
  const tl = C.matchTimeline(a).filter(e => e.kind !== 'adv').map(e => [e.t, e.kind, e.text]);
  assert.deepEqual(tl, [[10, 'capping', 'B being captured'], [15, 'hp', 'Beta (Bob) -40% HP (1000/1000 -> 600/1000)'], [20, 'contest', 'B contested'], [25, 'radar', 'Alpha (Ann) used radar'], [30, 'cap', 'B captured'],
    [40, 'dc', 'Alpha (Ann) disconnected'], [50, 'death', 'Beta (Bob) destroyed by Alpha (Ann)'], [51, 'hp', 'Beta (Bob) -60% HP (600/1000 -> 0/1000)']]);
  assert.ok(C.matchTimeline(a).some(e => e.kind === 'adv' && /advantage gained/.test(e.text)), 'the side left alone gains the advantage');
});

/* ---------- the battle list and session stats ---------- */
test('groupBattles groups by day or ship and counts Random and Ranked results', () => {
  const b = (date, shipName, result, rated = true) => ({ date, shipName, result, rated });
  const items = [b('2026-12-05T18:40:00', 'Conqueror', 'win'), b('2026-12-05T12:00:00', 'Zao', 'loss'), b('2026-12-05T11:00:00', 'Zao', 'win', false), b('2026-12-04T09:00:00', 'Zao', 'win')];
  const d = C.groupBattles(items, 'date');
  assert.deepEqual(d.map(g => [g.key, g.items.length, g.w, g.l]), [['2026-12-05', 3, 1, 1], ['2026-12-04', 1, 1, 0]]);
  assert.equal(d[0].wr, 50);
  assert.equal(d[0].name, 'Dec 5, 2026');
  assert.deepEqual(C.groupBattles(items, 'date', true).map(g => [g.w, g.l]), [[2, 1], [1, 0]]);
  assert.deepEqual(C.groupBattles(items, 'ship').map(g => [g.name, g.items.length, g.w, g.l]), [['Zao', 3, 1, 1], ['Conqueror', 1, 1, 0]]);
  const none = C.groupBattles(items, 'none');
  assert.deepEqual([none.length, none[0].key, none[0].items.length], [1, '', 4]);
});

test('sessionStats adds a session up overall and by ship', () => {
  const exp = new Map([[7, [50000, 1, 0.5]]]);
  const S = C.sessionStats([
    { ship: 7, shipName: 'Alpha', result: 'win', damage: 60000, kills: 2, mc: 1500, net: 100, gross: 500, fxp: 10 },
    { ship: 7, shipName: 'Alpha', result: 'loss', damage: 40000, kills: 0, mc: 900, net: -50, gross: 300, fxp: 5 },
    { ship: 9, shipName: 'Beta', result: 'win', damage: 10000, kills: 3, mc: null, net: null, gross: null, fxp: null },
  ], exp);
  assert.deepEqual([S.n, S.w, S.l], [3, 2, 1]);
  close(S.wr, 200 / 3); close(S.dmg, 110000 / 3); close(S.kills, 5 / 3); close(S.mc, 1200);
  close(S.pr, 700 + 300 + 150);                    // only Alpha has expected values: 100,000 damage, 2 kills and 1 win in 2 battles
  assert.deepEqual([S.best, S.max], [{ name: 'Beta', kills: 3 }, { name: 'Alpha', damage: 60000 }]);
  assert.deepEqual([S.net, S.gross, S.fxp], [50, 800, 15]);
  assert.deepEqual(S.ships.map(x => [x.name, x.n, x.wr, x.dmg]), [['Alpha', 2, 50, 50000], ['Beta', 1, 100, 10000]]);
  assert.equal(S.ships[1].pr, null);
  assert.deepEqual([C.sessionStats([], exp).n, C.sessionStats([], exp).wr, C.sessionStats([], exp).best], [0, null, null]);
});

test('replayQuery reads mc, mode and division', () => {
  const r = { map: 'Okinawa', ship: 'Zao', name: 'Ann', mc: 1600, mode: 'RandomBattle', div: ['Bob'] };
  assert.equal(C.replayQuery('mc>=1500 mode:random div:bob')(r), true);
  assert.equal(C.replayQuery('mc>=1700')(r), false);
  assert.equal(C.replayQuery('div:carl')(r), false);
});

// ---- shell ballistics and armour ----
const COLOMBO = { kind: 'AP', d: 0.381, m: 884.8, v: 850, cd: 0.2954, k: 2434, norm: 6, ric: 45, aric: 60, fuse: 0.033, thr: 64, cap: 1 };
// a box of plates: 2 wide (x), 1 high (y), 4 long (z), centred on the origin; sides 100 mm (key 1), top and bottom 30 mm (key 2), ends 200 mm (key 3)
function boxArmor() {
  const keys = [], pos = [], quad = (k, a, b, c, d) => { keys.push(k, k); pos.push(...a, ...b, ...c, ...a, ...c, ...d); };
  const X = 1, Y = 0.5, Z = 2;
  quad(1, [X, -Y, -Z], [X, Y, -Z], [X, Y, Z], [X, -Y, Z]); quad(1, [-X, -Y, -Z], [-X, Y, -Z], [-X, Y, Z], [-X, -Y, Z]);
  quad(2, [-X, Y, -Z], [X, Y, -Z], [X, Y, Z], [-X, Y, Z]); quad(2, [-X, -Y, -Z], [X, -Y, -Z], [X, -Y, Z], [-X, -Y, Z]);
  quad(3, [-X, -Y, Z], [X, -Y, Z], [X, Y, Z], [-X, Y, Z]); quad(3, [-X, -Y, -Z], [X, -Y, -Z], [X, Y, -Z], [-X, Y, -Z]);
  return { keys, pos, th: { 1: 100, 2: 30, 3: 200 }, mat: { 1: ['Cit_Belt', 'Citadel'], 2: ['Cit_Deck', 'Citadel'], 3: ['Cit_Trans', 'Citadel'] } };
}

test('shellTable and shellAt give the flight to a range', () => {
  const t = C.shellTable(COLOMBO);
  assert.ok(t.length > 50 && t.every((r, i) => !i || r.range > t[i - 1].range));
  const a = C.shellAt(t, 10000), b = C.shellAt(t, 20000);
  assert.ok(a.fall > 4.5 && a.fall < 6.5 && a.v > 640 && a.v < 710, JSON.stringify(a));
  assert.ok(b.fall > a.fall && b.v < a.v && b.game > a.game);
  assert.ok(Math.abs(a.game - a.t / 2.75) < 1e-9);
  assert.equal(C.shellAt(t, 1e6), null);
  assert.deepEqual(C.shellTable({ d: 0.2, m: 100, v: 800 }), []);
  assert.ok(C.shellAt(t, 50).v > 840 && C.shellAt(t, 50).v <= 851);
});

test('rawPen follows the Krupp formula', () => {
  close(C.rawPen(COLOMBO, 699), 1e-7 * 2434 * Math.pow(884.8, 0.69) * Math.pow(0.381, -1.07) * Math.pow(699, 1.38));
  assert.equal(C.rawPen({ kind: 'HE', d: 0.2, m: 100 }, 700), 0);
});

test('rayPlates lists the plates on a line in order, with angle and zone', () => {
  const A = boxArmor(), p = C.rayPlates(A, [-5, 0, 0], [1, 0, 0]);
  assert.deepEqual(p.map(x => [x.key, x.th, Math.round(x.ang), +x.dist.toFixed(6), x.zone]), [[1, 100, 0, 4, 'Citadel'], [1, 100, 0, 6, 'Citadel']]);
  assert.deepEqual(p[0].n.map(v => Math.round(v) + 0), [-1, 0, 0]);
  const s = Math.SQRT1_2, q = C.rayPlates(A, [-3, 0, -2], [s, 0, s]);
  assert.equal(Math.round(q[0].ang), 45);
  assert.equal(C.rayPlates(A, [-5, 3, 0], [1, 0, 0]).length, 0);
  assert.equal(C.rayPlates(Object.assign(boxArmor(), { th: { 2: 30, 3: 200 } }), [-5, 0, 0], [1, 0, 0]).length, 0);        // plates of no thickness are left out
});

test('shellThrough matches the toolkit: fuse travel in ship-model units', () => {
  const pl = (dist, th, ang = 24.7, zone = 'Citadel') => ({ dist, th, ang, zone });
  const sim = C.shellThrough(COLOMBO, 699, [pl(0, 425), pl(0.42, 40), pl(0.6, 375)]);
  assert.equal(sim.plates.length, 2);
  assert.ok(sim.plates[0].fuse && sim.plates[1].out === 'pen');
  assert.equal(sim.detAt, 1);
  assert.ok(Math.abs(sim.plates[0].v1 * 0.033 - 7.4) < 0.2);
  assert.ok(Math.abs(sim.det - sim.plates[0].v1 * 0.033 / 15) < 0.02);
});

test('shellThrough: ricochet, shatter, overmatch, overpenetration and citadel', () => {
  const pl = (dist, th, ang, zone = 'Hull') => ({ dist, th, ang, zone });
  assert.equal(C.shellThrough(COLOMBO, 700, [pl(0, 100, 65)]).result, 'ricochet');
  assert.equal(C.shellThrough(COLOMBO, 700, [pl(0, 25, 80)]).plates[0].out, 'overmatch');          // 381 mm overmatches 26 mm and less
  assert.equal(C.shellThrough(COLOMBO, 700, [pl(0, 27, 80)]).result, 'ricochet');
  assert.equal(C.shellThrough(COLOMBO, 300, [pl(0, 600, 0)]).result, 'shatter');
  assert.equal(C.shellThrough(COLOMBO, 700, [pl(0, 20, 10), pl(1, 20, 10)]).result, 'overpen');     // too thin to arm the fuse
  const cit = C.shellThrough(COLOMBO, 700, [pl(0, 200, 10, 'Citadel'), pl(5, 200, 10, 'Citadel')]);
  assert.equal(cit.result, 'citadel');
  assert.equal(cit.zone, 'Citadel');
  assert.equal(C.shellThrough(COLOMBO, 700, [pl(0, 200, 10, 'Casemate'), pl(5, 200, 10, 'Casemate')]).result, 'pen');
  assert.equal(C.zoneInside([{ zone: 'Casemate' }, { zone: 'Hull' }, { zone: 'Citadel' }, { zone: 'Citadel' }], 4), 'Casemate');
});

test('shellOutcome settles HE and SAP at the first plate and gives the ricochet chance', () => {
  const pl = (th, ang, zone = 'Bow') => [{ dist: 0, th, ang, zone }];
  const he = { kind: 'HE', d: 0.203, m: 118, v: 800, pen: 33 }, sap = { kind: 'CS', d: 0.203, m: 118, v: 800, pen: 54, ric: 70, aric: 80 };
  assert.equal(C.shellOutcome(he, 500, pl(32, 85)).result, 'pen');
  assert.equal(C.shellOutcome(he, 500, pl(34, 0)).result, 'shatter');
  assert.equal(C.shellOutcome(he, 500, pl(30, 0, 'Citadel')).result, 'citadel');
  assert.equal(C.shellOutcome(sap, 500, pl(50, 82)).result, 'ricochet');
  assert.equal(C.shellOutcome(sap, 500, pl(50, 60)).result, 'pen');
  close(C.shellOutcome(COLOMBO, 700, pl(100, 52.5)).chance, 0.5);
  assert.equal(C.shellOutcome(COLOMBO, 700, pl(100, 30)).chance, 0);
  assert.equal(C.shellOutcome(COLOMBO, 700, pl(20, 52.5)).chance, 0);                             // overmatched: cannot glance off
  assert.equal(C.shellOutcome(COLOMBO, 700, []).result, 'miss');
});

test('hitPlates takes the plate the server’s angle names', () => {
  const A = boxArmor(), h = { hx: -1, hy: 0, hz: 0, bx: 1, bz: 0 };
  const plain = C.hitPlates(A, h, 0);
  assert.equal(plain.fit, 'traced');
  assert.equal(plain.plates.length, 2);
  assert.ok(Math.abs(plain.off) < 1e-6 && Math.abs(plain.plates[1].dist - 2) < 1e-6);
  const named = C.hitPlates(A, Object.assign({ ma: 2 }, h), 0);
  assert.equal(named.fit, 'server');
  assert.equal(named.plates[0].ang, 2);
  assert.equal(C.hitPlates(A, Object.assign({ ma: 50 }, h), 0).fit, 'differs');
  assert.equal(C.hitPlates(A, { hx: -1, hy: 5, hz: 0, bx: 1, bz: 0 }, 0).fit, 'none');
  const d = C.shellDir(1, 0, 30);
  assert.ok(Math.abs(d[0] - Math.cos(Math.PI / 6)) < 1e-9 && Math.abs(d[1] + 0.5) < 1e-9 && d[2] === 0);
});

test('hitRun follows a shell that glanced off, by the server’s exit velocity or by mirroring', () => {
  const A = boxArmor(), fl = { v: 700, fall: 0 }, s = Math.SQRT1_2;
  // into the side at 70 deg from its normal: the model mirrors it away from the ship
  const glance = { hx: -1, hy: 0, hz: 0, bx: Math.cos(70 * Math.PI / 180), bz: Math.sin(70 * Math.PI / 180) };
  const model = C.hitRun(A, COLOMBO, fl, glance);
  assert.equal(model.bounce, 'model');
  assert.equal(model.result, 'ricochet');
  // the server saw it leave mirrored (turned 40 deg): the same end, marked as the server's
  const out = [-Math.cos(70 * Math.PI / 180) * 700, 0, Math.sin(70 * Math.PI / 180) * 700];
  const seen = C.hitRun(A, COLOMBO, fl, Object.assign({ ma: 70, vx: out[0], vy: out[1], vz: out[2] }, glance));
  assert.equal(seen.bounce, 'server');
  assert.ok(Math.abs(seen.defl - 40) < 0.5 && Math.abs(seen.vOut - 700) < 1e-6);
  assert.equal(seen.result, 'ricochet');
  // straight through both sides, the server's velocity not turned: no bounce
  const thru = C.hitRun(A, COLOMBO, fl, { hx: -1, hy: 0, hz: 0, bx: 1, bz: 0, ma: 0, vx: 600, vy: 0, vz: 0 });
  assert.equal(thru.bounce, null);
  assert.equal(thru.first.plates[0].out, 'pen');
  assert.ok(s > 0);
});

test('armorGrid shares out what a shell does over the ship seen from the gun', () => {
  const G = C.armorGrid(boxArmor(), COLOMBO, 700, [1, 0, 0], 16);
  assert.equal(G.cols, 16);
  assert.equal(G.cells.length, G.cols * G.rows);
  assert.ok(G.struck > 0 && G.cells.every(c => c === 'citadel'));
  close(Object.values(G.share).reduce((a, b) => a + b, 0), 1);
  const he = C.armorGrid(boxArmor(), { kind: 'HE', d: 0.203, m: 118, v: 800, pen: 33 }, 500, [1, 0, 0], 16);
  close(he.share.shatter, 1);
});

test('armorAimed turns main turrets about their pivot to the aim, within their arc', () => {
  // one hull triangle, then a forward turret (pivot z 4) and an aft one (pivot z -4, built facing aft), each a triangle with a corner 1 ahead of its pivot
  const armor = { keys: [1, 2, 2, 3, 3], th: {}, mat: {}, pos: [0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 4, 0, 1, 5, 0, 2, 4, 0, 1, 4, 0, 1, 5, 0, 2, 4, 0, 1, -4, 0, 1, -5, 0, 2, -4, 9, 9, 9, 9, 9, 9, 9, 9, 9],
    parts: [{ hp: 'A', from: 1, n: 2, p: [0, 1, 4], rest: 0, main: 1, sec: [-150, 150] }, { hp: 'X', from: 3, n: 1, p: [0, 1, -4], rest: 180, main: 1, sec: [-150, 150] }, { hp: 'S', from: 4, n: 1, p: [9, 9, 9], rest: 0, main: 0, sec: null }] };
  const tip = (a, tri) => [a.pos[tri * 9 + 3], a.pos[tri * 9 + 5]].map(v => +v.toFixed(4));
  const stb = C.armorAimed(armor, 90);
  assert.deepEqual(tip(stb, 1), [1, 4]);                      // forward turret now points to starboard (+x)
  assert.deepEqual(tip(stb, 3), [1, -4]);                     // so does the aft one, turned 90 from facing aft
  assert.deepEqual(Array.from(stb.pos.slice(0, 9)), armor.pos.slice(0, 9));
  assert.deepEqual(Array.from(stb.pos.slice(36)), armor.pos.slice(36));              // the secondary mount stays as built
  assert.equal(stb.pos[3 * 9 + 4], 1);                        // heights are kept
  const ahead = C.armorAimed(armor, 0);
  assert.deepEqual(tip(ahead, 1), [0, 5]);
  assert.deepEqual(tip(ahead, 3), [0.5, -3.134]);             // the aft turret cannot face the bow: it stops 150 from its built position
  assert.equal(C.armorAimed(armor, null), armor);
  assert.equal(C.armorAimed({ keys: [], pos: [], parts: [] }, 30).aimed, undefined);
});

test('heatRecord counts track samples by cell, ship type and side', () => {
  const a = { meta: { map: 'm1', mapName: 'One', mode: 'pvp', date: '2026-12-01', size: 1000, start: 10, me: 1, myTeam: 0 },
    players: [{ e: 1, team: 0, cls: 'BB' }, { e: 2, team: 0, cls: 'DD' }, { e: 3, team: 1, cls: 'DD' }, { e: 4, team: 1, cls: 'DD', bot: true }, { e: 5, team: 1, cls: 'CA' }],
    tracks: { 1: [0, 0, 0, 0, 10, -499, 499, 0, 12, -499, 499, 0, 14, 499, -499, 0], 2: [10, 0, 0, 0], 3: [10, 0, 0, 0, 12, 900, 0, 0], 4: [10, 0, 0, 0], 5: [] } };
  const rec = C.heatRecord(a), N = C.HEAT_N, get = (cls, side) => (rec.ps.find(x => x[0] === cls && x[1] === side) || [])[2];
  assert.equal(rec.map, 'm1'); assert.equal(rec.name, 'One'); assert.equal(rec.mode, 'pvp');
  assert.deepEqual(get('BB', 2), [0, 2, N * N - 1, 1]);                 // the sample before the start is left out; north-west is cell 0
  assert.deepEqual(get('DD', 0), [N / 2 * N + N / 2, 1]);
  assert.deepEqual(get('DD', 1), [N / 2 * N + N / 2, 1]);               // off the map and bots are left out
  assert.equal(rec.ps.length, 3);
  assert.deepEqual(C.heatRecord(a, 2000).ps.find(x => x[0] === 'BB')[2].length, 4);
  assert.deepEqual(C.heatRecord({ meta: { map: 'm1' }, players: [], tracks: {} }).ps, []);
  assert.deepEqual(C.heatRecord(null).ps, []);
});

test('heatSum adds records up by ship type, map, mode and side', () => {
  const recs = [{ map: 'a', name: 'A', mode: 'pvp', ps: [['DD', 0, [5, 2]], ['DD', 1, [5, 1, 6, 4]], ['BB', 2, [7, 3]]] },
    { map: 'a', name: 'A', mode: 'ranked', ps: [['DD', 2, [5, 10]]] }, { map: 'b', name: 'B', mode: 'pvp', ps: [['CV', 1, [0, 1]]] }, { map: 'c', ps: [] }, null];
  assert.deepEqual(C.heatMaps(recs), [{ map: 'a', name: 'A', n: 2 }, { map: 'b', name: 'B', n: 1 }]);
  const all = C.heatSum(recs, { map: 'a' });
  assert.equal(all.n, 2); assert.equal(all.layers.DD[5], 13); assert.equal(all.layers.DD[6], 4); assert.equal(all.layers.BB[7], 3); assert.equal(all.layers.CV, undefined);
  assert.equal(C.heatSum(recs, { map: 'a', who: 'ally' }).layers.DD[5], 12);
  assert.equal(C.heatSum(recs, { map: 'a', who: 'enemy' }).layers.DD[5], 1);
  const me = C.heatSum(recs, { map: 'a', who: 'me' });
  assert.equal(me.layers.DD[5], 10); assert.equal(me.layers.BB[7], 3);
  const pvp = C.heatSum(recs, { map: 'a', mode: 'pvp' });
  assert.equal(pvp.n, 1); assert.equal(pvp.layers.DD[5], 3);
  assert.equal(C.heatSum(null).n, 0);
});

test('heatBlur spreads a cell, heatTop ignores the few busiest, heatSquares gives shares by map square', () => {
  const N = C.HEAT_N, g = new Float64Array(N * N);
  g[50 * N + 50] = 16;
  const b = C.heatBlur(g, N, 1);
  close(b[50 * N + 50], 4); close(b[50 * N + 51], 2); close(b[49 * N + 49], 1); close(b.reduce((t, x) => t + x, 0), 16);
  assert.equal(g[50 * N + 50], 16);
  const h = new Float64Array(200);
  for (let i = 0; i < 100; i++) h[i] = i + 1;
  assert.equal(C.heatTop(h), 99); assert.equal(C.heatTop(h, 0.5), 51); assert.equal(C.heatTop(new Float64Array(4)), 0);
  const s = new Float64Array(N * N);
  s[0] = 1; s[9 * N + 9] = 1; s[10 * N + 10] = 2;
  const q = C.heatSquares(s);
  close(q[0], 0.5); close(q[11], 0.5); close(q.reduce((t, x) => t + x, 0), 1);
  assert.equal(C.heatSquares(new Float64Array(N * N))[0], 0);
});

test('mcMean is the mean Match Contribution of the battles that have one, by mode and ship', () => {
  const B = [{ ship: 1, mc: 1000, div: false }, { ship: 1, mc: 2000, div: true }, { ship: 2, mc: 600, div: false }, { ship: 2, mc: null, div: false }, null];
  assert.deepEqual(C.mcMean(B), { mc: 1200, n: 3 });
  assert.deepEqual(C.mcMean(B, 'solo'), { mc: 800, n: 2 });
  assert.deepEqual(C.mcMean(B, 'div'), { mc: 2000, n: 1 });
  assert.deepEqual(C.mcMean(B, 'all', new Set([2])), { mc: 600, n: 1 });
  assert.deepEqual(C.mcMean(B, 'div', new Set([2])), { mc: null, n: 0 });
  assert.deepEqual(C.mcMean(null), { mc: null, n: 0 });
  assert.deepEqual(['RandomBattle', 'pvp', 'RankedBattle', 'ranked', 'pve', ''].map(C.randomBattle), [true, true, false, false, false, false]);
});

test('rate and rateBattles read the extra per-ship totals and the battles they cover', () => {
  assert.deepEqual(C.rate({ battles_since_512: 40, damage_scouting: 900, art_agro: 5000, torpedo_agro: 500, capture_points: 30, dropped_capture_points: 12 }), [40, 900, 5500, 42]);
  assert.deepEqual(C.rate(null), [0, 0, 0, 0]);
  assert.equal(C.rateBattles({ s: [50, 0, 0, 0, 0, 0], r: [40, 900, 0, 0] }), 40);
  assert.equal(C.rateBattles({ s: [50, 0, 0, 0, 0, 0], r: [0, 900, 0, 0] }), 50);          // no counter: every battle
  assert.equal(C.rateBattles({ s: [50, 0, 0, 0, 0, 0], r: [40, 0, 0, 0] }), 0);            // nothing recorded
  assert.equal(C.rateBattles({ s: [50, 0, 0, 0, 0, 0] }), 0);
});

test('sampleAdd gathers accounts by ship and sampleExpected averages the ships seen often enough', () => {
  const S = new Map(), acct = (b, spot) => [{ id: 7, s: [b, 0, 0, 0, 0, 0], r: [b, spot * b, 2 * spot * b, b] }, { id: 9, s: [5, 0, 0, 0, 0, 0], r: [5, 10, 10, 10] }, { id: 8, s: [5, 0, 0, 0, 0, 0] }];
  for (let i = 0; i < 5; i++) C.sampleAdd(S, acct(30, 1000 + i * 100));
  assert.deepEqual(S.get(7).slice(0, 2), [5, 150]); assert.equal(S.has(8), false);
  const E = C.sampleExpected(S);
  assert.deepEqual([...E.keys()], [7]);                        // ship 9 has five accounts but only 25 battles
  close(E.get(7)[0], 1200); close(E.get(7)[1], 2400); close(E.get(7)[2], 1);
  assert.equal(C.sampleExpected(S, 6).size, 0);
});

test('drFrom rates performance first with a small win part, and weighs the extras in by coverage', () => {
  const exp = new Map([[7, [50000, 1, 0.5]], [9, [20000, 0.5, 0.5]]]), extra = new Map([[7, [1000, 5000, 2]]]);
  const avg = { id: 7, s: [10, 5, 500000, 10, 0, 0], r: [10, 10000, 50000, 20] };
  close(C.drFrom(exp, null, [avg]).total, 1150);
  assert.deepEqual(C.drFrom(exp, null, [avg]).parts.map(p => p.label), ['Damage', 'Kills', 'Win rate']);
  close(C.drFrom(exp, null, [avg]).parts[0].avg, 1150 * 550 / 840);
  const full = C.drFrom(exp, extra, [avg]);
  close(full.total, 1150); close(full.cover, 1); assert.equal(full.parts.length, 6); close(full.parts[3].pts, 110); close(full.parts[2].avg, 100);
  // every battle won: twice the average win rate, but the win part stops at 1.8 times its 100 points
  close(C.drFrom(exp, extra, [Object.assign({}, avg, { s: [10, 10, 500000, 10, 0, 0] })]).total, 1150 + 80);
  close(C.drFrom(exp, extra, [Object.assign({}, avg, { s: [10, 3, 500000, 10, 0, 0] })]).total, 1150 - 100);                  // 70% of the average win rate scores nothing
  close(C.drFrom(exp, extra, [Object.assign({}, avg, { r: [10, 20000, 50000, 20] })]).total, 1150 + 110);
  close(C.drFrom(exp, extra, [Object.assign({}, avg, { r: [10, 990000, 50000, 20] })]).total, 1150 + 220);                    // an extra stops at three times the average
  // half the battles are in a ship with no extra averages: the extras weigh half as much
  const half = C.drFrom(exp, extra, [Object.assign({}, avg, { r: [10, 20000, 50000, 20] }), { id: 9, s: [10, 5, 200000, 5, 0, 0], r: [10, 1, 1, 1] }]);
  close(half.cover, 0.5); close(half.total, 1150 * (840 + 155 + 55) / 995);
  close(C.drFrom(exp, extra, [{ id: 7, s: [10, 3, 200000, 1, 0, 0] }]).total, 0);           // at the floors: 40% of the damage, 10% of the kills, 70% of the wins
  assert.equal(C.drFrom(exp, extra, [{ id: 99, s: [10, 0, 1, 1, 0, 0] }]), null);
  assert.equal(C.drFrom(null, extra, [avg]), null);
});

// ---- the tab strip ----
const tabP = (key, title, more) => Object.assign({ kind: 'player', key, title }, more);
const tabB = (key, title, more) => Object.assign({ kind: 'battle', key, title }, more);
const tabIds = S => S.list.map(t => t.id);
const tabStrip = (...tabs) => tabs.reduce((S, t) => C.tabOpen(S, t), C.tabsNew());
const tabFrozen = S => { S.list.forEach(Object.freeze); Object.freeze(S.list); return Object.freeze(S); };

test('tabOpen adds a tab after the pinned ones and shows it; a second open goes to the same tab', () => {
  const S0 = tabFrozen(C.tabsNew());
  assert.deepEqual([S0.on, C.tabOrder(S0)], ['home', ['home', 'battles', 'match']]);
  const S1 = tabFrozen(C.tabOpen(S0, tabP('na:1', 'Sample_Captain', { view: 'ships', tone: 'b3' })));
  assert.deepEqual(S1.list.map(t => [t.id, t.kind, t.key, t.title, t.view, t.tone]), [['p:na:1', 'player', 'na:1', 'Sample_Captain', 'ships', 'b3']]);
  assert.equal(S1.on, 'p:na:1');
  const S2 = tabFrozen(C.tabOpen(S1, tabB(7, 'Two Brothers', { tone: 'win' })));
  assert.deepEqual(C.tabOrder(S2), ['home', 'battles', 'match', 'p:na:1', 'b:7']);
  assert.equal(S2.on, 'b:7');
  // the same player again: no second tab, its tab shows, a newer title is kept and the view it was on stays
  const S3 = C.tabOpen(S2, tabP('na:1', 'Sample_Captain_2'));
  assert.deepEqual(tabIds(S3), ['p:na:1', 'b:7']);
  assert.equal(S3.on, 'p:na:1');
  assert.deepEqual([S3.list[0].title, S3.list[0].view, S3.list[0].tone], ['Sample_Captain_2', 'ships', 'b3']);
  assert.equal(C.tabFind(S3, 'b:7').title, 'Two Brothers');
  assert.equal(C.tabFind(S3, 'home'), null, 'a pinned tab has no entry');
});

test('tabOpen can open a tab without showing it, and turns down what is not a player or a battle', () => {
  const S = tabStrip(tabP('na:1', 'A'));
  const Q = C.tabOpen(S, tabB(7, 'North'), true);
  assert.deepEqual([tabIds(Q), Q.on], [['p:na:1', 'b:7'], 'p:na:1']);
  for (const bad of [null, {}, { kind: 'home', key: 'x' }, { kind: 'player' }, { kind: 'player', key: '' }, { kind: 'player', key: {} }, { kind: 'battle', key: 'x'.repeat(121) }, { kind: 'toString', key: 'x' }])
    assert.equal(C.tabOpen(S, bad), S);
  // a tab with no title of its own is named by its key; a view or tone that is not a plain word is dropped
  const T = C.tabOpen(C.tabsNew(), { kind: 'player', key: 'eu:5', title: '  ', view: '<b>', tone: 7 }).list[0];
  assert.deepEqual([T.title, T.view, T.tone], ['eu:5', '', '']);
  assert.equal(C.tabOpen(C.tabsNew(), tabP('eu:5', 'x'.repeat(90))).list[0].title.length, 60);
});

test('tabShow goes to a pinned or open tab and to nothing else', () => {
  const S = tabStrip(tabP('na:1', 'A'), tabB(7, 'North'));
  assert.equal(C.tabShow(S, 'battles').on, 'battles');
  assert.equal(C.tabShow(S, 'p:na:1').on, 'p:na:1');
  assert.equal(C.tabShow(S, 'b:99'), S);
  assert.equal(C.tabShow(S, S.on), S);
});

test('tabClose shows the tab to the right, then the one to the left, then the pinned tab it came from', () => {
  const S = tabStrip(tabP('na:1', 'A'), tabB(7, 'North'), tabP('na:2', 'B'));
  const mid = tabFrozen(C.tabShow(S, 'b:7'));
  assert.deepEqual([tabIds(C.tabClose(mid, 'b:7')), C.tabClose(mid, 'b:7').on], [['p:na:1', 'p:na:2'], 'p:na:2']);
  assert.equal(C.tabClose(S, 'p:na:2').on, 'b:7', 'the last tab closed: the one to its left shows');
  // a tab that is not showing closes without moving the view
  assert.deepEqual([tabIds(C.tabClose(mid, 'p:na:1')), C.tabClose(mid, 'p:na:1').on], [['b:7', 'p:na:2'], 'b:7']);
  assert.equal(C.tabClose(tabStrip(tabB(7, 'North')), 'b:7').on, 'battles');
  assert.equal(C.tabClose(tabStrip(tabP('na:1', 'A')), 'p:na:1').on, 'home');
  for (const id of ['home', 'battles', 'match', 'b:99']) assert.equal(C.tabClose(S, id), S, id + ' cannot be closed');
});

test('past TAB_MAX the tab shown longest ago makes room, never the one showing', () => {
  assert.equal(C.TAB_MAX, 12);
  let S = C.tabsNew();
  for (let i = 1; i <= 12; i++) S = C.tabOpen(S, tabP('na:' + i, 'P' + i));
  S = C.tabShow(S, 'p:na:1');                                 // the oldest tab is looked at again, so the second oldest is next to go
  const T = C.tabOpen(S, tabB(7, 'North'));
  assert.equal(T.list.length, 12);
  assert.deepEqual(C.tabsGone(S, T), ['p:na:2']);
  assert.equal(T.on, 'b:7');
  // opened without showing: the tab on screen stays, even when it is the one shown longest ago
  let Q = C.tabsNew();
  for (let i = 1; i <= 12; i++) Q = C.tabOpen(Q, tabP('na:' + i, 'P' + i), i > 1);
  assert.equal(Q.on, 'p:na:1');
  const R = C.tabOpen(Q, tabB(7, 'North'), true);
  assert.deepEqual([C.tabsGone(Q, R), R.on, R.list.length], [['p:na:2'], 'p:na:1', 12]);
  assert.deepEqual(C.tabsGone(S, S), []);
});

test('tabMove reorders the open tabs and leaves the pinned ones alone', () => {
  const S = tabFrozen(tabStrip(tabP('na:1', 'A'), tabB(7, 'North'), tabP('na:2', 'B')));
  assert.deepEqual(tabIds(C.tabMove(S, 'p:na:2', 0)), ['p:na:2', 'p:na:1', 'b:7']);
  assert.deepEqual(tabIds(C.tabMove(S, 'p:na:1', 99)), ['b:7', 'p:na:2', 'p:na:1']);
  assert.deepEqual(tabIds(C.tabMove(S, 'p:na:1', -3)), ['p:na:1', 'b:7', 'p:na:2']);
  assert.equal(C.tabMove(S, 'b:7', 1), S, 'already there');
  assert.equal(C.tabMove(S, 'home', 2), S);
  assert.equal(C.tabMove(S, 'p:na:2', 0).on, S.on);
});

test('tabSet renames an open tab or notes the screen it is on', () => {
  const S = tabFrozen(tabStrip(tabP('na:1', 'A', { view: 'ships' })));
  const T = C.tabSet(S, 'p:na:1', { title: 'Alpha', tone: 'b5' });
  assert.deepEqual([T.list[0].title, T.list[0].view, T.list[0].tone], ['Alpha', 'ships', 'b5']);
  assert.equal(C.tabSet(T, 'p:na:1', { tone: '' }).list[0].tone, '', 'an empty tone clears it');
  assert.equal(C.tabSet(T, 'p:na:1', { view: 'not a word' }).list[0].view, 'ships');
  assert.equal(C.tabSet(S, 'p:na:1', { title: 'A' }), S, 'nothing new');
  assert.equal(C.tabSet(S, 'p:na:1'), S);
  assert.equal(C.tabSet(S, 'battles', { title: 'x' }), S);
});

test('tabStep walks the strip round its ends and tabAt finds a tab by its number', () => {
  const S = C.tabShow(tabStrip(tabP('na:1', 'A'), tabB(7, 'North')), 'home');
  const walk = (S0, d, n) => { const seen = []; for (let i = 0, T = S0; i < n; i++) seen.push((T = C.tabStep(T, d)).on); return seen; };
  assert.deepEqual(walk(S, 1, 5), ['battles', 'match', 'p:na:1', 'b:7', 'home']);
  assert.deepEqual(walk(S, -1, 2), ['b:7', 'p:na:1']);
  assert.deepEqual([1, 3, 4, 5, 6, 9].map(k => C.tabAt(S, k)), ['home', 'match', 'p:na:1', 'b:7', null, 'b:7']);
  assert.equal(C.tabAt(C.tabsNew(), 9), 'match');
});

test('tabsSave and tabsLoad carry the strip between runs', () => {
  const S = C.tabShow(tabStrip(tabP('na:1', 'A', { view: 'ships', tone: 'b3' }), tabB(7, 'North', { tone: 'win' })), 'p:na:1');
  const kept = JSON.parse(JSON.stringify(C.tabsSave(S)));
  assert.deepEqual(kept, { v: C.TAB_V, on: 'p:na:1', list: [{ kind: 'player', key: 'na:1', title: 'A', view: 'ships', tone: 'b3' }, { kind: 'battle', key: '7', title: 'North', view: '', tone: 'win' }] });
  const T = C.tabsLoad(kept);
  assert.deepEqual([tabIds(T), T.on], [['p:na:1', 'b:7'], 'p:na:1']);
  assert.deepEqual(C.tabsSave(T), C.tabsSave(S));
  assert.equal(C.tabsLoad(Object.assign({}, kept, { on: 'battles' })).on, 'battles');
});

test('tabsLoad makes an empty strip of a damaged value and leaves a damaged entry out', () => {
  const empty = { list: [], on: 'home', n: 0 };
  for (const bad of [undefined, null, 'tabs', 7, [], {}, { v: C.TAB_V }, { v: C.TAB_V, list: 'x' }, { v: C.TAB_V + 1, on: 'p:na:1', list: [{ kind: 'player', key: 'na:1', title: 'A' }] }])
    assert.deepEqual(C.tabsLoad(bad), empty);
  const T = C.tabsLoad({ v: C.TAB_V, on: 'b:9', list: [
    null, 'x', { kind: 'player' }, { kind: 'ship', key: 'a' }, { kind: 'player', key: 5 }, { kind: 'battle', key: 'y'.repeat(200) },
    { kind: 'player', key: 'na:1', title: 12, view: '<img src=x>', tone: 'b3' },
    { kind: 'player', key: 'na:1', title: 'Again' },
    { kind: 'battle', key: '7', title: 'North' },
  ] });
  assert.deepEqual(T.list.map(t => [t.id, t.title, t.view, t.tone]), [['p:na:1', 'Again', '', 'b3'], ['b:7', 'North', '', '']]);
  assert.equal(T.on, 'home', 'the tab that was showing is gone, so Home shows');
  const many = { v: C.TAB_V, on: 'p:na:20', list: Array.from({ length: 20 }, (_, i) => ({ kind: 'player', key: 'na:' + (i + 1), title: 'P' + (i + 1) })) };
  assert.deepEqual(tabIds(C.tabsLoad(many)), Array.from({ length: 12 }, (_, i) => 'p:na:' + (i + 1)));
  assert.equal(C.tabsLoad(many).on, 'home');
});

// ---- side by side ----
test('tabTwo shows a second view of a battle beside the first, and tabSwap and tabPart undo it', () => {
  const S = tabFrozen(tabStrip(tabP('na:1', 'A'), tabB(7, 'North', { view: 'score' })));
  const T = tabFrozen(C.tabTwo(S, 'b:7', 'replay'));
  assert.deepEqual(C.tabFind(T, 'b:7').side, { view: 'replay' });
  assert.deepEqual([tabIds(T), T.on], [['p:na:1', 'b:7'], 'b:7']);
  assert.equal(C.tabSideId(C.tabFind(T, 'b:7')), null, 'a battle beside itself has no second id');
  assert.deepEqual(C.tabFind(C.tabTwo(T, 'b:7', 'armor'), 'b:7').side, { view: 'armor' }, 'another second view');
  for (const [id, v] of [['b:7', 'score'], ['b:7', 'replay'], ['b:7', '<b>'], ['b:7', ''], ['p:na:1', 'replay'], ['b:9', 'replay'], ['battles', 'replay']]) assert.equal(C.tabTwo(T, id, v), T, `${id} ${v}`);
  const W = C.tabSwap(T, 'b:7');
  assert.deepEqual([C.tabFind(W, 'b:7').view, C.tabFind(W, 'b:7').side], ['replay', { view: 'score' }]);
  assert.equal(C.tabSwap(S, 'b:7'), S, 'nothing to swap');
  const P = C.tabPart(T, 'b:7');
  assert.deepEqual([tabIds(P), 'side' in C.tabFind(P, 'b:7'), C.tabFind(P, 'b:7').view], [['p:na:1', 'b:7'], false, 'score']);
  assert.equal(C.tabPart(S, 'b:7'), S);
  assert.deepEqual(C.tabsGone(T, P), []);
});

test('tabJoin puts a second player beside the first; opening either goes to that tab', () => {
  const S = tabFrozen(tabStrip(tabP('na:1', 'A', { view: 'ships', tone: 'b3' }), tabB(7, 'North'), tabP('na:2', 'B', { view: 'recent', tone: 'b5' })));
  const T = tabFrozen(C.tabJoin(S, 'p:na:1', 'p:na:2'));
  assert.deepEqual([tabIds(T), T.on], [['p:na:1', 'b:7'], 'p:na:1'], 'the second player was showing: the split tab shows');
  assert.deepEqual(C.tabFind(T, 'p:na:1').side, { key: 'na:2', title: 'B', view: 'recent', tone: 'b5' });
  assert.equal(C.tabSideId(C.tabFind(T, 'p:na:1')), 'p:na:2');
  assert.deepEqual([C.tabHost(T, 'p:na:2').id, C.tabHost(T, 'p:na:1').id, C.tabHost(T, 'b:7').id, C.tabHost(T, 'p:na:3')], ['p:na:1', 'p:na:1', 'b:7', null]);
  assert.deepEqual(C.tabAll(T), ['p:na:1', 'p:na:2', 'b:7']);
  assert.deepEqual(C.tabsGone(S, T), [], 'nobody closed');
  assert.equal(C.tabJoin(C.tabShow(S, 'b:7'), 'p:na:1', 'p:na:2').on, 'b:7', 'the tab showing stays when it is neither');
  for (const [a, b] of [['p:na:1', 'p:na:1'], ['p:na:1', 'b:7'], ['b:7', 'p:na:2'], ['p:na:1', 'p:na:9'], ['p:na:9', 'p:na:2'], ['home', 'p:na:2']]) assert.equal(C.tabJoin(S, a, b), S, `${a} ${b}`);
  const U = C.tabOpen(T, tabP('na:3', 'C'), true);
  assert.equal(C.tabJoin(U, 'p:na:1', 'p:na:3'), U, 'already split');
  assert.equal(C.tabJoin(U, 'p:na:3', 'p:na:1'), U, 'a split tab does not join another');
  // the second player opened again: the split tab shows, with a newer name kept; no tab of their own
  const V = C.tabOpen(C.tabShow(T, 'b:7'), tabP('na:2', 'B_2', { tone: 'b6' }));
  assert.deepEqual([tabIds(V), V.on, C.tabFind(V, 'p:na:1').side.title, C.tabFind(V, 'p:na:1').side.tone], [['p:na:1', 'b:7'], 'p:na:1', 'B_2', 'b6']);
  assert.equal(C.tabOpen(C.tabShow(T, 'b:7'), tabP('na:2', 'B'), true).on, 'b:7');
  assert.equal(C.tabSet(T, 'p:na:2', { view: 'session' }).list[0].side.view, 'session');
  assert.equal(C.tabSet(T, 'p:na:2', { title: 'B' }), T);
});

test('tabSwap trades the two players, tabPart gives the second its tab back and tabClose closes one or both', () => {
  const S = tabStrip(tabP('na:1', 'A', { view: 'ships' }), tabB(7, 'North'), tabP('na:2', 'B', { view: 'recent' }));
  const T = tabFrozen(C.tabShow(C.tabJoin(S, 'p:na:1', 'p:na:2'), 'p:na:1'));
  const W = C.tabSwap(T, 'p:na:1');
  assert.deepEqual([tabIds(W), W.on], [['p:na:2', 'b:7'], 'p:na:2']);
  assert.deepEqual([W.list[0].title, W.list[0].view, W.list[0].side], ['B', 'recent', { key: 'na:1', title: 'A', view: 'ships', tone: '' }]);
  assert.deepEqual(C.tabsGone(T, W), []);
  assert.deepEqual(C.tabsSave(C.tabSwap(W, 'p:na:2')), C.tabsSave(T), 'swapped twice');
  const P = C.tabPart(T, 'p:na:1');
  assert.deepEqual([tabIds(P), P.on, 'side' in P.list[0]], [['p:na:1', 'p:na:2', 'b:7'], 'p:na:1', false]);
  assert.deepEqual([P.list[1].title, P.list[1].view], ['B', 'recent']);
  // both close together; the second player alone leaves the first with no side
  const X = C.tabClose(T, 'p:na:1');
  assert.deepEqual([tabIds(X), X.on, C.tabsGone(T, X)], [['b:7'], 'b:7', ['p:na:1', 'p:na:2']]);
  const Y = C.tabClose(T, 'p:na:2');
  assert.deepEqual([tabIds(Y), Y.on, 'side' in Y.list[0], C.tabsGone(T, Y)], [['p:na:1', 'b:7'], 'p:na:1', false, ['p:na:2']]);
});

test('tabPart past TAB_MAX makes room with the tab shown longest ago, never one of the two', () => {
  let S = C.tabsNew();
  for (let i = 1; i <= 12; i++) S = C.tabOpen(S, tabP('na:' + i, 'P' + i));
  S = C.tabJoin(C.tabShow(S, 'p:na:1'), 'p:na:1', 'p:na:12');
  S = C.tabOpen(S, tabB(7, 'North'));
  assert.equal(S.list.length, 12);
  const P = C.tabPart(S, 'p:na:1');
  assert.equal(P.list.length, 12);
  assert.deepEqual(C.tabsGone(S, P), ['p:na:2']);
  assert.deepEqual(tabIds(P).slice(0, 2), ['p:na:1', 'p:na:12']);
});

test('tabsSave and tabsLoad keep a split, read a strip of version 1 and drop a damaged side', () => {
  const S = C.tabTwo(C.tabJoin(tabStrip(tabP('na:1', 'A', { view: 'ships' }), tabP('na:2', 'B', { tone: 'b4' }), tabB(7, 'North', { view: 'score' })), 'p:na:1', 'p:na:2'), 'b:7', 'armor');
  const kept = JSON.parse(JSON.stringify(C.tabsSave(S)));
  assert.equal(kept.v, 2);
  assert.deepEqual(kept.list.map(t => t.side), [{ key: 'na:2', title: 'B', view: '', tone: 'b4' }, { view: 'armor' }]);
  assert.deepEqual(C.tabsSave(C.tabsLoad(kept)), C.tabsSave(S));
  assert.deepEqual(tabIds(C.tabsLoad({ v: 1, on: 'b:7', list: [{ kind: 'battle', key: '7', title: 'North' }] })), ['b:7']);
  const T = C.tabsLoad({ v: 2, on: 'p:na:2', list: [
    { kind: 'player', key: 'na:1', title: 'A', side: { key: 'na:2', title: 'B' } },
    { kind: 'player', key: 'na:2', title: 'B again', side: { key: 'na:3' } },          // already beside A: goes to that tab
    { kind: 'player', key: 'na:4', title: 'D', side: { key: 'na:4' } },                 // beside itself
    { kind: 'player', key: 'na:5', title: 'E', side: { key: {} } },
    { kind: 'player', key: 'na:6', title: 'F', side: 'na:7' },
    { kind: 'battle', key: '7', title: 'North', view: 'score', side: { view: 'score' } },
    { kind: 'battle', key: '8', title: 'South', view: 'score', side: { view: '<img>' } },
    { kind: 'player', key: 'na:1', title: 'A once more', side: { key: 'na:9' } },
  ] });
  assert.deepEqual(T.list.map(t => [t.id, t.title, t.side ? t.side.key || t.side.view : '']), [['p:na:1', 'A once more', 'na:2'], ['p:na:4', 'D', ''], ['p:na:5', 'E', ''], ['p:na:6', 'F', ''], ['b:7', 'North', ''], ['b:8', 'South', '']]);
  assert.equal(T.list[0].side.title, 'B again');
  assert.equal(T.on, 'home', 'a second player is not a tab to show');
});

test('tabTrade puts another open player on one side and gives the one who was there their place', () => {
  const S = tabFrozen(C.tabShow(C.tabJoin(tabStrip(tabP('na:1', 'A'), tabP('na:2', 'B'), tabB(7, 'North'), tabP('na:3', 'C', { view: 'ships' })), 'p:na:1', 'p:na:2'), 'p:na:1'));
  const R = C.tabTrade(S, 'p:na:1', 'b', 'p:na:3');
  assert.deepEqual([tabIds(R), R.on, R.list[0].side.key, R.list[0].side.view, R.list[2].title], [['p:na:1', 'b:7', 'p:na:2'], 'p:na:1', 'na:3', 'ships', 'B']);
  const L = C.tabTrade(S, 'p:na:1', 'a', 'p:na:3');
  assert.deepEqual([tabIds(L), L.on, L.list[0].title, L.list[0].side.key, L.list[2].title], [['p:na:3', 'b:7', 'p:na:1'], 'p:na:3', 'C', 'na:2', 'A']);
  assert.deepEqual([C.tabsGone(S, R), C.tabsGone(S, L)], [[], []]);
  for (const [id, w, o] of [['p:na:1', 'c', 'p:na:3'], ['p:na:1', 'b', 'b:7'], ['p:na:1', 'b', 'p:na:1'], ['p:na:3', 'b', 'p:na:1'], ['p:na:1', 'b', 'p:na:9']]) assert.equal(C.tabTrade(S, id, w, o), S, `${id} ${w} ${o}`);
});

test('pairBar sets two players side by side against the larger figure', () => {
  assert.deepEqual(C.pairBar(50, 25), { a: 100, b: 50, lead: 'a', diff: 25 });
  assert.deepEqual(C.pairBar(1, 4, true), { a: 25, b: 100, lead: 'a', diff: 3 }, 'lower is better');
  assert.deepEqual(C.pairBar(3, 3), { a: 100, b: 100, lead: '', diff: 0 });
  assert.deepEqual(C.pairBar(null, 7), { a: 0, b: 100, lead: '', diff: 0 }, 'one figure: nobody leads');
  assert.deepEqual(C.pairBar(0, 0), { a: 0, b: 0, lead: '', diff: 0 });
  assert.equal(C.pairBar(undefined, NaN), null);
});
