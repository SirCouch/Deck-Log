const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/renderer/calc.js');

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const within = (a, b, by) => assert.ok(Math.abs(a - b) < by, `${a} is not within ${by} of ${b}`);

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

test('addReading puts the battles on the day of the last one, however much later it was read', () => {
  const s = n => [n, 0, 0, 0, 0, 0], at = (d, h = 12) => Date.UTC(2026, 11, d, h), seen = h => [h.days.map(d => [+d.date.slice(6), d.s[0]]), h.spans.map(x => x.map(y => +y.slice(6)))];
  let h = C.addReading(undefined, { s: s(100), at: at(10), last: at(8) });
  assert.deepEqual(seen(h), [[[8, 100]], [[8, 10]]], 'nothing was played between the last battle and the reading');
  h = C.addReading(h, { s: s(104), at: at(10, 20), last: at(10, 19) });
  h = C.addReading(h, { s: s(107), at: at(10, 23), last: at(10, 22) });
  assert.deepEqual(seen(h), [[[8, 100], [10, 107]], [[8, 10]]], 'the last reading of a day stands for it');
  h = C.addReading(h, { s: s(110), at: at(15), last: at(13) });
  assert.deepEqual(seen(h), [[[8, 100], [10, 107], [13, 110]], [[8, 10], [13, 15]]], 'what the totals were on the 11th and 12th is not known');
  assert.equal(C.addReading(h, { s: s(109), at: at(16), last: at(16) }).days, h.days, 'an older answer');
  assert.equal(C.addReading(h, { s: s(0), at: at(16), last: at(16) }).days, h.days, 'an empty answer');
  // read just after midnight (UTC) without a last battle, then with one: the battles move back to their day
  const late = C.addReading(C.addReading(h, { s: s(115), at: at(17, 0), last: 0 }), { s: s(115), at: at(17, 1), last: at(16, 23) });
  assert.deepEqual(seen(late)[0].slice(-2), [[13, 110], [16, 115]]);
  // a clock that is behind Wargaming's
  assert.deepEqual(seen(C.addReading(null, { s: s(5), at: at(4), last: at(5) })), [[[4, 5]], [[4, 4]]]);
});

test('historyFromSnaps begins a history from the session snapshots and leaves known days alone', () => {
  const s = n => [n, 0, 0, 0, 0, 0], snap = (d, h, n) => ({ t: Date.UTC(2026, 11, d, h), tot: s(n) }), seen = h => h.days.map(d => [+d.date.slice(6), d.s[0]]);
  const snaps = [snap(3, 9, 50), snap(3, 20, 58), snap(5, 1, 0), snap(4, 10, 61), snap(6, 10, 70)];
  const h = C.historyFromSnaps(undefined, snaps, s(0));
  assert.deepEqual([seen(h), h.spans], [[[3, 58], [4, 61], [6, 70]], [['20261203', '20261204'], ['20261206', '20261206']]], 'in order of time, without the empty one');
  assert.deepEqual(seen(C.historyFromSnaps(null, snaps, s(2))), [[3, 60], [4, 63], [6, 72]], 'battles in ships no longer listed count in the career');
  const had = { days: [{ date: '20261204', s: s(64) }, { date: '20261205', s: s(66) }], spans: [['20261204', '20261205']] };
  assert.deepEqual(seen(C.historyFromSnaps(had, snaps, s(0))), [[3, 58], [4, 64], [5, 66], [6, 70]], 'days from Wargaming stay as they were');
  assert.deepEqual(C.historyFromSnaps(had, snaps, s(0)).spans, [['20261203', '20261206']]);
  assert.deepEqual(C.historyFromSnaps(undefined, [], s(0)), { days: [], spans: [] });
  assert.equal(snaps[0].tot[0], 50, 'the snapshots themselves are not changed');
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
  const b = (days, win, damage, kills, survived) => ({ date: at(days), result: win ? 'win' : 'loss', damage, kills, survived });
  const m = C.replayModel([b(0, true, 100000, 2, true), b(0, false, 50000, 0, false), b(3, true, 80000, 1, true), b(40, false, 20000, 0, false), { date: 'not a date' }], now);
  assert.deepEqual(m.acts.get('20261204'), [2, 1, 150000, 2, 0, 1, 1, 1, 0]);
  assert.deepEqual(m.periods.map(x => [x.label, x.s[0]]), [['Recent', 2], ['Last 7 days', 3], ['Last 30 days', 3], ['All replays', 4]]);
  assert.deepEqual(m.periods[1].before, [1, 0, 20000, 0, 0, 0, 0, 1, 0], 'compared with the replays before the period');
  const quiet = C.replayModel([b(8, true, 1, 1, true), b(40, true, 1, 1, true)], now).periods.find(x => x.days === 7);
  assert.deepEqual([quiet.s, quiet.before], [C.Z(), [2, 2, 2, 2, 0, 2, 2, 0, 0]], 'a period without a battle leaves all of them before it');
  assert.equal(m.periods[3].before, null);
  assert.equal(m.days[0].date, '20261024', 'the day before the first recorded battle');
  assert.equal(m.replay, true);
  assert.deepEqual(C.replayModel([], now).days, []);
});

// numbers that look random and are the same at every run
const dice = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
// Days of play as a model of periods has them: each day [date, battles], every battle from one(i) -> its six totals.
function playDays(days, one) {
  let i = 0;
  return new Map(days.map(([d, n]) => { const s = C.Z(); for (let k = 0; k < n; k++) C.add(s, one(i++, d)); return [d, s]; }));
}
const daysOf = (from, n, b) => Array.from({ length: n }, (_, i) => [String(20260101 + from + i), b]);
// -> the model with one period, of the last n days
function lastDays(acts, n) {
  const all = [...acts], from = all[all.length - n - 1][0], sum = l => l.reduce((t, d) => C.add(t, d[1]), C.Z());
  return { acts, periods: [{ from, s: sum(all.slice(-n)), before: sum(all.slice(0, -n)) }] };
}

test('periodChanges marks a difference only when chance seldom gives it', () => {
  const rnd = dice(4), luck = () => [1, rnd() < 0.5 ? 1 : 0, 50000 * (0.4 + 1.2 * rnd()), Math.floor(rnd() * 3), 1200 * (0.6 + 0.8 * rnd()), rnd() < 0.4 ? 1 : 0];
  const m = lastDays(playDays(daysOf(0, 30, 8), luck), 4), [c] = C.periodChanges(m);
  for (const k of ['wr', 'dmg', 'fr', 'xp', 'sv']) assert.equal(c[k].dir, 0, k);
  assert.ok(Math.abs(c.wr.diff) > 1 || Math.abs(c.dmg.diff) > c.dmg.was * 0.02, 'the old rule would have marked one of them');
  close(c.wr.diff, C.derive(m.periods[0].s).wr - C.derive(m.periods[0].before).wr); close(c.wr.was, C.derive(m.periods[0].before).wr);
  // the same days, with 60% more damage and half the kills in the last four
  const gain = new Map([...m.acts].map(([d, s], i) => [d, i < 26 ? s : [s[0], s[1], s[2] * 1.6, s[3] * 0.2, s[4], s[5]]])), [g] = C.periodChanges(lastDays(gain, 4));
  assert.deepEqual([g.dmg.dir, g.fr.dir, g.wr.dir, g.sv.dir], [1, -1, 0, 0]);
});

test('periodChanges needs battles, something before them, and days to tell from', () => {
  const rnd = dice(5), luck = () => [1, rnd() < 0.5 ? 1 : 0, 50000 * (0.4 + 1.2 * rnd()), 1, 1200, 0];
  const acts = playDays(daysOf(0, 20, 5), luck);
  assert.equal(C.periodChanges(lastDays(acts, 1))[0].wr, null, 'five battles are too few to say');
  assert.ok(C.periodChanges(lastDays(acts, 1), 5)[0].wr, 'unless five are asked for');
  assert.equal(C.periodChanges({ acts, periods: [{ from: '0', s: [30, 15, 1e6, 30, 1, 1], before: null }] })[0].wr, null, 'nothing before the period');
  // three days known of a career of thousands: no way to tell how much days differ, whatever the gap
  const few = C.periodChanges({ acts: playDays(daysOf(0, 3, 12), () => [1, 1, 9e4, 2, 2000, 1]), periods: [{ from: '20260100', s: [36, 36, 36 * 9e4, 72, 72000, 36], before: [5000, 2500, 25e7, 4000, 6e6, 2000] }] })[0];
  assert.deepEqual([few.dmg.dir, few.dmg.blind, few.wr.dir, few.wr.blind], [0, true, 0, true]);
  // days of one sort after another sort: they differ much from each other, so a gap is worth less than with mixed days
  const streaky = playDays(daysOf(0, 24, 10), (i, d) => [1, 0, +d % 4 < 2 ? 9e4 : 3e4, 1, 1200, 0]), steady = playDays(daysOf(0, 24, 10), () => [1, 0, rnd() < 0.5 ? 9e4 : 3e4, 1, 1200, 0]);
  for (const a of [streaky, steady]) for (const d of [...a.keys()].slice(-3)) a.get(d)[2] *= 2;
  assert.deepEqual([streaky, steady].map(a => C.periodChanges(lastDays(a, 3))[0].dmg.dir), [0, 1]);
});

test('the marks of a table of periods are tested together', () => {
  const marked = [];
  C.holmTest([{ id: 'a', p: 0.001 }, { id: 'b', p: 0.03 }, { id: 'c', p: 0.02 }, { id: 'd', p: 0.6 }], g => marked.push(g.id));
  assert.deepEqual(marked, ['a'], '0.02 would do alone, not as one of three left');
  C.holmTest([{ id: 'x', p: 0.03 }], g => marked.push(g.id)); assert.deepEqual(marked, ['a', 'x']);
  C.holmTest([], () => assert.fail());
});

test('noteJoin never loses what was written before it could be read', () => {
  assert.equal(C.noteJoin('old', 'new', true), 'new'); assert.equal(C.noteJoin('old', '', true), '', 'emptied on purpose');
  assert.equal(C.noteJoin('old', 'new', false), 'old / new'); assert.equal(C.noteJoin('old', '', false), 'old', 'the box was empty because nothing could be read');
  assert.equal(C.noteJoin('', 'new', false), 'new'); assert.equal(C.noteJoin('old / new', 'new', false), 'old / new', 'not joined twice');
});

test('snapsGrow drops snapshots from broken answers', () => {
  const snaps = [1200, 0, 1210, 900, 1210, 1230].map((b, t) => ({ t, tot: [b, 0, 0, 0, 0, 0] }));
  assert.deepEqual(C.snapsGrow(snaps).map(s => s.t), [0, 2, 4, 5]);
  assert.deepEqual(C.snapsGrow([{ t: 0, tot: [0, 0, 0, 0, 0, 0] }]), []); assert.deepEqual(C.snapsGrow([]), []);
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

/* ---------- battles with no result ---------- */
test('winShare counts a battle with no result as the part of a win it is worth on average', () => {
  assert.deepEqual(['win', 'loss', 'draw'].map(result => C.winShare({ result, survived: false })), [1, 0, 0]);
  assert.deepEqual([C.winShare({ result: null, survived: false }), C.winShare({ survived: true })], [0.35, 0.5], 'sunk, and still afloat');
});

// A battle read again: the replay's own record (the kill feed, the recorder's damage as their client counted it, the winner the
// battle announced) judges two readings that give different figures.
test('readingKeep lets a new reading of a battle replace the stored one only when the replay bears it out', () => {
  const battle = (o = {}) => {
    const res = Object.assign({ 1: [2, 50000], 2: [1, 30000], 3: [0, 10000], 4: [0, 5000], 5: [0, 7000] }, o.res);
    return {
      meta: Object.assign({ me: 1, myTeam: 0, ended: 900, dc: 50000, bw: 0, result: 'win', winner: 0 }, o.meta),
      players: [1, 2, 3, 4, 5].filter(e => !(o.gone || []).includes(e)).map(e => ({ e, team: e < 3 ? 0 : 1, res: res[e] && { kills: res[e][0], dmg: res[e][1] } })),
      deaths: [[100, 3, 1, 0], [200, 4, 1, 0], [300, 5, 2, 0]],
    };
  };
  const right = battle();
  assert.equal(C.readingKeep(right, battle()), '', 'the same figures');
  assert.equal(C.readingKeep(battle({ res: { 1: null, 2: null, 3: null, 4: null, 5: null } }), right), '', 'results added: the battle left early, read once they are in');
  assert.equal(C.readingKeep(right, battle({ gone: [4] })), 'a player fewer');
  assert.equal(C.readingKeep(right, battle({ res: { 3: null, 4: null } })), 'the results of 2 players lost');
  // parser data with two names swapped, against the replay's record
  assert.equal(C.readingKeep(right, battle({ res: { 1: [0, 50000], 2: [0, 30000] } })), 'the kills of 2 players');
  assert.equal(C.readingKeep(battle({ res: { 1: [0, 50000], 2: [0, 30000] } }), right), '', 'a correction');
  assert.equal(C.readingKeep(battle({ res: { 2: [3, 30000] } }), right), '', 'a correction: more kills than the feed shows, in a battle seen to the end');
  assert.equal(C.readingKeep(right, battle({ res: { 1: [2, 660], 2: [1, 500] } })), 'the damage of 2 players');
  assert.equal(C.readingKeep(battle({ res: { 1: [2, 660], 2: [1, 500] } }), right), '', 'a correction');
  assert.equal(C.readingKeep(battle({ meta: { result: 'loss', winner: 1 } }), right), '', 'the winner the battle announced');
  assert.equal(C.readingKeep(right, battle({ meta: { result: 'loss', winner: 1 } })), 'the result');
  // with nothing in the replay to tell them apart, the stored reading stays
  assert.equal(C.readingKeep(right, battle({ res: { 3: [0, 12000] } })), 'the damage of a player', 'another player: no counter of theirs');
  assert.equal(C.readingKeep(right, battle({ res: { 1: [2, 50400] } })), 'the damage of a player', 'within what the counter allows');
  assert.equal(C.readingKeep(battle({ meta: { bw: null } }), battle({ meta: { bw: null, result: 'loss', winner: 1 } })), 'the result', 'left before the end: no winner announced');
  assert.equal(C.readingKeep(right, battle({ meta: { result: null, winner: null } })), 'the result', 'a result lost');
  // a stored battle of an older format that called a battle still running a draw has no result to lose
  assert.equal(C.readingKeep(battle({ meta: { result: 'draw', winner: -2 } }), right), '');
  // kills when the recorder left before the end: the results may give more than the feed shows, never fewer
  const left = o => battle(Object.assign({ meta: { ended: null, bw: null } }, o));
  assert.equal(C.readingKeep(left({ res: { 1: [3, 50000] } }), left()), 'the kills of a player', 'both agree with the feed: nothing to tell them apart');
  assert.equal(C.readingKeep(left(), left({ res: { 1: [1, 50000] } })), 'the kills of a player', 'fewer than the feed shows');
  assert.equal(C.readingKeep(left({ res: { 1: [1, 50000] } }), left()), '', 'a correction');
});

test('openMeta takes back the draw an older format gave a battle that was still running', () => {
  const open = { result: 'draw', winner: -2, damage: 5 }, draw = { result: 'draw', winner: -1 }, won = { result: 'win', winner: 0 };
  assert.deepEqual(C.openMeta(open), { result: null, winner: null, damage: 5 });
  assert.equal(open.result, 'draw', 'the stored summary is left as it is');
  assert.equal(C.openMeta(draw), draw, 'a real draw'); assert.equal(C.openMeta(won), won); assert.equal(C.openMeta(undefined), undefined);
});

test('battleSum counts every battle, also one with no result', () => {
  const ex = new Map([[1, [50000, 1, 0.5]]]), b = (result, o) => Object.assign({ ship: 1, result, survived: false, damage: 50000, kills: 1, rated: true }, o);
  const s = C.battleSum([b('win'), b('loss'), b('draw'), b(null, { damage: 10000, kills: 0 })], ex);
  assert.deepEqual([s.n, s.w, s.l, s.open], [4, 1, 1, 1]);
  close(s.wr, 135 / 4);
  close(s.pr.d, 700 * (160000 / 200000 - 0.4) / 0.6); close(s.pr.f, 300 * (3 / 4 - 0.1) / 0.9);
  const coop = C.battleSum([b('win'), b('win', { rated: false, damage: 900000 }), b('win', { rated: 0, damage: 900000 })], ex);
  assert.equal(coop.n, 3); close(coop.pr.d, 700);                                   // battles against bots are no part of PR
  assert.deepEqual([C.battleSum([b(null)], ex).wr, C.battleSum([], ex).wr, C.battleSum([], ex).pr, C.battleSum([b('win')]).pr], [null, null, null, null], 'no win rate when no battle has a result, no PR without averages');
});

test('a session counted from replays says what was won and lost, never the part of a win an open battle counts as', () => {
  // the player's 9 December: 2 won, 4 lost, 11 sunk and left, which were shown as 6 wins and 11 losses
  const day = (n, result, at) => Array.from({ length: n }, (_, i) => ({ date: `2026-12-${at}T1${i % 10}:00:00`, ship: 1 + i % 2, result, survived: false, damage: 1000, kills: 1 }));
  const before = C.replayCard([...day(3, 'win', '08'), ...day(1, null, '08')]), after = C.replayCard([...day(3, 'win', '08'), ...day(1, null, '08'), ...day(2, 'win', '09'), ...day(4, 'loss', '09'), ...day(11, null, '09')]);
  const rows = after.ships.map(s => C.sub(s.all, before.ships.find(x => x.id === s.id).all)), d = C.derive(rows.reduce((t, s) => C.add(t, s), C.Z()));
  assert.deepEqual([d.b, d.w, d.l, d.open], [17, 2, 4, 11]);
  close(d.wr, (2 + 11 * 0.35) / 17 * 100);                        // the rate does count them
  const wg = C.derive([10, 6, 1, 1, 1, 4]);
  assert.deepEqual([wg.w, wg.l, wg.open], [6, 4, 0], 'Wargaming’s totals have no battle without a result');
  assert.deepEqual(C.sub([5, 3, 1, 1, 1, 1], undefined), [5, 3, 1, 1, 1, 1]);
});

test('Trends, the session and a player card give the same battles the same PR and win rate', () => {
  const ex = new Map([[1, [60000, 1, 0.5]], [2, [90000, 0.8, 0.52]]]);
  const recs = [['win', true, 120000, 3, 1], ['loss', false, 40000, 0, 1], [null, false, 25000, 0, 1], ['win', true, 100000, 1, 2], [null, true, 70000, 1, 2], ['draw', true, 50000, 0, 2]]
    .map(([result, survived, damage, kills, ship], i) => battle(i + 1, { result, survived, damage, kills, ship, rated: 1 }));
  const t = C.trendStats(recs, ex), s = C.sessionStats(recs, ex), c = C.replayCard(recs), m = C.replayModel(recs, Date.now()).periods.pop().s;
  close(t.winRate, 285 / 6); close(s.wr, t.winRate); close(c.totals[1] / c.totals[0] * 100, t.winRate); close(m[1] / m[0] * 100, t.winRate);
  close(s.pr, t.pr); close(C.prFrom(ex, c.ships.map(x => ({ id: x.id, s: x.all }))), t.pr);
  assert.deepEqual([t.open, s.open, s.w, s.l], [2, 2, 2, 1]);
  for (const d of [C.derive(c.totals), C.derive(m)]) assert.deepEqual([d.b, d.w, d.l, d.open], [6, 2, 1, 2], 'the card counts the results themselves; the sixth was a draw');
});

test('trendDays leaves out battles whose date could not be read', () => {
  const days = C.trendDays([battle(0, { date: '2026-12-02T23:05:47' }), battle(0, { date: '02.12.2026 23:05:47x' }), battle(0, { date: '' }), battle(0, { date: undefined })]);
  assert.deepEqual([...days.keys()], ['2026-12-02']);
});

/* ---------- targets ---------- */
test('prSplit gives the Personal Rating with its three parts, as prFrom pools it', () => {
  const ex = new Map([[1, [50000, 1, 0.5]]]), items = [{ id: 1, s: [2, 1, 120000, 3] }], s = C.prSplit(ex, items);
  close(s.d, 700 * 0.8 / 0.6); close(s.f, 300 * 1.4 / 0.9); close(s.w, 150);
  assert.equal(s.pr, s.d + s.f + s.w);
  assert.equal(C.prFrom(ex, items), s.pr);
  assert.equal(C.prSplit(null, items), null);
  assert.equal(C.prSplit(ex, [{ id: 9, s: [3, 1, 1, 1] }]), null, 'no averages for the ship');
});

test('gunTempo counts volleys, the first shot, idle time and hits by range band', () => {
  const g = C.gunTempo([
    { t: 150, n: 6, hits: 3, ap: 0, rng: 23000 },
    { t: 100, n: 3, hits: 1, ap: 1, rng: 15000 }, { t: 101.5, n: 3, hits: 2, ap: 1, rng: 15000 }, { t: 104, n: 3, hits: 0, ap: 1, rng: 15000 },     // one volley: each 2.5 s or less after the last
    { t: 250, n: 6, hits: 0, ap: 1, rng: null }, { t: 400, n: 2, hits: 1, ap: 1, rng: 9000 },
  ], 0);
  assert.deepEqual([g.vol, g.t1st, g.sh5, g.idle], [4, 100, 21, 20 + 70 + 120], 'gaps of 50, 100 and 150 s; the shells at 400 s are after five minutes');
  assert.deepEqual(g.rband, [[2, 1, 0, 0], [9, 3, 0, 0], [0, 0, 0, 0], [0, 0, 6, 3]], 'a salvo with no range is in no band');
  assert.deepEqual(C.gunTempo([], 30), { vol: 0, t1st: null, sh5: 0, idle: 0, rband: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] });
});

test('resultBits reads ribbons, fire and flooding taken, and repair parties', () => {
  const p = { e: 7, res: { rib: { MAIN_CALIBER: 20, MAIN_CALIBER_PENETRATION: 8, CITADEL: 2, MAIN_CALIBER_OVER_PENETRATION: 5, MAIN_CALIBER_RICOCHET: 4, FRAG: 1 }, rd: { ap: 10000, fire: 3000, flood: 1000, he: 6000 } }, cn: { regenCrew: 4, crashCrew: -1 } };
  const cons = [[10, 7, 'regenCrew', 30], [20, 8, 'regenCrew', 30], [30, 7, 'crashCrew', 15], [40, 7, 'regenCrew', 30]];
  assert.deepEqual(C.resultBits(p, cons), { rib: [20, 8, 2, 5, 4], rdF: [4000, 20000], heals: [2, 4] });
  assert.deepEqual(C.resultBits({ e: 1 }, undefined), { rib: null, rdF: null, heals: null }, 'a summary before format 5');
  assert.equal(C.resultBits({ e: 1, cn: { regenCrew: -1 } }, []).heals, null, 'no count for an endless consumable');
});

test('trendStats adds what Targets reads: pooled PR, tempo, bands, ribbons and heals', () => {
  const ex = new Map([[1, [50000, 1, 0.5]], [2, [10000, 1, 0.5]]]);
  const recs = [
    battle(1, { ship: 1, rated: 1, kills: 3, damage: 120000, result: 'win', alive: 1000, vol: 20, t1st: 90, sh5: 40, idle: 100, rband: [[10, 6, 0, 0], [20, 10, 10, 3], [0, 0, 0, 0], [4, 1, 6, 1]], rib: [20, 8, 2, 5, 4], rdF: [4000, 20000], heals: [2, 4] }),
    battle(2, { ship: 1, rated: 1, kills: 1, damage: 80000, result: 'loss', survived: false, alive: 400, vol: 10, t1st: 150, sh5: 20, idle: 200, rband: [[0, 0, 0, 0], [10, 5, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], rib: [10, 2, 0, 1, 6], rdF: [1000, 30000], heals: [1, 4] }),
    battle(3, { ship: 2, rated: 0, kills: 0, damage: 50000, result: 'win', survived: false }),          // co-op, and an older record
  ];
  const s = C.trendStats(recs, ex);
  close(s.pr, 700 * 1.6 / 0.6 + 300 * 1.9 / 0.9 + 150); close(s.prW, 150);
  close(s.frags, 4 / 3);
  assert.deepEqual([s.diedEarly, s.volleys, s.firstShot, s.sh5, s.idle], [50, 15, 120, 30, 150]);
  close(s.dmgPerVolley, 200000 / 30);
  close(s.heShare, 16 / 60 * 100);
  assert.deepEqual(s.rband[1], { shells: 40, hits: 18, rate: 45, apShells: 30, apHits: 15, apRate: 50, heShells: 10, heHits: 3, heRate: 30, share: 40 / 60 * 100 });
  assert.equal(s.rband[2].rate, null);
  assert.equal(s.citsPer, 1);
  close(s.penRate, 10 / 30 * 100); assert.equal(s.overpenRate, 20); close(s.ricRate, 10 / 30 * 100);
  assert.equal(s.fireIn, 10);
  assert.equal(s.unusedHeals, 3, 'only the battle it was sunk in, with heals carried');
  assert.equal(C.trendStats(recs).pr, null, 'no PR without the averages');
  const old = C.trendStats([battle(1)]);
  for (const k of ['pr', 'volleys', 'dmgPerVolley', 'firstShot', 'diedEarly', 'citsPer', 'fireIn', 'unusedHeals', 'heShare']) assert.equal(old[k], null, k);
});

test('evalTarget: met, within a tenth, or short, for more, less and nearer zero', () => {
  assert.deepEqual([[50, 48], [48, 48], [44, 48], [43, 48]].map(([v, g]) => C.evalTarget(v, g, 'high')), ['hit', 'hit', 'near', 'miss']);
  assert.deepEqual([[120, 120], [130, 120], [139, 120]].map(([v, g]) => C.evalTarget(v, g, 'low')), ['hit', 'near', 'miss']);
  assert.deepEqual([[-25, 30], [32, 30], [-40, 30]].map(([v, g]) => C.evalTarget(v, g, 'abs')), ['hit', 'near', 'miss']);
  assert.deepEqual([C.evalTarget(null, 5, 'high'), C.evalTarget(5, null, 'high'), C.evalTarget(5, 5, 'info')], [null, null, null]);
});

test('targetsFor lays the targets set by hand over the defaults, ship over class over every ship', () => {
  const pick = o => Object.fromEntries(Object.entries(o).filter(([k]) => ['pr', 'frags', 'idle', 'survived', 'heShare'].includes(k)));
  assert.deepEqual(pick(C.targetsFor({}, 'BB', '')), { pr: { v: 1600, from: 'default' }, frags: { v: 1.25, from: 'default' }, survived: { v: 50, from: 'default' }, idle: { v: 120, from: 'default' } });
  assert.deepEqual(pick(C.targetsFor({}, 'DD', '')), { pr: { v: 1600, from: 'default' }, frags: { v: 1, from: 'default' }, survived: { v: 45, from: 'default' } });
  const store = { '*': { pr: 1800, heShare: 50 }, BB: { frags: 1.5, idle: null }, 'ship:7': { pr: 2000 } };
  assert.deepEqual(pick(C.targetsFor(store, 'BB', 7)), { pr: { v: 2000, from: 'ship' }, frags: { v: 1.5, from: 'cls' }, survived: { v: 50, from: 'default' }, idle: { v: null, from: 'cls' } }, 'no target for a measure shown only for comparison');
  assert.deepEqual(C.targetsFor(store, 'BB', 7, 'cls').pr, { v: 1800, from: 'all' });
  assert.deepEqual(pick(C.targetsFor(store, 'BB', 7, 'all')), { pr: { v: 1800, from: 'all' }, frags: { v: 1, from: 'default' }, survived: { v: 45, from: 'default' } }, 'every ship: no class defaults');
  for (const bad of ['x', null, { BB: 5, '*': { pr: 'big' } }, { constructor: { pr: 1 } }]) assert.deepEqual(C.targetsFor(bad, 'BB', '').pr, { v: 1600, from: 'default' }, JSON.stringify(bad));
});

test('targetSet and targetReset change a copy of the store', () => {
  let s = C.targetSet({}, 'BB', 'pr', 1700);
  assert.deepEqual(s, { BB: { pr: 1700 } });
  s = C.targetSet(s, 'BB', 'frags', null);
  const s2 = C.targetSet(s, 'BB', 'pr', undefined);
  assert.deepEqual([s, s2], [{ BB: { pr: 1700, frags: null } }, { BB: { frags: null } }]);
  assert.deepEqual(C.targetSet(s2, 'BB', 'frags', undefined), {}, 'a scope with nothing left goes');
  assert.deepEqual(C.targetSet(s, 'BB', 'pr', NaN), s);
  assert.deepEqual(C.targetReset(s, 'BB'), {});
  assert.deepEqual([C.targetScope('ship', 'BB', 7), C.targetScope('cls', 'BB', 7), C.targetScope('all', 'BB', 7)], ['ship:7', 'BB', '*']);
});

// battles for splitting: dates against a fixed evening, upgrades in three slots, captain skills
const NOW = new Date(2026, 11, 17, 20, 0).getTime();
const MG = 'PCM006_MainGun_Mod_II', FC = 'PCM028_FireControl_Mod_I_US', MW = 'PCM030_MainWeapon_Mod_I', DC = 'PCM020_DamageControl_Mod_I';
const built = (id, date, slot3, sk, o = {}) => battle(0, Object.assign({ id, date, up: slot3 ? [MW, id === 'b4' ? '' : DC, slot3] : null, sk }, o));
const SPLIT = [
  built('b1', '2026-12-17T10:00:00', MG, ['GmTurn', 'DefenceCritFireFlooding'], { kills: 2, survived: true, rband: [[0, 0, 0, 0], [4, 2, 2, 2], [0, 0, 0, 0], [0, 0, 0, 0]] }),
  built('b2', '2026-12-15T10:00:00', MG, ['GmTurn', 'DefenceCritFireFlooding'], { kills: 0, survived: false }),
  built('b3', '2026-12-01T10:00:00', MG, ['GmTurn'], { kills: 1, survived: false }),
  built('b4', '2026-10-01T10:00:00', FC, ['GmTurn'], { kills: 2, survived: true }),
  built('b5', '2026-12-17T09:00:00', FC, ['GmTurn', 'DefenceCritFireFlooding', 'GmShellReload'], { kills: 1, survived: true }),
  built('b6', '2026-12-10T10:00:00', null, null),
];

test('splitPicks finds the slot that splits most evenly and the skills that differ', () => {
  const p = C.splitPicks(SPLIT);
  assert.deepEqual([p.slot, p.slots, p.built, p.skilled], [2, 3, 5, 5]);
  assert.deepEqual(p.ups[2], [[MG, 3], [FC, 2]]);
  assert.deepEqual(p.skills, [['DefenceCritFireFlooding', 3], ['GmShellReload', 1]], 'a skill every battle had is no split');
  assert.equal(C.splitPicks([built('x', '2026-12-17T10:00:00', MG, [])]).slot, -1);
});

test('cohortSplit makes the columns: by upgrade, by skill, periods and the session', () => {
  const cols = (spec, recs = SPLIT) => C.cohortSplit(recs, spec, NOW, null).map(c => [c.label, c.s.n]);
  assert.deepEqual(cols({ by: 'slot', slot: 2, add: 'today' }), [['MGM2 slot 3', 3], ['FCM1U slot 3', 2], ['Today', 2]], 'a battle with no build recorded is in no upgrade column');
  assert.equal(C.cohortSplit(SPLIT, { by: 'slot', slot: 2 }, NOW, null)[0].sub, 'Main Gun Mod II');
  assert.deepEqual(cols({ by: 'slot', slot: 2, most: 1 }), [['MGM2 slot 3', 3]]);
  assert.deepEqual(cols({ by: 'slot', slot: 1 }), [['DCM1 slot 2', 4], ['Slot 2 empty', 1]]);
  assert.deepEqual(cols({ by: 'skill', skill: 'DefenceCritFireFlooding' }), [['With Defence Crit Fire Flooding', 3], ['Without Defence Crit Fire Flooding', 2]]);
  assert.deepEqual(cols({ by: 'periods', add: 'today' }), [['Today', 2], ['Last 7 days', 3], ['Last 30 days', 5], ['All', 6]], 'Today is not added twice');
  assert.deepEqual(cols({ by: 'session', ids: ['b2', 'b4'] }), [['Session', 2], ['All', 6]]);
  assert.deepEqual(cols({ by: 'periods', add: 'session', ids: ['b1'] }).pop(), ['Session', 1]);
  assert.deepEqual(cols({ by: 'skill', skill: '' }), []);
});

test('targetTable judges each figure against its target at the precision it is shown', () => {
  const cohorts = C.cohortSplit(SPLIT.slice(0, 5), { by: 'slot', slot: 2 }, NOW, null), targets = C.targetsFor({}, 'BB', '');
  const T = C.targetTable(cohorts, C.TARGET_ROWS.compact, targets), ks = T.rows[1];
  assert.deepEqual(T.head, ['Measure', 'Target', 'MGM2 slot 3 (3)', 'FCM1U slot 3 (2)']);
  assert.deepEqual([ks.label, ks.target, ks.goals.map(g => g.key)], ['Kills / survival', '≥ 1.25 / ≥ 50%', ['frags', 'survived']]);
  assert.deepEqual(ks.cells.map(c => c.parts.map(p => [p.text, p.status])), [[['1.00', 'miss'], ['33%', 'miss']], [['1.50', 'hit'], ['100%', 'hit']]]);
  assert.equal(ks.cells[1].parts[0].title, 'Target met (≥ 1.25); +0.50 against MGM2 slot 3, too few battles to tell');
  assert.equal(T.rows[3].target, '–', 'no target for beyond 22 km');
  assert.equal(C.targetTable(cohorts, [{ keys: ['lead'], label: 'Lead' }], { lead: { v: 30, from: 'ship' } }).rows[0].target, '± 30 m', 'a largest error is written unsigned');
  const near = C.cohortSplit([battle(0, { rband: [[0, 0, 0, 0], [10000, 4796, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] })], { by: 'periods' }, NOW, null).slice(-1);
  assert.deepEqual(C.targetTable(near, [{ keys: ['acc1'], label: 'x' }], targets).rows[0].cells[0].parts[0], { key: 'acc1', v: 47.96, text: '48.0%', status: 'hit', title: 'Target met (≥ 48.0%)', range: '', mark: '' });
  const empty = C.targetTable([{ label: 'None', s: C.trendStats([]) }], C.TARGET_ROWS.compact, targets).rows[0].cells[0];
  assert.deepEqual([empty.parts[0].text, empty.parts[0].status, empty.sub], ['–', null, '']);
  assert.equal(C.TARGET_ROWS.full.length, C.TARGET_METRICS.length);
});

test('targetTableRows writes the table as text for Markdown and CSV', () => {
  const cohorts = C.cohortSplit(SPLIT.slice(0, 5), { by: 'slot', slot: 2 }, NOW, null), rows = C.targetTableRows(cohorts, C.TARGET_ROWS.compact, C.targetsFor({}, 'BB', ''));
  const md = C.toMarkdown(rows).split('\n');
  assert.equal(md[0], '| Measure | Target | MGM2 slot 3 (3) | FCM1U slot 3 (2) |');
  assert.equal(md[2], '| PR (damage / kills / wins) | ≥ 1,600 | – | – |');
  assert.equal(md[3], '| Kills / survival | ≥ 1.25 / ≥ 50% | 1.00 / 33% | 1.50 / 100% |');
  assert.match(md[4], /^\| Accuracy 14–18 \/ 18–22 km \| ≥ 48\.0% \/ ≥ 40\.0% \| 66\.7% \/ – \(AP 50\.0%\)/);
  assert.equal(C.toCsv(rows).split('\r\n')[0], 'Measure,Target,MGM2 slot 3 (3),FCM1U slot 3 (2)');
});

/* ---------- how far chance alone moves a figure ---------- */
test('tTwo and tCrit agree with the printed tables of Student’s t', () => {
  for (const [t, df, p] of [[12.706, 1, 0.05], [2.776, 4, 0.05], [2.750, 30, 0.01], [1.984, 100, 0.05], [1.812, 10, 0.1]]) { within(C.tTwo(t, df), p, 1e-4); within(C.tTwo(-t, df), p, 1e-4); within(C.tCrit(p, df), t, 2e-3); }
  assert.deepEqual([C.tTwo(0, 5), C.tTwo(Infinity, 5)], [1, 0]);
});

// Made-up battles that differ as real ones do. day: the day of each one; like: what a day's battles have in common.
function season(n, seed, { day = i => Math.floor(i / 6), like = 0, up = 0, o = () => ({}) } = {}) {
  const rnd = dice(seed), bell = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.73, forms = new Map();
  return Array.from({ length: n }, (_, i) => {
    const d = day(i);
    if (!forms.has(d)) forms.set(d, bell());
    const form = Math.sqrt(like) * forms.get(d) + Math.sqrt(1 - like) * bell(), alive = rnd() < 0.45, shells = 100 + Math.floor(rnd() * 80), rate = Math.min(0.9, Math.max(0.02, 0.35 + up + 0.08 * form)), hits = Math.round(shells * rate);
    const spread = () => Array.from({ length: 12 }, () => Math.round(90 + 12 * form + 40 * bell()));
    return battle(0, Object.assign({
      id: 's' + i, date: `2026-${String(3 + Math.floor(d / 28)).padStart(2, '0')}-${String(1 + d % 28).padStart(2, '0')}T${String(10 + i % 12).padStart(2, '0')}:00:00`, ship: 1 + i % 2, rated: 1, result: rnd() < 0.1 && !alive ? null : rnd() < 0.5 ? 'win' : 'loss',
      damage: Math.max(0, Math.round(70000 + 25000 * bell())), kills: Math.floor(rnd() * 3), survived: alive, alive: alive ? 1200 : 300 + Math.floor(rnd() * 800), shells, hits,
      rband: [0, 1, 2, 3].map(() => { const ap = 10 + Math.floor(rnd() * 30), he = Math.floor(rnd() * 12); return [ap, Math.round(ap * rate), he, Math.round(he * rate)]; }), rib: [hits, Math.round(hits * 0.4), Math.floor(rnd() * 3), Math.round(hits * 0.25), Math.round(hits * 0.2)],
      vol: 12 + Math.floor(rnd() * 8), t1st: 80 + Math.floor(rnd() * 60), sh5: 30 + Math.floor(rnd() * 20), idle: 60 + Math.floor(rnd() * 90), lead: spread().map(x => x - 100), steady: spread(), turn: spread(), taken: [4, 2, 1].map(x => Math.floor(rnd() * 3 * x)),
      rdF: [Math.round(8000 * rnd()), 30000 + Math.round(20000 * rnd())], heals: [1, 4], up: ['A', 'B'], sk: ['X'],
    }, o(i)));
  });
}
const EXP = new Map([[1, [60000, 0.8, 0.5]], [2, [75000, 0.9, 0.49]]]);

test('figurePull has the figure trendStats shows, for every measure', () => {
  for (const [n, seed] of [[5, 1], [23, 2], [80, 3]]) {
    const recs = season(n, seed, { o: i => (i % 5 === 1 ? { rated: 0 } : i % 7 === 3 ? { rib: null, rdF: null, alive: null } : {}) }), s = C.trendStats(recs, EXP);
    for (const m of C.TARGET_METRICS) { const f = C.figurePull(recs, m, EXP); if (f) within(f.v, m.v(s), 1e-6 * Math.max(1, Math.abs(f.v))); else assert.ok(n === 5 || m.key === 'unusedHeals', `${m.key} has no range over ${n}`); }
  }
  const four = season(4, 1);
  for (const m of C.TARGET_METRICS) assert.equal(C.figurePull(four, m, EXP), null, m.key + ': four battles are too few');
  assert.equal(C.figurePull(season(30, 1), C.TARGET_METRICS[0], null), null, 'no PR without the averages');
});

test('a figure’s range holds the true figure about 19 times in 20', () => {
  const keys = ['pr', 'damage', 'survived', 'hitRate', 'acc1', 'steady', 'firstShot'], truth = C.trendStats(season(20000, 99), EXP), hit = {};
  for (let i = 0; i < 150; i++) {
    const [c] = C.cohortCompare([{ recs: season(40, 1000 + i) }], EXP);
    for (const m of C.TARGET_METRICS) if (keys.includes(m.key)) { const g = c.figs.get(m.key), v = m.v(truth); assert.ok(g.lo <= g.hi); if (v >= g.lo && v <= g.hi) hit[m.key] = (hit[m.key] || 0) + 1; }
  }
  for (const k of keys) assert.ok(hit[k] >= 134, `${k}: ${hit[k]} of 150`);
  const all = C.cohortCompare([{ recs: season(6, 4, { day: i => i, o: () => ({ survived: true }) }) }], EXP)[0].figs.get('survived');
  assert.ok(all.lo > 45 && all.lo < 70 && Math.round(all.hi) === 100, 'surviving 6 of 6 is no proof of always surviving: ' + JSON.stringify(all));
});

test('cohortCompare seldom marks a difference between battles that do not differ, and sees one that is there', () => {
  const marks = make => { let n = 0; for (let i = 0; i < 120; i++) if (C.cohortCompare(make(i), EXP)[1].vs.clear.length) n++; return n; };
  const cols = (a, b) => [{ recs: a }, { recs: b }];
  assert.ok(marks(i => cols(season(60, 2 * i + 1), season(40, 2 * i + 2))) <= 12, 'two sets alike');
  assert.ok(marks(i => cols(season(60, 2 * i + 1), season(6, 2 * i + 2))) <= 12, 'a few against many');
  assert.ok(marks(i => { const s = season(96, i + 1, { like: 0.5 }), d = r => +r.date.slice(8, 10) % 2; return cols(s.filter(d), s.filter(r => !d(r))); }) <= 12, 'days whose battles are alike, dealt to either side');
  assert.ok(marks(i => { const s = season(60, i + 1); return cols(s.slice(0, 10), s); }) <= 12, 'some battles against all of them');
  const [, b] = C.cohortCompare(cols(season(60, 5), season(60, 6, { up: 0.12 })), EXP), g = b.vs.gaps.get('hitRate');
  assert.ok(b.vs.clear.includes('hitRate') && g.clear && g.d > 8 && g.d < 16, 'twelve points of accuracy: ' + JSON.stringify(g));
  // six battles a day, p days against q, with days alike; before: the player's earlier days, in no column
  const days = (p, q, before, up) => i => {
    const s = season(6 * (p + q + before), 500 + i, { like: 0.5 }), a = s.slice(0, 6 * p), b = s.slice(6 * p, 6 * (p + q));
    if (up) for (const r of b) r.hits = Math.min(r.shells, r.hits + Math.round(r.shells * up));
    return C.cohortCompare(cols(a, b), EXP, null, s)[1].vs;
  }, false20 = f => { let n = 0; for (let i = 0; i < 120; i++) if (f(i).clear.length) n++; return n; };
  for (const [p, q, before] of [[1, 1, 12], [2, 2, 12], [3, 3, 0], [4, 4, 0], [1, 8, 0]]) { const n = false20(days(p, q, before)); assert.ok(n <= 12, `${p} days against ${q}, ${before} before: ${n} of 120`); }
  assert.ok(false20(days(8, 8, 0, 0.2)) >= 90, 'and twenty points over eight days each are still seen');
  const same = season(20, 7);
  assert.equal(C.cohortCompare(cols(same, same), EXP)[1].vs.of, 0, 'the same battles are not compared');
});

test('with too few days to tell how alike the battles of one day are, nothing is marked and the reason is said', () => {
  const s = season(120, 31, { like: 0.5 }), a = s.slice(0, 6), b = s.slice(6, 12).map((r, i) => Object.assign({}, r, { hits: r.shells - 3 * i }));
  const split = others => { const c = [['Monday', a], ['Tuesday', b]].map(([label, recs]) => ({ id: label, label, sub: '', recs, s: C.trendStats(recs, EXP) })); return C.cohortCompare(c, EXP, null, others); };
  const alone = split(null), known = split(s.slice(12)), spec = { by: 'periods' };
  assert.deepEqual([alone[1].vs.of, alone[1].vs.clear, alone[0].figs.size], [0, [], 0]); assert.ok(alone[1].vs.blind > 20);
  assert.deepEqual(C.cohortSay(alone, spec), [{ about: 'Tuesday against Monday', text: 'Too few days to tell a difference from chance: the battles of one day are alike, and it takes more days of play to know how much.', also: '' }]);
  const part = c => C.targetTable(c, [{ keys: ['hitRate'], label: 'x' }], {}).rows[0].cells[1].parts[0];
  assert.match(part(alone).title, /points against Monday, too few days to tell$/); assert.deepEqual([part(alone).mark, part(alone).range], ['', '']);
  assert.match(C.targetTableRows(alone, C.TARGET_ROWS.compact, {}, spec).pop().join('|'), /\|too few days$/);
  // the days before these two show how much days differ, and nearly all shells hitting is more than that
  assert.ok(known[1].vs.blind === 0 && known[1].vs.clear.includes('hitRate') && known[0].figs.get('hitRate').lo > 0, JSON.stringify(known[1].vs.clear));
  // every day on both sides alike: days cancel out, so two are enough
  const even = C.cohortCompare([{ recs: s.slice(0, 12).filter((r, i) => i % 2) }, { recs: s.slice(0, 12).filter((r, i) => !(i % 2)) }], EXP);
  assert.ok(even[1].vs.of > 20 && even[1].vs.blind === 0);
});

test('figureGap: battles in both columns, and a few battles that happen to be alike', () => {
  const acc = C.TARGET_METRICS.find(m => m.key === 'hitRate'), no = { w: Array.from({ length: 20 }, (_, i) => +!i), df: 40 }, se = g => Math.sqrt(g.vs[0]), pull = l => C.figurePull(l, acc);
  const all = season(60, 21), part = all.slice(0, 20), whole = C.figureGap(pull(part), pull(all), no), rest = C.figureGap(pull(part), pull(all.slice(20)), no);
  within(whole.p, rest.p, 0.05);                                // a third against the whole says what it says against the rest
  within(whole.d / rest.d, 2 / 3, 0.05); within(se(whole) / se(rest), 2 / 3, 0.08);
  const five = season(5, 22).map((r, i) => Object.assign(r, { shells: 100, hits: 24 + i % 2 })), g = C.figureGap(pull(all), pull(five), no);
  assert.ok(g.d < -8 && g.p > 0.01, 'five battles at 24 or 25% are not proof of a steady 24%: ' + JSON.stringify(g));
});

test('dayLikeness finds battles of one day alike, and the ranges widen for it', () => {
  const acc = C.TARGET_METRICS.find(m => m.key === 'hitRate'), like = C.dayLikeness([C.figurePull(season(240, 8, { like: 0.6 }), acc)]), none = C.dayLikeness([C.figurePull(season(240, 8), acc)]);
  assert.ok(like.rho > 0.3 && like.rho < 0.8 && like.df === 39 && none.rho < 0.1, JSON.stringify([like, none]));
  const f = C.figurePull(season(40, 9), acc), wide = l => { const g = C.figureRange(f, acc, l); return g.hi - g.lo; };
  assert.ok(wide(like) > 1.3 * wide(none));
  within(like.w.reduce((t, x) => t + x, 0), 1, 1e-9);
  // a few days leave it open: neither none nor all, and one day says nothing
  const few = C.dayLikeness([C.figurePull(season(18, 9), acc)]), one = C.dayLikeness([C.figurePull(season(10, 9, { day: () => 3 }), acc)]);
  assert.ok(few.df === 2 && few.rho > 0.1 && few.w[0] < 0.5, JSON.stringify(few));
  assert.equal(one.df, 0); within(one.rho, 0.49, 0.03);
  assert.equal(C.figureRange(C.figurePull(season(10, 9, { day: () => 3 }), acc), acc, one), null, 'so it has no range');
  const each = C.figurePull(season(10, 9, { day: i => i }), acc);
  assert.ok(C.figureRange(each, acc, C.dayLikeness([each])), 'but one battle a day needs no telling');
});

test('cohortMix and cohortSay name what else changed between two builds', () => {
  const a = season(30, 10, { o: () => ({ up: ['AA_One_Mod_I', 'CC_Two_Mod_I', MG], sk: ['GmTurn', 'FireChance'] }) });
  const b = season(30, 11, { day: i => 40 + Math.floor(i / 6), o: i => ({ up: [i % 2 ? 'AA_One_Mod_I' : 'BB_Other_Mod_I', 'CC_Two_Mod_I', FC], sk: ['GmTurn'] }) });
  const mix = C.cohortMix(a, b, { slot: 2 });
  assert.deepEqual(mix, { kinds: null, ships: false, slots: [{ slot: 0, a: ['AA_One_Mod_I', 1], b: ['AA_One_Mod_I', 0.5] }], skills: [{ id: 'FireChance', a: 1, b: 0 }], later: 1 });
  const spec = { by: 'slot', slot: 2, add: 'today' }, cohorts = C.cohortSplit(a.concat(b), spec, NOW, EXP), say = C.cohortSay(cohorts, spec);
  assert.deepEqual(cohorts.map(c => c.label), ['MGM2 slot 3', 'FCM1U slot 3', 'Today']);
  assert.equal(say.length, 1, 'an empty column has nothing said of it');
  assert.equal(say[0].about, 'FCM1U slot 3 against MGM2 slot 3');
  assert.match(say[0].text, /^None of the 2\d measures differs by more than chance can explain\. With this many battles, PR would have to differ by about [\d,]+ or accuracy by [\d.]+ points to tell\.$/);
  assert.equal(say[0].also, 'More than slot 3 changed between them: also slot 1 (AOM1 in 50% against 100%) and the captain skill Fire Chance. Its battles all came later, so your form, your opponents and the game’s version may differ too. Any of these can be behind a difference.');
  const rows = C.targetTableRows(cohorts, C.TARGET_ROWS.compact, C.targetsFor({}, 'BB', ''), spec);
  assert.match(rows[1][2], /^[\d,]+ \(\d+\/\d+\/\d+\); 95% range [\d,]+–[\d,]+$/);
  assert.match(rows[rows.length - 2].join('|'), /^Differs from MGM2 slot 3 by more than chance\|\|\|none of 2\d\|too few battles$/);
  assert.deepEqual(rows[rows.length - 1], ['Also changed', '', '', 'slot 1, 1 captain skill, later battles', '']);
  // mixed in time and otherwise the same: nothing to add
  const fair = season(60, 12, { day: i => Math.floor(i / 5), o: i => ({ up: ['AA_One_Mod_I', 'CC_Two_Mod_I', Math.floor(i / 5) % 2 ? MG : FC], sk: ['GmTurn'] }) });
  assert.equal(C.cohortSay(C.cohortSplit(fair, { by: 'slot', slot: 2 }, NOW, EXP), { by: 'slot', slot: 2 })[0].also, '');
});

test('cohortMix and cohortSay name the kind of battle, for a split of any sort', () => {
  const kind = k => i => ({ mode: k(i), up: ['', Math.floor(i / 5) % 2 ? MG : FC] }), all = season(60, 21, { day: i => Math.floor(i / 5), o: kind(i => (Math.floor(i / 5) % 2 ? 'pvp' : 'cooperative')) });
  const spec = { by: 'slot', slot: 1 }, build = C.cohortSplit(all, spec, NOW, EXP), say = C.cohortSay(build, spec)[0].also, co = build[0].id === 'up:' + FC;
  assert.deepEqual(build[1].vs.mix.kinds, co ? { a: ['cooperative', 1], b: ['pvp', 1] } : { a: ['pvp', 1], b: ['cooperative', 1] });
  assert.match(say, co ? /^More than slot 2 changed between them: also the kind of battle \(Random in 100% against Co-op in 100%\)\./ : /the kind of battle \(Co-op in 100% against Random in 100%\)/);
  assert.match(C.targetTableRows(build, C.TARGET_ROWS.compact, C.targetsFor({}, 'BB', ''), spec).pop().join('|'), /^Also changed\|.*the kind of battle/);
  // by periods: Random battles today, after weeks of the other kind
  const last = season(60, 22, { day: i => Math.min(9, Math.floor(i / 5)), o: i => ({ mode: i < 45 ? 'cooperative' : 'pvp' }) }), end = Math.max(...last.map(r => Date.parse(r.date)));
  const lines = C.cohortSay(C.cohortSplit(last, { by: 'periods' }, end, EXP), { by: 'periods' });
  assert.equal(lines.find(l => l.about === 'All against Today').also, 'They also differ in the kind of battle (Co-op in 75% against Random in 100%), which can be behind a difference.');
  // the same mixture on both sides is no difference, and a battle of unknown kind says nothing
  const even = season(60, 23, { day: i => Math.floor(i / 5), o: kind(i => (i % 2 ? 'pvp' : 'cooperative')) }), none = all.map(r => Object.assign({}, r, { mode: '' }));
  for (const recs of [even, none]) assert.equal(C.cohortSplit(recs, spec, NOW, EXP)[1].vs.mix.kinds, null);
  assert.deepEqual(['pvp', 'cooperative', 'pve', 'brawl', 'some_new_mode', '', 'constructor'].map(C.battleKind), ['Random', 'Co-op', 'Operation', 'Brawl', 'Some new mode', 'Unknown', 'Constructor']);
});

test('the Targets table marks a difference larger than chance, and only that', () => {
  const recs = season(120, 13, { day: i => Math.floor(i / 6), o: i => ({ up: ['', Math.floor(i / 6) % 2 ? MG : FC] }) }).map(r => (r.up[1] === FC ? Object.assign(r, { hits: Math.min(r.shells, r.hits + Math.round(r.shells * 0.15)) }) : r)), spec = { by: 'slot', slot: 1 };
  const cohorts = C.cohortSplit(recs, spec, NOW, EXP), row = C.targetTable(cohorts, [{ keys: ['hitRate', 'heShare'], label: 'x' }], {}).rows[0], [p, q] = row.cells[1].parts;
  assert.deepEqual([cohorts[0].vs, row.cells[0].parts.map(x => x.mark), q.mark], [undefined, ['', ''], '']);
  assert.equal(p.mark, cohorts[1].id === 'up:' + FC ? '▲' : '▼');
  assert.match(p.title, /^[+−]1[2-8]\.\d points against .* slot 2, more than chance$/); assert.match(q.title, /, which may be chance$/);
  assert.match(row.cells[1].range, /^\d+\.\d–\d+\.\d% \/ \d+–\d+%$/);
  assert.match(C.cohortSay(cohorts, spec)[0].text, /^\d of 2\d measures differs? by more than chance can explain: .*Accuracy [+−]1[2-8]\.\d points/);
  const few = C.cohortSplit(recs.slice(0, 8), { by: 'periods' }, Date.parse('2026-03-02T20:00:00'), EXP);
  assert.deepEqual(C.cohortSay(few, { by: 'periods' }).map(l => l.about), ['Last 7 days, Last 30 days and All against Today'], 'said once for all of them');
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
    { date: '2026-12-01T20:00:00', ship: 7, result: 'win', damage: 90000, kills: 2, survived: true, div: 0, shells: 100, hits: 30 },
    { date: '2026-12-02T20:00:00', ship: 7, result: 'loss', damage: 30000, kills: 0, survived: false, div: 1, shells: 50, hits: 10 },
    { date: '2026-11-30T20:00:00', ship: 9, result: 'win', damage: 120000, kills: 1, survived: true, div: 0 },
  ]);
  assert.deepEqual(c.totals, [3, 2, 240000, 3, 0, 2, 2, 1, 0]);
  const a = c.ships.find(s => s.id === 7);
  assert.deepEqual(a.all, [2, 1, 120000, 2, 0, 1, 1, 1, 0]);
  assert.deepEqual(a.solo, [1, 1, 90000, 2, 0, 1, 1, 0, 0]);
  assert.deepEqual(a.div, [1, 0, 30000, 0, 0, 0, 0, 1, 0]);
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

test('shipTable counts the recorder’s battles with no result as the other views do', () => {
  const row = o => Object.assign({ si: 'X', me: 1, w: 1, dmg: 90000, k: 1 }, o);
  const t = C.shipTable([{ ps: [row()] }, { ps: [row({ w: null, sv: 0, dmg: 30000 }), { si: 'X', w: null, dmg: null }] }], {})[0];
  assert.equal(t.n, 3); close(t.win, 135 / 2); assert.equal(t.dmg, 60000, 'another player’s, with nothing recorded, is left out');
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
test('mcKept works a battle\'s MC out again with the averages of the day, the same figure as matchContribution\'s', () => {
  const res = (dmg, kills, extra) => Object.assign({ dmg, kills, pot: 900000, spot: 20000, ssd: 0.3 }, extra);
  const players = [
    { e: 1, team: 0, cls: 'CA', hp: 40000, ship: 7, res: res(83417, 2, { vs: [[4, 21000, 0, 0, 0, 0]], obj: { cp_neutral_capture: 1300 } }), cb: [[3, 0.4, 2]] },
    { e: 2, team: 0, cls: 'BB', hp: 80000, ship: 8, res: res(61022, 0) },
    { e: 3, team: 1, cls: 'BB', hp: 80000, ship: 8, res: res(48100, 1) },
    { e: 4, team: 1, cls: 'DD', hp: 20000, ship: 9, res: res(30555, 1) },
  ];
  const ctx = C.mcContext(players), opt = { rated: true, ended: true, seen: 1 }, m = C.mcInputs(players[0], ctx, opt), kept = { ship: 7, mi: [m.w, m.k, m.rest] };
  const day = f => new Map([[7, [71234.5 * f, 0.83 * f, 0.5]], [8, [80000, 0.7, 0.5]]]);
  for (const f of [1, 0.93, 1.07, 0.5, 2]) {
    const own = C.matchContribution(players[0], ctx, day(f), opt).total;
    assert.ok(own > 0);
    assert.equal(C.mcKept(JSON.parse(JSON.stringify(kept)), day(f)).mc, own, `averages times ${f}: the same figure, stored and read back`);
  }
  assert.notEqual(C.mcKept(kept, day(1)).mc, C.mcKept(kept, day(0.93)).mc, 'it follows the averages');
  assert.deepEqual(C.mcKept(kept, new Map()), { mc: null, mce: null }, 'none without the ship\'s averages, as on the Scoreboard');
  assert.deepEqual(C.mcKept(kept, null), { mc: null, mce: null });
  assert.equal(C.matchContribution(players[0], ctx, new Map(), opt).none, '');
  assert.match(C.mcInputs(players[0], ctx, { rated: true, ended: false }).none, /ended before/);
  // without results: the estimate, with the averages of the day
  const left = { ship: 7, cls: 'CA', damage: 20000, kills: 0, mx: { al: 300, mt: [7, 8, 8] } };
  for (const f of [1, 0.93]) assert.deepEqual(C.mcKept(left, day(f)), { mc: null, mce: C.mcEstimate({ ship: 7, cls: 'CA', damage: 20000, kills: 0, alive: 300, mates: [7, 8, 8] }, day(f)) });
  assert.ok(C.mcKept(left, day(1)).mce > 0);
  assert.deepEqual(C.mcKept({ ship: 7, cls: 'CA', damage: 1 }, day(1)), { mc: null, mce: null }, 'an unrated battle has neither');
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
test('sessionStats counts a battle left early in MC, by its estimate, and one of another kind not at all', () => {
  const S = C.sessionStats([
    { ship: 7, shipName: 'Alpha', result: 'win', damage: 60000, kills: 2, rated: true, mc: 1500 },
    { ship: 7, shipName: 'Alpha', result: null, survived: false, damage: 20000, kills: 0, rated: true, mc: null, mce: 300 },
    { ship: 9, shipName: 'Beta', result: 'win', damage: 90000, kills: 5, rated: false, mc: null, mce: null },
  ], new Map([[7, [50000, 1, 0.5]]]));
  assert.deepEqual([S.mc, S.mcs], [900, { mc: 900, n: 2, est: 1, out: 0 }]);
  assert.deepEqual(S.ships.map(x => [x.name, x.mc, x.mcs.est, x.mcs.out]), [['Alpha', 900, 1, 0], ['Beta', null, 0, 0]]);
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

test('mcMean is the mean Match Contribution by mode and ship, with the estimate where a battle has none', () => {
  const B = [{ ship: 1, mc: 1000, div: false }, { ship: 1, mc: 2000, div: true }, { ship: 2, mc: 600, div: false }, { ship: 2, mc: null, mce: 200, div: false }, { ship: 3, mc: null, mce: null, div: false }, null];
  assert.deepEqual(C.mcMean(B), { mc: 950, n: 4, est: 1, out: 1 });
  assert.deepEqual(C.mcMean(B, 'solo'), { mc: 600, n: 3, est: 1, out: 1 });
  assert.deepEqual(C.mcMean(B, 'div'), { mc: 2000, n: 1, est: 0, out: 0 });
  assert.deepEqual(C.mcMean(B, 'all', new Set([2])), { mc: 400, n: 2, est: 1, out: 0 });
  assert.deepEqual(C.mcMean(B, 'all', new Set([3])), { mc: null, n: 0, est: 0, out: 1 });
  assert.deepEqual(C.mcMean(B, 'div', new Set([2])), { mc: null, n: 0, est: 0, out: 0 });
  assert.deepEqual(C.mcMean(null), { mc: null, n: 0, est: 0, out: 0 });
  assert.deepEqual(C.mcSum([{ mc: 0, mce: 900 }]), { mc: 0, n: 1, est: 0, out: 0 }, 'its own MC comes first, also a zero');
  assert.deepEqual(['RandomBattle', 'pvp', 'RankedBattle', 'ranked', 'pve', ''].map(C.randomBattle), [true, true, false, false, false, false]);
});
test('mcEstimate stays near the MC of a battle with its results', () => {
  // Two teams of twelve playing as their ships do on average, each class spotting and drawing fire as its players do.
  const cls = ['DD', 'DD', 'DD', 'CA', 'CA', 'CA', 'CA', 'BB', 'BB', 'BB', 'BB', 'CV'], avg = { DD: 40000, CA: 60000, BB: 75000, CV: 70000 }, id = { DD: 1, CA: 2, BB: 3, CV: 4 };
  const exp = new Map(Object.keys(id).map(c => [id[c], [avg[c], 1, 0.5]])), mates = cls.map(c => id[c]);
  const game = part => [0, 1].flatMap(team => cls.map((c, i) => ({ e: team * 12 + i, team, cls: c, ship: id[c], hp: 50000, res: { dmg: avg[c] * part, kills: part, pot: c === 'DD' ? 400000 : 1200000, spot: (c === 'CA' || c === 'BB' ? 35000 : 75000) * part, ssd: (c === 'CA' || c === 'BB' ? 35 : 75) / 65 * part } })));
  for (const [part, minutes, off] of [[1, 13, 130], [0.5, 8, 260]]) {
    const P = game(part), ctx = C.mcContext(P);
    for (const p of P.slice(0, 12)) {
      const own = C.matchContribution(p, ctx, exp, { rated: true, ended: true }).total, est = C.mcEstimate({ ship: p.ship, cls: p.cls, damage: p.res.dmg, kills: p.res.kills, alive: minutes * 60, mates }, exp);
      assert.ok(Math.abs(own - est) < off, `${p.cls} at ${part} of the average: ${own.toFixed(0)} against ${est.toFixed(0)}`);
    }
  }
  const b = { ship: 3, cls: 'BB', damage: 75000, kills: 1, alive: 600, mates: [3, 3, 9] };                       // a mate without averages is left out
  close(C.mcEstimate(b, exp), 550 + 150 + 100 + 5 * 10 + 230);
  close(C.mcEstimate(Object.assign({}, b, { mates: [] }), exp), 1080);
  close(C.mcEstimate(Object.assign({}, b, { damage: 0, kills: 0, alive: 0 }), exp), 100);
  for (const x of [{ ship: 9 }, { cls: 'XX' }, { damage: null }, { alive: NaN }]) assert.equal(C.mcEstimate(Object.assign({}, b, x), exp), null);
  assert.equal(C.mcEstimate(b, null), null);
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

/* ---------- statistical & data-integrity regressions ---------- */
test('addReading preserves stored history when local clock is skewed backward', () => {
  const mk = n => [n, Math.round(n * 0.5), n * 50000, n, n * 1000, Math.round(n * 0.4)];
  const d = day => Date.UTC(2026, 11, day, 12);
  let h = null;
  h = C.addReading(h, { s: mk(100), at: d(15), last: d(15) });
  h = C.addReading(h, { s: mk(120), at: d(18), last: d(18) });
  h = C.addReading(h, { s: mk(140), at: d(20), last: d(20) });
  // Local clock skewed backward to Dec 16 while last battle was Dec 21
  const h1 = C.addReading(h, { s: mk(145), at: d(16), last: d(21) });
  assert.deepEqual(h1.days.map(x => [x.date, x.s[0]]), [['20261215', 100], ['20261218', 120], ['20261220', 140], ['20261221', 145]]);
  // Local clock skewed backward to Dec 16 with unknown last (0)
  const h2 = C.addReading(h, { s: mk(145), at: d(16), last: 0 });
  assert.deepEqual(h2.days.map(x => [x.date, x.s[0]]), [['20261215', 100], ['20261218', 120], ['20261220', 145]]);
});

test('periodChanges flags 100%->0% win-rate shifts and zero-variance non-share steps', () => {
  const acts = new Map();
  let before = [0, 0, 0, 0, 0, 0], after = [0, 0, 0, 0, 0, 0];
  const add = (a, b) => a.map((x, i) => x + b[i]);
  for (let i = 1; i <= 10; i++) {
    const s = [2, 2, 100000, 2, 2000, 2];
    acts.set('202611' + String(i).padStart(2, '0'), s);
    before = add(before, s);
  }
  for (let i = 1; i <= 10; i++) {
    const s = [2, 0, 200000, 2, 2000, 2];
    acts.set('202612' + String(i).padStart(2, '0'), s);
    after = add(after, s);
  }
  const ch = C.periodChanges({ acts, periods: [{ label: 'Recent', from: '20261130', s: after, before }] });
  assert.equal(ch[0].wr.dir, -1, '100% -> 0% WR is flagged using pooled H0 variance');
  assert.equal(ch[0].dmg.dir, 1, 'deterministic +50k dmg shift across >=4 df is flagged');
  assert.equal(ch[0].fr.dir, 0, 'identical kills stay unflagged');
});

test('Targets suppresses winRate marks on all-open columns and includes open-battle variance', () => {
  const mk = (day, res, surv) => ({
    id: 'r' + day + res + surv, date: `2026-12-${String(day).padStart(2, '0')}T12:00:00`,
    result: res, survived: surv, damage: 60000, kills: 1, shells: 100, hits: 35, rated: 1,
  });
  const decided = Array.from({ length: 12 }, (_, i) => mk((i % 10) + 1, 'win', true));
  const allOpen = Array.from({ length: 12 }, (_, i) => mk((i % 10) + 11, null, false));
  const cols = C.cohortCompare([
    { id: 'a', label: 'A', recs: decided, s: C.trendStats(decided) },
    { id: 'b', label: 'B', recs: allOpen, s: C.trendStats(allOpen) },
  ]);
  const tbl = C.targetTable(cols, C.TARGET_ROWS.full, {});
  const wrPart = tbl.rows.find(r => r.keys.includes('winRate')).cells[1].parts[0];
  assert.equal(wrPart.text, '–');
  assert.equal(wrPart.mark, '', 'no arrow beside a dash when all battles are open');
  assert.equal(C.figurePull(allOpen, C.TARGET_METRICS.find(m => m.key === 'winRate')), null);
  // Mix of decided + open battles adds unobserved Bernoulli variance
  const mixed = decided.slice(0, 6).concat(allOpen.slice(0, 6));
  const pull = C.figurePull(mixed, C.TARGET_METRICS.find(m => m.key === 'winRate'));
  assert.ok(pull && pull.more > 0, 'open battles contribute unobserved outcome variance');
});

test('Targets compares a zero-variance ratio column against a positive-variance column', () => {
  const mk = (day, cits) => ({
    id: `c-${day}-${cits}`, date: `2026-12-${String(day).padStart(2, '0')}T12:00:00`,
    result: day % 2 ? 'win' : 'loss', survived: true, damage: 50000 + day * 1000, kills: 1,
    shells: 100, hits: 30, rib: [30, 15, cits, 10, 5], rated: 1,
  });
  const zeroCits = Array.from({ length: 20 }, (_, i) => mk((i % 10) + 1, 0));
  const someCits = Array.from({ length: 20 }, (_, i) => mk((i % 10) + 11, (i % 5) + 1));
  const cols = C.cohortCompare([
    { id: 'a', label: 'HE', recs: zeroCits, s: C.trendStats(zeroCits) },
    { id: 'b', label: 'AP', recs: someCits, s: C.trendStats(someCits) },
  ]);
  const tbl = C.targetTable(cols, C.TARGET_ROWS.full, {});
  const citsPart = tbl.rows.find(r => r.keys.includes('citsPer')).cells[1].parts[0];
  assert.equal(citsPart.mark, '▲', '0 cits vs ~3 cits is detected as a clear increase');
  assert.equal(cols[0].figs.has('citsPer'), false, 'zero-variance column still has no bogus CI range');
});

test('groupBattles matches battleSum win rate with open battles and draws', () => {
  const items = [
    { date: '2026-12-05T12:00:00', shipName: 'Zao', result: 'win', survived: true, rated: true },
    { date: '2026-12-05T13:00:00', shipName: 'Zao', result: 'win', survived: true, rated: true },
    { date: '2026-12-05T14:00:00', shipName: 'Zao', result: 'loss', survived: false, rated: true },
    { date: '2026-12-05T15:00:00', shipName: 'Zao', result: null, survived: false, rated: true },
    { date: '2026-12-05T16:00:00', shipName: 'Zao', result: null, survived: false, rated: true },
  ];
  const g = C.groupBattles(items, 'date')[0];
  const sum = C.battleSum(items);
  assert.deepEqual([g.w, g.l], [2, 1]);
  close(g.wr, sum.wr);
  const allOpen = C.groupBattles(items.slice(3), 'date')[0];
  assert.equal(allOpen.wr, null);
  const withDraw = C.groupBattles([
    { date: '2026-12-05T12:00:00', shipName: 'Zao', result: 'win', survived: true, rated: true },
    { date: '2026-12-05T13:00:00', shipName: 'Zao', result: 'draw', survived: true, rated: true },
  ], 'date')[0];
  close(withDraw.wr, 50);
});

test('rpTravel in replays.js matches Python predict_travel reference vector', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'replays.js'), 'utf8');
  const match = src.match(/function rpTravel[\s\S]*?\n\}/);
  assert.ok(match, 'rpTravel function exists in replays.js');
  const rpTravel = new Function(`${match[0]}; return rpTravel;`)();
  const [tx, tz] = rpTravel(10, -20, 30, 28, -1.5, 4, 8.3, 0.5).slice(-1)[0];
  assert.ok(Math.abs(tx - 22.79157994122521) < 1e-12, `tx=${tx}`);
  assert.ok(Math.abs(tz - -7.642085061159642) < 1e-12, `tz=${tz}`);
});

test('figurePull recovers median spread under discrete quantile ties while refusing constant columns', () => {
  const m = C.TARGET_METRICS.find(x => x.key === 'firstShot');
  const mk = (day, t1st) => ({ id: `${day}-${t1st}`, date: `2026-12-${String(day).padStart(2, '0')}T12:00:00`, result: 'win', survived: true, rated: 1, t1st });
  const colA = Array.from({ length: 12 }, (_, i) => mk(i + 1, i < 10 ? 45 : 46));
  const colB = Array.from({ length: 12 }, (_, i) => mk(i + 13, i < 10 ? 70 : 71));
  const pullA = C.figurePull(colA, m, null);
  const rangeA = C.figureRange(pullA, m, C.dayLikeness([pullA]));
  assert.ok(rangeA && rangeA.hi >= rangeA.lo, 'heavy modal tie with real tail variation keeps a non-degenerate pull and range');
  const cols = C.cohortCompare([
    { id: 'a', label: 'Fast', recs: colA, s: C.trendStats(colA) },
    { id: 'b', label: 'Slow', recs: colB, s: C.trendStats(colB) },
  ]);
  assert.ok(cols[1].vs.clear.includes('firstShot'), 'clear 25 s median difference is not dropped by tied quartiles');
  const constant = Array.from({ length: 12 }, (_, i) => mk(i + 1, 45));
  assert.equal(C.figurePull(constant, m, null), null, 'truly constant column yields no pull or CI');
});

test('cohortSplit periods anchors on All when Today has fewer than SPREAD_MIN battles', () => {
  const exp = new Map([[1, [60000, 1, 0.5]]]);
  const now = Date.parse('2026-12-28T18:00:00');
  const mk = (daysAgo, i, dmg) => ({
    id: 'b' + i,
    date: new Date(now - daysAgo * C.DAY - 3600e3).toISOString().slice(0, 19),
    ship: 1, rated: 1, result: 'win', survived: true, damage: dmg, kills: 1,
  });
  const recs = [
    mk(0, 0, 120000), mk(0, 1, 118000),
    ...Array.from({ length: 8 }, (_, i) => mk(i % 5 + 1, i + 2, 115000 + i * 500)),
    ...Array.from({ length: 12 }, (_, i) => mk(i + 10, i + 10, 45000 + i * 500)),
  ];
  const cols = C.cohortSplit(recs, { by: 'periods' }, now, exp);
  assert.deepEqual(cols.map(c => c.label), ['Today', 'Last 7 days', 'Last 30 days', 'All']);
  assert.equal(cols[3].anchor, true, 'All becomes the comparison anchor when Today has < 5 battles');
  const say = C.cohortSay(cols, { by: 'periods' });
  assert.ok(say.some(s => s.about === 'Last 7 days against All' && /differs? by more than chance/.test(s.text)));
});

test('drFrom weights extra stats by rateBattles coverage rather than career total on pre-0.5.12 ships', () => {
  const exp = new Map([[7, [50000, 1, 0.5]]]), extra = new Map([[7, [1000, 5000, 2]]]);
  const vet = { id: 7, s: [500, 250, 25000000, 500, 0, 0], r: [50, 100000, 250000, 100] };
  const dr = C.drFrom(exp, extra, [vet]);
  close(dr.cover, 0.1, 1e-9);
});

test('periodChanges enforces SPREAD_MIN baseline and adjusts for ship-tier mix confounding', () => {
  const acts = new Map([
    ['20261201', [3, 1, 120000, 3, 0, 1]],
    ['20261211', [3, 2, 240000, 3, 0, 2]],
    ['20261212', [3, 2, 243000, 3, 0, 2]],
    ['20261213', [3, 2, 237000, 3, 0, 2]],
    ['20261214', [3, 2, 240000, 3, 0, 2]],
    ['20261215', [3, 2, 240000, 3, 0, 2]],
  ]);
  const smallRes = C.periodChanges({
    acts,
    periods: [{ label: 'Last 7 days', days: 7, from: '20261210', s: [15, 10, 1200000, 15, 0, 10], before: [3, 1, 120000, 3, 0, 1] }],
  }, 10)[0];
  assert.equal(smallRes.dmg, null, 'prior baseline under SPREAD_MIN (3 < 5) is rejected');

  // Prior history: 30 Tier-IV battles (~30k dmg) + 10 Tier-X battles (~80k dmg) -> raw career average ~42.5k.
  // Recent 7 days: 12 Tier-X battles (~72k dmg) -> raw damage +29.5k above mixed baseline, yet below 80k Tier-X usual!
  const priorLo = Array.from({ length: 30 }, (_, i) => ({ id: 'lo' + i, date: `2026-11-${String((i % 15) + 1).padStart(2, '0')}T12:00:00`, ship: 1, rated: 1, result: i % 2 ? 'win' : 'loss', survived: true, damage: 30000 + (i % 5) * 300, kills: 1 }));
  const priorHi = Array.from({ length: 10 }, (_, i) => ({ id: 'phi' + i, date: `2026-11-${String(16 + (i % 10)).padStart(2, '0')}T12:00:00`, ship: 2, rated: 1, result: i % 2 ? 'win' : 'loss', survived: true, damage: 80000 + (i % 5) * 300, kills: 1 }));
  const recentHi = Array.from({ length: 12 }, (_, i) => ({ id: 'rhi' + i, date: `2026-12-${String(22 + (i % 6)).padStart(2, '0')}T12:00:00`, ship: 2, rated: 1, result: i % 2 ? 'win' : 'loss', survived: true, damage: 72000 + (i % 5) * 300, kills: 1 }));
  const model = C.replayModel(priorLo.concat(priorHi, recentHi), Date.parse('2026-12-28T23:00:00Z'));
  const chg7 = C.periodChanges(model, 10).find((_, idx) => model.periods[idx].days === 7);
  assert.ok(chg7 && chg7.dmg);
  assert.equal(chg7.dmg.mixed, true, 'flags ship-mix shift');
  assert.equal(chg7.dmg.dir, 0, 'suppresses false ▲ arrow driven purely by higher-tier ship mix');
});

test('trendNote distinguishes overlapping windows, normal swing, and clear window shifts', () => {
  const mkPts = vals => {
    const byKey = new Map();
    const keys = vals.map((v, i) => {
      const k = `2026-12-${String(i + 1).padStart(2, '0')}`;
      byKey.set(k, { n: 3, sum: v * 3 });
      return k;
    });
    const pool = ks => {
      let n = 0, sum = 0;
      for (const k of ks) { const d = byKey.get(k); if (d) { n += d.n; sum += d.sum; } }
      return { n, v: n ? sum / n : null };
    };
    return C.trendSeries(keys, 7, pool);
  };
  const shortPts = mkPts([50, 52, 49, 51, 50, 52, 49, 51, 50, 52]);
  assert.equal(C.trendNote(shortPts, 0, 3, 7), ' (overlapping windows)');
  const noisyPts = mkPts([50, 55, 45, 52, 48, 53, 47, 51, 49, 54, 46, 52, 50, 51, 48, 52, 49, 51, 50, 52]);
  assert.equal(C.trendNote(noisyPts, 0, 13, 7), ', within normal window-to-window swing');
  const shiftPts = mkPts([40, 41, 39, 40, 41, 39, 40, 40, 41, 39, 40, 41, 39, 75, 76, 74, 75, 76, 74, 75]);
  assert.equal(C.trendNote(shiftPts, 0, 13, 7), ', larger than normal window-to-window swing');
});

test('sessionStats separates ratedOnly PvP figures from unrated Co-op battles and explains the split', () => {
  const exp = new Map([[1, [60000, 1, 0.5]]]);
  const items = [
    { ship: 1, shipName: 'Montana', result: 'win', survived: true, rated: true, damage: 70000, kills: 1, mc: 1200 },
    { ship: 1, shipName: 'Montana', result: 'loss', survived: false, rated: true, damage: 50000, kills: 1, mc: 900 },
    { ship: 1, shipName: 'Montana', result: 'win', survived: true, rated: false, damage: 180000, kills: 4, mc: null },
    { ship: 1, shipName: 'Montana', result: 'win', survived: true, rated: false, damage: 200000, kills: 5, mc: null },
  ];
  const S = C.sessionStats(items, exp);
  assert.equal(S.n, 4);
  assert.equal(S.ratedN, 2);
  assert.equal(S.unrated, 2);
  assert.ok(S.ratedOnly);
  close(S.ratedOnly.wr, 50);
  close(S.ratedOnly.dmg, 60000);
  close(S.ratedOnly.kills, 1);
  assert.match(C.unratedSay(S.unrated, S.ratedN, false), /2 unrated battles left out/);
  assert.match(C.unratedSay(S.unrated, S.ratedN, true), /include 2 unrated battles/);
  assert.equal(C.unratedSay(0, 4, false), '');
});

test('sampleAdd caps per-account battle weight at SAMPLE_CAP and stays compatible with 5-element buckets', () => {
  const S = new Map();
  const mk = (b, spot) => [{ id: 7, s: [b, 0, 0, 0, 0, 0], r: [b, spot * b, 2 * spot * b, b] }];
  for (let i = 0; i < 4; i++) C.sampleAdd(S, mk(30, 1000));
  C.sampleAdd(S, mk(2000, 4000));
  assert.equal(S.get(7)[5], 4 * 30 + C.SAMPLE_CAP, 'effective weight caps the 2,000-battle specialist at SAMPLE_CAP');
  const E = C.sampleExpected(S);
  close(E.get(7)[0], (120 * 1000 + C.SAMPLE_CAP * 4000) / (120 + C.SAMPLE_CAP));
  const legacy = new Map([[9, [5, 150, 150000, 300000, 150]]]);
  close(C.sampleExpected(legacy).get(9)[0], 1000);
});

test('mcEstimate and mcKept calibrate priority-hit share, early-exit DoT, and early-sunk low-MC battles', () => {
  const exp = new Map([[1, [40000, 1, 0.5]], [3, [75000, 1, 0.5]]]);
  const base = { ship: 3, cls: 'BB', damage: 50000, kills: 0, alive: 420, mates: [1, 3] };
  const withPri = C.mcEstimate(Object.assign({}, base, { priShare: 0.75 }), exp);
  const noPri = C.mcEstimate(Object.assign({}, base, { priShare: 0 }), exp);
  assert.ok(withPri > noPri, 'hitting enemy DDs/SSs lifts weighted damage as in matchContribution');

  const earlySunk = C.mcEstimate({ ship: 3, cls: 'BB', damage: 15000, kills: 0, alive: 150, mates: [3, 3], sunk: true, early: true }, exp);
  const naive = C.mcEstimate({ ship: 3, cls: 'BB', damage: 15000, kills: 0, alive: 150, mates: [3, 3] }, exp);
  assert.ok(earlySunk < naive - 80, 'early-sunk BB removes positive survival/fire-drawn intercept bias');

  const kept = C.mcKept({ ship: 3, cls: 'BB', damage: 15000, kills: 0, mx: { al: 150, mt: [3, 3], sk: 1, er: 1, ps: 0.5 } }, exp);
  assert.equal(kept.mc, null);
  close(kept.mce, C.mcEstimate({ ship: 3, cls: 'BB', damage: 15000, kills: 0, alive: 150, mates: [3, 3], sunk: true, early: true, priShare: 0.5 }, exp));
});
