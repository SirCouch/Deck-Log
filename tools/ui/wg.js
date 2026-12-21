// Wargaming's public API, answered from here, for shots.js and walk.js: no application ID and no network.
//
// A world is what this Wargaming knows and what it was asked:
//   accounts  Map account id -> { nick, battles, wr?, dmg?, hidden?, ship?, fleet?, last? }: wr a share (0.55), dmg
//             per battle, ship the one ships/stats names first (otherwise one of SHIPS), fleet more ship ids played
//             a little each, last the time of the last battle in seconds
//   ships     Map ship id -> { name, tier, type } for encyclopedia/ships (otherwise SHIPS, named Ship 1, Ship 2, ...)
//   slow      account ids whose ship stats take a while
//   broken    account ids Wargaming refuses
//   asked     every request, as 'path id' or 'path search'
//   hosts     the hosts asked
//   gone      the requests for a method Wargaming does not have (METHOD_NOT_FOUND)
'use strict';

const SHIPS = Array.from({ length: 60 }, (_, i) => 4000000000 + i * 1048576);
const WG_HOST = /^https:\/\/api\.worldofwarships\.(com|eu|asia)\//;

function world(o) {
  return Object.assign({ accounts: new Map(), ships: null, slow: new Set(), broken: new Set(), bare: new Set(), asked: [], hosts: new Set(), gone: [] }, o);
}
// One account's Random battle totals, as account/info and ships/stats give them.
function pvpOf(a, share) {
  const n = Math.round(a.battles * (share || 1)), wr = a.wr == null ? 0.55 : a.wr, dmg = a.dmg == null ? 60000 : a.dmg;
  return { battles: n, wins: Math.round(n * wr), damage_dealt: n * dmg, frags: Math.round(n * (a.kills == null ? 1 : a.kills)), xp: n * 1500, survived_battles: Math.round(n * 0.4),
    max_damage_dealt: 200000, max_frags_battle: 5, max_xp: 3000, planes_killed: 0 };
}
// One day's Random battles for an account with a history, made up from the date alone: some days none.
function dayOf(a, date) {
  const d = +date.slice(6), n = (d * 5) % 7, wr = 0.4 + ((d * 3) % 5) / 10, dmg = (a.dmg == null ? 60000 : a.dmg) * (0.8 + ((d * 7) % 5) / 10);
  return [n, Math.round(n * wr), Math.round(n * dmg), Math.round(n * (d % 3) / 2), n * 1500, Math.round(n * 0.4)];
}
const nextDay = s => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) + 86400000).toISOString().slice(0, 10).replace(/-/g, '');
// The daily totals Deck Log would have kept (hist:<server>:<id>) for an account it loaded on each of the n days before
// today (YYYYMMDD, UTC): today's totals less the battles of the days after each.
function historyOf(a, today, n) {
  const now = pvpOf(a), F = ['battles', 'wins', 'damage_dealt', 'frags', 'xp', 'survived_battles'], days = [];
  const dates = Array.from({ length: n }, (_, i) => new Date(Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1, +today.slice(6, 8) - n + i)).toISOString().slice(0, 10).replace(/-/g, ''));
  for (const date of dates) {
    const s = F.map(f => now[f]);
    for (let d = nextDay(date); d <= today; d = nextDay(d)) dayOf(a, d).forEach((v, i) => { s[i] -= v; });
    days.push({ date, s });
  }
  return { own: true, days, spans: [[dates[0], dates[n - 1]]] };
}
// The handler for page.route or context.route on WG_HOST.
function api(w) {
  return async route => {
    const url = new URL(route.request().url()), q = url.searchParams, what = url.pathname.replace(/^\/wows\/|\/$/g, ''), id = +q.get('account_id');
    const send = body => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    const ok = data => send({ status: 'ok', meta: { count: 1, page_total: 1 }, data });
    w.asked.push(`${what} ${id || q.get('search') || ''}`.trim());
    w.hosts.add(url.hostname);
    if (what === 'encyclopedia/ships') {
      if (w.ships) return ok(Object.fromEntries([...w.ships].map(([s, x]) => [s, Object.assign({ nation: 'usa' }, x)])));
      return ok(Object.fromEntries(SHIPS.map((s, i) => [s, { name: 'Ship ' + (i + 1), tier: 5 + i % 6, type: ['Destroyer', 'Cruiser', 'Battleship'][i % 3], nation: 'usa' }])));
    }
    if (what === 'account/list') {
      const text = String(q.get('search') || '').toLowerCase(), exact = q.get('type') === 'exact';
      return ok([...w.accounts].filter(([, a]) => exact ? text.split(',').includes(a.nick.toLowerCase()) : a.nick.toLowerCase().startsWith(text)).map(([k, a]) => ({ account_id: k, nickname: a.nick })));
    }
    if (what === 'account/info' && String(q.get('account_id') || '').includes(',')) {          // Match asks for a whole line-up at once
      const ids = q.get('account_id').split(',').map(Number);
      return ok(Object.fromEntries(ids.map(k => { const a = w.accounts.get(k); return [k, a && !w.broken.has(k) ? { account_id: k, nickname: a.nick, hidden_profile: !!a.hidden, statistics: a.hidden ? null : { pvp: pvpOf(a) } } : null]; })));
    }
    if (!['account/info', 'ships/stats', 'clans/accountinfo'].includes(what)) {          // as Wargaming answers for account/statsbydate since it took it away
      w.gone.push(what);
      return send({ status: 'error', error: { code: 404, message: 'METHOD_NOT_FOUND', field: null, value: url.pathname } });
    }
    const a = w.accounts.get(id);
    if (!a || w.broken.has(id)) return send({ status: 'error', error: { code: 407, message: 'ACCOUNT_NOT_AVAILABLE', field: 'account_id' } });
    const pvp = pvpOf(a);
    if (what === 'account/info') return ok({ [id]: { account_id: id, nickname: a.nick, created_at: 1500000000, last_battle_time: a.last || 1780000000, hidden_profile: !!a.hidden, statistics: a.hidden ? null : { pvp } } });
    if (what === 'ships/stats') {
      if (w.slow.has(id)) await new Promise(r => setTimeout(r, 1200));
      if (a.hidden || w.bare.has(id)) return ok({ [id]: null });
      const inShip = a.ship ? pvpOf(a, 0.3) : pvp, row = (ship_id, st, k) => ({ ship_id, last_battle_time: 1780000000 - k * 86400, pvp: st, pvp_solo: st, pvp_div2: {}, pvp_div3: {} });
      const more = (a.fleet || []).filter(x => x !== a.ship).map((x, k) => row(x, pvpOf(Object.assign({}, a, { wr: (a.wr == null ? 0.55 : a.wr) + ((id * 3 + k * 7) % 9 - 4) / 100, dmg: (a.dmg == null ? 60000 : a.dmg) * (0.8 + ((id + k * 3) % 5) / 10) }), 0.04 + ((id + k) % 5) / 50), k + 1));
      return ok({ [id]: [row(a.ship || SHIPS[id % 50], inShip, 0)].concat(more) });
    }
    return ok({ [id]: { clan: { tag: 'WALK', name: 'Walk clan' } } });                 // clans/accountinfo
  };
}

module.exports = { SHIPS, WG_HOST, world, api, historyOf };
