/* =====================================================================
   Deck Log calculations: Personal Rating, per-battle averages, daily
   history and session baselines. No page, network or storage access, so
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

if (typeof module === 'object' && module.exports) {
  module.exports = { HOUR, DAY, PR_BANDS, WR_STEPS, CORE, Z, core, add, sub, derive, bandOf, wrBand, ymd, ymdDate, ymdLabel, parseExpected, prFrom, normDays, defaultBase, recentModel };
}
