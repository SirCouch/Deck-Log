/* =====================================================================
   Deck Log calculations: Personal Rating, per-battle averages, daily
   history, session baselines and line of sight across the battle map.
   No page, network or storage access, so
   the tests load this same file in Node (see the end).
   ===================================================================== */
'use strict';

const HOUR = 3600e3, DAY = 24 * HOUR;
const PR_BANDS = [
  { min: 0,    name: 'Bad',           c: '#FE0E00', ink: '#000' },      // black: white on this red is 4.0 to 1
  { min: 750,  name: 'Below average', c: '#FE7903', ink: '#000' },
  { min: 1100, name: 'Average',       c: '#FFC71F', ink: '#000' },
  { min: 1350, name: 'Good',          c: '#44B300', ink: '#000' },
  { min: 1550, name: 'Very good',     c: '#318000', ink: '#fff' },
  { min: 1750, name: 'Great',         c: '#02C9B3', ink: '#000' },
  { min: 2100, name: 'Unicum',        c: '#D042F3', ink: '#000' },
  { min: 2450, name: 'Super unicum',  c: '#A00DC5', ink: '#fff' },
];
const WR_STEPS = [0, 47, 49, 52, 54, 56, 60, 65];

// Battle totals travel as [battles, wins, damage, frags, xp, survived]. Totals of recorded battles go on with
// [won, lost, no result] (battleTotals): their wins hold the part of a win that a battle with no result counts
// as, which is right for a win rate and wrong as a number of wins.
const CORE = ['battles', 'wins', 'damage_dealt', 'frags', 'xp', 'survived_battles'];
const Z = () => [0, 0, 0, 0, 0, 0];
const core = o => o ? CORE.map(k => +o[k] || 0) : Z();
const add = (a, b) => { for (let i = 0; i < b.length; i++) a[i] = (a[i] || 0) + b[i]; return a; };
const sub = (a, b) => a.map((v, i) => v - ((b && b[i]) || 0));

// w, l and open are how many were won, lost and have no result; from Wargaming's totals a draw is among the lost.
function derive(s) {
  const b = s[0];
  if (!b) return { b: 0 };
  const deaths = b - s[5], own = s.length > 6;
  return { b, w: own ? s[6] : s[1], l: own ? s[7] : b - s[1], open: own ? s[8] : 0, wr: s[1] / b * 100, dmg: s[2] / b, fr: s[3] / b, xp: s[4] / b, sv: s[5] / b * 100, kd: deaths > 0 ? s[3] / deaths : null };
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
  const s = prSplit(expected, items);
  return s ? s.pr : null;
}
// The same with its three parts: { pr, d, f, w }, the points from damage, kills and wins; null as prFrom.
function prSplit(expected, items) {
  if (!expected) return null;
  let eD = 0, eF = 0, eW = 0, aD = 0, aF = 0, aW = 0;
  for (const it of items) {
    const e = expected.get(it.id), b = it.s[0];
    if (!e || !b) continue;
    eD += e[0] * b; eF += e[1] * b; eW += e[2] * b;
    aW += it.s[1]; aD += it.s[2]; aF += it.s[3];
  }
  if (!eD || !eF || !eW) return null;
  const d = 700 * Math.max(0, (aD / eD - 0.4) / 0.6);
  const f = 300 * Math.max(0, (aF / eF - 0.1) / 0.9);
  const w = 150 * Math.max(0, (aW / eW - 0.7) / 0.3);
  return { pr: d + f + w, d, f, w };
}

/* ---------- recorded battles added up: one rule for every screen ---------- */
// Formats 3 and 4 called a battle that was still running when the recording stopped a draw (winner -2;
// a real draw is -1). -> the battle's meta with no result then, as newer formats have it, else as it is.
const openMeta = m => (m && m.result === 'draw' && m.winner < -1 ? Object.assign({}, m, { result: null, winner: null }) : m);
// A battle has no result when the player left it, nearly always after being sunk, and the replay read did not have the result yet
// (the game adds it to the file when the battle ends, if it is still running; the app then reads the battle again, rpLate).
// Leaving those out drops a player's worst battles, and calling them lost counts some the team went on
// to win, so each counts as the part of a win it is worth on average. 0.35 is how often the team of a
// player who was sunk won: 1,062 of 3,003 other players in 196 Random battles. A ship still afloat says
// nothing either way.
const OPEN_WIN = { sunk: 0.35, afloat: 0.5 };

// A battle read again (another engine, corrected parser data, the result added to its replay) replaces the stored reading only
// when that loses nothing the replay can vouch for. old: the stored summary; neu: the new one (format 12 or later), which carries
// what the replay itself recorded of the figures its results screen gives: the kill feed (deaths), the recorder's damage as
// their client counted it (meta.dc) and the winner as the battle announced it (meta.bw). -> '' when the new reading may take
// the old one's place, else what it would change, in words. The new one may when it changes none of the players, their kills
// and damage or the result; else only when it agrees with the replay's record better than the old one: parser data with two
// names swapped moves one figure into another's place, and the engine refuses (check_evidence) only what is far out.
function readingKeep(old, neu) {
  const om = openMeta(old.meta || {}), nm = neu.meta || {}, P = new Map((neu.players || []).map(p => [p.e, p]));
  const lost = (old.players || []).filter(p => !P.has(p.e)).length;
  if (lost) return `${lost === 1 ? 'a player' : `${lost} players`} fewer`;
  const both = (old.players || []).filter(p => p.res), gone = both.filter(p => !P.get(p.e).res).length;
  if (gone) return `the results of ${gone === 1 ? 'a player' : `${gone} players`} lost`;
  const kills = both.filter(p => p.res.kills !== P.get(p.e).res.kills).length, dmg = both.filter(p => p.res.dmg !== P.get(p.e).res.dmg).length;
  const result = !!om.result && om.result !== nm.result;
  if (!kills && !dmg && !result) return '';
  const team = new Map((neu.players || []).map(p => [p.e, p.team])), sank = new Map(), ended = nm.ended != null;
  for (const d of neu.deaths || []) if (team.has(d[1]) && team.has(d[2]) && team.get(d[1]) !== team.get(d[2])) sank.set(d[2], (sank.get(d[2]) || 0) + 1);
  const said = typeof nm.bw === 'number' && nm.bw >= -1 ? (nm.bw === nm.myTeam ? 'win' : nm.bw < 0 ? 'draw' : 'loss') : null;
  const misses = (s, m) => {
    let n = 0;
    for (const p of s.players || []) {
      if (!p.res) continue;
      const f = sank.get(p.e) || 0;
      if (p.res.kills < f || (ended && p.res.kills !== f)) n++;
      if (p.e === nm.me && typeof nm.dc === 'number' && nm.dc >= 1000 && (p.res.dmg < nm.dc * 0.98 - 500 || (ended && p.res.dmg > nm.dc * 1.02 + 500))) n++;
    }
    return n + (said && m.result && m.result !== said ? 1 : 0);
  };
  if (misses(old, om) > misses(neu, nm)) return '';
  const say = (n, what) => `the ${what} of ${n === 1 ? 'a player' : `${n} players`}`;
  return [kills && say(kills, 'kills'), dmg && say(dmg, 'damage'), result && 'the result'].filter(Boolean).join(', ');
}
const winShare = b => (b.result ? (b.result === 'win' ? 1 : 0) : b.survived ? OPEN_WIN.afloat : OPEN_WIN.sunk);
// One recorded battle, { result, survived, damage, kills }, as totals.
const battleTotals = r => [1, winShare(r), +r.damage || 0, +r.kills || 0, 0, r.survived ? 1 : 0, r.result === 'win' ? 1 : 0, r.result === 'loss' ? 1 : 0, r.result ? 0 : 1];
// battles: [{ ship (id), result, survived, damage, kills, rated }]. -> { n, w, l, open, wr, pr }: how many,
// won, lost and with no result; the win rate (null when no battle has a result); and prSplit of the Random
// and Ranked ones (rated not false or 0), pooled by ship as the player card pools them. Every figure of
// PR or win rate from replays comes from here or, for a card, from battleTotals.
function battleSum(battles, expected) {
  const by = new Map(), t = { n: battles.length, w: 0, l: 0, open: 0, wr: null, pr: null, rated: 0, unrated: 0 };
  let wins = 0;
  for (const b of battles) {
    const share = winShare(b), isRated = b.rated !== false && b.rated !== 0;
    wins += share;
    if (isRated) t.rated++; else t.unrated++;
    if (!b.result) t.open++; else if (b.result === 'win') t.w++; else if (b.result === 'loss') t.l++;
    if (!isRated || b.ship == null || b.damage == null) continue;
    const s = by.get(b.ship) || [0, 0, 0, 0];
    s[0]++; s[1] += share; s[2] += b.damage; s[3] += b.kills || 0;
    by.set(b.ship, s);
  }
  if (t.n > t.open) t.wr = wins / t.n * 100;
  t.pr = prSplit(expected, [...by].map(([id, s]) => ({ id, s })));
  return t;
}
function unratedSay(unrated, ratedN, allModes) {
  if (!(unrated > 0)) return '';
  const u = `${unrated} unrated battle${unrated === 1 ? '' : 's'}`;
  if (!(ratedN > 0)) return `${u} (Co-op, Operations or other modes): PR and MC apply only to Random and Ranked battles.`;
  return allModes
    ? `Win rate, damage and kills include ${u}; PR and MC count only the ${ratedN} Random and Ranked battle${ratedN === 1 ? '' : 's'}.`
    : `${u} left out of win rate, averages, PR and MC.`;
}

/* ---------- Deck Rating: a rating in the manner of WN8, the player's own performance first ---------- */
// Beyond CORE, the rating reads four more per-ship totals from Wargaming: [battles they were counted
// in, spotting damage, potential damage (shells and torpedoes), capture and defence points]. The game
// has counted spotting and potential damage only since version 0.5.12, hence the battle count.
const RATE = ['battles_since_512', 'damage_scouting', 'art_agro', 'torpedo_agro', 'capture_points', 'dropped_capture_points'];
const rate = o => o ? [+o.battles_since_512 || 0, +o.damage_scouting || 0, (+o.art_agro || 0) + (+o.torpedo_agro || 0), (+o.capture_points || 0) + (+o.dropped_capture_points || 0)] : [0, 0, 0, 0];
// The battles an item's extra totals cover: 0 when it has none (an old cache, a replay card).
function rateBattles(it) {
  const r = it && it.r, b = it && it.s ? it.s[0] : 0;
  if (!r || !b || !(r[1] || r[2] || r[3])) return 0;
  return r[0] > 0 ? Math.min(r[0], b) : b;
}
// WoWS Numbers publishes expected damage, kills and win rate per ship, nothing for the other three, so
// Deck Log gathers its own from the accounts it looks up. sample: Map ship id -> [accounts, battles,
// spotting, potential, objective points, capped battle weight]. ships: one account's [{ id, s, r }].
// Per-account weight is capped at SAMPLE_CAP battles so a single 2,000-battle specialist (or the user's
// own main ship) cannot dominate a 5-account ship benchmark.
const SAMPLE_CAP = 200;
function sampleAdd(sample, ships) {
  for (const it of ships || []) {
    const b = rateBattles(it);
    if (!b) continue;
    const a = sample.get(it.id) || [0, 0, 0, 0, 0, 0], hadW = a.length > 5 ? a[5] : a[1];
    const w = Math.min(b, SAMPLE_CAP), scale = w / b;
    a[0]++; a[1] += b; a[2] += it.r[1] * scale; a[3] += it.r[2] * scale; a[4] += it.r[3] * scale; a[5] = hadW + w;
    sample.set(it.id, a);
  }
  return sample;
}
// -> Map ship id -> [spotting, potential, objective points] per battle, for ships seen on enough accounts.
function sampleExpected(sample, minAccounts = 5, minBattles = 100) {
  const out = new Map();
  for (const [id, a] of sample || []) {
    const w = a.length > 5 && a[5] > 0 ? a[5] : a[1];
    if (a[0] >= minAccounts && a[1] >= minBattles && w > 0) out.set(id, [a[2] / w, a[3] / w, a[4] / w]);
  }
  return out;
}
// [label, points at the ship's average, the share of the average that scores nothing]
const DR_PARTS = [['Damage', 550, 0.4], ['Kills', 190, 0.1], ['Win rate', 100, 0.7], ['Spotting damage', 110, 0], ['Potential damage', 90, 0], ['Capture and defence', 110, 0]];
// items: [{ id, s, r }] as for prFrom, with the extra totals in r. Each part is the player's total
// against what the average player would have in the same ships over the same battles, as in PR; an
// average player scores 1150, so the PR colour bands apply. Damage, kills and win rate use the WoWS
// Numbers averages; the win rate is under a tenth of an average score (PR gives it 13%, WN8 about 9%)
// and stops counting at 1.8 times its average part, as in WN8. The other three use `extra` (sampleExpected) and weigh in by the share of the battles
// they are known for, so the rating leans on them more as the sample grows. They stop counting at
// three times the average. -> { total, parts: [{ label, pts, avg }], cover: 0-1 } or null.
function drFrom(expected, extra, items) {
  if (!expected) return null;
  let eD = 0, eF = 0, eW = 0, aD = 0, aF = 0, aW = 0, all = 0, known = 0;
  const eX = [0, 0, 0], aX = [0, 0, 0];
  for (const it of items || []) {
    const e = expected.get(it.id), b = it.s[0];
    if (!e || !b) continue;
    eD += e[0] * b; eF += e[1] * b; eW += e[2] * b; aW += it.s[1]; aD += it.s[2]; aF += it.s[3]; all += b;
    const x = extra && extra.get(it.id), rb = rateBattles(it);
    if (!x || !rb) continue;
    known += rb;
    for (let k = 0; k < 3; k++) { eX[k] += x[k] * rb; aX[k] += it.r[k + 1]; }
  }
  if (!eD || !eF || !eW) return null;
  const cover = known / all, norm = (a, e, floor) => Math.max(0, (a / e - floor) / (1 - floor));
  const raw = [[norm(aD, eD, 0.4), 1], [norm(aF, eF, 0.1), 1], [Math.min(1.8, norm(aW, eW, 0.7)), 1]].concat(eX.map((e, k) => (e > 0 ? [Math.min(3, aX[k] / e), cover] : [0, 0])));
  const weight = raw.reduce((t, x, k) => t + DR_PARTS[k][1] * x[1], 0), parts = [];
  raw.forEach((x, k) => { if (x[1] > 0) parts.push({ label: DR_PARTS[k][0], pts: 1150 * DR_PARTS[k][1] * x[1] * x[0] / weight, avg: 1150 * DR_PARTS[k][1] * x[1] / weight }); });
  return { total: parts.reduce((t, p) => t + p.pts, 0), parts, cover };
}

/* ---------- daily history and sessions ---------- */
// Wargaming's API gives a player's totals as they are now and nothing about past days: account/statsbydate, which
// did, answers METHOD_NOT_FOUND on every server (found on 19 December 2026). So the history is Deck Log's own, made
// of readings: the career totals each time the player is loaded.
// hist: { days: [{date, s}] oldest first, spans: [[from, to]] }. A day holds the totals at its end; a span is a
// stretch of days for which those are known. Histories saved while Wargaming still gave the days have the same shape.
const ymdAt = ms => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
const ymdNext = s => new Date(ymdDate(s).getTime() + DAY).toISOString().slice(0, 10).replace(/-/g, '');
// Days and a stretch of days added to a history. A fresh day replaces a stored one of the same date.
function mergeHistory(hist, days, span) {
  const by = new Map();
  for (const d of (hist && hist.days) || []) by.set(d.date, d.s);
  for (const d of days || []) by.set(d.date, d.s);
  const spans = [];
  for (const sp of ((hist && hist.spans) || []).concat(span ? [span] : []).map(x => x.slice()).sort((a, b) => a[0] < b[0] ? -1 : 1)) {
    const last = spans[spans.length - 1];
    if (last && sp[0] <= ymdNext(last[1])) { if (sp[1] > last[1]) last[1] = sp[1]; } else spans.push(sp);
  }
  return { days: [...by].map(([date, s]) => ({ date, s })).sort((a, b) => a.date < b.date ? -1 : 1), spans };
}
// One reading added to a history: s the career totals, at when they were read, last the player's last battle (ms, or 0
// when not known). Nothing was played after that battle, so the totals stood from its day to the day of the reading,
// and the battles go on its day however much later Deck Log looked. A reading of no battles at all, or of fewer than a
// day already has (an older answer come late), says nothing about any day and changes nothing.
function addReading(hist, { s, at, last }) {
  const h = { days: (hist && hist.days) || [], spans: (hist && hist.spans) || [] };
  if (!(s[0] > 0) || h.days.some(d => d.s[0] > s[0])) return h;
  let floor = '', latest = '';
  for (const d of h.days) {
    if (d.date > latest) latest = d.date;
    if (d.s[0] < s[0] && d.date > floor) floor = d.date;
  }
  const rawTo = ymdAt(at), lastDay = last > 0 ? ymdAt(last) : '';
  let from = last > 0 && last < at ? lastDay : rawTo;
  if (latest && rawTo < latest) from = lastDay && lastDay >= latest ? lastDay : latest;
  if (floor && from < floor) from = lastDay && lastDay >= floor ? lastDay : floor;
  const to = rawTo < from ? from : rawTo;
  return mergeHistory({ days: h.days.filter(d => d.date < from || d.s[0] < s[0]), spans: h.spans }, [{ date: from, s: s.slice() }], [from, to]);
}
// The days from before there were readings, from the snapshots of a player's totals kept for sessions ([{ t, tot }]),
// each a reading of the day it was taken. Days the history has already stay as they are. A snapshot adds up the ships
// listed; gap is what the career has beyond them.
function historyFromSnaps(hist, snaps, gap) {
  const had = (hist && hist.spans) || [], old = snaps.filter(x => x.tot[0] > 0).sort((a, b) => a.t - b.t).reduce((h, x) => addReading(h, { s: add(gap.slice(), x.tot), at: x.t, last: 0 }), null) || { days: [], spans: [] };
  const days = old.days.filter(d => !had.some(x => x[0] <= d.date && d.date <= x[1]));
  return mergeHistory({ days, spans: old.spans.concat(had) }, hist && hist.days, null);
}
// The session starts after the most recent gap of 4+ hours between snapshots.
function defaultBase(bases, now) {
  const times = bases.map(b => b.t).concat(now);
  for (let i = times.length - 1; i > 0; i--) if (times[i] - times[i - 1] >= 4 * HOUR) return bases[i - 1];
  return bases[0];
}
// Battles per day and totals over the periods below, from daily snapshots plus the current totals.
// Each period carries `before`, the totals when it began, so it can be compared with everything
// played earlier. With p.spans (see mergeHistory) a period is left out when the history has a hole
// between its starting point and the day it should start on.
const RECENT_PERIODS = [[1, 'Recent'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [180, 'Last 180 days']];
function recentModel(p) {
  const days = p.days || [], cur = p.totals, today = ymd(0);
  const acts = new Map();
  const put = (date, s) => { if (s[0] > 0) acts.set(date, acts.has(date) ? add(acts.get(date), s) : s.slice()); };
  for (let i = 1; i < days.length; i++) put(days[i].date, sub(days[i].s, days[i - 1].s));
  const last = days[days.length - 1];
  if (last) put(last.date >= today ? last.date : today, sub(cur, last.s));
  const baseAt = n => {
    const t = ymd(-n); let hit = null;
    for (const d of days) if (d.date <= t) hit = d;
    if (!hit || !p.spans) return hit;
    const sp = p.spans.find(x => x[0] <= t && t <= x[1]);
    return sp && hit.date >= sp[0] ? hit : null;
  };
  const periods = [];
  for (const [n, label] of RECENT_PERIODS) {
    const b = baseAt(n);
    if (b && cur[0] >= b.s[0]) periods.push({ label, days: n, from: b.date, s: sub(cur, b.s), before: b.s });
  }
  if (days.length && (!periods.length || days[0].date < periods[periods.length - 1].from)) {
    periods.push({ label: 'Since ' + ymdLabel(days[0].date), from: days[0].date, s: sub(cur, days[0].s), before: days[0].s });
  }
  return { acts, periods, days };
}
// The same model from battles recorded in replays, with no Wargaming history involved.
// recs: [{ date: 'YYYY-MM-DDTHH:MM:SS' local time, win (winShare), damage, kills, survived }]. Days are
// Wargaming's (UTC), so the two sources line up. A period is compared with the replays before it,
// and is left out when no replay is older than its first day (the replays do not reach back that
// far). XP is not counted: a replay holds it only when the player stayed for the results.
function replayModel(recs, now = Date.now()) {
  const key = ms => new Date(ms).toISOString().slice(0, 10).replace(/-/g, ''), acts = new Map(), rows = [];
  for (const r of recs) {
    const ms = Date.parse(r.date);
    if (!Number.isFinite(ms)) continue;
    const s = battleTotals(r), date = key(ms);
    rows.push({ date, s, ship: r.ship });
    acts.set(date, acts.has(date) ? add(acts.get(date), s) : s.slice());
  }
  if (!rows.length) return { acts, periods: [], days: [], replay: true };
  rows.sort((a, b) => a.date < b.date ? -1 : 1);
  const total = rows.reduce((t, r) => add(t, r.s), Z()), first = rows[0].date, periods = [];
  const byShip = list => { const m = new Map(); for (const r of list) if (r.ship != null) m.set(r.ship, add(m.get(r.ship) || Z(), r.s)); return m; };
  for (const [n, label] of RECENT_PERIODS) {
    const from = key(now - n * DAY);                     // the period is every day after this one
    if (first > from) continue;
    const inP = rows.filter(r => r.date > from), befP = rows.filter(r => r.date <= from);
    const s = inP.reduce((t, r) => add(t, r.s), Z()), usual = shipUsual([...byShip(inP)].map(([id, st]) => ({ id, s: st })), byShip(befP));
    periods.push({ label, days: n, from, s, before: sub(total, s), usual });
  }
  periods.push({ label: 'All replays', from: first, s: total, before: null });
  // the plot treats the first entry as the day before battles are known
  return { acts, periods, days: [{ date: key(ymdDate(first).getTime() - DAY), s: Z() }], replay: true };
}
// A player card counted from replays alone, in the shape fetchPlayer returns: totals, per-ship totals
// (all, solo, division), the extras the ship breakdown shows, and records. battles: [{ date, ship, win (winShare),
// damage, kills, survived, div, shells, hits }]. XP stays zero: a replay has it only now and then.
function replayCard(battles) {
  const by = new Map(), totals = Z();
  let last = 0, topDmg = null, topKills = null;
  for (const r of battles) {
    const ms = Date.parse(r.date), at = Number.isFinite(ms) ? Math.round(ms / 1000) : 0;
    const s = battleTotals(r);
    if (!by.has(r.ship)) by.set(r.ship, { id: r.ship, last: 0, all: Z(), solo: Z(), div: Z(), x: [0, 0, 0, 0, 0, 0, 0, 0] });
    const g = by.get(r.ship);
    add(g.all, s); add(r.div ? g.div : g.solo, s); add(totals, s);
    g.last = Math.max(g.last, at); last = Math.max(last, at);
    g.x[1] = Math.max(g.x[1], s[2]); g.x[2] = Math.max(g.x[2], s[3]);
    g.x[4] += +r.hits || 0; g.x[5] += +r.shells || 0;
    if (!topDmg || s[2] > topDmg[1]) topDmg = ['Most damage', s[2], r.ship];
    if (!topKills || s[3] > topKills[1]) topKills = ['Most kills', s[3], r.ship];
  }
  return { totals, ships: [...by.values()], last, records: [topDmg, topKills].filter(r => r && r[1]) };
}
// How each period of a model (recentModel, replayModel) compares with the battles before it, per measure: { diff, was,
// dir, blind }, null where the period has fewer than `min` battles or nothing came before it. dir is 1 (better) or -1
// (worse) only when chance alone would seldom give such a difference, else 0. Only days' totals are known here, so days
// are what is counted: how much their averages differ, and how alike the battles of one day are (LIKE_AT), tells how far
// a period can be off by luck. A win or a survival is a yes or a no, which says by itself how much battles differ. blind:
// too few days to tell. Every mark of the table is tested together (holmTest), as in Targets & compare.
const CHANGE_KEYS = [['wr', 1, true], ['dmg', 2], ['fr', 3], ['xp', 4], ['sv', 5, true]];      // the figure, its place in the totals, and whether it is a share
// Direct standardization baseline for a period's ship mix: given rows [{ id, s }] played in the period and priorByShip
// (Map shipId -> prior totals before the period), returns what the player usually scores in this exact mix of ships
// (null when prior history covers under 80% of the period's battles, so novel ships are not extrapolated blindly).
function shipUsual(rows, priorByShip) {
  if (!rows || !rows.length || !priorByShip) return null;
  const tot = Z();
  let totalB = 0, coveredB = 0;
  for (const r of rows) {
    const n = r && r.s ? r.s[0] : 0;
    if (!(n > 0)) continue;
    totalB += n;
    const prior = priorByShip.get(r.id);
    if (!prior || !(prior[0] > 0)) continue;
    coveredB += n;
    const scale = n / prior[0];
    for (let i = 0; i < 6; i++) tot[i] += prior[i] * scale;
  }
  return totalB > 0 && coveredB >= 0.8 * totalB ? derive(tot) : null;
}
function adjustMixChange(c, actual, usual) {
  if (!c || !usual || !usual.b) return c;
  for (const [k, , share] of CHANGE_KEYS) {
    const g = c[k];
    if (!g || !Number.isFinite(usual[k])) continue;
    const mixShift = usual[k] - g.was;
    if (Math.abs(mixShift) >= (share ? 1 : Math.max(1e-6, Math.abs(g.was) * 0.05))) g.usual = usual[k];
    if (g.dir !== 0) {
      const adjDiff = actual[k] - usual[k];
      if (Math.sign(adjDiff) !== g.dir || Math.abs(adjDiff) < 0.5 * Math.abs(g.diff)) { g.dir = 0; g.mixed = true; }
    }
  }
  return c;
}
function periodChanges(m, min = 10) {
  const days = [...m.acts].filter(d => d[1][0] > 0), tests = [], alike = l => l.reduce((t, n) => t + n * n, 0) / l.reduce((t, n) => t + n, 0);
  const pairs = [];
  const out = m.periods.map(p => {
    const a = derive(p.s), b = derive(p.before || Z()), c = {}, isIn = d => d[0] > p.from, sets = [days.filter(isIn), days.filter(d => !isIn(d))];
    const size = sets.map(l => (l.length ? alike(l.map(d => d[1][0])) : 0)), same = [Math.min(a.b, size[0] || a.b), Math.min(b.b, size[1] || size[0] || 1)];      // battles of the same day as a battle, itself included
    for (const [k, i, share] of CHANGE_KEYS) {
      if (!(a.b >= min) || !(b.b >= SPREAD_MIN)) { c[k] = null; continue; }
      const g = c[k] = { diff: a[k] - b[k], was: b[k], dir: 0, blind: false };
      const q = share ? (p.s[i] + (p.before ? p.before[i] : 0)) / (a.b + b.b) : 0;
      const S = daySpread(sets.map(l => l.map(d => [d[1][0], d[1][i]])), share ? q * (1 - q) : 0);
      if (!S) { if (Math.abs(g.diff) > 1e-12) { g.p = 0; tests.push(g); } continue; }
      if (S.df < DAYS_MIN) { g.blind = true; continue; }
      const vs = S.vars.map((v, j) => v * ((1 + LIKE_AT[j] * (same[0] - 1)) / a.b + (1 + LIKE_AT[j] * (same[1] - 1)) / b.b));
      g.p = chanceOf(Math.abs(g.diff) / (share ? 100 : 1), vs, S.w, share ? a.b - 1 : S.df);
      tests.push(g);
    }
    if (p.usual) pairs.push([c, a, p.usual]);
    return c;
  });
  holmTest(tests, g => { g.dir = Math.sign(g.diff); });
  for (const [c, a, usual] of pairs) adjustMixChange(c, a, usual);
  return out;
}
// How much battles differ, from the days of one or more sets, each day [battles, their total]: { vars (the variance of
// one battle for each of LIKE_AT), w (how well each fits, adding up to 1), df (days, less one for each set) }. known: that
// variance when it is known beforehand. null when the days are all alike. A set's own average is taken out first.
function daySpread(sets, known) {
  let df = 0;
  const fits = LIKE_AT.map(rho => {
    let sum = 0, det = 0; df = 0;
    for (const days of sets) {
      let a = 0, b = 0;
      for (const [n, t] of days) { const v = (1 + (n - 1) * rho) / n; a += t / n / v; b += 1 / v; det += Math.log(v); }
      if (!days.length) continue;
      for (const [n, t] of days) sum += (t / n - a / b) ** 2 * n / (1 + (n - 1) * rho);
      det += Math.log(b); df += days.length - 1;
    }
    return { v: known || (df ? sum / df : 0), fit: -(det + (known ? sum / known : df * Math.log(sum || 1))) / 2 };
  });
  if (!known && !(fits[0].v > 1e-18) && df >= DAYS_MIN) return null;
  const top = Math.max(...fits.map(x => x.fit)), w = fits.map(x => Math.exp(x.fit - top)), all = w.reduce((t, v) => t + v, 0);
  return { vars: fits.map(x => x.v), w: w.map(v => v / all), df };
}
// Holm's test over several comparisons, each with its p: clear(g) is called for those that differ by more than chance,
// so that even one false mark among all of them is a chance of about 1 in 20.
function holmTest(list, clear) {
  const order = list.slice().sort((x, y) => x.p - y.p);
  for (let k = 0; k < order.length && order[k].p <= 0.05 / (order.length - k); k++) clear(order[k]);
}

/* ---------- the player tab's small figures ---------- */
// Where a rating sits on the eight-band scale, 0 to 100: each band takes an eighth, whatever its width
// in points, and the top band runs to 3000.
function bandPos(v) {
  if (!Number.isFinite(v)) return 0;
  const i = bandOf(Math.max(0, v)), lo = PR_BANDS[i].min, hi = i < 7 ? PR_BANDS[i + 1].min : 3000;
  return (i + Math.max(0, Math.min(1, (v - lo) / (hi - lo)))) / 8 * 100;
}
// Two players' figures side by side: each bar's length against the larger, and who leads by how much.
// null when neither has a figure. lower says a smaller figure is the better one.
function pairBar(a, b, lower) {
  const ok = v => typeof v === 'number' && Number.isFinite(v);
  if (!ok(a) && !ok(b)) return null;
  const max = Math.max(ok(a) ? Math.abs(a) : 0, ok(b) ? Math.abs(b) : 0) || 1;
  const lead = !ok(a) || !ok(b) || a === b ? '' : (a > b) !== !!lower ? 'a' : 'b';
  return { a: ok(a) ? Math.abs(a) / max * 100 : 0, b: ok(b) ? Math.abs(b) / max * 100 : 0, lead, diff: lead ? Math.abs(a - b) : 0 };
}
// A figure against the server's average for it, as two widths in %: the average always sits at 62, so
// one well above it still fits; the player's is cut at 100. Null without an average to set it against.
function vsBar(mine, avg) {
  if (!(avg > 0) || !Number.isFinite(mine)) return null;
  return { mine: Math.max(0, Math.min(100, 62 * mine / avg)), avg: 62 };
}
// How much of a session one ship took, in words. rows: [{ name, b }] for every ship of the session,
// i: the one meant. "A third of the battles, tied with Gearing for the most played."
const SHARE_WORDS = [[3, 4, 'Three quarters of the battles'], [2, 3, 'Two thirds of the battles'], [1, 2, 'Half the battles'], [1, 3, 'A third of the battles'], [1, 4, 'A quarter of the battles']];
function sessionShare(rows, i) {
  const me = rows[i], all = rows.reduce((t, r) => t + r.b, 0);
  if (!me || !(me.b > 0)) return '';
  if (me.b === all) return all === 1 ? 'The only battle so far.' : 'Every battle so far.';
  const w = SHARE_WORDS.find(([n, d]) => me.b * d === all * n);
  let s = w ? w[2] : `${me.b} of the ${all} battles`;
  const top = Math.max(...rows.map(r => r.b));
  if (me.b === top) {
    const tied = rows.filter((r, j) => j !== i && r.b === top).map(r => r.name);
    s += !tied.length ? ', the most played' : `, tied with ${tied.length === 1 ? tied[0] : tied.length === 2 ? tied.join(' and ') : `${tied.length} others`} for the most played`;
  }
  return s + '.';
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
// and from version 5, for the Targets view:
//   ship, rated     the ship's id; 1 for a Random or Ranked battle (Personal Rating counts only those)
//   up, sk          the upgrade in each slot ('' empty) and the captain skills, or null when not recorded
//   alive           seconds from the start until sunk, or to the end
//   vol, t1st, sh5, idle, rband    from gunTempo: volleys, first shot, shells in the first five minutes,
//                   time waited beyond 30 s between volleys, [AP shells, AP hits, HE shells, HE hits] per RBANDS
//   rib, rdF, heals from resultBits: ribbons, fire and flooding taken, repair parties used and carried
// Per-salvo values are kept so a period's typical value is the median of all its salvos.
const TREND_PERIODS = [[1, 'Last 24 hours'], [7, 'Last 7 days'], [14, 'Last 14 days'], [30, 'Last 30 days'], [0, 'All analysed battles']];
const median = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// The range bands of the Targets view, km, and its volleys: salvos less than VOLLEY_GAP s after the one
// before are one volley, the turrets of one broadside firing a moment apart.
const RBANDS = [[0, 14], [14, 18], [18, 22], [22, Infinity]];
const VOLLEY_GAP = 2.5;
// One ship's main-battery fire in a battle: salvos { t, n, hits, ap, rng (m) } and the battle's start (s).
// -> { vol, t1st (s from the start to the first volley, null when it never fired), sh5 (shells in the
// first five minutes), idle (s waited beyond 30 s between volleys), rband ([AP shells, AP hits, HE shells,
// HE hits] per band; salvos with no range are left out) }.
function gunTempo(salvos, start) {
  const S = salvos.slice().sort((a, b) => a.t - b.t), vols = [], rband = RBANDS.map(() => [0, 0, 0, 0]);
  let last = -Infinity, sh5 = 0;
  for (const s of S) {
    if (s.t - last > VOLLEY_GAP) vols.push(s.t);
    last = s.t;
    if (s.t - start < 300) sh5 += s.n || 0;
    if (s.rng == null) continue;
    const i = RBANDS.findIndex(([lo, hi]) => s.rng / 1000 >= lo && s.rng / 1000 < hi);
    if (i < 0) continue;
    const j = s.ap ? 0 : 2;
    rband[i][j] += s.n || 0; rband[i][j + 1] += s.hits || 0;
  }
  let idle = 0;
  for (let i = 1; i < vols.length; i++) idle += Math.max(0, vols[i] - vols[i - 1] - 30);
  return { vol: vols.length, t1st: vols.length ? Math.round(vols[0] - start) : null, sh5, idle: Math.round(idle), rband };
}
// From a player's results screen (p.res, format 5 on) and charges (p.cn, format 7 on), and the battle's
// consumables [t, ship, name, s]: rib [main-battery hits, penetrations, citadels, overpenetrations,
// ricochets], rdF [fire and flooding damage taken, all damage taken], heals [repair parties used,
// carried]. Each null when the summary does not have it; heals null too for a ship with no repair party.
function resultBits(p, cons) {
  const rib = p.res && p.res.rib, rd = p.res && p.res.rd, carried = p.cn && p.cn.regenCrew;
  return {
    rib: rib ? [rib.MAIN_CALIBER || 0, rib.MAIN_CALIBER_PENETRATION || 0, rib.CITADEL || 0, rib.MAIN_CALIBER_OVER_PENETRATION || 0, rib.MAIN_CALIBER_RICOCHET || 0] : null,
    rdF: rd ? [(rd.fire || 0) + (rd.flood || 0), Object.values(rd).reduce((t, v) => t + (+v || 0), 0)] : null,
    heals: carried > 0 ? [(cons || []).filter(c => c[1] === p.e && c[2] === 'regenCrew').length, carried] : null,
  };
}
// expected (parseExpected's map) is needed only for the Personal Rating, pr and its parts prD, prF, prW.
function trendStats(recs, expected) {
  const n = recs.length, tot = f => recs.reduce((t, r) => t + (f(r) || 0), 0), all = k => recs.flatMap(r => r[k] || []);
  const ratio = (a, b) => b ? a / b * 100 : null, mid = a => a.length >= 5 ? median(a) : null;     // a median needs 5 salvos
  const has = k => recs.filter(r => r[k] != null), mean = (list, f) => list.length ? list.reduce((t, r) => t + f(r), 0) / list.length : null;
  const sums = battleSum(recs, expected), pr = sums.pr;
  const timed = has('alive'), fired = recs.filter(r => r.vol > 0 && r.damage != null), ribs = has('rib'), healed = recs.filter(r => !r.survived && r.heals);
  const rb = RBANDS.map((_, i) => [0, 1, 2, 3].map(j => tot(r => r.rband && r.rband[i] && r.rband[i][j]))), bandShells = rb.reduce((t, b) => t + b[0] + b[2], 0);
  const rib = [0, 1, 2, 3, 4].map(i => tot(r => r.rib && r.rib[i]));
  const targets = {
    pr: pr ? pr.pr : null, prD: pr ? pr.d : null, prF: pr ? pr.f : null, prW: pr ? pr.w : null,
    frags: n ? tot(r => r.kills) / n : null,
    diedEarly: ratio(timed.filter(r => !r.survived && r.alive < 540).length, timed.length),
    volleys: mean(has('vol'), r => r.vol), dmgPerVolley: fired.length ? fired.reduce((t, r) => t + r.damage, 0) / fired.reduce((t, r) => t + r.vol, 0) : null,
    firstShot: median(has('t1st').map(r => r.t1st)), sh5: mean(has('sh5'), r => r.sh5), idle: mean(has('idle'), r => r.idle),
    heShare: ratio(rb.reduce((t, b) => t + b[2], 0), bandShells),
    rband: rb.map(([as, ah, hs, hh]) => ({ shells: as + hs, hits: ah + hh, rate: ratio(ah + hh, as + hs), apShells: as, apHits: ah, apRate: ratio(ah, as), heShells: hs, heHits: hh, heRate: ratio(hh, hs), share: ratio(as + hs, bandShells) })),
    citsPer: ribs.length ? rib[2] / ribs.length : null, penRate: ratio(rib[1], rib[0]), overpenRate: ratio(rib[3], rib[0]), ricRate: ratio(rib[4], rib[0]),
    fireIn: ratio(tot(r => r.rdF && r.rdF[0]), tot(r => r.rdF && r.rdF[1])),
    unusedHeals: mean(healed, r => Math.max(0, r.heals[1] - r.heals[0])),
  };
  const shells = tot(r => r.shells), withDamage = recs.filter(r => r.damage != null);
  const taken = [0, 1, 2].map(i => tot(r => r.taken && r.taken[i])), takenN = taken[0] + taken[1] + taken[2];
  const ap = [0, 1, 2].map(i => [0, 1, 2].map(j => tot(r => r.ap && r.ap[i] && r.ap[i][j])));
  const apN = ap.reduce((t, g) => t + g[0] + g[1] + g[2], 0), apBroad = ap[2][0] + ap[2][1] + ap[2][2];
  const steady = all('steady'), turn = all('turn'), push = recs.filter(r => r.push != null), nearN = tot(r => r.nearN);
  return {
    n, open: sums.open, winRate: sums.wr,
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
    ...targets,
  };
}
// Rolling windows back from `now` (ms), like the player card's periods.
function trendPeriods(recs, now) {
  return TREND_PERIODS.map(([days, label]) => ({ label, days, s: trendStats(days ? recs.filter(r => now - Date.parse(r.date) <= days * DAY) : recs) }));
}
// Local calendar days: 'YYYY-MM-DD' -> the records of that day.
function trendByDay(recs) {
  const by = new Map();
  for (const r of recs) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(r.date || '')) continue;      // the engine keeps the raw text when it cannot read a date
    const k = r.date.slice(0, 10);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  return by;
}
// Local calendar days: 'YYYY-MM-DD' -> stats, newest first.
function trendDays(recs) {
  const by = trendByDay(recs);
  return new Map([...by.keys()].sort().reverse().map(k => [k, trendStats(by.get(k))]));
}
// The local calendar day `offset` days from `now`, as 'YYYY-MM-DD'.
function localDay(offset, now) {
  const d = new Date(now); d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const dayLabel = (key, long) => new Date(key + 'T12:00:00').toLocaleDateString('en-US', long ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' });

/* ---------- targets: the trend measures against goals, for sets of battles side by side ---------- */
const TG_DASH = '–';
// How a measure's value and goal are written: [decimals a value is compared to its goal at, format].
const TG_FMT = {
  int: [0, v => fmtInt(v)], dec1: [1, v => v.toFixed(1)], dec2: [2, v => v.toFixed(2)], pct0: [0, v => Math.round(v) + '%'], pct1: [1, v => v.toFixed(1) + '%'],
  sec: [0, v => Math.round(v) + ' s'], m: [0, v => Math.round(v) + ' m'], pm: [0, v => (Math.round(v) > 0 ? '+' : '') + Math.round(v) + ' m'],
};
// high: more is better, the goal a least value; low: less is better, a most; abs: nearer zero is better,
// the goal a largest size either way. info: shown, with no goal.
const TG_SIGN = { high: '≥', low: '≤', abs: '±' };
const RBAND_NAMES = ['under 14 km', '14–18 km', '18–22 km', '22 km and beyond'];
const bandSub = b => {
  if (!b.shells) return '';
  const out = [`${fmtInt(b.shells)} sh, ${b.share.toFixed(1)}%`];
  if (b.apShells && b.heShells) out.push(`AP ${b.apRate.toFixed(1)}%`, `HE ${b.heRate.toFixed(1)}%`);
  return out.join(' · ');
};
const bandBrief = b => (b.apShells && b.heShells ? `AP ${b.apRate.toFixed(1)}%` : '');
const TARGET_GROUPS = [['results', 'Results'], ['guns', 'Gunnery and range'], ['tempo', 'Tempo'], ['aim', 'Aim and defence']];
// Every measure the Targets view can show: v reads it from trendStats, sub writes the figures under it
// and brief fewer of them, for a row of two measures that asks for that.
const TARGET_METRICS = [
  { key: 'pr', group: 'results', label: 'PR', dir: 'high', fmt: 'int', v: s => s.pr, sub: s => (s.pr != null ? [s.prD, s.prF, s.prW].map(x => Math.round(x)).join('/') : ''),
    note: 'Personal Rating of the Random and Ranked battles together; under it, its points from damage, kills and wins' },
  { key: 'damage', group: 'results', label: 'Damage', dir: 'high', fmt: 'int', v: s => s.damage, note: 'Average damage per battle' },
  { key: 'frags', group: 'results', label: 'Kills', dir: 'high', fmt: 'dec2', v: s => s.frags, note: 'Average ships sunk per battle' },
  { key: 'winRate', group: 'results', label: 'Win rate', dir: 'high', fmt: 'pct0', v: s => s.winRate, note: 'Battles won; one with no result counts as part of a win' },
  { key: 'survived', group: 'results', label: 'Survival', dir: 'high', fmt: 'pct0', v: s => s.survived, note: 'Battles survived' },
  { key: 'diedEarly', group: 'results', label: 'Sunk in the first 9 min', dir: 'low', fmt: 'pct0', v: s => s.diedEarly, note: 'Battles in which the ship was sunk within nine minutes of the start' },
  { key: 'hitRate', group: 'guns', label: 'Accuracy', dir: 'high', fmt: 'pct1', v: s => s.hitRate, note: 'Main-battery shells that hit, from the results screen when the battle has one' },
  ...RBAND_NAMES.map((name, i) => ({ key: 'acc' + i, group: 'guns', label: 'Accuracy ' + name, dir: 'high', fmt: 'pct1', v: s => s.rband[i].rate, sub: s => bandSub(s.rband[i]), brief: s => bandBrief(s.rband[i]),
    note: `Main-battery shells fired ${name.startsWith('under') ? name : 'at ' + name} that hit, as your client saw them; under it, the shells fired there and their share of all, and the AP and HE hit rates` })),
  { key: 'heShare', group: 'guns', label: 'HE shells', dir: 'info', fmt: 'pct0', v: s => s.heShare, note: 'Share of the main-battery shells fired that were high explosive' },
  { key: 'citsPer', group: 'guns', label: 'Citadels per battle', dir: 'high', fmt: 'dec2', v: s => s.citsPer, note: 'Citadel hits per battle with a results screen' },
  { key: 'dmgPerVolley', group: 'guns', label: 'Damage per volley', dir: 'high', fmt: 'int', v: s => s.dmgPerVolley, note: 'All the damage done, over the main-battery volleys fired' },
  { key: 'penRate', group: 'guns', label: 'Penetrations', dir: 'high', fmt: 'pct0', v: s => s.penRate, note: 'Share of main-battery hits that penetrated' },
  { key: 'overpenRate', group: 'guns', label: 'Overpenetrations', dir: 'low', fmt: 'pct0', v: s => s.overpenRate, note: 'Share of main-battery hits that went through' },
  { key: 'ricRate', group: 'guns', label: 'Ricochets', dir: 'low', fmt: 'pct0', v: s => s.ricRate, note: 'Share of main-battery hits that ricocheted' },
  { key: 'volleys', group: 'tempo', label: 'Volleys per battle', dir: 'high', fmt: 'dec1', v: s => s.volleys, note: `Main-battery volleys: salvos ${VOLLEY_GAP} s or less apart count as one` },
  { key: 'firstShot', group: 'tempo', label: 'First shot', dir: 'low', fmt: 'sec', v: s => s.firstShot, note: 'Typical time from the start of the battle to the first volley' },
  { key: 'sh5', group: 'tempo', label: 'Shells in the first 5 min', dir: 'high', fmt: 'int', v: s => s.sh5, note: 'Main-battery shells fired in the first five minutes, per battle' },
  { key: 'idle', group: 'tempo', label: 'Idle over 30 s', dir: 'low', fmt: 'sec', v: s => s.idle, note: 'Time per battle waited beyond 30 s between one volley and the next' },
  { key: 'lead', group: 'aim', label: 'Lead error', dir: 'abs', fmt: 'pm', v: s => s.lead, note: 'Typical distance the salvo centre fell ahead of (+) or behind (−) moving targets; the target is the largest error either way' },
  { key: 'steady', group: 'aim', label: 'Miss, steady targets', dir: 'low', fmt: 'm', v: s => s.steady, note: 'Typical distance from the centre of targets on a steady course' },
  { key: 'turning', group: 'aim', label: 'Miss, turning targets', dir: 'low', fmt: 'm', v: s => s.turning, note: 'Typical distance from the centre of turning targets' },
  { key: 'broad', group: 'aim', label: 'Hits taken broadside', dir: 'low', fmt: 'pct0', v: s => s.broad, note: 'Main-battery hits taken from 60° to 90° off the bow or stern' },
  { key: 'fireIn', group: 'aim', label: 'Fire and flooding taken', dir: 'low', fmt: 'pct0', v: s => s.fireIn, note: 'Share of the damage taken that came from fire and flooding' },
  { key: 'unusedHeals', group: 'aim', label: 'Heals unused when sunk', dir: 'low', fmt: 'dec1', v: s => s.unusedHeals, note: 'Repair parties left when the ship was sunk, per battle it was sunk in' },
];
// The rows of the table: compact, for coaching, pairs measures in a row; full has every measure. A row
// with brief writes less under its figures.
const TARGET_ROWS = {
  compact: [
    { keys: ['pr'], label: 'PR', sub: 'damage / kills / wins' },
    { keys: ['frags', 'survived'], label: 'Kills / survival' },
    { keys: ['acc1', 'acc2'], label: 'Accuracy 14–18 / 18–22 km', brief: true },
    { keys: ['acc3'], label: 'Accuracy 22 km and beyond' },
    { keys: ['citsPer', 'dmgPerVolley'], label: 'Citadels / damage per volley' },
    { keys: ['volleys', 'idle'], label: 'Volleys / idle over 30 s' },
  ],
  full: TARGET_METRICS.map(m => ({ keys: [m.key], label: m.label, group: m.group, sub: m.key === 'pr' ? 'damage / kills / wins' : '' })),
};
// Goals until some are set by hand: for every ship, and for battleships those of a coaching plan.
const DEFAULT_TARGETS = {
  '*': { pr: 1600, frags: 1, survived: 45 },
  BB: { frags: 1.25, survived: 50, acc1: 48, acc2: 40, citsPer: 1.2, dmgPerVolley: 7500, volleys: 18, idle: 120 },
};
// The goals for a ship, a class or every ship. store holds those set by hand: { '*': {...}, BB: {...},
// 'ship:<id>': {...} }, key -> number, or null for no goal. Layers, each over the one before: the
// defaults for every ship and for the class, then the store's for every ship, the class and the ship.
// upto: 'ship', 'cls' or 'all', the last layer read. -> { key: { v (null: no goal), from } }, from one
// of 'default', 'all', 'cls', 'ship'.
function targetsFor(store, cls, ship, upto = 'ship') {
  const own = k => (store && typeof store === 'object' && Object.hasOwn(store, k) && store[k] && typeof store[k] === 'object' ? store[k] : null);
  const byCls = upto !== 'all' && cls && Object.hasOwn(DEFAULT_TARGETS, cls);
  const layers = [['default', DEFAULT_TARGETS['*']], ['default', byCls ? DEFAULT_TARGETS[cls] : null], ['all', own('*')]];
  if (upto !== 'all' && cls) layers.push(['cls', own(cls)]);
  if (upto === 'ship' && ship != null && ship !== '') layers.push(['ship', own('ship:' + ship)]);
  const out = {};
  for (const [from, o] of layers) {
    if (!o) continue;
    for (const m of TARGET_METRICS) if (m.dir !== 'info' && Object.hasOwn(o, m.key) && (o[m.key] === null || Number.isFinite(o[m.key]))) out[m.key] = { v: o[m.key], from };
  }
  return out;
}
// The store's key for a scope.
const targetScope = (at, cls, ship) => (at === 'ship' ? 'ship:' + ship : at === 'cls' ? cls : '*');
// A copy of store with one goal of one scope changed: a number sets it, null sets no goal, undefined
// takes it away so the wider scope's goal applies again. Anything else leaves the store as it is.
function targetSet(store, scope, key, v) {
  const out = Object.assign({}, store && typeof store === 'object' ? store : {});
  if (v !== undefined && v !== null && !Number.isFinite(v)) return out;
  const o = Object.assign({}, out[scope] && typeof out[scope] === 'object' ? out[scope] : {});
  if (v === undefined) delete o[key]; else o[key] = v;
  if (Object.keys(o).length) out[scope] = o; else delete out[scope];
  return out;
}
function targetReset(store, scope) {
  const out = Object.assign({}, store && typeof store === 'object' ? store : {});
  delete out[scope];
  return out;
}
// A value against its goal: 'hit' when it meets it, 'near' when within a tenth of the goal short of it,
// else 'miss'; null without both, or for a measure with no goal.
function evalTarget(val, goal, dir) {
  if (val == null || goal == null || !Number.isFinite(val) || !Number.isFinite(goal)) return null;
  const tol = Math.abs(goal) * 0.1;
  if (dir === 'high') return val >= goal ? 'hit' : val >= goal - tol ? 'near' : 'miss';
  if (dir === 'low') return val <= goal ? 'hit' : val <= goal + tol ? 'near' : 'miss';
  if (dir === 'abs') { const a = Math.abs(val); return a <= Math.abs(goal) ? 'hit' : a <= Math.abs(goal) + tol ? 'near' : 'miss'; }
  return null;
}
// What these battles can be split by: the upgrade slot whose choice splits them most evenly (the most
// battles in its second most fitted upgrade; -1 when no slot varies) and the captain skills taken in
// some of them and not others, nearest half first.
function splitPicks(recs) {
  const built = recs.filter(r => Array.isArray(r.up)), slots = built.reduce((m, r) => Math.max(m, r.up.length), 0), ups = [];
  let slot = -1, best = 0;
  for (let i = 0; i < slots; i++) {
    const n = new Map();
    for (const r of built) { const k = r.up[i] || ''; n.set(k, (n.get(k) || 0) + 1); }
    const order = [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    ups.push(order);
    if (order.length > 1 && order[1][1] > best) { best = order[1][1]; slot = i; }
  }
  const skilled = recs.filter(r => Array.isArray(r.sk)), count = new Map(), half = skilled.length / 2;
  for (const r of skilled) for (const k of new Set(r.sk)) count.set(k, (count.get(k) || 0) + 1);
  const skills = [...count].filter(([, c]) => c < skilled.length).sort((a, b) => Math.abs(a[1] - half) - Math.abs(b[1] - half) || (a[0] < b[0] ? -1 : 1));
  return { slot, slots, ups, skills, built: built.length, skilled: skilled.length };
}
/* ---------- how far chance alone moves a figure ---------- */
// A note typed for a player who may have one already: seen says whether the stored notes could be read when it was typed.
// If so it takes the old one's place (empty: removes it). If not, the old one was not on screen and stays beside it.
function noteJoin(old, text, seen) {
  if (seen || !old) return text;
  return !text || old.includes(text) ? old : `${old} / ${text}`;
}
// A Wargaming account's snapshots that can be true: battles are only ever added, so one with none, or with fewer than
// one before it, came from a broken answer, and a session counted from it would hold years of battles.
function snapsGrow(list) {
  let top = 1;
  return list.filter(s => { if (!(s.tot[0] >= top)) return false; top = s.tot[0]; return true; });
}
// Student's t: how likely a value at least this far from zero, either way, is by chance (tTwo), and the
// value that far out with probability p (tCrit). tTwo is the incomplete beta function, as a continued fraction.
function lnGamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  return (x + 0.5) * Math.log(x + 5.5) - (x + 5.5) + Math.log(2.5066282746310005 * c.reduce((t, v, i) => t + v / (x + 1 + i), 1.000000000190015) / x);
}
function tTwo(t, df) {
  if (!(df > 0) || !Number.isFinite(t)) return t === Infinity || t === -Infinity ? 0 : 1;
  const tail = (x, a, b) => {
    if (x <= 0) return 0;
    const tiny = 1e-300, safe = v => (Math.abs(v) < tiny ? tiny : v);
    let c = 1, d = 1 / safe(1 - (a + b) * x / (a + 1)), h = d;
    for (let m = 1; m <= 300; m++) {
      for (const k of [m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)), -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1))]) {
        d = 1 / safe(1 + k * d); c = safe(1 + k / c); h *= c * d;
      }
      if (Math.abs(c * d - 1) < 1e-12) break;
    }
    return Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) * h / a;
  };
  const x = df / (df + t * t), a = df / 2, b = 0.5;
  return x >= 1 ? 1 : x < (a + 1) / (a + b + 2) ? tail(x, a, b) : 1 - tail(1 - x, b, a);
}
function tCrit(p, df) {
  let lo = 0, hi = 2;
  while (tTwo(hi, df) > p && hi < 1e6) hi *= 2;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (tTwo(m, df) > p) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
// What each battle adds to a measure of TARGET_METRICS, by kind, so that battles and not shells are what
// is counted (the shells of one battle hit or miss together). share: 0 to 1, how far the battle was a yes;
// ratio: [amount, out of], and the figure is the one total over the other; mid: the values the figure is
// the median of. null leaves the battle out, as trendStats does. PR has its own sum, in figureSpread.
const bandParts = (i, f) => r => (r.rband && r.rband[i] ? f(r.rband[i]) : null), ribParts = i => r => (r.rib ? [r.rib[i], r.rib[0]] : null);
const FIGURE_PARTS = {
  damage: ['ratio', r => (r.damage != null ? [r.damage, 1] : null)],
  frags: ['ratio', r => [r.kills || 0, 1]],
  winRate: ['share', r => winShare(r)],
  survived: ['share', r => (r.survived ? 1 : 0)],
  diedEarly: ['share', r => (r.alive != null ? (!r.survived && r.alive < 540 ? 1 : 0) : null)],
  hitRate: ['ratio', r => [r.hits || 0, r.shells || 0]],
  ...Object.fromEntries(RBANDS.map((_, i) => ['acc' + i, ['ratio', bandParts(i, b => [b[1] + b[3], b[0] + b[2]])]])),
  heShare: ['ratio', r => (r.rband ? r.rband.reduce((t, b) => [t[0] + b[2], t[1] + b[0] + b[2]], [0, 0]) : null)],
  citsPer: ['ratio', r => (r.rib ? [r.rib[2], 1] : null)],
  dmgPerVolley: ['ratio', r => (r.vol > 0 && r.damage != null ? [r.damage, r.vol] : null)],
  penRate: ['ratio', ribParts(1)], overpenRate: ['ratio', ribParts(3)], ricRate: ['ratio', ribParts(4)],
  volleys: ['ratio', r => (r.vol != null ? [r.vol, 1] : null)],
  firstShot: ['mid', r => (r.t1st != null ? [r.t1st] : null)],
  sh5: ['ratio', r => (r.sh5 != null ? [r.sh5, 1] : null)],
  idle: ['ratio', r => (r.idle != null ? [r.idle, 1] : null)],
  lead: ['mid', r => r.lead], steady: ['mid', r => r.steady], turning: ['mid', r => r.turn],
  broad: ['ratio', r => (r.taken ? [r.taken[2], r.taken[0] + r.taken[1] + r.taken[2]] : null)],
  fireIn: ['ratio', r => r.rdF],
  unusedHeals: ['ratio', r => (!r.survived && r.heals ? [Math.max(0, r.heals[1] - r.heals[0]), 1] : null)],
};
// A range needs this many battles that count toward the measure, and a difference as many on both sides.
const SPREAD_MIN = 5;
// One measure m of TARGET_METRICS over battles: { v (as trendStats has it), n (battles that count), pull (Map
// battle -> how far it moved v), more (variance pull does not show) }, and what figureRange reads: kind, pct, and
// for a median all (the values in order) and se (of the share under it). The variance of v is the sum of the
// squares of pull, plus more. null with fewer than SPREAD_MIN battles, or when they are all alike.
function figurePull(recs, m, expected) {
  const pull = new Map(), pct = m.fmt.startsWith('pct') ? 100 : 1, fix = k => Math.sqrt(k / (k - 1)), sq = () => [...pull.values()].reduce((t, x) => t + x * x, 0);
  const out = (o, n) => (n >= SPREAD_MIN ? Object.assign({ n, pull, more: 0, pct }, o) : null);
  if (m.key === 'pr') {
    const list = expected ? recs.filter(r => r.rated !== false && r.rated !== 0 && r.ship != null && r.damage != null && expected.has(r.ship)) : [], n = list.length;
    if (n < SPREAD_MIN) return null;
    const due = r => expected.get(r.ship), got = r => [r.damage, r.kills || 0, winShare(r)];
    const parts = [[700, 0.4], [300, 0.1], [150, 0.7]].map(([pts, floor], j) => {      // prSplit's three
      const all = list.reduce((t, r) => t + due(r)[j], 0), rate = list.reduce((t, r) => t + got(r)[j], 0) / all;
      return { rate, pts: pts * Math.max(0, (rate - floor) / (1 - floor)), per: rate > floor ? pts / (1 - floor) / all : 0 };
    });
    for (const r of list) { const e = due(r), g = got(r); pull.set(r, fix(n) * parts.reduce((t, p, j) => t + p.per * (g[j] - p.rate * e[j]), 0)); }
    const more = list.reduce((t, r) => { const s = winShare(r); return t + (r.result ? 0 : parts[2].per ** 2 * s * (1 - s)); }, 0);      // whether it was won is not known
    return out({ kind: 'ratio', v: parts.reduce((t, p) => t + p.pts, 0), more }, n);
  }
  if (m.key === 'winRate' && !recs.some(r => r.result)) return null;
  const [kind, f] = FIGURE_PARTS[m.key], list = recs.map(r => [r, f(r)]).filter(([, x]) => (kind === 'share' ? x != null : kind === 'ratio' ? x && x[1] > 0 : x && x.length)), n = list.length;
  if (n < SPREAD_MIN) return null;
  if (kind === 'share') {
    const got = list.reduce((t, x) => t + x[1], 0), p = got / n, q = (got + 1) / (n + 2);
    for (const [r, y] of list) pull.set(r, fix(n) * 100 * (y - p) / n);
    const openVar = m.key === 'winRate' ? list.reduce((t, [r, y]) => t + (r.result ? 0 : (100 / n) ** 2 * y * (1 - y)), 0) : 0;
    return out({ kind, v: p * 100, more: openVar + Math.max(0, 1e4 * q * (1 - q) / (n + 2) - sq() - openVar) }, n);      // 5 of 5 is not 100% for sure
  }
  if (kind === 'ratio') {
    const all = list.reduce((t, x) => t + x[1][1], 0), rate = list.reduce((t, x) => t + x[1][0], 0) / all;
    for (const [r, [a, b]] of list) pull.set(r, fix(n) * pct * (a - rate * b) / all);
    return out({ kind, v: rate * pct }, n);
  }
  // A median: how unsure the share of values under it is, battle by battle, turned into values by how close they lie there.
  const all = list.flatMap(x => x[1]).sort((a, b) => a - b), v = median(all);
  if (all[0] === all[all.length - 1]) return null;
  for (const [r, xs] of list) pull.set(r, fix(n) * (xs.reduce((t, x) => t + (x < v ? 1 : x === v ? 0.5 : 0), 0) - xs.length / 2) / all.length);
  const se = Math.sqrt(sq()), h = tCrit(0.05, n - 1) * se;
  if (!se || h >= 0.5) return null;
  let span = valueAt(all, 0.5 + h) - valueAt(all, 0.5 - h), hw = h;
  if (!span) {
    for (const cand of [0.25, 0.35, 0.45, 0.49]) if (cand > hw) { const s = valueAt(all, 0.5 + cand) - valueAt(all, 0.5 - cand); if (s > 0) { span = s; hw = cand; break; } }
    if (!span) {
      const mu = all.reduce((t, x) => t + x, 0) / all.length;
      span = 2 * hw * Math.sqrt(all.reduce((t, x) => t + (x - mu) ** 2, 0) / Math.max(1, all.length - 1)) * Math.sqrt(Math.PI / 2);
    }
  }
  const per = span / (2 * hw);
  for (const [r, x] of pull) pull.set(r, -x * per);
  return out({ kind, v, all, se }, n);
}
const valueAt = (all, p) => all[Math.min(all.length - 1, Math.max(0, Math.round(p * all.length - 0.5)))];
// The battles of one day are alike: the same form, ammunition habits and division. So ten battles of one day
// say less than ten spread over a week. How much so is a share of all the difference between battles: 0, no more
// alike than any two, to 1, all the same. A few days cannot tell it well, and a single guess is often 0 by luck,
// so each value of LIKE_AT gets a weight by how well it fits the battles, none being favoured beforehand, and
// whatever is worked out from them is the mean over all of them.
// One figure's battles against each of LIKE_AT: { more (how much larger the spread between battles is than it looks
// here, as battles of few days differ less from their own average than battles do), fit (the logarithm of how well
// it fits) }. The restricted likelihood of battles with a share in common for each day.
const LIKE_AT = Array.from({ length: 20 }, (_, i) => (i + 0.5) / 20 * 0.98), DAYS_MIN = 4;
const battleDay = r => String(r.date || '').slice(0, 10);
const dayCounts = recs => { const n = new Map(); for (const r of recs) { const k = battleDay(r); n.set(k, (n.get(k) || 0) + 1); } return n; };
function dayFit(f) {
  const days = new Map();
  let all = 0, within = 0;
  for (const [r, x] of f.pull) { const k = battleDay(r), d = days.get(k) || [0, 0]; d[0]++; d[1] += x; all += x * x; days.set(k, d); }
  within = all;
  for (const [n, t] of days.values()) within -= t * t / n;
  within = Math.max(within, all * 1e-6);
  const fits = LIKE_AT.map(rho => {
    let sum = within / (1 - rho), det = (f.n - days.size) * Math.log(1 - rho), a = 0, b = 0;
    for (const [n, t] of days.values()) { const by = 1 + (n - 1) * rho; det += Math.log(by); sum += t * t / n / by; a += t / by; b += n / by; }
    sum -= a * a / b;
    return { more: sum / all, fit: -(det + Math.log(b) + (f.n - 1) * Math.log(sum)) / 2 };
  });
  return all > 1e-18 ? { days: days.size, more: fits.map(x => x.more), fit: fits.map(x => x.fit) } : { days: 0, more: LIKE_AT.map(() => 1), fit: null };
}
// From sets of battles that share none (their figurePull): { w (the weights of LIKE_AT, adding up to 1), df (the
// days they were judged by, less one for each set), rho (the mean) }.
function dayLikeness(pulls) {
  const fit = LIKE_AT.map(() => 0);
  let df = 0;
  for (const f of pulls) {
    const x = f && dayFit(f);
    if (!x || !x.fit) continue;                                        // battles all alike say nothing of days
    df += x.days - 1; x.fit.forEach((v, i) => { fit[i] += v; });
  }
  const top = Math.max(...fit), w = fit.map(v => Math.exp(v - top)), all = w.reduce((t, v) => t + v, 0);
  return { w: w.map(v => v / all), df, rho: w.reduce((t, v, i) => t + v * LIKE_AT[i], 0) / all };
}
// How often chance alone gives a difference of d or more, when its variance is one of vs, weighed by w; and the
// difference that chance gives with probability p.
const chanceOf = (d, vs, w, df) => vs.reduce((t, v, i) => (w[i] > 1e-7 ? t + w[i] * tTwo(d / Math.sqrt(v), df) : t), 0);
function chanceAt(p, vs, w, df) {
  let lo = 0, hi = Math.sqrt(Math.max(...vs)) * tCrit(p, df);
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (chanceOf(m, vs, w, df) > p) lo = m; else hi = m; }
  return hi;
}
const pullSq = f => [...f.pull.values()].reduce((t, x) => t + x * x, 0), pullSize = f => Math.sqrt(pullSq(f) / f.n);
// -> { lo, hi }: the range that holds the player's true figure 19 times in 20, going by these battles. null when too
// few days tell how much days differ.
function figureRange(f, m, like) {
  const own = pullSq(f), same = [...dayCounts(f.pull.keys()).values()].reduce((t, x) => t + x * x, 0) / f.n;      // battles of the same day as a battle, itself included
  if (own + f.more <= 1e-18 || (like.df < DAYS_MIN && same > 1)) return null;
  const far = chanceAt(0.05, dayFit(f).more.map((g, i) => (own * g + f.more) * (1 + LIKE_AT[i] * (same - 1))), like.w, f.n - 1), wide = (far / 1.96) ** 2 / (own + f.more);
  let lo, hi;
  if (f.kind === 'share') {                                            // Wilson's, for the battles these are worth
    const p = f.v / 100, n = f.n / wide, z = 1.96, mid = (p + z * z / (2 * n)) / (1 + z * z / n), h = z / (1 + z * z / n) * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    lo = (mid - h) * 100; hi = (mid + h) * 100;
  } else if (f.kind === 'mid') {
    const h = 1.96 * f.se * Math.sqrt(wide);
    lo = valueAt(f.all, 0.5 - h); hi = valueAt(f.all, 0.5 + h);
  } else { lo = f.v - far; hi = f.v + far; }
  return { lo: m.fmt === 'pm' ? lo : Math.max(0, lo), hi: f.pct === 100 ? Math.min(100, hi) : hi };
}
// b's figure against a's, from their figurePull: { d (b less a), p (how often chance alone gives a difference
// this large), vs, w, df (for chanceAt), blind (true: too few days tell how much days differ, and these columns
// hang on it, so p is 1) }. A battle in both columns counts only for what it does differently, a day on both
// sides only for how unevenly, and neither column is taken to be steadier than the other shows battles to be: a
// few can look alike by luck. null when one has too few battles or they are the same battles.
function figureGap(a, b, like) {
  if (!a || !b || (a.n === b.n && [...a.pull.keys()].every(r => b.pull.has(r)))) return null;
  const pa = pullSq(a), pb = pullSq(b), ga = dayFit(a).more, gb = dayFit(b).more, da = dayCounts(a.pull.keys()), db = dayCounts(b.pull.keys());
  let cross = 0, both = 0, aa = 0, bb = 0, ab = 0;
  for (const [r, x] of a.pull) if (b.pull.has(r)) { both++; cross += x * b.pull.get(r); }
  for (const k of new Set([...da.keys(), ...db.keys()])) { const x = da.get(k) || 0, y = db.get(k) || 0; aa += x * x; bb += y * y; ab += x * y; }
  const apart = aa / a.n ** 2 + bb / b.n ** 2 - 2 * ab / (a.n * b.n) - (1 / a.n + 1 / b.n - 2 * both / (a.n * b.n));      // by how much days add to it: 0 or less when they fall on both sides alike
  const vs = LIKE_AT.map((rho, i) => {
    const va = pa * ga[i] + a.more, vb = pb * gb[i] + b.more, each = Math.max(va * a.n, vb * b.n);      // how much one battle differs from another
    return each / a.n + each / b.n - 2 * cross * Math.sqrt(ga[i] * gb[i]) + Math.max(0, rho * apart) * each;
  });
  const va = pa + a.more, vb = pb + b.more, d = b.v - a.v;
  if (va + vb <= 1e-18) return null;
  const df = Math.max((va + vb) ** 2 / (va * va / (a.n - 1) + vb * vb / (b.n - 1)), (va * a.n >= vb * b.n ? a.n : b.n) - 1);      // the battles "each" is known from
  const blind = like.df < DAYS_MIN && apart > 1e-9;
  return { d, vs, w: like.w, df, blind, p: blind ? 1 : chanceOf(d, vs, like.w, df) };
}
// How two sets of battles differ besides what they were split by (skip: { slot, skill }; null for a split that is not by
// build, where only the kind of battle is looked at). A quarter of the battles or more must differ: kinds: { a, b }, each
// [the most frequent kind, its share], or null; ships: true; slots: [{ slot, a, b }], a and b each [most fitted, share of the battles];
// skills: [{ id, a, b }], the shares that had it, largest difference first; later: the share of pairs in which
// b's battle came after a's, 0.5 for two sets mixed in time.
const MIX_MIN = 0.25;
function cohortMix(a, b, skip) {
  const shares = (recs, f) => { const n = new Map(); let t = 0; for (const r of recs) for (const k of f(r) || []) n.set(k, (n.get(k) || 0) + 1); for (const r of recs) if (f(r)) t++; return { t, of: k => (t ? (n.get(k) || 0) / t : 0), keys: [...n].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(x => x[0]) }; };
  const apart = (x, y) => (x.t && y.t ? [...new Set(x.keys.concat(y.keys))].reduce((t, k) => t + Math.abs(x.of(k) - y.of(k)), 0) / 2 : 0);
  const kind = [a, b].map(l => shares(l, r => (r.mode ? [r.mode] : null))), kinds = apart(...kind) >= MIX_MIN ? { a: [kind[0].keys[0], kind[0].of(kind[0].keys[0])], b: [kind[1].keys[0], kind[1].of(kind[1].keys[0])] } : null;
  if (!skip) return { kinds, ships: false, slots: [], skills: [], later: 0.5 };
  const ship = [a, b].map(l => shares(l, r => (r.ship != null ? [r.ship] : null))), slots = [];
  const most = Math.max(0, ...[...a, ...b].map(r => (Array.isArray(r.up) ? r.up.length : 0)));
  for (let i = 0; i < most; i++) {
    if (i === skip.slot) continue;
    const [x, y] = [a, b].map(l => shares(l, r => (Array.isArray(r.up) && i < r.up.length ? [r.up[i] || ''] : null)));
    if (apart(x, y) >= MIX_MIN) slots.push({ slot: i, a: [x.keys[0], x.of(x.keys[0])], b: [y.keys[0], y.of(y.keys[0])] });
  }
  const [x, y] = [a, b].map(l => shares(l, r => (Array.isArray(r.sk) ? [...new Set(r.sk)] : null)));
  const skills = x.t && y.t ? [...new Set(x.keys.concat(y.keys))].filter(k => k !== skip.skill).map(id => ({ id, a: x.of(id), b: y.of(id) })).filter(s => Math.abs(s.a - s.b) >= MIX_MIN).sort((s, t) => Math.abs(t.a - t.b) - Math.abs(s.a - s.b)) : [];
  const times = l => l.map(r => Date.parse(r.date)).filter(Number.isFinite).sort((p, q) => p - q), ta = times(a), tb = times(b);
  let i = 0, pairs = 0;
  for (const t of tb) { while (i < ta.length && ta[i] < t) i++; pairs += i; }
  return { kinds, ships: apart(...ship) >= MIX_MIN, slots, skills, later: ta.length && tb.length ? pairs / (ta.length * tb.length) : 0.5 };
}
// Gives each column of cohortSplit its figures' ranges (figs: key -> { lo, hi }, for those that have one) and
// each after the first its comparison with it: vs: { gaps: key -> figureGap with clear, of (measures compared),
// blind (those that could not be, with too few days), clear (the keys of those that differ by more than chance),
// mix (cohortMix) }. With 27 measures one or two often pass a 1 in 20 test by chance alone,
// so the test is Holm's: the chance of even one false mark in a column is about 1 in 20. others: more battles of
// the same player, with those of the columns or without: they too show how alike the battles of one day are, which
// columns of a few days cannot. They are taken by ship and kind of battle, so that a change of either is not taken for a day's form.
function cohortCompare(cohorts, expected, skip, others) {
  const pulls = new Map(), own = [], seen = new Set();
  for (const c of cohorts.slice().sort((a, b) => b.recs.length - a.recs.length)) if (c.recs.length && !c.recs.some(r => seen.has(r))) { own.push(c); c.recs.forEach(r => seen.add(r)); }
  const rest = new Map();
  for (const r of others || []) if (!seen.has(r)) { const k = `${r.ship} ${r.mode}`; rest.set(k, (rest.get(k) || []).concat(r)); }
  for (const m of TARGET_METRICS) {
    const f = new Map(cohorts.map(c => [c, figurePull(c.recs, m, expected)]));
    pulls.set(m.key, { f, like: dayLikeness(own.map(c => f.get(c)).concat([...rest.values()].map(l => figurePull(l, m, expected)))) });
  }
  const sameSet = (a, b) => a.length === b.length && a.every(r => b.includes(r));
  let baseIdx = 0;
  if (cohorts.length > 1 && cohorts[0].recs.length < SPREAD_MIN) {
    const ready = cohorts.filter(c => c.recs.length >= SPREAD_MIN);
    if (ready.some(c => !sameSet(c.recs, ready[0].recs))) {
      const allIdx = cohorts.findIndex(c => c.id === 'all' && c.recs.length >= SPREAD_MIN);
      baseIdx = allIdx >= 0 ? allIdx : cohorts.findIndex(c => c.recs.length >= SPREAD_MIN);
    }
  }
  const base = cohorts[baseIdx];
  cohorts.forEach((c, i) => {
    c.figs = new Map();
    for (const m of TARGET_METRICS) { const { f, like } = pulls.get(m.key); const g = f.get(c) && figureRange(f.get(c), m, like); if (g) c.figs.set(m.key, g); }
    if (i === baseIdx) { if (baseIdx) c.anchor = true; return; }
    const gaps = new Map();
    for (const m of TARGET_METRICS) { const { f, like } = pulls.get(m.key), g = figureGap(f.get(base), f.get(c), like); if (g) gaps.set(m.key, g); }
    const told = [...gaps.values()].filter(g => !g.blind), of = told.length;
    holmTest(told, g => { g.clear = true; });
    c.vs = { gaps, of, blind: gaps.size - of, clear: [...gaps.keys()].filter(key => gaps.get(key).clear), mix: cohortMix(base.recs, c.recs, skip && /^(up|sk):/.test(c.id) ? skip : null) };
  });
  return cohorts;
}
// The columns of the Targets view, from the battles chosen (trend records with date and id).
// spec: { by: 'slot' | 'skill' | 'periods' | 'session', slot (0 to 5), skill (its name), add: '' | 'today'
// | 'session' (a column after the others), ids (the session's battle ids), names (the game's, for
// labels), most (columns for builds, 3) }; others: all the player's battles, for cohortCompare (else recs).
// -> [{ id, label, sub, recs, s, figs, vs }], s from trendStats and figs and vs from cohortCompare.
function cohortSplit(recs, spec, now, expected, others) {
  spec = spec || {};
  const out = [], col = (id, label, sub, list) => out.push({ id, label, sub, recs: list, s: trendStats(list, expected) });
  const ids = new Set(spec.ids || []), today = localDay(0, now), within = days => r => now - Date.parse(r.date) <= days * DAY;
  const todays = () => recs.filter(r => String(r.date || '').slice(0, 10) === today), session = () => recs.filter(r => ids.has(r.id));
  if (spec.by === 'slot') {
    const i = Math.max(0, spec.slot | 0), by = new Map();
    for (const r of recs) if (Array.isArray(r.up) && i < r.up.length) { const k = r.up[i] || ''; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
    for (const [k, list] of [...by].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)).slice(0, spec.most || 3)) {
      const name = k ? buildLabel(spec.names, 'up', k) : '';
      col('up:' + k, k ? `${buildCode(name)} slot ${i + 1}` : `Slot ${i + 1} empty`, name, list);
    }
  } else if (spec.by === 'skill') {
    const k = spec.skill || '', name = k ? buildLabel(spec.names, 'sk', k) : '', known = recs.filter(r => Array.isArray(r.sk));
    if (k) {
      col('sk:+', 'With ' + name, '', known.filter(r => r.sk.includes(k)));
      col('sk:-', 'Without ' + name, '', known.filter(r => !r.sk.includes(k)));
    }
  } else if (spec.by === 'periods') {
    col('today', 'Today', dayLabel(today), todays());
    col('d7', 'Last 7 days', '', recs.filter(within(7)));
    col('d30', 'Last 30 days', '', recs.filter(within(30)));
    col('all', 'All', '', recs);
  } else if (spec.by === 'session') {
    col('session', 'Session', '', session());
    col('all', 'All', '', recs);
  }
  if (spec.add === 'today' && !out.some(c => c.id === 'today')) col('today', 'Today', dayLabel(today), todays());
  if (spec.add === 'session' && !out.some(c => c.id === 'session')) col('session', 'Session', '', session());
  return cohortCompare(out, expected, spec.by === 'slot' ? { slot: Math.max(0, spec.slot | 0) } : spec.by === 'skill' ? { skill: spec.skill } : null, others || recs);
}
// Differences and ranges in words: shares differ by points, and a range is written with its unit once.
const tgBy = (m, d) => { const a = Math.abs(d), [dp] = TG_FMT[m.fmt], n = a.toFixed(dp); return m.fmt.startsWith('pct') ? `${n} point${+n === 1 ? '' : 's'}` : TG_FMT[m.fmt === 'pm' ? 'm' : m.fmt][1](a); };
const tgDiff = (m, d) => `${d > 0 ? '+' : '−'}${tgBy(m, d)}`;
const tgRange = (m, g) => { const [a, b] = [g.lo, g.hi].map(TG_FMT[m.fmt][1]), unit = (/(%| s| m)$/.exec(a) || [''])[0]; return (unit ? a.slice(0, -unit.length) : a) + (m.fmt === 'pm' ? ' to ' : '–') + b; };
const andList = a => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a.join(''));
// What else changed, for cohortSay (long) or a cell of the copied table.
function mixSay(mix, spec, long) {
  if (!mix) return '';
  const up = k => (k ? buildCode(buildLabel(spec.names, 'up', k)) : 'empty'), of100 = x => Math.round(x[1] * 100) + '%';
  const what = [], when = mix.later >= 0.95 ? 'later' : mix.later <= 0.05 ? 'earlier' : '', sk = mix.skills;
  if (mix.kinds) { const { a, b } = mix.kinds; what.push('the kind of battle' + (long ? ` (${battleKind(b[0])} in ${of100(b)} against ${a[0] === b[0] ? '' : battleKind(a[0]) + ' in '}${of100(a)})` : '')); }
  if (mix.ships) what.push('the ships sailed');
  for (const s of mix.slots) what.push(`slot ${s.slot + 1}` + (long ? ` (${up(s.b[0])} in ${of100(s.b)} against ${s.a[0] === s.b[0] ? '' : up(s.a[0]) + ' in '}${of100(s.a)})` : ''));
  if (sk.length && long) { const names = sk.slice(0, sk.length > 3 ? 2 : 3).map(x => buildLabel(spec.names, 'sk', x.id)); what.push(`the captain skill${sk.length > 1 ? 's' : ''} ${andList(sk.length > 3 ? names.concat(`${sk.length - 2} more`) : names)}`); }
  else if (sk.length) what.push(`${sk.length} captain skill${sk.length > 1 ? 's' : ''}`);
  if (!long) return what.concat(when ? [`${when} battles`] : []).join(', ');
  if (spec.by !== 'slot' && spec.by !== 'skill') return what.length ? `They also differ in ${andList(what)}, which can be behind a difference.` : '';
  const it = spec.by === 'slot' ? `slot ${(spec.slot | 0) + 1}` : 'that skill', all = mix.later === 0 || mix.later === 1 ? 'all' : 'nearly all';
  return [what.length ? `More than ${it} changed between them: also ${andList(what)}.` : '', when ? `Its battles ${all} came ${when}, so your form, your opponents and the game’s version may differ too.` : '',
    what.length || when ? 'Any of these can be behind a difference.' : ''].filter(Boolean).join(' ');
}
// What the comparison with the first column shows, in sentences: [{ about, text, also }], a line for each column,
// those with too few battles or days together on the last. also: what else changed between the two, or ''.
function cohortSay(cohorts, spec) {
  const first = cohorts.find(c => c.anchor) || cohorts[0], out = [], few = [], days = [], byKey = new Map(TARGET_METRICS.map(m => [m.key, m]));
  for (const c of cohorts) {
    if (c === first || !c.vs || !c.recs.length) continue;
    const { gaps, of, blind, clear, mix } = c.vs, about = `${c.label} against ${first.label}`;
    if (!of && !blind && c.recs.length >= SPREAD_MIN && c.recs.length === first.recs.length && c.recs.every(r => first.recs.includes(r))) { out.push({ about, text: 'They hold the same battles.', also: '' }); continue; }
    if (!of) { (blind ? days : few).push(c.label); continue; }
    // the first step of Holm's test: how far apart two figures must be to pass it
    const need = [['pr', d => `PR would have to differ by about ${fmtInt(Math.ceil(d / 10) * 10)}`], ['hitRate', (d, i) => `accuracy ${i ? '' : 'would have to differ '}by ${tgBy(byKey.get('hitRate'), d)}`]]
      .filter(([k]) => gaps.has(k) && !gaps.get(k).blind).map(([k, f], i) => { const g = gaps.get(k); return f(chanceAt(0.05 / of, g.vs, g.w, g.df), i); });
    const list = clear.slice().sort((a, b) => gaps.get(a).p - gaps.get(b).p).map(k => `${byKey.get(k).label} ${tgDiff(byKey.get(k), gaps.get(k).d)}`);
    const text = clear.length ? `${clear.length} of ${of} measures ${clear.length === 1 ? 'differs' : 'differ'} by more than chance can explain: ${andList(list.length > 6 ? list.slice(0, 5).concat(`${list.length - 5} more`) : list)}.`
      : `None of the ${of} measures differs by more than chance can explain.${need.length ? ` With this many battles, ${need.join(' or ')} to tell.` : ''}`;
    out.push({ about, text, also: mixSay(mix, spec, true) });
  }
  if (few.length) out.push({ about: `${andList(few)} against ${first.label}`, text: `Too few battles to tell a difference from chance: it takes ${SPREAD_MIN} in each column.`, also: '' });
  if (days.length) out.push({ about: `${andList(days)} against ${first.label}`, text: 'Too few days to tell a difference from chance: the battles of one day are alike, and it takes more days of play to know how much.', also: '' });
  return out;
}
// The Targets table: a row per entry of rows (TARGET_ROWS), a cell per column, each measure of a cell
// written, judged against its goal and, after the first column, set against the first.
// -> { head, rows: [{ label, sub, group, keys, goals: [{ key, label, text, set }], target, cells: [{ parts:
// [{ key, v, text, status, title, range, mark }], range, sub }] }] }. range is the figure's (figureRange), '' with
// none, and mark is ▲ or ▼ when it differs from the first column by more than chance.
const TG_SAY = { hit: 'Target met', near: 'Within a tenth of the target', miss: 'Short of the target' };
function targetTable(cohorts, rows, targets) {
  const byKey = new Map(TARGET_METRICS.map(m => [m.key, m])), T = targets || {}, baseCol = cohorts.find(c => c.anchor) || cohorts[0];
  const goalOf = m => (m.dir !== 'info' && T[m.key] && T[m.key].v != null ? T[m.key].v : null);
  const goalText = m => { const g = goalOf(m); return g == null ? TG_DASH : `${TG_SIGN[m.dir]} ${TG_FMT[m.fmt === 'pm' ? 'm' : m.fmt][1](m.dir === 'abs' ? Math.abs(g) : g)}`; };
  const valOf = (c, m) => { const v = c.s.n ? m.v(c.s) : null; return v != null && Number.isFinite(v) ? v : null; };
  return {
    head: ['Measure', 'Target'].concat(cohorts.map(c => `${c.label} (${c.s.n})`)),
    rows: rows.map(row => {
      const ms = row.keys.map(k => byKey.get(k)).filter(Boolean);
      return {
        label: row.label, sub: row.sub || '', group: row.group || '', keys: ms.map(m => m.key),
        goals: ms.map(m => ({ key: m.key, label: m.label, text: goalText(m), set: goalOf(m) != null, none: m.dir === 'info' })),
        target: ms.map(goalText).join(' / '),
        cells: cohorts.map(c => ({
          parts: ms.map(m => {
            const v = valOf(c, m), [dp, f] = TG_FMT[m.fmt], g = goalOf(m), status = v == null ? null : evalTarget(Math.round(v * 10 ** dp) / 10 ** dp, g, m.dir);
            const base = c !== baseCol ? valOf(baseCol, m) : null, gap = c.vs && c.vs.gaps.get(m.key), fig = c.figs && c.figs.get(m.key);
            const sure = !c.vs ? '' : !gap ? ', too few battles to tell' : gap.blind ? ', too few days to tell' : gap.clear ? ', more than chance' : ', which may be chance';
            const vs = v == null || base == null ? '' : tgBy(m, v - base) === tgBy(m, 0) ? `the same as ${baseCol.label}` : `${tgDiff(m, v - base)} against ${baseCol.label}${sure}`;
            return { key: m.key, v, text: v == null ? TG_DASH : f(v), status, title: [status ? `${TG_SAY[status]} (${goalText(m)})` : '', vs].filter(Boolean).join('; '),
              range: v != null && fig ? tgRange(m, fig) : '', mark: gap && gap.clear ? (gap.d > 0 ? '▲' : '▼') : '' };
          }),
          range: '',
          sub: c.s.n ? ms.map(m => { const f = row.brief && m.brief ? m.brief : m.sub; return f ? f(c.s) : ''; }).filter(Boolean).join(' / ') : '',
        })).map(c => (c.parts.some(p => p.range) ? Object.assign(c, { range: c.parts.map(p => p.range || TG_DASH).join(' / ') }) : c)),
      };
    }),
  };
}
// The same as plain rows of text, the headings first, for toMarkdown and toCsv: with the ranges, and at
// the end what the comparison shows, so that a table passed on does not leave it out.
function targetTableRows(cohorts, rows, targets, spec) {
  const T = targetTable(cohorts, rows, targets), byKey = new Map(TARGET_METRICS.map(m => [m.key, m])), baseCol = cohorts.find(c => c.anchor) || cohorts[0];
  const out = [T.head].concat(T.rows.map(r => [r.label + (r.sub ? ` (${r.sub})` : ''), r.target]
    .concat(r.cells.map(c => c.parts.map(p => (p.mark ? p.mark + ' ' : '') + p.text).join(' / ') + (c.sub ? ` (${c.sub})` : '') + (c.range ? `; 95% range ${c.range}` : '')))));
  if (!cohorts.some(c => c !== baseCol && c.vs)) return out;
  const line = (label, f) => [label, ''].concat(cohorts.map(c => (c !== baseCol && c.vs ? f(c.vs) : '')));
  out.push(line(`Differs from ${baseCol.label} by more than chance`, v => (!v.of ? (v.blind ? 'too few days' : 'too few battles') : v.clear.length ? v.clear.map(k => byKey.get(k).label).join(', ') : `none of ${v.of}`)));
  if (cohorts.some(c => c.vs && mixSay(c.vs.mix, spec || {}, false))) out.push(line('Also changed', v => mixSay(v.mix, spec || {}, false)));
  return out;
}

/* ---------- trend plots ---------- */
// keys: day keys oldest first, starting span - 1 days before the first day plotted. pool(keys) gives
// { n: battles, v: value or null } for those days together. Each plotted day gets its own value (day)
// and the value pooled over the `span` days ending on it (roll). roll stays empty (v null) while its
// window holds fewer than `min` battles, and is marked early while the window reaches back before
// `known`, the index of the first day with data.
function trendSeries(keys, span, pool, { known = 0, min = 1 } = {}) {
  const out = [];
  for (let i = span - 1; i < keys.length; i++) {
    const r = i - span + 1 >= known ? pool(keys.slice(i - span + 1, i + 1)) : null;
    out.push({ key: keys[i], day: pool([keys[i]]), roll: !r ? { n: 0, v: null, early: true } : r.n >= min ? r : { n: r.n, v: null } });
  }
  return out;
}
// Qualifies whether the difference between the first and last rolling windows of a trend plot exceeds normal
// day-clustered sampling swing, overlaps in time, or has too few active days to separate from chance.
function trendNote(pts, first, last, span, o = {}) {
  if (!(first >= 0 && last > first)) return '';
  if (last - first < span) return ' (overlapping windows)';
  const active = pts.map(p => p.day).filter(d => d && d.n > 0 && Number.isFinite(d.v));
  const n1 = pts[first].roll.n, n2 = pts[last].roll.n;
  if (active.length < DAYS_MIN + 1 || n1 < SPREAD_MIN || n2 < SPREAD_MIN) return ' (too few days to tell from chance)';
  const v1 = pts[first].roll.v, v2 = pts[last].roll.v, diff = Math.abs(v2 - v1);
  let battleVar = 0;
  if (o.unit === '%' && o.ceil === 100 && o.floor === 0) {
    const p = Math.min(0.98, Math.max(0.02, ((v1 * n1 + v2 * n2) / (n1 + n2)) / 100));
    battleVar = 1e4 * p * (1 - p);
  }
  const totN = active.reduce((t, d) => t + d.n, 0), mean = active.reduce((t, d) => t + d.n * d.v, 0) / totN;
  const dayVar = active.reduce((t, d) => t + d.n * (d.v - mean) ** 2, 0) / Math.max(1, active.length - 1);
  const effVar = Math.max(battleVar, dayVar);
  if (!(effVar > 0)) return '';
  const se = Math.sqrt(effVar * (1 / n1 + 1 / n2)), crit = tCrit(0.05, Math.max(1, active.length - 2));
  return diff >= crit * se ? ', larger than normal window-to-window swing' : ', within normal window-to-window swing';
}
// Longer stretches are smoothed over more days: 7 for a month, 14 up to about five months, 30 beyond.
const trendSpan = days => days <= 45 ? 7 : days <= 150 ? 14 : 30;
// 1, 2, 2.5 or 5 times a power of ten, at least `raw`.
function niceStep(raw) {
  const e = Math.pow(10, Math.floor(Math.log10(raw)));
  return e * [1, 2, 2.5, 5, 10].find(m => m * e >= raw * (1 - 1e-9));
}
// The value range a trend plot shows, on round steps: the rolling line, the reference value and zero
// (for signed measures) in full, at least `minSpan` tall, and each day's own value as long as the
// range stays within three times that height, so a lucky day cannot flatten the line. Days beyond it
// are drawn at the edge. Clamped to [floor, ceil]. Null when there is nothing to show.
function trendDomain(pts, ref, { minSpan = 1, floor = -Infinity, ceil = Infinity, zero = false } = {}) {
  const fin = Number.isFinite, rolls = pts.map(p => p.roll.v).filter(fin), days = pts.map(p => p.day.v).filter(fin);
  let core = rolls.concat(fin(ref) ? [ref] : [], zero ? [0] : []);
  if (rolls.length < 2) core = core.concat(days);          // no line to fit: fit the days instead
  if (!core.length) return null;
  let lo = Math.min(...core), hi = Math.max(...core);
  const room = (Math.max(minSpan, hi - lo) * 3 - (hi - lo)) / 2;
  if (days.length) { lo = Math.max(Math.min(lo, ...days), lo - room); hi = Math.min(Math.max(hi, ...days), hi + room); }
  if (hi - lo < minSpan) { const m = (lo + hi) / 2; lo = m - minSpan / 2; hi = m + minSpan / 2; }
  const pad = (hi - lo) * 0.08;
  lo -= pad; hi += pad;
  if (lo < floor) { hi += floor - lo; lo = floor; }
  if (hi > ceil) { lo = Math.max(floor, lo - (hi - ceil)); hi = ceil; }
  const step = niceStep((hi - lo) / 5);
  const tidy = v => +v.toPrecision(12);              // 0.6, not 0.6000000000000001
  return { lo: tidy(Math.max(floor, Math.floor(lo / step + 1e-9) * step)), hi: tidy(Math.min(ceil, Math.ceil(hi / step - 1e-9) * step)), step };
}

/* ---------- replay scoreboard ---------- */
// One scoreboard figure for a player of a replay summary, null when the battle did not record it.
// xp, dmg, kills, spot, pot and life are stored as they are; the rest are worked out here.
function scoreValue(p, k) {
  const r = p && p.res;
  if (!r) return null;
  if (k === 'taken') return r.rd ? Object.values(r.rd).reduce((t, x) => t + x, 0) : null;
  if (k === 'fires') return r.rib ? r.rib.BURN || 0 : null;
  if (k === 'cits') return r.rib ? r.rib.CITADEL || 0 : null;
  if (k === 'hit') return r.shots ? r.hits / r.shots * 100 : null;
  return typeof r[k] === 'number' ? r[k] : null;
}
// 'BASE_CAPTURE_ASSIST' -> 'Base capture assist': a readable label for a game constant with no label of its own.
function tidyName(raw) {
  const t = String(raw == null ? '' : raw).replace(/_+/g, ' ').trim().toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/* ---------- the battle being played ---------- */
// '47_Sleeping_Giant' -> 'Sleeping Giant', '15_NE_north' -> 'North': the same rule as the engine's _map_title.
function mapTitle(key) {
  let parts = String(key || '').split('_').filter(Boolean);
  if (parts.length && (/^\d+$/.test(parts[0]) || (parts[0].length <= 3 && /^\d+$/.test(parts[0].slice(1))))) parts = parts.slice(1);
  if (parts.length && /^[A-Z]{2}$/.test(parts[0])) parts = parts.slice(1);
  return parts.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || String(key || '');
}
// Who was in the analysed battles. rosters: [{ id, d: ISO date, n: [lower-case names in that battle],
// x: [those of them on the other team from the recording player] }]; x is missing from rosters kept
// before it was. -> Map name -> { n: battles together, last: newest date, games: [{ id, d, foe }] newest
// first }, foe true or false, or null where the roster does not say.
function metLog(rosters) {
  const out = new Map();
  for (const r of rosters) {
    if (!r || !Array.isArray(r.n)) continue;
    const d = String(r.d || ''), foes = Array.isArray(r.x) ? new Set(r.x) : null;
    for (const name of new Set(r.n)) {
      const m = out.get(name) || { n: 0, last: '', games: [] };
      m.n++; if (d > m.last) m.last = d;
      m.games.push({ id: r.id == null ? null : r.id, d, foe: foes ? foes.has(name) : null });
      out.set(name, m);
    }
  }
  for (const m of out.values()) m.games.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  return out;
}
// Each class's mean of one figure on the two teams of a battle. rows: [{ cls, ours: bool, v }], v null where
// a player has none; order: the classes in the order wanted. -> [{ cls, ours: { v, n }, theirs: { v, n } }]
// for each class in order that either team has, v null when no player of the class on that side has a figure.
function classMeans(rows, order) {
  const at = new Map();
  for (const r of rows) {
    if (!r || !r.cls) continue;
    if (!at.has(r.cls)) at.set(r.cls, { ours: [], theirs: [] });
    if (Number.isFinite(r.v)) at.get(r.cls)[r.ours ? 'ours' : 'theirs'].push(r.v);
  }
  const mean = l => ({ v: l.length ? l.reduce((t, x) => t + x, 0) / l.length : null, n: l.length });
  const keys = order.filter(c => at.has(c)).concat([...at.keys()].filter(c => !order.includes(c)));
  return keys.map(cls => ({ cls, ours: mean(at.get(cls).ours), theirs: mean(at.get(cls).theirs) }));
}
// Two teams' figures as two bars: the larger fills its bar, the other is its share of that, in %.
// diff is ours less theirs. Null unless both are numbers; zero and zero is two empty bars.
function teamBars(ours, theirs) {
  if (!Number.isFinite(ours) || !Number.isFinite(theirs)) return null;
  const top = Math.max(Math.abs(ours), Math.abs(theirs));
  return { ours: top ? Math.abs(ours) / top * 100 : 0, theirs: top ? Math.abs(theirs) / top * 100 : 0, diff: ours - theirs };
}

/* ---------- one battle rated on the Personal Rating scale ---------- */
// The PR formula for a single battle in one ship, from its damage and kills against that ship's
// server averages. The win term is held at the average (150 points): one win or loss says little
// about one player. null when the ship has no averages yet.
function battlePr(expected, shipId, damage, kills) {
  const e = expected && expected.get(shipId);
  if (!e || typeof damage !== 'number' || !(damage >= 0)) return null;
  return 700 * Math.max(0, (damage / e[0] - 0.4) / 0.6) + 300 * Math.max(0, ((kills || 0) / e[1] - 0.1) / 0.9) + 150;
}

/* ---------- the replay listing and session stats (after WoWs Toolkit) ---------- */
// items: battles, newest first, each { date, shipName, result, rated }. by: 'date' | 'ship' | 'none'.
// -> [{ key, name, items, w, l, wr }]: a group's record counts Random and Ranked battles unless allModes.
function groupBattles(items, by, allModes) {
  if (by !== 'date' && by !== 'ship') return [{ key: '', name: '', items: items.slice(), w: 0, l: 0, wr: null }];
  const groups = new Map();
  for (const it of items) {
    let key, name;
    if (by === 'ship') key = name = it.shipName || 'Unknown ship';
    else { const d = new Date(it.date); if (isNaN(d)) key = name = 'Unknown date'; else { key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; name = d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }); } }
    let g = groups.get(key);
    if (!g) groups.set(key, g = { key, name, items: [], w: 0, l: 0, wr: null, _wins: 0, _n: 0, _open: 0 });
    g.items.push(it);
    if (allModes || it.rated) {
      g._n++; g._wins += winShare(it);
      if (!it.result) g._open++; else if (it.result === 'win') g.w++; else if (it.result === 'loss') g.l++;
    }
  }
  const out = [...groups.values()];
  for (const g of out) { g.wr = g._n > g._open ? g._wins / g._n * 100 : null; delete g._wins; delete g._n; delete g._open; }
  if (by === 'ship') out.sort((x, y) => y.items.length - x.items.length || (x.name < y.name ? -1 : 1));
  return out;
}
// items: battles { ship (id), shipName, result, survived, rated, damage, kills, mc, mce, net, gross, fxp }. -> totals and a row
// per ship, most played first. The win rate and PR are battleSum's, MC is mcSum's (mcs: all it says) over the battles PR counts.
function sessionStats(items, expected) {
  const isRated = x => x.rated !== false && x.rated !== 0;
  const tally = list => {
    const t = battleSum(list, expected), dm = list.filter(x => x.damage != null), mcs = mcSum(list.filter(isRated));
    return { n: t.n, w: t.w, l: t.l, open: t.open, wr: t.wr, dmg: dm.length ? dm.reduce((s, x) => s + x.damage, 0) / dm.length : null,
      kills: dm.length ? dm.reduce((s, x) => s + (x.kills || 0), 0) / dm.length : null, pr: t.pr ? t.pr.pr : null, mc: mcs.mc, mcs, ratedN: t.rated, unrated: t.unrated };
  };
  const all = tally(items), ratedOnly = all.ratedN > 0 && all.unrated > 0 ? tally(items.filter(isRated)) : null;
  const ships = new Map(), total = k => { const l = items.filter(x => x[k] != null); return l.length ? l.reduce((t, x) => t + x[k], 0) : null; };
  for (const x of items) { const k = x.ship || x.shipName; if (!ships.has(k)) ships.set(k, []); ships.get(k).push(x); }
  const best = items.filter(x => x.kills != null).sort((x, y) => y.kills - x.kills)[0], max = items.filter(x => x.damage != null).sort((x, y) => y.damage - x.damage)[0];
  return Object.assign(all, { ratedOnly, best: best ? { name: best.shipName, kills: best.kills } : null, max: max ? { name: max.shipName, damage: max.damage } : null, fxp: total('fxp'), gross: total('gross'), net: total('net'),
    ships: [...ships.values()].map(l => Object.assign(tally(l), { ship: l[0].ship, name: l[0].shipName })).sort((x, y) => y.n - x.n || (x.name < y.name ? -1 : 1)) });
}

/* ---------- searching the replay library ---------- */
// "win bb damage>=100000 map:north" -> a test for one battle { map, ship, name, cls, tier, result,
// damage, kills, hit, pr, date }. Words must all match. key:text looks in one field (result, map,
// ship, player, class, tier, date); key>=number compares damage, kills, hit, pr or tier; any other
// word is looked for in the map, ship and player names, or is a result or a class by itself.
const QUERY_NUM = { damage: 'damage', dmg: 'damage', kills: 'kills', hit: 'hit', hits: 'hit', pr: 'pr', mc: 'mc', tier: 'tier' };
const QUERY_CLS = { dd: 'DD', destroyer: 'DD', ca: 'CA', cl: 'CA', cruiser: 'CA', bb: 'BB', battleship: 'BB', cv: 'CV', carrier: 'CV', ss: 'SS', sub: 'SS', submarine: 'SS' };
const QUERY_RES = { win: 'win', won: 'win', victory: 'win', loss: 'loss', lost: 'loss', defeat: 'loss', draw: 'draw' };
function replayQuery(q) {
  const tests = [], has = (v, w) => String(v || '').toLowerCase().includes(w);
  for (const raw of String(q || '').toLowerCase().split(/\s+/).filter(Boolean)) {
    const cmp = /^([a-z]+)(>=|<=|>|<|=)(-?\d+(?:\.\d+)?)(k?)$/.exec(raw), kv = /^([a-z]+):(.+)$/.exec(raw);
    if (cmp && QUERY_NUM[cmp[1]]) {
      const f = QUERY_NUM[cmp[1]], n = +cmp[3] * (cmp[4] ? 1000 : 1), op = cmp[2];
      tests.push(r => r[f] != null && (op === '>=' ? r[f] >= n : op === '<=' ? r[f] <= n : op === '>' ? r[f] > n : op === '<' ? r[f] < n : Math.round(r[f]) === n));
    } else if (kv) {
      const k = kv[1], v = kv[2];
      if (k === 'result' || k === 'outcome') tests.push(r => r.result === (QUERY_RES[v] || v));
      else if (k === 'class') tests.push(r => r.cls === (QUERY_CLS[v] || v.toUpperCase()));
      else if (k === 'tier') tests.push(r => String(r.tier) === v);
      else if (k === 'map') tests.push(r => has(r.map, v));
      else if (k === 'ship') tests.push(r => has(r.ship, v));
      else if (k === 'player' || k === 'name') tests.push(r => has(r.name, v));
      else if (k === 'date') tests.push(r => String(r.date || '').startsWith(v));
      else if (k === 'mode') tests.push(r => has(r.mode, v));
      else if (k === 'div' || k === 'division') tests.push(r => (r.div || []).some(n => has(n, v)));
      else tests.push(() => false);
    } else if (QUERY_RES[raw]) tests.push(r => r.result === QUERY_RES[raw]);
    else if (QUERY_CLS[raw]) tests.push(r => r.cls === QUERY_CLS[raw] || has(r.ship, raw));
    else tests.push(r => has(r.map, raw) || has(r.ship, raw) || has(r.name, raw));
  }
  return r => tests.every(t => t(r));
}

/* ---------- builds and ship stats from replays ---------- */
// The game's own name for a thing, from the names its install provides ({ IDS_...: text }), '' when it
// has none. kind: ship (code such as PBSB110), up (upgrade), co (consumable), sk (captain skill), ach.
const snakeUp = s => String(s).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
function gameName(names, kind, id) {
  if (!names || !id) return '';
  const u = String(id).toUpperCase();
  const key = kind === 'ship' ? 'IDS_' + u : kind === 'up' ? 'IDS_TITLE_' + u : kind === 'co' ? 'IDS_DOCK_CONSUME_TITLE_' + u
    : kind === 'sk' ? 'IDS_SKILL_' + snakeUp(id) : kind === 'ach' ? 'IDS_ACHIEVEMENT_' + u : kind === 'sg' ? 'IDS_' + u : kind === 'cons' ? 'IDS_BATTLEHINT_TYPE_CONSUMABLE_' + u : '';
  return (key && names[key]) || '';
}
// A name to show: the game's, else the internal one made readable (PCM030_MainWeapon_Mod_I -> Main Weapon Mod I).
function buildLabel(names, kind, id) {
  return gameName(names, kind, id) || String(id || '').replace(/^P[A-Z]{2,3}\d+_/, '').replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim() || 'Unknown';
}
// A short code for a build item, as the Builds view shows it: the first letter of each word of its name,
// with a number or Roman numeral kept as digits and small words left out.
// "Main Battery Modification 3" -> MBM3, "Main Weapon Mod I" -> MWM1, "Super-Heavy AP Shells" -> SHAS.
const ROMAN_N = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
function buildCode(label) {
  let out = '';
  for (const w of String(label || '').split(/[\s\-\u2013/]+/)) {
    if (/^\d+$/.test(w)) out += w;
    else if (ROMAN_N[w]) out += ROMAN_N[w];
    else if (w && !/^(of|and|the|for|a|an|to)$/i.test(w)) { const c = w.match(/[A-Za-z0-9]/); if (c) out += c[0].toUpperCase(); }
  }
  return out || '?';
}
// Adds up per-battle ship records ({ ps: [player rows] }, written by shRecord in replays.js) by ship.
// A row: si/id/sn/c/t identify the ship, me marks the recording player, w is 1 won / 0 lost / null,
// dmg, k, sh and h (main-battery shells fired and hit), ld/ln and ms/mn (median lead and miss in metres
// with the salvos behind them), tk (hits taken bow-on, angled, broadside), b the build (up, sk, co),
// nm the player's name and tm 1 on the recorder's team; sv, on the recorder's own row, 1 afloat / 0 sunk,
// so a battle of theirs with no result counts as winShare says. A record's id and d are the battle's.
// -> one entry per ship, most battles first; ups is per slot [[name, count]], sks and cos [[name, count]],
// games each time it was sailed { id, d, nm, me, tm, w, dmg, k }, newest first.
function shipTable(records, opt = {}) {
  const ships = new Map(), bump = (m, k) => m.set(k, (m.get(k) || 0) + 1), ranked = m => [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const rec of records || []) for (const r of (rec && rec.ps) || []) {
    if (opt.me && !r.me) continue;
    const key = r.si || 'id' + r.id;
    let s = ships.get(key);
    if (!s) ships.set(key, s = { key, si: r.si || '', id: r.id || 0, sn: r.sn || '', cls: r.c || '', tier: r.t || 0, n: 0, wins: 0, decided: 0, dmg: 0, dmgN: 0, kills: 0, shots: 0, hits: 0,
      lead: 0, leadN: 0, miss: 0, missN: 0, taken: [0, 0, 0], builds: 0, upN: 0, skN: 0, up: [], sk: new Map(), co: new Map(), games: [] });
    s.n++;
    s.games.push({ id: rec.id || '', d: rec.d || '', nm: r.nm || '', me: !!r.me, tm: r.tm ? 1 : 0, w: r.w === 1 || r.w === 0 ? r.w : null, dmg: typeof r.dmg === 'number' ? r.dmg : null, k: r.k || 0 });
    if (r.w === 1 || r.w === 0) { s.decided++; s.wins += r.w; }
    else if (r.me && r.sv != null) { s.decided++; s.wins += winShare({ survived: !!r.sv }); }
    if (typeof r.dmg === 'number') { s.dmg += r.dmg; s.dmgN++; s.kills += r.k || 0; }
    if (r.sh > 0) { s.shots += r.sh; s.hits += r.h || 0; }
    if (r.ld != null && r.ln > 0) { s.lead += r.ld * r.ln; s.leadN += r.ln; }
    if (r.ms != null && r.mn > 0) { s.miss += r.ms * r.mn; s.missN += r.mn; }
    if (r.tk) for (let i = 0; i < 3; i++) s.taken[i] += r.tk[i] || 0;
    const b = r.b;
    if (!b) continue;
    s.builds++;
    if (b.up) { s.upN++; b.up.forEach((u, i) => { if (!s.up[i]) s.up[i] = new Map(); bump(s.up[i], u || ''); }); }
    if (b.sk) { s.skN++; for (const k of b.sk) bump(s.sk, k); }
    for (const c of b.co || []) bump(s.co, c);
  }
  return [...ships.values()].map(s => {
    const tk = s.taken[0] + s.taken[1] + s.taken[2];
    return { key: s.key, si: s.si, id: s.id, sn: s.sn, cls: s.cls, tier: s.tier, n: s.n, builds: s.builds, upN: s.upN, skN: s.skN,
      win: s.decided ? s.wins / s.decided * 100 : null, dmg: s.dmgN ? s.dmg / s.dmgN : null, kills: s.dmgN ? s.kills / s.dmgN : null,
      hit: s.shots ? s.hits / s.shots * 100 : null, shots: s.shots, lead: s.leadN >= 5 ? s.lead / s.leadN : null, leadN: s.leadN, miss: s.missN >= 5 ? s.miss / s.missN : null, missN: s.missN,
      broad: tk >= 5 ? s.taken[2] / tk * 100 : null, takenN: tk, ups: Array.from(s.up, m => ranked(m || new Map())), sks: ranked(s.sk), cos: ranked(s.co),
      games: s.games.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0)) };
  }).sort((a, b) => b.n - a.n || (a.key < b.key ? -1 : 1));
}
// Ships against items for one kind ('sk' or 'up'): the share of each ship's builds that carry each item.
// -> { cols: [item names, most used first], rows: [{ ship, n, cells: [share 0-100 or null] }] }
function buildMatrix(table, kind) {
  const total = new Map(), per = [];
  for (const s of table) {
    const n = kind === 'sk' ? s.skN : s.upN;
    if (!n) continue;
    const m = new Map();
    for (const [name, c] of kind === 'sk' ? s.sks : s.ups.flat()) if (name) { m.set(name, (m.get(name) || 0) + c); total.set(name, (total.get(name) || 0) + c); }
    per.push({ ship: s, n, m });
  }
  const cols = [...total].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(x => x[0]);
  return { cols, rows: per.map(r => ({ ship: r.ship, n: r.n, cells: cols.map(c => r.m.has(c) ? r.m.get(c) / r.n * 100 : null) })) };
}

/* ---------- heatmaps: where ships spend their time on each map ---------- */
// The map is cut into HEAT_N by HEAT_N cells, cell = row * HEAT_N + column, row 0 at the top (north)
// as the map is drawn. A track holds one position every two seconds, so a count of 1 is two seconds.
const HEAT_N = 100;
// One battle's record: the track samples of every human player from the start of the battle, counted
// by cell and kept by ship type and side (0 the recorder's team, 1 the other team, 2 the recorder).
// -> { map, name, mode, d, ps: [[type, side, [cell, count, cell, count, ...]], ...] }
function heatRecord(a, size) {
  const m = (a && a.meta) || {}, W = size > 0 ? size : m.size, by = new Map();
  const rec = { map: m.map || '', name: m.mapName || '', mode: m.gameType || m.mode || '', d: m.date || '', ps: [] };
  if (!(W > 0) || !rec.map) return rec;
  for (const p of a.players || []) {
    const tr = (a.tracks || {})[p.e];
    if (p.bot || !p.cls || !tr) continue;
    const side = p.e === m.me ? 2 : p.team === m.myTeam ? 0 : 1, key = p.cls + side;
    let cells = by.get(key);
    if (!cells) by.set(key, cells = new Map());
    for (let i = 0; i + 2 < tr.length; i += 4) {
      if (m.start != null && tr[i] < m.start) continue;                 // the countdown, everyone still at the spawn
      const c = Math.floor((tr[i + 1] / W + 0.5) * HEAT_N), r = Math.floor((0.5 - tr[i + 2] / W) * HEAT_N);
      if (c < 0 || r < 0 || c >= HEAT_N || r >= HEAT_N) continue;
      cells.set(r * HEAT_N + c, (cells.get(r * HEAT_N + c) || 0) + 1);
    }
  }
  for (const [key, cells] of by) if (cells.size) rec.ps.push([key.slice(0, -1), +key.slice(-1), [...cells].sort((x, y) => x[0] - y[0]).flat()]);
  return rec;
}
// The maps that have records, most battles first. -> [{ map, name, n }]
function heatMaps(records) {
  const maps = new Map();
  for (const rec of records || []) {
    if (!rec || !rec.map || !rec.ps || !rec.ps.length) continue;
    const x = maps.get(rec.map) || { map: rec.map, name: rec.name || rec.map, n: 0 };
    x.n++; maps.set(rec.map, x);
  }
  return [...maps.values()].sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
}
// Records added up into one grid per ship type. opt: map, mode (both exact, empty for any) and
// who: 'all', 'ally' (the recorder's team, recorder included), 'enemy' or 'me'.
// -> { n: battles, layers: { type: Float64Array(HEAT_N * HEAT_N) } }
function heatSum(records, opt = {}) {
  const layers = {}, who = opt.who || 'all';
  let n = 0;
  for (const rec of records || []) {
    if (!rec || !rec.ps || !rec.ps.length || (opt.map && rec.map !== opt.map) || (opt.mode && rec.mode !== opt.mode)) continue;
    n++;
    for (const [cls, side, cells] of rec.ps) {
      if (who === 'me' ? side !== 2 : who === 'ally' ? side === 1 : who === 'enemy' ? side !== 1 : false) continue;
      const g = layers[cls] || (layers[cls] = new Float64Array(HEAT_N * HEAT_N));
      for (let i = 0; i + 1 < cells.length; i += 2) if (cells[i] >= 0 && cells[i] < g.length) g[cells[i]] += cells[i + 1];
    }
  }
  return { n, layers };
}
// A grid smoothed by a 1-2-1 kernel along rows and columns, `passes` times; the total is kept
// apart from what spills over the edge.
function heatBlur(g, n = HEAT_N, passes = 2) {
  let src = Float64Array.from(g);
  for (let k = 0; k < passes; k++) {
    const mid = new Float64Array(src.length), out = new Float64Array(src.length);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) mid[r * n + c] = ((c ? src[r * n + c - 1] : 0) + 2 * src[r * n + c] + (c < n - 1 ? src[r * n + c + 1] : 0)) / 4;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) out[r * n + c] = ((r ? mid[(r - 1) * n + c] : 0) + 2 * mid[r * n + c] + (r < n - 1 ? mid[(r + 1) * n + c] : 0)) / 4;
    src = out;
  }
  return src;
}
// The value a grid is drawn against: the q-th quantile of its cells above zero, so a few crowded
// cells (a spawn, a favourite island) do not wash the rest out. 0 for an empty grid.
function heatTop(g, q = 0.98) {
  const v = Array.from(g).filter(x => x > 0).sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : 0;
}
// The share (0-1) of a grid's total in each lettered map square, ten by ten: [row * 10 + column].
function heatSquares(g, n = HEAT_N) {
  const out = new Float64Array(100), k = n / 10;
  let all = 0;
  for (let i = 0; i < g.length; i++) { all += g[i]; out[Math.floor(Math.floor(i / n) / k) * 10 + Math.floor((i % n) / k)] += g[i]; }
  if (all) for (let i = 0; i < 100; i++) out[i] /= all;
  return out;
}

/* ---------- the battle inspector: scoreboard figures in the manner of WoWs Toolkit ---------- */
// The rules here (which result fields make up each figure, the damage mix, Personal Rating for one
// battle, Match Contribution, the credits sums and the build links) follow landaire/wows-toolkit (MIT).
// A player's res holds the game's own fields by suffix: dx damage_*, rx received_damage_*, hx hits_*.
const DETAIL = [['main_ap', 'AP'], ['main_cs', 'SAP'], ['main_he', 'HE'], ['atba_ap', 'AP Sec'], ['atba_ap_manual', 'AP Sec (Manual)'], ['atba_cs', 'SAP Sec'], ['atba_cs_manual', 'SAP Sec (Manual)'],
  ['atba_he', 'HE Sec'], ['atba_he_manual', 'HE Sec (Manual)'], ['tpd', 'Torps'], ['tpd_normal', 'Torps'], ['tpd_deep', 'Deep Water Torps'], ['tpd_alter', 'Alt Torps'], ['tpd_photon', 'Photon Torps'],
  ['bomb_avia', 'HE Bomb'], ['bomb_alt', 'Alt Bomb'], ['bomb_airsupport', 'Air Support Bomb'], ['dbomb_airsupport', 'Air Support Depth Charge'], ['tbomb_avia', 'Torpedo Bomber'],
  ['tbomb_alt', 'Torpedo Bomber (Alt)'], ['tbomb_airsupport', 'Torpedo Bomber Air Support'], ['fire', 'Fire'], ['ram', 'Ram'], ['flood', 'Flood'], ['dbomb', 'Depth Charge'],
  ['dbomb_direct', 'Depth Charge (Direct)'], ['dbomb_splash', 'Depth Charge (Splash)'], ['sea_mine', 'Sea Mine'], ['rocket_avia', 'Rocket'], ['rocket_alt', 'Alt Rocket'],
  ['rocket_airsupport', 'Air Supp Rocket'], ['skip_avia', 'Skip Bomb'], ['skip_alt', 'Alt Skip Bomb'], ['skip_airsupport', 'Air Supp Skip Bomb'], ['missile', 'Missile'], ['wave', 'Wave'],
  ['charge_laser', 'Charge Laser'], ['pulse_laser', 'Pulse Laser'], ['axis_laser', 'Axis Laser'], ['phaser_laser', 'Phaser Laser'], ['phaser_laser_splash', 'Phaser Laser (Splash)']];
const DETAIL_SUMS = new Set(['bomb', 'tbomb', 'rocket', 'skip', 'adbomb', 'airdefense', 'planes_by_plane', 'shields']);   // the game's own totals of the lines above, and damage to aircraft
// { suffix: amount } -> [[label, amount, suffix]] in the scoreboard's order, the game's sub-totals left out.
// received: the taken side, where depth charges come as one figure.
function detailLines(obj, received) {
  const o = obj || {}, out = [], seen = new Set();
  for (const [k, label] of DETAIL) {
    if (received ? (k === 'dbomb_direct' || k === 'dbomb_splash') : (k === 'dbomb' && (o.dbomb_direct || o.dbomb_splash))) { seen.add(k); continue; }
    seen.add(k);
    if (o[k] > 0) out.push([label, o[k], k]);
  }
  for (const k of Object.keys(o)) if (!seen.has(k) && !DETAIL_SUMS.has(k) && o[k] > 0) out.push([tidyName(k), o[k], k]);
  return out;
}
const detailSum = (obj, received) => detailLines(obj, received).reduce((t, x) => t + x[1], 0);
// The kinds of the damage-mix bar with the toolkit's colours.
const MIX = [['ap', 'AP', '#8CC8FF'], ['sap', 'SAP', '#FF6464'], ['he', 'HE', '#FFB450'], ['sec', 'Secondary', '#FFB450'], ['plane', 'Plane', '#C8A0FF'], ['ram', 'Ram', '#B4825A'],
  ['torp', 'Torpedo', '#64FFA0'], ['fire', 'Fire', '#FFE146'], ['flood', 'Flood', '#506EEB'], ['other', 'Other', '#A0A0A0']];
function mixKind(k) {
  if (k === 'main_ap') return 'ap';
  if (k === 'main_cs') return 'sap';
  if (k === 'main_he') return 'he';
  if (/^atba_/.test(k)) return 'sec';
  if (/^(bomb|tbomb|rocket|skip)_(avia|alt|airsupport)$/.test(k) || k === 'dbomb_airsupport') return 'plane';
  if (k === 'ram' || k === 'fire' || k === 'flood') return k;
  if (/^tpd/.test(k)) return 'torp';
  return 'other';
}
// -> [{ k, label, c, v, share }]: shells, secondaries, aircraft and ramming by size, then torpedoes, fire, flooding, other.
function damageMix(obj, received) {
  const sums = {};
  for (const [, v, k] of detailLines(obj, received)) { const kind = mixKind(k); sums[kind] = (sums[kind] || 0) + v; }
  const total = Object.values(sums).reduce((t, x) => t + x, 0);
  if (!total) return [];
  const seg = m => ({ k: m[0], label: m[1], c: m[2], v: sums[m[0]], share: sums[m[0]] / total });
  return MIX.slice(0, 6).filter(m => sums[m[0]]).map(seg).sort((a, b) => b.v - a.v).concat(MIX.slice(6).filter(m => sums[m[0]]).map(seg));
}
// The Hits column: main battery shells, or rockets and skip bombs for a carrier.
function relevantHits(hx, cls) {
  if (!hx) return null;
  const n = k => hx[k] || 0;
  return cls === 'CV' ? n('rocket_avia') + n('rocket_alt') + n('rocket_airsupport') + n('skip_avia') + n('skip_alt') + n('skip_airsupport') : n('main_he') + n('main_cs') + n('main_ap');
}
// (A), (B)... per team in the order of the division numbers. players: [{ e, team, div }] -> Map e -> 'A'
function divisionLetters(players) {
  const out = new Map(), teams = new Map();
  for (const p of players || []) if (p.div > 0) { if (!teams.has(p.team)) teams.set(p.team, new Set()); teams.get(p.team).add(p.div); }
  const letter = new Map([...teams].map(([t, ids]) => [t, new Map([...ids].sort((a, b) => a - b).map((id, i) => [id, String.fromCharCode(65 + i)]))]));
  for (const p of players || []) if (p.div > 0) out.set(p.e, letter.get(p.team).get(p.div));
  return out;
}
// Commander skill points: 0-9 bad, 10-12 warning, 13-16 caution, 17 and up good.
function skillTone(points, warning) { return warning || points <= 9 ? 'bad' : points <= 12 ? 'warn' : points <= 16 ? 'caution' : 'good'; }
// What the game calls a kind of battle (a replay's matchGroup), in a word that goes before "battles".
const BATTLE_KINDS = { pvp: 'Random', cooperative: 'Co-op', ranked: 'Ranked', pve: 'Operation', clan: 'Clan', brawl: 'Brawl', event: 'Event' };
const battleKind = mode => (Object.hasOwn(BATTLE_KINDS, mode) ? BATTLE_KINDS[mode] : mode ? tidyName(mode) : 'Unknown');
const ratedBattle = type => /^(random|ranked|oldranked|pvp)/i.test(String(type || '').replace(/battle$/i, ''));
const randomBattle = type => /^(random|pvp)/i.test(String(type || '').replace(/battle$/i, ''));
// The Match Contribution of a battle without its full results (the player was sunk and left, or an older
// Deck Log read it), from what is known all the same. b: { ship (id), cls, damage, kills, alive (seconds),
// mates (the ship ids of the player's team) }. -> points, null without the ship's averages.
// Damage and kills count as in matchContribution. The rest of it goes with the class, the minutes alive and
// the damage beside what the team's ships do on average. Those figures were fitted on 3,998 players in 169
// Random battles with their results: tried on battles left out of the fit they explain 98% of the differences
// in MC, 134 points off for one battle and 12 (give or take 22) too low on average for the recording player.
// That is good enough in a mean over battles, never as the MC of one. Fit them again when matchContribution changes.
const MC_REST = { DD: [10, 24], CA: [70, 11], BB: [100, 5], CV: [170, -1], SS: [0, 16] }, MC_TEAM = 230, MC_EXIT_DOT = 1.03;
function mcEstimate(b, expected) {
  const e = expected && expected.get(b.ship), rest = MC_REST[b.cls];
  if (!e || !(e[0] > 0) || !(e[1] > 0) || !rest || typeof b.damage !== 'number' || !(b.alive >= 0)) return null;
  const team = (b.mates || []).map(id => (expected.get(id) || [0])[0]).filter(v => v > 0), avg = team.length ? team.reduce((t, v) => t + v, 0) / team.length : e[0];
  const rawDmg = b.early && b.damage > 0 ? b.damage * MC_EXIT_DOT : b.damage;
  const priShare = typeof b.priShare === 'number' && b.priShare > 0 ? Math.min(1, b.priShare) : 0;
  const wDmg = typeof b.wDamage === 'number' && b.wDamage >= 0 ? b.wDamage : rawDmg * (1 + 0.2 * priShare);
  let intercept = rest[0];
  if (b.sunk && b.alive < 540) {
    const surv = Math.max(0, Math.min(1, b.alive / 540));
    intercept = rest[0] * surv - (1 - surv) * 0.5 * (MC_PENALTY[b.cls] || 0);
  }
  return Math.max(0, mcDamage(wDmg, e[0]) + mcKills(b.kills || 0, e[1]) + intercept + rest[1] * b.alive / 60 + MC_TEAM * rawDmg / avg);
}
// The mean Match Contribution of battles that can have one: each counts with its own (mc), else with the
// estimate (mce). Without those a player's worst battles drop out, the ones they were sunk in and left. Every
// mean of MC comes from here. -> { mc, n, est, out }: the mean (null for none), the battles in it, how many of
// those are estimated, and how many have neither.
function mcSum(battles) {
  const t = { mc: null, n: 0, est: 0, out: 0 };
  let s = 0;
  for (const b of battles) {
    const own = typeof b.mc === 'number', v = own ? b.mc : b.mce;
    if (typeof v !== 'number') { t.out++; continue; }
    s += v; t.n++;
    if (!own) t.est++;
  }
  if (t.n) t.mc = s / t.n;
  return t;
}
// The same for the stats page. battles: [{ ship, mc, mce, div }]; mode 'all', 'solo' or 'div'; ships: a Set
// of ship ids, or nothing for every ship.
function mcMean(battles, mode = 'all', ships = null) {
  return mcSum((battles || []).filter(b => b && !(mode === 'solo' && b.div) && !(mode === 'div' && !b.div) && !(ships && !ships.has(b.ship))));
}
// Personal Rating of one battle with its three parts. won: whether the recording player won.
function prParts(expected, shipId, damage, kills, won) {
  const e = expected && expected.get(shipId);
  if (!e || typeof damage !== 'number' || !(e[0] > 0)) return null;
  const parts = [
    { label: 'Damage', pts: 700 * Math.max(0, (damage / e[0] - 0.4) / 0.6), avg: 700, basis: 'Dynamic', detail: `${fmtInt(damage)} vs ${fmtInt(e[0])} expected` },
    { label: 'Kills', pts: 300 * Math.max(0, ((kills || 0) / e[1] - 0.1) / 0.9), avg: 300, basis: 'Dynamic', detail: `${kills || 0} vs ${e[1].toFixed(2)} expected` },
    { label: 'Win', pts: 150 * Math.max(0, ((won ? 1 : 0) / e[2] - 0.7) / 0.3), avg: 150, basis: 'Dynamic', detail: `${won ? 1 : 0} won vs ${e[2].toFixed(2)} expected` },
  ];
  return { total: parts.reduce((t, x) => t + x.pts, 0), parts };
}
const fmtInt = n => Math.round(n).toLocaleString('en-US');
const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const MC_PENALTY = { DD: 0, SS: 0, CV: 0, CA: 40, BB: 150 };
// What every player's Match Contribution is measured against: team and class totals of one battle.
function mcContext(players) {
  const team = new Map(), cls = new Map(), by = new Map();
  for (const p of players || []) {
    by.set(p.e, p);
    const r = p.res;
    if (!r) continue;
    const t = team.get(p.team) || { dmg: 0, dealers: 0, players: 0, pot: 0 };
    if (typeof r.dmg === 'number') { t.dmg += r.dmg; t.dealers++; }
    if (p.hp > 0) {
      t.players++; t.pot += r.pot || 0;
      const c = cls.get(p.cls) || { players: 0, pot: 0 };
      c.players++; c.pot += r.pot || 0; cls.set(p.cls, c);
    }
    team.set(p.team, t);
  }
  return { team, cls, by };
}
function spotScore(ratio) {
  return ratio <= 1 ? 1150 * ratio : ratio <= 2 ? 1150 + (ratio - 1) * 600 : ratio <= 7 / 3 ? 1750 + (ratio - 2) * 3 * 700 : 2450 + (ratio - 7 / 3) * 975;
}
// Match Contribution (version 6 of the toolkit's formula) for one player: { total, parts } or { none: reason }.
// The torpedo-warning bonus needs torpedo ranges from the game files and is left out. Two parts use the ship's
// averages, damage and kills, and the others do not: mcInputs works those out, and mcFrom adds the two to them,
// so a battle's MC can be worked out again from what it keeps (mcKept) with the averages of the day it is shown.
function matchContribution(p, ctx, expected, opt = {}) {
  return mcFrom(mcInputs(p, ctx, opt), p && p.ship, expected);
}
const mcDamage = (w, e) => 550 * Math.max(0, (w / e - 0.4) / 0.6);
const mcKills = (k, e) => 150 * Math.max(0, (k / e - 0.1) / 0.9);
// -> { w, k, rest, parts } or { none: reason }: the damage that counts (destroyer and submarine damage 1.2 times),
// the kills, the sum of the parts that do not use the averages, and those parts.
function mcInputs(p, ctx, opt = {}) {
  if (!opt.rated) return { none: 'Match contribution applies only to Random and Ranked battles' };
  if (!opt.ended) return { none: 'The recording ended before the battle did' };
  const r = p && p.res, t = r && ctx.team.get(p.team);
  if (!r || typeof r.dmg !== 'number' || !(p.hp > 0) || !(p.cls in MC_PENALTY) || !t) return { none: '' };
  const parts = [], pot = r.pot || 0;
  const priority = (r.vs || []).reduce((s, x) => { const v = ctx.by.get(x[0]); return s + (v && (v.cls === 'DD' || v.cls === 'SS') ? x[1] : 0); }, 0);
  const weighted = r.dmg + 0.2 * priority;
  if (t.dmg > 0) {
    const share = r.dmg / t.dmg, even = 1 / t.dealers;
    parts.push({ label: 'Share of team damage', pts: 200 * share / even, avg: 200, basis: 'Dynamic', detail: `${(share * 100).toFixed(1)}% of the team's damage to enemies, ${(even * 100).toFixed(1)}% is an even share` });
  }
  const c = ctx.cls.get(p.cls);
  if (c && c.players > 1 && c.pot - pot > 0 && t.pot > 0) {
    const classRatio = pot / ((c.pot - pot) / (c.players - 1)), teamRatio = pot / t.pot * t.players;
    const pts = clampN(100 * (Math.min(classRatio, teamRatio) - 1), 0, 150) - MC_PENALTY[p.cls] * clampN((0.5 - classRatio) / 0.5, 0, 1);
    parts.push({ label: 'Fire drawn', pts, avg: 0, basis: 'Dynamic', detail: `${fmtInt(pot)} potential damage, ${classRatio.toFixed(2)}x the class average, ${teamRatio.toFixed(2)}x an even share of the team's` });
  }
  if (typeof r.spot === 'number') {
    const base = p.cls === 'CA' || p.cls === 'BB' ? 35000 : 75000, ships = r.ssd || 0, shipsBase = base / 65000;
    const ratio = 0.5 * r.spot / base + 0.5 * ships / shipsBase;
    parts.push({ label: 'Spotting', pts: 0.2 * spotScore(ratio), avg: 230, basis: 'Static', detail: `${fmtInt(r.spot)} spotting damage (class average ${fmtInt(base)}), ${ships.toFixed(2)} ships' HP spotted (average ${shipsBase.toFixed(2)})` });
  }
  if (r.obj) {
    const o = r.obj, n = (...ks) => ks.reduce((s, k) => s + (o[k] || 0), 0);
    const cap = n('cp_base_capture', 'cp_neutral_capture', 'cp_team_capture'), block = n('cp_base_block', 'cp_neutral_block', 'cp_team_block', 'cp_earning_block'),
      drop = n('cp_base_drop', 'cp_neutral_drop', 'cp_team_drop'), end = n('cp_battle_end_base', 'cp_battle_end_neutral', 'cp_battle_end_team'), hold = n('cp_hold');
    const f = v => (v / 100).toFixed(0);
    parts.push({ label: 'Objectives', pts: (cap + block + drop + end + 0.25 * hold) / 100, basis: 'Static', bonus: true,
      detail: `Score points: ${f(cap)} capturing, ${f(block)} blocking, ${f(drop)} resetting, ${f(end)} held at the end, ${f(hold)} holding (counted at a quarter)` });
  }
  if (r.aa) {
    const bits = [];
    if (r.aa[0]) bits.push(`${r.aa[0]} attack plane${r.aa[0] === 1 ? '' : 's'}`);
    if (r.aa[1]) bits.push(r.aa[1] === 1 ? '1 fighter or scout' : `${r.aa[1]} fighters and scouts`);
    if (r.aa[2]) bits.push(`${fmtInt(r.aa[2])} AA damage`);
    parts.push({ label: 'Anti-air', pts: 3 * r.aa[0] + 0.75 * r.aa[1] + r.aa[2] / 2000, basis: 'Static', bonus: true, detail: bits.join(', ') });
  }
  if (opt.seen) {
    const cb = p.cb || [];
    const items = cb.slice().sort((a, b) => b[1] - a[1]).map(x => { const v = ctx.by.get(x[0]); return `${Math.round(x[1] * 100)}% of ${(v && (opt.shipName ? opt.shipName(v) : v.shipName)) || 'a ship'} ${x[2] < 1 ? 'at once' : 'in ' + Math.round(x[2]) + ' s'}`; });
    parts.push({ label: 'Critical bursts', pts: 25 * cb.length, basis: 'Static', bonus: true, detail: `${cb.length} critical burst${cb.length === 1 ? '' : 's'}: ${items.join(', ')}. Seen only for ships near the recording player` });
  }
  return { w: weighted, k: r.kills || 0, rest: parts.reduce((s, x) => s + x.pts, 0), parts };
}
// mcInputs' answer with the ship's averages: matchContribution's answer.
function mcFrom(m, ship, expected) {
  if (!m || m.none != null) return m || { none: '' };
  const e = expected && expected.get(ship);
  if (!e || !(e[0] > 0) || !(e[1] > 0)) return { none: '' };
  const parts = [{ label: 'Damage', pts: mcDamage(m.w, e[0]), avg: 550, basis: 'Dynamic', detail: `${fmtInt(m.w)} vs ${fmtInt(e[0])} expected, destroyer and submarine damage x1.2` },
    { label: 'Kills', pts: mcKills(m.k, e[1]), avg: 150, basis: 'Dynamic', detail: `${m.k} vs ${e[1].toFixed(2)} expected` }].concat(m.parts || []);
  const shown = parts.filter(x => !x.bonus || x.pts > 0).sort((a, b) => b.pts - a.pts);
  return { total: parts[0].pts + parts[1].pts + m.rest, parts: shown };
}
// The MC of a battle in the list, worked out with the averages given, the same figure as its Scoreboard's. b: the
// list entry, with the ship, and mi: [w, k, rest] from mcInputs when the battle has its results, else mx: { al, mt },
// the seconds alive and the team's ships, for the estimate (mcEstimate) when the battle is rated. -> { mc, mce }.
function mcKept(b, expected) {
  if (Array.isArray(b.mi)) {
    const e = expected && expected.get(b.ship);
    return { mc: e && e[0] > 0 && e[1] > 0 ? mcDamage(b.mi[0], e[0]) + mcKills(b.mi[1], e[1]) + b.mi[2] : null, mce: null };
  }
  const x = b.mx;
  return { mc: null, mce: x ? mcEstimate({ ship: b.ship, cls: b.cls, damage: b.damage, kills: b.kills, alive: x.al, mates: x.mt, sunk: !!x.sk, early: !!x.er, priShare: x.ps || 0 }, expected) : null };
}
// The credits and experience of the recording player from the raw figures the engine stores
// ({ prem, init, com, sub }): the game client's own sums. null when a figure is missing.
function economics(eco) {
  if (!eco || !eco.init || !eco.com || !eco.sub) return null;
  const com = eco.com, init = eco.init, prem = eco.prem | 0;
  if (prem < 0 || prem > 2) return null;
  const factor = cur => prem === 0 ? 1 : com[(prem === 2 ? 'wows_premium_' : 'premium_') + cur + '_factor'];
  const mods = (cur, amount) => { let s = 0; for (const kind of ['base', 'mod', 'sse']) for (const row of eco.sub[cur] || []) if (row[0] === kind) s += row[2] !== 0 ? Math.ceil(row[2] * amount) : row[3] || 0; return s; };
  const aogas = typeof com.aogas_factor === 'number' ? com.aogas_factor : 1, apply = (v, pen) => Math.max(0, Math.ceil(v * aogas + pen));
  const on = k => com[k] !== false && com[k] !== 0;                   // flags the engine could not store count as on
  const cost = (k, flag) => on(flag) ? com[k] || 0 : 0;
  const out = { premium: ['None', 'Wargaming Premium', 'Warships Premium'][prem] };
  if (typeof init.credits === 'number' && typeof factor('credits') === 'number') {
    const battle = Math.ceil(init.credits * factor('credits')), bonuses = mods('credits', battle), compensation = init.credits_compensation || 0, penalty = init.credits_penalty || 0;
    const gross = Math.max(0, Math.ceil((battle + compensation + bonuses) * aogas - penalty));
    const costs = { service: cost('auto_repair_credits', 'serve_applied'), resupply: cost('auto_load_credits', 'serve_applied'), camouflage: cost('auto_camo_credits', 'camo_applied'),
      signals: cost('auto_signals_credits', 'signals_applied'), economic_bonuses: cost('auto_boost_credits', 'boost_applied'), doubloons: cost('auto_camo_gold', 'camo_applied') + cost('auto_boost_gold', 'boost_applied') };
    const battle_cost = costs.service + costs.resupply + costs.camouflage + costs.signals + costs.economic_bonuses;
    out.credits = { base: init.credits, battle, bonuses, compensation, penalty, gross, costs, battle_cost, net: gross - battle_cost };
  }
  if (typeof init.exp === 'number' && typeof factor('exp') === 'number') {
    const pen = -(init.exp_penalty || 0), battle = Math.ceil(init.exp * factor('exp'));
    const xp = { base: init.exp, ship: apply(battle + mods('ship_exp', battle), pen) };
    if (typeof com.free_exp_factor === 'number') { const bf = Math.ceil(apply(battle, pen) * com.free_exp_factor); xp.free = apply(bf + mods('free_exp', bf), 0); }
    xp.commander = apply(battle + mods('crew_exp', battle), pen);
    out.experience = xp;
  }
  return out.credits || out.experience ? out : null;
}
// Tables as text: rows of cells, the first row the headings.
const toTsv = rows => rows.map(r => r.map(c => String(c == null ? '' : c).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
function toMarkdown(rows) {
  const cell = c => String(c == null ? '' : c).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>').replace(/([\\|`*_\[\]~])/g, '\\$1');
  const line = r => '| ' + r.map(cell).join(' | ') + ' |';
  return rows.length ? [line(rows[0]), '| ' + rows[0].map(() => '---').join(' | ') + ' |'].concat(rows.slice(1).map(line)).join('\n') : '';
}
const toCsv = rows => rows.map(r => r.map(c => { const s = c == null ? '' : String(c); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n') + '\r\n';

/* ---------- the state of a battle at one moment, team advantage and the match timeline ---------- */
// Reads a flat series [t, v, t, v, ...]: the value in force at time t, or dflt before the first.
function seriesAt(arr, t, dflt, step = 2) {
  let v = dflt;
  for (let i = 0; arr && i < arr.length && arr[i] <= t; i += step) v = step === 2 ? arr[i + 1] : i;
  return v;
}
// a: a replay summary (format 7). -> { left, score: {team: n}, caps: [{ owner, invader, progress, has, both, i, type }], teams: Map team -> state }
function battleState(a, t) {
  const m = a.meta, score = {}, teams = new Map();
  for (const s of a.score || []) if (s[0] <= t) score[s[1]] = s[2];
  const caps = (a.caps || []).map((c, i) => {
    const log = (a.capT && a.capT[i]) || [], at = seriesAt(log, t, -1, 6);
    return { i: c[3] != null ? c[3] : i, type: c[4] || 0, x: c[0], z: c[1], r: c[2], owner: at < 0 ? -1 : log[at + 1], invader: at < 0 ? -1 : log[at + 2], progress: at < 0 ? 0 : log[at + 3], has: at >= 0 && !!log[at + 4], both: at >= 0 && !!log[at + 5] };
  });
  for (const p of a.players || []) {
    let T = teams.get(p.team);
    if (!T) teams.set(p.team, T = { score: score[p.team] || 0, caps: 0, hp: 0, max: 0, alive: 0, total: 0, known: 0, cls: {} });
    const c = T.cls[p.cls] || (T.cls[p.cls] = { alive: 0, total: 0, hp: 0, max: 0 }), h = a.health && a.health[p.e];
    T.total++; c.total++;
    if (!h || !h.length) continue;
    T.known++; T.max += p.hp || 0;
    if (p.died == null || t < p.died) { const hp = seriesAt(h, t, p.hp || 0); T.alive++; T.hp += hp; c.alive++; c.hp += hp; c.max += p.hp || 0; }
  }
  for (const c of caps) if (!c.has && teams.has(c.owner)) teams.get(c.owner).caps++;
  const left = m.clock ? Math.max(0, m.clock[1] - Math.max(0, t - m.clock[0])) : null;
  return { left, score, caps, teams };
}
const ADV_LEVELS = [[10, 'Absolute'], [6, 'Strong'], [3, 'Moderate'], [1, 'Weak']];
const ADV_WEIGHT = { DD: 1.5, CA: 1, BB: 1, SS: 1.3, CV: 1.2 };
// Which team is ahead and by how much: up to 25 points each from the score projection (10), fleet
// power (10) and strategic threat (5). t0, t1: team states from battleState; rules { win, reward, period }.
// -> { team: 0 | 1 | -1, level: '' | 'Weak' | 'Moderate' | 'Strong' | 'Absolute', total: [a, b], parts, pps: [a, b] }
function teamAdvantage(t0, t1, rules, left) {
  const even = { team: -1, level: '', total: [0, 0], parts: { score: [0, 0], fleet: [0, 0], threat: [0, 0] }, pps: [0, 0] };
  if (!t0 || !t1 || !t0.total || !t1.total) return even;
  const T = [t0, t1], reliable = t0.known === t0.total && t1.known === t1.total;
  if (reliable) {
    if (!t0.alive && !t1.alive) return even;
    if (!t0.alive || !t1.alive) { const w = t0.alive ? 0 : 1; return Object.assign({}, even, { team: w, level: 'Absolute', total: w ? [0, 25] : [25, 0], eliminated: true }); }
  }
  const win = (rules && rules.win) || 1000, period = rules && rules.period > 0 ? rules.period : 0, reward = (rules && rules.reward) || 0;
  const pps = T.map(x => period ? x.caps * reward / period : 0), has = left != null, inTime = s => has && s < left;
  const proj = T.map((x, i) => Math.min(win, x.score + (has ? pps[i] * left : 0)));
  const ttw = T.map((x, i) => win - x.score <= 0 ? 0 : pps[i] > 0 ? (win - x.score) / pps[i] : null);
  const sc = [0, 0], gap = Math.abs(t0.score - t1.score);
  if (gap > 0) sc[t0.score > t1.score ? 0 : 1] += Math.min(4, gap / win * 4);
  if (ttw[0] != null && ttw[1] != null && inTime(ttw[0]) && inTime(ttw[1])) { const d = Math.abs(ttw[1] - ttw[0]); sc[ttw[0] < ttw[1] ? 0 : 1] += d > 30 ? 3 : d > 10 ? 2 : d > 3 ? 1 : 0; }
  else if (ttw[0] != null && inTime(ttw[0])) sc[0] += 3;
  else if (ttw[1] != null && inTime(ttw[1])) sc[1] += 3;
  const pg = Math.abs(proj[0] - proj[1]);
  if (pg > 0) sc[proj[0] > proj[1] ? 0 : 1] += pg >= 300 ? 3 : pg >= 150 ? 2 : pg >= 50 ? 1 : 0;
  const parts = { score: sc.map(v => Math.min(10, v)), fleet: [0, 0], threat: [0, 0] };
  if (reliable) {
    const alive = (x, c) => (x.cls[c] ? x.cls[c].alive : 0);
    const power = T.map(x => Object.keys(ADV_WEIGHT).reduce((s, c) => { const k = x.cls[c]; return s + (k && k.alive && k.max > 0 ? ADV_WEIGHT[c] * k.alive * k.hp / k.max : 0); }, 0));
    if (power[0] + power[1] > 0) parts.fleet = power.map(v => v / (power[0] + power[1]) * 10);
    const tw = has ? Math.min(1, Math.max(0.2, left / 300)) : 0.2;
    const threat = T.map(x => { const kinds = Object.keys(ADV_WEIGHT).filter(c => alive(x, c) > 0).length; return Math.min(2.5, alive(x, 'DD') + 0.8 * alive(x, 'SS')) * tw + (kinds <= 1 ? 0 : kinds === 2 ? 0.5 : kinds === 3 ? 1 : 1.5); });
    const cv = alive(t0, 'CV') - alive(t1, 'CV');
    if (cv > 0) threat[0] += 1; else if (cv < 0) threat[1] += 1;
    parts.threat = threat.map(v => Math.min(5, v));
  }
  const total = [0, 1].map(i => parts.score[i] + parts.fleet[i] + parts.threat[i]), d = Math.abs(total[0] - total[1]);
  const level = (ADV_LEVELS.find(l => d >= l[0]) || [0, ''])[1];
  return { team: level ? (total[0] > total[1] ? 0 : 1) : -1, level, total, parts, pps, ttw, reliable };
}
const TL_KINDS = [['hp', 'Heavy Damage'], ['death', 'Destroyed'], ['contest', 'Cap Contested'], ['cap', 'Cap Captured'], ['capping', 'Cap Being Captured'], ['radar', 'Radar Used'], ['adv', 'Advantage Change'], ['dc', 'Disconnected']];
// The significant events of a battle, oldest first: [{ t, kind, text, team, e }]. shipName(p) names a ship.
// team is the side the event belongs to (the victim's, the capturer's, the user's), e the ship it is about.
function matchTimeline(a, shipName) {
  const m = a.meta, out = [], P = new Map((a.players || []).map(p => [p.e, p]));
  const who = p => p ? `${shipName ? shipName(p) : p.shipName} (${p.name})` : '';
  for (const p of a.players || []) {                                       // more than a quarter of the ship's health gone inside three seconds
    const h = a.health && a.health[p.e];
    if (!h || !h.length || !p.hp) continue;
    let t0 = h[0], hp0 = h[1];
    const stop = Math.min(m.end, p.died != null ? p.died + 3 : m.end);
    for (let t = t0 + 3; t <= stop + 0.01; t += 3) {
      const hp = Math.max(0, seriesAt(h, t, hp0)), loss = (hp0 - hp) / p.hp;
      if (loss > 0.25) out.push({ t, kind: 'hp', team: p.team, e: p.e, text: `${who(p)} -${Math.floor(loss * 100)}% HP (${Math.round(hp0)}/${p.hp} -> ${Math.round(hp)}/${p.hp})` });
      hp0 = hp;
    }
  }
  for (const d of a.deaths || []) { const v = P.get(d[1]), k = P.get(d[2]); if (v) out.push({ t: d[0], kind: 'death', team: v.team, e: v.e, text: k ? `${who(v)} destroyed by ${who(k)}` : `${who(v)} destroyed` }); }
  (a.capT || []).forEach((log, i) => {
    const c = (a.caps || [])[i] || [], base = [2, 3, 5].includes(c[4]), label = base ? '\u2691' : String.fromCharCode(65 + (c[3] != null ? c[3] : i));
    let both = false, inv = -1, owner = null;
    for (let j = 0; j + 5 < log.length; j += 6) {
      const t = log[j], o = log[j + 1], iv = log[j + 2], b = !!log[j + 5];
      if (b && !both) out.push({ t, kind: 'contest', team: o, text: `${label} contested` });
      if (iv >= 0 && inv < 0 && !b) out.push({ t, kind: 'capping', team: iv, text: `${label} being captured` });
      if (owner !== null && o !== owner && o >= 0) out.push({ t, kind: 'cap', team: o, text: `${label} captured` });
      both = b; inv = iv; owner = o;
    }
  });
  for (const c of a.cons || []) if (c[2] === 'rls') { const p = P.get(c[1]); if (p) out.push({ t: c[0], kind: 'radar', team: p.team, e: p.e, text: `${who(p)} used radar` }); }
  for (const p of a.players || []) for (const c of p.conn || []) if (!c[1] && c[0] > 0 && (p.died == null || c[0] < p.died)) out.push({ t: c[0], kind: 'dc', team: p.team, e: p.e, text: `${who(p)} disconnected` });
  if (m.myTeam != null && (a.score || a.capT)) {                         // the balance of the battle, looked at every three seconds
    const rules = { win: m.winScore || 1000, reward: m.hold ? m.hold[0] : 3, period: m.hold ? m.hold[1] : 5 }, other = [...new Set((a.players || []).map(p => p.team))].find(x => x !== m.myTeam);
    let prev = { side: 0, rank: 0, level: '' };
    for (let t = m.start + 3; t <= m.end; t += 3) {
      const s = battleState(a, t), adv = teamAdvantage(s.teams.get(m.myTeam), s.teams.get(other), rules, s.left);
      const cur = { side: adv.team < 0 ? 0 : adv.team === 0 ? 1 : 2, rank: ADV_LEVELS.findIndex(l => l[1] === adv.level), level: adv.level };
      if (cur.side === prev.side && cur.level === prev.level) continue;
      const text = !prev.side ? `${cur.level} advantage gained` : !cur.side ? `${prev.level} advantage lost`
        : cur.side === prev.side ? (cur.rank < prev.rank ? `${cur.level} advantage gained` : `Dropped to ${cur.level} advantage`) : `${cur.level} advantage gained`;
      out.push({ t, kind: 'adv', team: (cur.side || prev.side) === 1 ? m.myTeam : other, text });
      prev = cur;
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

// ---- Shell ballistics and armour ---------------------------------------------
// The flight of a shell, what it brings to a plate and what happens plate by plate, after
// landaire/wows-toolkit (crates/wowsunpack/src/ballistics.rs, MIT), whose formulas are the community's
// (wows_shell by jcw780). Change these only to track that project. A shell is the short form main
// serves in game/params.json: d calibre m, m mass kg, v muzzle velocity m/s, cd air drag, k Krupp,
// norm normalisation deg, ric / aric ricochet angles deg, fuse s, thr fuse threshold mm, cap, kind, pen.
const BAL = { G: 9.8, T0: 288.15, L: 0.0065, P0: 101325, R: 8.31447, M: 0.0289644, DT: 0.02, MAX_T: 200, TIME: 2.75, OVERMATCH: 14.3, UNIT: 15 };
// One launch at deg above the horizon -> { range m, v m/s at the sea, fall deg below the horizon, t s of real flight }.
function shellFly(sh, deg) {
  const k = 0.5 * sh.cd * Math.pow(sh.d / 2, 2) * Math.PI / sh.m, gm = BAL.G * BAL.M / (BAL.R * BAL.L), DT = BAL.DT;
  const acc = (y, vx, vy) => {
    const T = BAL.T0 - BAL.L * y, rho = BAL.M * (BAL.P0 * Math.pow(T / BAL.T0, gm)) / (BAL.R * T), q = k * rho * Math.hypot(vx, vy);
    return [-q * vx, -BAL.G - q * vy];
  };
  let x = 0, y = 0, vx = sh.v * Math.cos(deg * Math.PI / 180), vy = sh.v * Math.sin(deg * Math.PI / 180), t = 0;
  while (t < BAL.MAX_T) {
    const a1 = acc(y, vx, vy), y2 = y + vy * DT / 2, vx2 = vx + a1[0] * DT / 2, vy2 = vy + a1[1] * DT / 2;
    const a2 = acc(y2, vx2, vy2), y3 = y + vy2 * DT / 2, vx3 = vx + a2[0] * DT / 2, vy3 = vy + a2[1] * DT / 2;
    const a3 = acc(y3, vx3, vy3), y4 = y + vy3 * DT, vx4 = vx + a3[0] * DT, vy4 = vy + a3[1] * DT;
    const a4 = acc(y4, vx4, vy4);
    const dx = (vx + 2 * vx2 + 2 * vx3 + vx4) / 6 * DT, dy = (vy + 2 * vy2 + 2 * vy3 + vy4) / 6 * DT;
    const dvx = (a1[0] + 2 * a2[0] + 2 * a3[0] + a4[0]) / 6 * DT, dvy = (a1[1] + 2 * a2[1] + 2 * a3[1] + a4[1]) / 6 * DT;
    if (y + dy < 0 && t > DT) {                     // back along the last step to the sea
      const f = y / -dy, ex = vx + dvx * f, ey = vy + dvy * f;
      return { range: x + dx * f, v: Math.hypot(ex, ey), fall: Math.atan(Math.abs(ey / ex)) * 180 / Math.PI, t: t + DT * f };
    }
    x += dx; y += dy; vx += dvx; vy += dvy; t += DT;
  }
  return null;
}
// Flights at rising launch angles, to read any range off: [{ deg, range, v, fall, t }] up to the longest range.
function shellTable(sh) {
  const rows = [];
  if (!sh || !(sh.cd > 0) || !(sh.d > 0) || !(sh.m > 0) || !(sh.v > 0)) return rows;
  for (let deg = 0.25; deg <= 45; deg += deg < 12 ? 0.25 : 0.5) {
    const f = shellFly(sh, deg);
    if (!f || (rows.length && f.range <= rows[rows.length - 1].range)) break;
    rows.push(Object.assign({ deg }, f));
  }
  return rows;
}
// The flight that reaches range metres -> { deg, v, fall, t (real seconds), game (seconds on the battle clock) } or null.
function shellAt(table, range) {
  if (!table.length || !(range >= 0) || range > table[table.length - 1].range) return null;
  let lo = { deg: 0, range: 0, v: 2 * table[0].v - (table[1] || table[0]).v, fall: 0, t: 0 }, hi = table[0];
  for (let i = 0; i < table.length && table[i].range < range; i++) { lo = table[i]; hi = table[i + 1] || table[i]; }
  const f = hi.range > lo.range ? (range - lo.range) / (hi.range - lo.range) : 0, mix = key => lo[key] + (hi[key] - lo[key]) * f, t = mix('t');
  return { deg: mix('deg'), v: mix('v'), fall: mix('fall'), t, game: t / BAL.TIME };
}
// mm of armour a shell defeats head on at speed v.
function rawPen(sh, v) {
  return sh && sh.k > 0 ? 1e-7 * sh.k * Math.pow(sh.m, 0.69) * Math.pow(sh.d, -1.07) * Math.pow(v, 1.38) : 0;
}
// The plates a straight line meets, in order. armor: { keys, pos, th, mat } as game/armor serves it
// (model space: starboard +x, up +y, bow +z; one unit 15 m), o a point, d a unit direction.
// -> [{ key, th mm, ang deg from the plate's normal, dist along the line in model units, name, zone, n the plate's normal }]
function rayPlates(armor, o, d) {
  const out = [], P = armor.pos, eps = 1e-9;
  for (let i = 0, n = armor.keys.length; i < n; i++) {
    const q = i * 9, e1x = P[q + 3] - P[q], e1y = P[q + 4] - P[q + 1], e1z = P[q + 5] - P[q + 2], e2x = P[q + 6] - P[q], e2y = P[q + 7] - P[q + 1], e2z = P[q + 8] - P[q + 2];
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x, det = e1x * px + e1y * py + e1z * pz;
    if (det > -eps && det < eps) continue;
    const inv = 1 / det, tx = o[0] - P[q], ty = o[1] - P[q + 1], tz = o[2] - P[q + 2], u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (dist < 0) continue;
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x, nl = Math.hypot(nx, ny, nz) || 1;
    const key = armor.keys[i], m = armor.mat && armor.mat[key] || ['', 'Hull'];
    const dot = (d[0] * nx + d[1] * ny + d[2] * nz) / nl, sg = dot > 0 ? -1 / nl : 1 / nl;          // n faces the shell
    out.push({ key, th: armor.th[key] || 0, ang: Math.acos(Math.min(1, Math.abs(dot))) * 180 / Math.PI, dist, name: m[0], zone: m[1], n: [nx * sg, ny * sg, nz * sg] });
  }
  out.sort((a, b) => a.dist - b.dist);
  return out.filter((h, i) => h.th > 0 && !(i && out[i - 1].key === h.key && h.dist - out[i - 1].dist < 1e-4));        // a shared edge is one plate, not two
}
// The zone a shell is inside after crossing the first n plates: a zone crossed an odd number of times
// has been entered and not left; plain hull plating bounds no volume.
function zoneInside(plates, n) {
  const seen = plates.slice(0, n).map(p => p.zone).filter(z => z !== 'Hull' && z !== 'Default'), count = {};
  for (const z of seen) count[z] = (count[z] || 0) + 1;
  for (let i = seen.length - 1; i >= 0; i--) if (count[seen[i]] % 2) return seen[i];
  return null;
}
// An armour-piercing shell arriving at v m/s through plates in order (simulate_shell_through_plates).
// -> { plates: [{ out: 'overmatch' | 'pen' | 'ricochet' | 'shatter', eff, raw, v0, v1, fuse }], stopped (index or null),
//      detAt (index of the last plate reached before the fuse fired, or null), det (distance along the line, or null),
//      zone (where it burst, or null), result: 'citadel' | 'pen' | 'overpen' | 'ricochet' | 'shatter' }
function shellThrough(sh, v, plates) {
  const rad = Math.PI / 180, norm = sh.cap ? sh.norm || 0 : 0, res = [], calMm = sh.d * 1000;
  let stopped = null, detAt = null, det = null, fuse = null, prev = 0;
  for (let i = 0; i < plates.length; i++) {
    const h = plates[i];
    if (fuse) {
      const gap = h.dist - prev, left = fuse.budget - fuse.gone;
      if (gap >= left && left > 0) { det = prev + left; detAt = i - 1; break; }
      fuse.gone += gap;
    }
    const raw = rawPen(sh, v), over = calMm > h.th * BAL.OVERMATCH, eff0 = h.th / Math.max(0.001, Math.cos(h.ang * rad));
    if (!over && sh.aric != null && h.ang >= sh.aric) { res.push({ out: 'ricochet', eff: eff0, raw, v0: v, v1: null, fuse: false }); stopped = i; break; }
    const eff = h.th / Math.max(0.001, Math.cos(over ? 0 : Math.max(0, h.ang - norm) * rad));
    if (!over && raw < eff) { res.push({ out: 'shatter', eff, raw, v0: v, v1: null, fuse: false }); stopped = i; break; }
    const v1 = v * (1 - Math.exp(1 - raw / Math.max(0.001, eff))), armed = !fuse && sh.thr != null && eff >= sh.thr;
    if (armed) fuse = { at: i, budget: v1 * (sh.fuse || 0) / BAL.UNIT, gone: 0 };
    res.push({ out: over ? 'overmatch' : 'pen', eff, raw, v0: v, v1, fuse: armed });
    prev = h.dist; v = v1;
    if (v < 1) { stopped = i; break; }
  }
  if (fuse && det == null) { det = prev + Math.max(0, fuse.budget - fuse.gone); detAt = stopped; }
  let zone = null;
  if (detAt != null) { const last = res[detAt], short = stopped === detAt && last && (last.out === 'ricochet' || last.out === 'shatter'); zone = zoneInside(plates, short ? detAt : detAt + 1); }
  const first = res[0];
  const result = !first ? 'overpen' : first.out === 'ricochet' ? 'ricochet' : first.out === 'shatter' ? 'shatter'
    : detAt == null && stopped == null ? 'overpen' : zone === 'Citadel' ? 'citadel' : 'pen';
  return { plates: res, stopped, detAt, det, zone, result };
}
// What a shell of any kind does to the plates on its line. AP goes plate by plate; HE and SAP are settled at
// the first plate by their flat penetration (SAP can also ricochet). chance is of a ricochet at the first
// plate, which between the two ricochet angles is a matter of luck.
function shellOutcome(sh, v, plates) {
  if (!plates.length) return { result: 'miss', chance: 0, plates: [] };
  const h = plates[0], over = sh.d * 1000 > h.th * BAL.OVERMATCH;
  const chance = sh.kind === 'HE' || over || sh.ric == null || sh.aric == null ? 0 : sh.aric > sh.ric ? Math.max(0, Math.min(1, (h.ang - sh.ric) / (sh.aric - sh.ric))) : h.ang >= sh.aric ? 1 : 0;
  if (sh.kind === 'AP') return Object.assign(shellThrough(sh, v, plates), { chance });
  const flat = sh.pen || 0, ric = sh.kind === 'CS' && !over && sh.aric != null && h.ang >= sh.aric;
  const result = ric ? 'ricochet' : flat >= h.th ? (h.zone === 'Citadel' ? 'citadel' : 'pen') : 'shatter';
  return { result, chance, plates: [{ out: result === 'ricochet' ? 'ricochet' : result === 'shatter' ? 'shatter' : 'pen', eff: h.th, raw: flat, v0: v, v1: null, fuse: false }], stopped: 0, detAt: null, det: null, zone: h.zone };
}
// The direction a shell travels in the struck ship's frame: bx, bz its flat heading there (starboard, bow), fall deg.
function shellDir(bx, bz, fall) {
  const l = Math.hypot(bx, bz) || 1, c = Math.cos(fall * Math.PI / 180);
  return [bx / l * c, -Math.sin(fall * Math.PI / 180), bz / l * c];
}
// The plates one recorded hit met. h is a hit row of the summary (hx, hy, hz the impact in the ship's frame,
// bx, bz the way the shell was heading there, ma the server's angle to the plate it struck, when given).
// The line runs through the recorded impact at the fall angle of the real range. When the server gave its
// angle, the plate on the line beside the impact that stands at that angle is the one struck (fit 'server');
// when no plate there does, the shell struck a part the hull's armour model does not carry, such as a turret
// or the superstructure's own model (fit 'differs'). Without the server's angle the first plate is taken.
function hitPlates(armor, h, fall) {
  const d = shellDir(h.bx, h.bz, fall), back = 40, all = rayPlates(armor, [h.hx - d[0] * back, h.hy - d[1] * back, h.hz - d[2] * back], d);
  if (!all.length) return { d, plates: [], fit: 'none', off: null };
  let first = 0, fit = 'traced';
  if (h.ma != null) {
    let best = -1;
    all.forEach((p, i) => { if (Math.abs(p.dist - back) <= 1 && Math.abs(p.ang - h.ma) <= 5 && (best < 0 || Math.abs(p.dist - back) < Math.abs(all[best].dist - back))) best = i; });
    if (best >= 0) { first = best; fit = 'server'; } else fit = 'differs';
  }
  const at = all[first].dist, plates = all.slice(first).map(p => Object.assign({}, p, { dist: p.dist - at }));
  if (fit === 'server') { plates[0].traced = plates[0].ang; plates[0].ang = h.ma; }
  return { d, plates, fit, off: at - back };
}
// A shell that glanced off carries on, at the speed it had, and may strike the ship again: from the point at
// heading e. -> { result, plates, run } where result is 'ricochet' when it met nothing more or glanced off again.
function shellBounce(armor, sh, v, at, e) {
  const plates = rayPlates(armor, [at[0] + e[0] * 1e-3, at[1] + e[1] * 1e-3, at[2] + e[2] * 1e-3], e);
  if (!plates.length) return { result: 'ricochet', plates, run: null };
  const run = shellOutcome(sh, v, plates);
  return { result: run.result, plates, run };
}
const mirrored = (d, n) => { const k = 2 * (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]); return [d[0] - k * n[0], d[1] - k * n[1], d[2] - k * n[2]]; };
// One recorded hit from the gun to its end. fl is the flight at the real range (shellAt), h the hit row.
// The server sends, for a shell that carried on after its first contact, the velocity it left with: a shell
// turned as a mirror would turn it glanced off there (bounce 'server'), and its second leg follows that
// velocity. With no such record the model decides, and mirrors the shell off the plate (bounce 'model').
// -> { d, fit, off, plates, first (shellOutcome of the first leg), bounce, second, result, vOut, defl,
//      at (where the first plate was met), from and e (start and heading of the second leg) }
function hitRun(armor, sh, fl, h) {
  const tr = hitPlates(armor, h, fl.fall), d = tr.d, first = shellOutcome(sh, fl.v, tr.plates);
  const out = { d, fit: tr.fit, off: tr.off, plates: tr.plates, first, bounce: null, second: null, result: first.result, vOut: null, defl: null };
  // where the second leg starts: on the plate struck, just clear of it, or at the recorded impact when that plate is not known
  const n = tr.plates.length && tr.fit !== 'differs' ? tr.plates[0].n : null;
  const at = n ? [h.hx + d[0] * tr.off + n[0] * 2e-3, h.hy + d[1] * tr.off + n[1] * 2e-3, h.hz + d[2] * tr.off + n[2] * 2e-3] : [h.hx, h.hy, h.hz];
  out.at = [h.hx + d[0] * (tr.off || 0), h.hy + d[1] * (tr.off || 0), h.hz + d[2] * (tr.off || 0)];      // where the first plate was met
  const leg = e => { out.from = at; out.e = e; return e; };
  if (sh.kind === 'HE') return out;
  if (h.vx != null && h.vy != null && h.vz != null) {
    const sp = Math.hypot(h.vx, h.vy, h.vz) || 1, e = [h.vx / sp, h.vy / sp, h.vz / sp];
    out.vOut = sp;
    out.defl = Math.acos(Math.max(-1, Math.min(1, d[0] * e[0] + d[1] * e[1] + d[2] * e[2]))) * 180 / Math.PI;
    const turned = h.ma != null && out.defl >= 6 && Math.abs(out.defl - 2 * (90 - h.ma)) <= 10;
    // a graze so flat that the mirror barely turns the shell still glanced off when the plate could not be pierced
    if (turned || first.result === 'ricochet') { out.bounce = 'server'; out.second = shellBounce(armor, sh, sp, at, leg(e[0] * (n ? n[0] : 0) + e[1] * (n ? n[1] : 0) + e[2] * (n ? n[2] : 0) < 0 ? mirrored(e, n) : e)); }
  } else if (first.result === 'ricochet' && tr.plates.length) {
    out.bounce = 'model'; out.second = shellBounce(armor, sh, fl.v, at, leg(mirrored(d, tr.plates[0].n)));
  }
  if (out.second) out.result = out.second.result;
  return out;
}
// The armour with its main turrets turned to where the ship was aiming: ty degrees from the bow towards
// starboard. Each turret turns about its own pivot from where it points as built, and stops at the end of
// its arc (sec, degrees either side of its built position). Other mounts stay as built. -> a new armour
// object sharing everything but the corners; the same object when there is nothing to turn.
function armorAimed(armor, ty) {
  const turn = (armor.parts || []).filter(p => p.main);
  if (ty == null || !turn.length) return armor;
  const pos = Float32Array.from(armor.pos), wrap = a => ((a + 180) % 360 + 360) % 360 - 180;
  for (const p of turn) {
    let by = wrap(ty - p.rest);
    if (p.sec) by = Math.max(p.sec[0], Math.min(p.sec[1], by));
    const c = Math.cos(by * Math.PI / 180), s = Math.sin(by * Math.PI / 180);
    for (let i = p.from * 9, end = (p.from + p.n) * 9; i < end; i += 3) {
      const x = armor.pos[i] - p.p[0], z = armor.pos[i + 2] - p.p[2];
      pos[i] = p.p[0] + x * c + z * s; pos[i + 2] = p.p[2] - x * s + z * c;
    }
  }
  return Object.assign({}, armor, { pos, aimed: ty });
}
// Parallel shells over the whole ship from one direction, to say what a shell arriving like this one was
// likely to do wherever it landed. -> { cols, rows, u0, w1, step, right, up, cells: [result or '' per cell,
// row by row from the top], share: { citadel, pen, overpen, ricochet, shatter } of the shells that struck }
function armorGrid(armor, sh, v, d, cols) {
  const rl = Math.hypot(d[0], d[2]) || 1, right = [d[2] / rl, 0, -d[0] / rl], up = [-d[1] * d[0] / rl, rl, -d[1] * d[2] / rl];
  let u0 = Infinity, u1 = -Infinity, w0 = Infinity, w1 = -Infinity, back = 0;
  for (let i = 0; i < armor.pos.length; i += 3) {
    const x = armor.pos[i], y = armor.pos[i + 1], z = armor.pos[i + 2], u = x * right[0] + z * right[2], w = x * up[0] + y * up[1] + z * up[2];
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); w0 = Math.min(w0, w); w1 = Math.max(w1, w); back = Math.max(back, Math.hypot(x, y, z));
  }
  const step = (u1 - u0) / cols, rows = Math.max(1, Math.ceil((w1 - w0) / step)), cells = [], tally = { citadel: 0, pen: 0, overpen: 0, ricochet: 0, shatter: 0 };
  let struck = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const u = u0 + (c + 0.5) * step, w = w1 - (r + 0.5) * step;
    const o = [right[0] * u + up[0] * w - d[0] * (back + 1), up[1] * w - d[1] * (back + 1), right[2] * u + up[2] * w - d[2] * (back + 1)];
    const plates = rayPlates(armor, o, d);
    if (!plates.length) { cells.push(''); continue; }
    const got = shellOutcome(sh, v, plates);
    struck++;
    // a glancing shell carries on: what it does next is its result, weighed by the chance of glancing off
    let res = got.result, alt = null;
    if (sh.kind !== 'HE' && (res === 'ricochet' || got.chance > 0)) {
      const at = [o[0] + d[0] * plates[0].dist, o[1] + d[1] * plates[0].dist, o[2] + d[2] * plates[0].dist], next = shellBounce(armor, sh, v, at, mirrored(d, plates[0].n)).result;
      if (res === 'ricochet') res = next; else alt = next;
    }
    if (alt) { tally[alt] += got.chance; tally[res] += 1 - got.chance; if (got.chance > 0.5) res = alt; } else tally[res]++;
    cells.push(res);
  }
  const share = {};
  for (const key of Object.keys(tally)) share[key] = struck ? tally[key] / struck : 0;
  return { cols, rows, u0, w1, step, right, up, cells, share, struck };
}

/* ---------- the tab strip: which tabs are open, in what order, and which one shows ---------- */
// Home, Battles and Match are always there, in that order, and cannot be closed or moved. After them come
// the open tabs, one for each player or battle: { id, kind: 'player' | 'battle', key, title, view, tone, t }.
// key says which player or battle (the caller's own text), view which screen of the tab is up, tone how its
// mark is coloured, and t when it last showed: a count, not a clock, so the tab shown longest ago is the one
// that makes room. A tab may show two things side by side (side): a battle two of its views, side { view },
// and a player a second player, side { key, title, view, tone }, who has no tab of their own meanwhile and
// whose id is tabSideId(tab). A strip is { list, on, n }. Every function returns a new strip and changes nothing.
const TAB_PINS = ['home', 'battles', 'match'];
const TAB_KINDS = { player: 'p', battle: 'b' };
const TAB_MAX = 12, TAB_V = 2;           // 2: a tab may have a side; a strip kept by version 1 is read too
const TAB_WORD = /^[a-z][a-z0-9-]{0,23}$/;
const tabId = (kind, key) => TAB_KINDS[kind] + ':' + key;
const tabsNew = () => ({ list: [], on: 'home', n: 0 });
const tabFind = (S, id) => S.list.find(t => t.id === id) || null;
const tabOrder = S => TAB_PINS.concat(S.list.map(t => t.id));
const tabWord = (v, was) => v === '' ? '' : typeof v === 'string' && TAB_WORD.test(v) ? v : was || '';
const tabSideId = t => t && t.side && t.kind === 'player' ? tabId('player', t.side.key) : null;
// The tab that holds id: its own, or the split tab it is the second player of. null when it is not open.
const tabHost = (S, id) => S.list.find(t => t.id === id || tabSideId(t) === id) || null;
const tabKey = v => (typeof v === 'string' || typeof v === 'number') && String(v).length <= 120 ? String(v) : '';
// What a tab may say about itself, tidied: a title of at most 60 characters, a view and a tone of a few plain letters.
function tabText(src, was) {
  const o = was || {}, title = typeof src.title === 'string' && src.title.trim() ? src.title.trim().slice(0, 60) : o.title || '';
  return { title, view: tabWord(src.view, o.view), tone: tabWord(src.tone, o.tone) };
}
// Past TAB_MAX the tab shown longest ago closes, never one of keep.
function tabTrim(list, keep) {
  while (list.length > TAB_MAX) {
    const old = list.filter(t => !keep.includes(t.id)).reduce((a, t) => !a || t.t < a.t ? t : a, null);
    if (!old) break;
    list = list.filter(t => t !== old);
  }
  return list;
}

function tabShow(S, id) {
  if (id === S.on || !tabOrder(S).includes(id)) return S;
  const n = S.n + 1;
  return { list: S.list.map(t => t.id === id ? Object.assign({}, t, { t: n }) : t), on: id, n };
}

// Opens a player or a battle, or goes to its tab when it has one already (a newer title or tone is kept):
// for a player beside another one, the split tab they are in. tab: { kind, key, title, view, tone }. quiet
// opens it without showing it. Past TAB_MAX the tab shown longest ago closes to make room, never the new
// one nor the one showing.
function tabOpen(S, tab, quiet) {
  const kind = tab && Object.hasOwn(TAB_KINDS, tab.kind) ? tab.kind : '', key = tab ? tabKey(tab.key) : '';
  if (!kind || !key) return S;
  const id = tabId(kind, key), had = tabHost(S, id), n = S.n + 1;
  if (had) { const T = tabSet(S, id, tab); return quiet ? T : tabShow(T, had.id); }
  const text = tabText(tab), list = tabTrim(S.list.concat([{ id, kind, key, title: text.title || key, view: text.view, tone: text.tone, t: n }]), [id, S.on]);
  const out = { list, on: S.on, n };
  return quiet ? out : tabShow(out, id);
}

// Closes an open tab, and both players of a split tab. When it was the one showing, the tab to its right
// shows, or else the one to its left, or else the pinned tab it was opened from: Battles for a battle, Home
// for a player. The second player of a split tab closes on their own: the first stays, with no side.
function tabClose(S, id) {
  const host = tabHost(S, id);
  if (host && host.id !== id) return tabEdit(S, host, tabNoSide(host));
  const i = S.list.findIndex(t => t.id === id);
  if (i < 0) return S;
  const list = S.list.filter(t => t.id !== id);
  if (S.on !== id) return { list, on: S.on, n: S.n };
  const next = list[i] || list[i - 1];
  return tabShow({ list, on: '', n: S.n }, next ? next.id : S.list[i].kind === 'battle' ? 'battles' : 'home');
}
const tabEdit = (S, was, now, on) => ({ list: S.list.map(t => t === was ? now : t), on: on || S.on, n: S.n });
const tabNoSide = t => { const o = Object.assign({}, t); delete o.side; return o; };

// Moves an open tab to place `to` among the open tabs: 0 is the first one after the pinned tabs.
function tabMove(S, id, to) {
  const i = S.list.findIndex(t => t.id === id);
  if (i < 0) return S;
  const list = S.list.slice(), tab = list.splice(i, 1)[0];
  list.splice(Math.max(0, Math.min(list.length, Math.round(+to) || 0)), 0, tab);
  return list.every((t, k) => t === S.list[k]) ? S : { list, on: S.on, n: S.n };
}

// A new title, view or tone for an open tab, or for the second player of a split tab: the player's name
// once it is known, the screen that was picked.
function tabSet(S, id, patch) {
  const host = tabHost(S, id), was = host && (host.id === id ? host : host.side), text = was && tabText(patch || {}, was);
  if (!host || (text.title === was.title && text.view === was.view && text.tone === was.tone)) return S;
  return tabEdit(S, host, host.id === id ? Object.assign({}, host, text) : Object.assign({}, host, { side: Object.assign({}, host.side, text) }));
}

/* ----- side by side ----- */
// A second view beside the one a battle's tab shows: view is one of its views, not the one it shows.
// A battle split already takes a new second view.
function tabTwo(S, id, view) {
  const t = tabFind(S, id), v = tabWord(view, '');
  if (!t || t.kind !== 'battle' || !v || v === t.view || (t.side && t.side.view === v)) return S;
  return tabEdit(S, t, Object.assign({}, t, { side: { view: v } }));
}
// A second player beside the one tab id shows, who has no tab of their own: src { key, title, view, tone }.
function tabWith(S, id, src) {
  const t = tabFind(S, id), key = src ? tabKey(src.key) : '';
  if (!t || t.kind !== 'player' || t.side || !key || tabHost(S, tabId('player', key))) return S;
  const text = tabText(src);
  return tabEdit(S, t, Object.assign({}, t, { side: { key, title: text.title || key, view: text.view, tone: text.tone } }));
}
// Two players side by side: the player of tab other joins tab id, on its right, and other leaves the strip
// (when it was showing, id shows). Both must be players and neither split already.
function tabJoin(S, id, other) {
  const b = tabFind(S, other);
  if (!b || b.side || b.id === id || b.kind !== 'player') return S;
  const rest = { list: S.list.filter(t => t !== b), on: S.on === b.id ? id : S.on, n: S.n }, T = tabWith(rest, id, b);
  return T === rest ? S : T;
}
// The split ends: a battle drops its second view, and a second player gets a tab of their own again, just
// right of the first. Past TAB_MAX the tab shown longest ago makes room, never either of them.
function tabPart(S, id) {
  const t = tabFind(S, id);
  if (!t || !t.side) return S;
  const a = tabNoSide(t), list = S.list.map(x => x === t ? a : x);
  if (t.kind === 'player') {
    const sd = t.side, b = { id: tabSideId(t), kind: 'player', key: sd.key, title: sd.title || sd.key, view: sd.view || '', tone: sd.tone || '', t: t.t };
    list.splice(list.indexOf(a) + 1, 0, b);
    return { list: tabTrim(list, [a.id, b.id, S.on]), on: S.on, n: S.n };
  }
  return { list, on: S.on, n: S.n };
}
// Another open player takes one side of a split tab ('a' the left, 'b' the right), and the player who was
// there takes their place in the strip, so no tab opens or closes. The split tab takes the id of the player
// on its left.
function tabTrade(S, id, which, other) {
  const t = tabFind(S, id), o = tabFind(S, other);
  if (!t || t.kind !== 'player' || !t.side || !o || o === t || o.kind !== 'player' || o.side || (which !== 'a' && which !== 'b')) return S;
  const src = which === 'a' ? t : t.side, out = { id: tabId('player', src.key), kind: 'player', key: src.key, title: src.title || src.key, view: src.view || '', tone: src.tone || '', t: o.t };
  const mine = { key: o.key, title: o.title, view: o.view, tone: o.tone }, next = which === 'a' ? Object.assign({}, t, mine, { id: o.id }) : Object.assign({}, t, { side: mine });
  return { list: S.list.map(x => x === t ? next : x === o ? out : x), on: S.on === id ? next.id : S.on === o.id ? out.id : S.on, n: S.n };
}
// The two sides change places. A player's split tab takes the id of the player now on its left.
function tabSwap(S, id) {
  const t = tabFind(S, id), sd = t && t.side;
  if (!sd || (t.kind === 'battle' && (!t.view || !sd.view))) return S;
  const next = t.kind === 'battle' ? Object.assign({}, t, { view: sd.view, side: { view: t.view } })
    : Object.assign({}, t, { id: tabSideId(t), key: sd.key, title: sd.title, view: sd.view, tone: sd.tone, side: { key: t.key, title: t.title, view: t.view, tone: t.tone } });
  return tabEdit(S, t, next, S.on === id ? next.id : S.on);
}

// The tab d places along the strip from the one showing, round the ends: Ctrl Tab is 1, Ctrl Shift Tab -1.
function tabStep(S, d) {
  const ids = tabOrder(S), i = Math.max(0, ids.indexOf(S.on));
  return tabShow(S, ids[((i + d) % ids.length + ids.length) % ids.length]);
}
// The tab a number key goes to: 1 to 8 count along the strip, 9 is the last tab. null when there is none.
const tabAt = (S, k) => { const ids = tabOrder(S); return (k === 9 ? ids[ids.length - 1] : ids[k - 1]) || null; };
// The tabs that were open in one strip and are not in the next, so what was held for them can be let go.
// Every player and battle open, a second player included.
const tabAll = S => S.list.flatMap(t => tabSideId(t) ? [t.id, tabSideId(t)] : [t.id]);
const tabsGone = (was, now) => { const still = new Set(tabAll(now)); return tabAll(was).filter(id => !still.has(id)); };

// What is kept between runs, and how it is read back. Anything that is not a strip of this make comes back
// as an empty strip and a damaged entry is left out, so a bad stored value can never stop the app opening.
const tabsSave = S => ({ v: TAB_V, on: S.on, list: S.list.map(t => Object.assign({ kind: t.kind, key: t.key, title: t.title, view: t.view, tone: t.tone },
  t.side ? { side: t.kind === 'battle' ? { view: t.side.view } : { key: t.side.key, title: t.side.title, view: t.side.view, tone: t.side.tone } } : null)) });
function tabsLoad(raw) {
  let S = tabsNew();
  if (!raw || typeof raw !== 'object' || (raw.v !== TAB_V && raw.v !== 1) || !Array.isArray(raw.list)) return S;
  for (const t of raw.list) {
    if (!t || typeof t !== 'object' || typeof t.key !== 'string' || S.list.length >= TAB_MAX) continue;
    S = tabOpen(S, t, true);
    const id = Object.hasOwn(TAB_KINDS, t.kind) ? tabId(t.kind, t.key) : '', sd = t.side;
    if (!id || !sd || typeof sd !== 'object') continue;
    S = t.kind === 'battle' ? tabTwo(S, id, sd.view) : tabWith(S, id, sd);
  }
  return typeof raw.on === 'string' ? tabShow(S, raw.on) : S;
}

if (typeof module === 'object' && module.exports) {
  module.exports = { HOUR, DAY, PR_BANDS, WR_STEPS, CORE, Z, core, add, sub, derive, bandOf, wrBand, ymd, ymdDate, ymdLabel, parseExpected, prFrom, openMeta, readingKeep, OPEN_WIN, winShare, battleTotals, battleSum, unratedSay, ymdAt, ymdNext, mergeHistory, addReading, historyFromSnaps, defaultBase, RECENT_PERIODS, recentModel, replayModel, replayCard, shipUsual, adjustMixChange, periodChanges, daySpread, holmTest, noteJoin, snapsGrow, battleKind, bandPos, vsBar, pairBar, sessionShare, landBetween,
    TREND_PERIODS, median, trendStats, prSplit, RBANDS, VOLLEY_GAP, gunTempo, resultBits, TG_FMT, TG_SIGN, TARGET_GROUPS, TARGET_METRICS, TARGET_ROWS, DEFAULT_TARGETS, targetsFor, targetScope, targetSet, targetReset, evalTarget, splitPicks, tTwo, tCrit, SPREAD_MIN, figurePull, figureRange, figureGap, dayLikeness, cohortMix, cohortCompare, cohortSplit, cohortSay, targetTable, targetTableRows,
    trendPeriods, trendByDay, trendDays, localDay, dayLabel, trendSeries, trendNote, trendSpan, niceStep, trendDomain, scoreValue, tidyName, mapTitle, metLog, classMeans, teamBars, battlePr, groupBattles, sessionStats, replayQuery, DETAIL, detailLines, detailSum, MIX, mixKind, damageMix, relevantHits, divisionLetters, skillTone, ratedBattle, prParts, mcContext, spotScore, matchContribution, mcInputs, mcFrom, mcKept, economics, toTsv, toMarkdown, toCsv, seriesAt, battleState, teamAdvantage, TL_KINDS, matchTimeline, gameName, buildLabel, buildCode, shipTable, buildMatrix,
    BAL, shellFly, shellTable, shellAt, rawPen, rayPlates, zoneInside, shellThrough, shellOutcome, shellDir, hitPlates, shellBounce, hitRun, armorAimed, armorGrid,
    HEAT_N, heatRecord, heatMaps, heatSum, heatBlur, heatTop, heatSquares, randomBattle, mcMean, mcSum, mcEstimate,
    RATE, rate, rateBattles, SAMPLE_CAP, sampleAdd, sampleExpected, DR_PARTS, drFrom,
    TAB_PINS, TAB_MAX, TAB_V, tabId, tabsNew, tabFind, tabOrder, tabShow, tabOpen, tabClose, tabMove, tabSet, tabStep, tabAt, tabsGone, tabsSave, tabsLoad,
    tabSideId, tabHost, tabAll, tabTwo, tabJoin, tabPart, tabSwap, tabTrade };
}
