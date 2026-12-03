/* =====================================================================
   Deck Log calculations: Personal Rating, per-battle averages, daily
   history, session baselines and line of sight across the battle map.
   No page, network or storage access, so
   the tests load this same file in Node (see the end).
   ===================================================================== */
'use strict';

const HOUR = 3600e3, DAY = 24 * HOUR;
const PR_BANDS = [
  { min: 0,    name: 'Bad',           c: '#FE0E00', ink: '#fff' },
  { min: 750,  name: 'Below average', c: '#FE7903', ink: '#000' },
  { min: 1100, name: 'Average',       c: '#FFC71F', ink: '#000' },
  { min: 1350, name: 'Good',          c: '#44B300', ink: '#000' },
  { min: 1550, name: 'Very good',     c: '#318000', ink: '#fff' },
  { min: 1750, name: 'Great',         c: '#02C9B3', ink: '#000' },
  { min: 2100, name: 'Unicum',        c: '#D042F3', ink: '#000' },
  { min: 2450, name: 'Super unicum',  c: '#A00DC5', ink: '#fff' },
];
const WR_STEPS = [0, 47, 49, 52, 54, 56, 60, 65];

// Battle totals travel as [battles, wins, damage, frags, xp, survived].
const CORE = ['battles', 'wins', 'damage_dealt', 'frags', 'xp', 'survived_battles'];
const Z = () => [0, 0, 0, 0, 0, 0];
const core = o => o ? CORE.map(k => +o[k] || 0) : Z();
const add = (a, b) => { for (let i = 0; i < 6; i++) a[i] += b[i]; return a; };
const sub = (a, b) => a.map((v, i) => v - (b ? b[i] : 0));

function derive(s) {
  const b = s[0];
  if (!b) return { b: 0 };
  const deaths = b - s[5];
  return { b, w: s[1], wr: s[1] / b * 100, dmg: s[2] / b, fr: s[3] / b, xp: s[4] / b, sv: s[5] / b * 100, kd: deaths > 0 ? s[3] / deaths : null };
}
function bandOf(pr) { let i = 0; while (i < 7 && pr >= PR_BANDS[i + 1].min) i++; return i; }
function wrBand(wr) { let i = 0; while (i < 7 && wr >= WR_STEPS[i + 1]) i++; return i; }

// Wargaming's calendar days, as YYYYMMDD strings in UTC.
const ymd = offsetDays => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10).replace(/-/g, '');
const ymdDate = s => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
const ymdLabel = (s, long) => ymdDate(s).toLocaleDateString('en-US', long
  ? { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });

/* ---------- Personal Rating (formula from wows-numbers.com) ---------- */
// WoWS Numbers' expected values -> Map ship_id -> [damage, frags, win rate 0..1]
function parseExpected(raw) {
  const m = new Map();
  for (const [id, v] of Object.entries((raw && raw.data) || {})) {
    if (v && v.average_damage_dealt > 0 && v.average_frags > 0 && v.win_rate > 0) m.set(+id, [+v.average_damage_dealt, +v.average_frags, v.win_rate / 100]);
  }
  return m;
}
// items: [{id, s}] where s = [battles, wins, damage, frags, ...]; ships without expected values are skipped.
function prFrom(expected, items) {
  if (!expected) return null;
  let eD = 0, eF = 0, eW = 0, aD = 0, aF = 0, aW = 0;
  for (const it of items) {
    const e = expected.get(it.id), b = it.s[0];
    if (!e || !b) continue;
    eD += e[0] * b; eF += e[1] * b; eW += e[2] * b;
    aW += it.s[1]; aD += it.s[2]; aF += it.s[3];
  }
  if (!eD || !eF || !eW) return null;
  const nD = Math.max(0, (aD / eD - 0.4) / 0.6);
  const nF = Math.max(0, (aF / eF - 0.1) / 0.9);
  const nW = Math.max(0, (aW / eW - 0.7) / 0.3);
  return 700 * nD + 300 * nF + 150 * nW;
}

/* ---------- daily history and sessions ---------- */
// account/statsbydate responses -> [{date, s}] oldest first, one entry per day.
function normDays(responses, id) {
  const seen = new Map();
  for (const r of responses) {
    const pvp = r && r.data && r.data[id] && r.data[id].pvp;
    if (!pvp) continue;
    const list = (pvp.battles !== undefined) ? [pvp] : Object.entries(pvp).map(([k, v]) => v && Object.assign({ date: k }, v));
    for (const e of list) if (e && e.battles != null && e.date) seen.set(String(e.date), core(e));
  }
  return [...seen].map(([date, s]) => ({ date, s })).sort((a, b) => a.date < b.date ? -1 : 1);
}
// The session starts after the most recent gap of 4+ hours between snapshots.
function defaultBase(bases, now) {
  const times = bases.map(b => b.t).concat(now);
  for (let i = times.length - 1; i > 0; i--) if (times[i] - times[i - 1] >= 4 * HOUR) return bases[i - 1];
  return bases[0];
}
// Battles per day and totals over the last 1, 7 and 14 days, from daily snapshots plus the current totals.
function recentModel(p) {
  const days = p.days || [], cur = p.totals, today = ymd(0);
  const acts = new Map();
  const put = (date, s) => { if (s[0] > 0) acts.set(date, acts.has(date) ? add(acts.get(date), s) : s.slice()); };
  for (let i = 1; i < days.length; i++) put(days[i].date, sub(days[i].s, days[i - 1].s));
  const last = days[days.length - 1];
  if (last) put(last.date >= today ? last.date : today, sub(cur, last.s));
  const baseAt = n => { const t = ymd(-n); let hit = null; for (const d of days) if (d.date <= t) hit = d; return hit; };
  const periods = [];
  for (const [n, label] of [[1, 'Since yesterday'], [7, 'Last 7 days'], [14, 'Last 14 days']]) {
    const b = baseAt(n);
    if (b) periods.push({ label, from: b.date, s: sub(cur, b.s) });
  }
  if (days.length && (!periods.length || days[0].date < periods[periods.length - 1].from)) {
    periods.push({ label: 'Since ' + ymdLabel(days[0].date), from: days[0].date, s: sub(cur, days[0].s) });
  }
  return { acts, periods, days };
}

/* ---------- battle map ---------- */
// land: { w, h, mask } where mask[y * w + x] is 1 for land, from the map image covering the battle
// area of `size` world units, centred on 0. True when the straight line from world point a to b
// crosses at least two pixels of land in a row (about 100 m). The first and last three pixels are
// skipped, so a ship hugging an island is not hidden by the island it is touching. Island height is
// not known, so a low sandbar counts the same as a mountain.
function landBetween(land, size, a, b) {
  const ax = (a[0] / size + 0.5) * land.w, ay = (0.5 - a[1] / size) * land.h;
  const bx = (b[0] / size + 0.5) * land.w, by = (0.5 - b[1] / size) * land.h;
  const len = Math.hypot(bx - ax, by - ay), steps = Math.ceil(len);
  let run = 0;
  for (let i = 1; i < steps; i++) {
    const d = i / steps * len, x = Math.floor(ax + (bx - ax) * i / steps), y = Math.floor(ay + (by - ay) * i / steps);
    if (d < 3 || len - d < 3 || x < 0 || y < 0 || x >= land.w || y >= land.h || !land.mask[y * land.w + x]) { run = 0; continue; }
    if (++run >= 2) return true;
  }
  return false;
}

/* ---------- replay trends ---------- */
// One record per analysed battle, for the player who recorded it (rpTrendRecord in replays.js):
//   date            'YYYY-MM-DDTHH:MM:SS', local time of the battle
//   result, damage, survived
//   salvos, shells, hits             main battery; shells and hits from the results screen when present
//   range           [[shells, hits] under 6 km, 6-10, 10-14, 14 and beyond]
//   lead            metres ahead (+) or behind (-) of moving targets, one per salvo
//   miss            metres from the target's centre, one per aimed salvo
//   steady, turn    the same, for reviewed salvos at targets on a steady course / turning
//   inside          metres inside (+) or outside (-) the target's turn, one per salvo at a turning target
//   taken           shell hits taken [within 30° of bow or stern, 30-60°, 60-90°]
//   ap              armour-piercing hits taken per angle [damaging, bounced, overpen]
//   inc, incBroad   enemy salvos aimed at the ship, and how many while it was broadside
//   near, nearN     sum and count of distance samples (km) to the nearest spotted enemy
//   cover, coverN   samples with an island between the ship and that enemy, and samples checked
//   push            average push toward the enemy spawn, % (or null)
// Per-salvo values are kept so a period's typical value is the median of all its salvos.
const TREND_PERIODS = [[1, 'Last 24 hours'], [7, 'Last 7 days'], [14, 'Last 14 days'], [30, 'Last 30 days'], [0, 'All analysed battles']];
const median = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function trendStats(recs) {
  const n = recs.length, tot = f => recs.reduce((t, r) => t + (f(r) || 0), 0), all = k => recs.flatMap(r => r[k] || []);
  const ratio = (a, b) => b ? a / b * 100 : null, mid = a => a.length >= 5 ? median(a) : null;     // a median needs 5 salvos
  const shells = tot(r => r.shells), withDamage = recs.filter(r => r.damage != null);
  const taken = [0, 1, 2].map(i => tot(r => r.taken && r.taken[i])), takenN = taken[0] + taken[1] + taken[2];
  const ap = [0, 1, 2].map(i => [0, 1, 2].map(j => tot(r => r.ap && r.ap[i] && r.ap[i][j])));
  const apN = ap.reduce((t, g) => t + g[0] + g[1] + g[2], 0), apBroad = ap[2][0] + ap[2][1] + ap[2][2];
  const steady = all('steady'), turn = all('turn'), push = recs.filter(r => r.push != null), nearN = tot(r => r.nearN);
  return {
    n, winRate: ratio(recs.filter(r => r.result === 'win').length, recs.filter(r => r.result != null).length),   // left before the end: no result
    damage: withDamage.length ? tot(r => r.damage) / withDamage.length : null, survived: ratio(recs.filter(r => r.survived).length, n),
    salvos: tot(r => r.salvos), shells, hitRate: ratio(tot(r => r.hits), shells),
    range: [0, 1, 2, 3].map(i => { const s = tot(r => r.range && r.range[i] && r.range[i][0]), h = tot(r => r.range && r.range[i] && r.range[i][1]); return { shells: s, hits: h, rate: ratio(h, s) }; }),
    lead: mid(all('lead')), miss: mid(all('miss')),
    reviewed: steady.length + turn.length, turnShare: ratio(turn.length, steady.length + turn.length),
    steady: mid(steady), turning: mid(turn), inside: mid(all('inside')),
    takenPer: n ? takenN / n : null, angled: ratio(taken[0], takenN), broad: ratio(taken[2], takenN),
    apDamaging: ratio(ap[0][0] + ap[1][0] + ap[2][0], apN), apBroadDamaging: ratio(ap[2][0], apBroad),
    incBroad: ratio(tot(r => r.incBroad), tot(r => r.inc)),
    near: nearN ? tot(r => r.near) / nearN : null, cover: ratio(tot(r => r.cover), tot(r => r.coverN)),
    push: push.length ? push.reduce((t, r) => t + r.push, 0) / push.length : null,
  };
}
// Rolling windows back from `now` (ms), like the player card's periods.
function trendPeriods(recs, now) {
  return TREND_PERIODS.map(([days, label]) => ({ label, days, s: trendStats(days ? recs.filter(r => now - Date.parse(r.date) <= days * DAY) : recs) }));
}
// Local calendar days: 'YYYY-MM-DD' -> stats, newest first.
function trendDays(recs) {
  const by = new Map();
  for (const r of recs) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(r.date || '')) continue;      // the engine keeps the raw text when it cannot read a date
    const k = r.date.slice(0, 10);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  return new Map([...by.keys()].sort().reverse().map(k => [k, trendStats(by.get(k))]));
}
// The local calendar day `offset` days from `now`, as 'YYYY-MM-DD'.
function localDay(offset, now) {
  const d = new Date(now); d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const dayLabel = (key, long) => new Date(key + 'T12:00:00').toLocaleDateString('en-US', long ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' });

if (typeof module === 'object' && module.exports) {
  module.exports = { HOUR, DAY, PR_BANDS, WR_STEPS, CORE, Z, core, add, sub, derive, bandOf, wrBand, ymd, ymdDate, ymdLabel, parseExpected, prFrom, normDays, defaultBase, recentModel, landBetween,
    TREND_PERIODS, median, trendStats, trendPeriods, trendDays, localDay, dayLabel };
}
