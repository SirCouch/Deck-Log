'use strict';
/* =====================================================================
   The copy of what is stored, and putting it back. Chromium empties a
   database it finds damaged (a power cut can do it) and says so only in
   passing, so the app would start with no battles as if it were new. Or
   it drops the last changes without a word, and the database is a little
   older than it was. Or one large value reads as null.
   What cannot be had again (bkKeeps: the battles, their list, notes, daily
   totals, session snapshots, the rating sample) is therefore also written
   to files beside the database, through the bridge (src/main/backup.js),
   a moment after it is stored. Everything else is worked out from the
   battles or fetched again.
   Each step that changes such a record also writes 'mark' (DB.sign): n, how
   many such steps there were, since, the n at which everything was cleared,
   and due, the changes the copy may not have yet. Each file of the copy has
   in its name the n the database was at when its record was read. So:
   - a file with a higher n than the database's: the database lost its last
     changes, and the copy's record is the newer one;
   - a file of a record the database does not have, not in due as deleted:
     the database lost it;
   - a file with an n up to since: from before everything was cleared.
   DB (app.js) hands each database it opens to bkFill before anything reads
   or writes it, and that puts back what was lost. One without the record
   'whole' is new, or its filling was cut short. So no other code ever sees
   an emptied database. 'whole' also holds what there is to tell about
   it (lost), stored in the same step: localStorage reaches the disk later.
   Nothing here may read with DB.get or DB.read what only grows (GROWS),
   which would end the protection of a record the app itself has not read
   (unread in DB).
   ===================================================================== */
const BK = {
  box: (window.decklogDesktop && window.decklogDesktop.backup) || null,
  want: new Map(),       // key -> { gone }, gone when it was deleted: what the copy does not have yet
  mark: { n: 0, since: -1, due: [] },      // the record 'mark'
  also: new Set(),       // keys written again although the copy should have them
  timer: 0, job: null, bad: '',
  known: false,          // the database was opened and compared with the copy in this run, so want says where the copy is behind
  whole: {},             // the record 'whole': { at, join, lost, later }. join: battles still have no row in the list. later: what the copy
                         // has and could not be read yet. lost: what happened to the database, until the notice is closed: { at, n, missing,
                         // back, gone, old, part } (back, gone and old are keys; old came back without its last change; part: the database
                         // was there and lacked only some of it), or { at, none }
};
const bkBattle = k => /^rp:(?!(?:index|dismissed)$|(?:tr|ros|sh|hm):)/.test(k);
const bkKeeps = k => GROWS.test(k) || bkBattle(k);
const bkMark = o => DB.put('whole', BK.whole = Object.assign({}, BK.whole, o));
// A record of the copy; undefined when there is none or it is damaged. Throws when it is there and cannot be read now.
const bkParse = async k => { const t = await BK.box.read(k); if (t == null) return undefined; try { const v = JSON.parse(t); return v === null ? undefined : v; } catch (e) { return undefined; } };
const bkPeek = async k => { const v = await DB.peek(k); return v === undefined && BK.box ? bkParse(k) : v; };
// Adds to what the app says until OK.
function bkTell(o) {
  const L = Object.assign({ at: Date.now(), n: 0, missing: 0, back: [], gone: [], old: [], part: true }, BK.whole.lost);
  for (const p of Object.keys(o)) L[p] = [...new Set((L[p] || []).concat(o[p]))];
  bkMark({ lost: L });
  if (FR.ready) setTimeout(render);
}
// What the copy has of a record the database cannot give. how: 'fails' (reading it failed, perhaps only now), 'damaged' (it reads
// as null, so it is lost there for good) or 'gone' (it is not there). Throws when the copy has it and cannot be read now.
DB.spare = async (k, how) => {
  const want = BK.want.get(k), late = (BK.whole.later || []).includes(k), battle = bkBattle(k);
  if (!bkKeeps(k) || (want && want.gone) || (how === 'gone' && !battle && !late)) return undefined;
  if (how === 'fails' && (want || !BK.known)) return undefined;           // the copy is or may be behind, and the next try may read it
  // A file from before the last Clear saved stats is no record of now, as in bkFill: one read while the copy is still being emptied
  // would bring a cleared battle back.
  const since = BK.mark.since, mine = BK.box && (since < 0 || (await BK.box.list()).some(x => x.key === k && x.n > since));
  const v = mine ? await bkParse(k) : undefined;
  if (late) bkMark({ later: BK.whole.later.filter(x => x !== k) });
  if (k === 'rp:index' && (v !== undefined || how === 'damaged')) { bkMark({ join: true }); return v; }      // battles without a row get theirs from bkJoin, all of them if need be
  if (v !== undefined) { if (want && how === 'damaged' && !battle) bkTell({ old: [k] }); return v; }
  if (how === 'damaged' && battle) throw new Error('damaged');             // its row stays, and says so
  if (how === 'damaged' || late) { await DB.del(k); bkTell({ gone: [k] }); }
  return undefined;
};

/* ---------- writing the copy ---------- */
DB.sign = (changed, cleared) => {
  const M = BK.mark, mine = changed.filter(([k]) => bkKeeps(k));
  if (!BK.box || (changed.length && !mine.length)) return null;
  const due = new Map(cleared ? [] : [...BK.want].map(([k, x]) => [k, x.gone]));
  for (const [k, gone] of mine) due.set(k, gone);
  const since = cleared ? M.n + 1 : M.since;
  const n = cleared ? (mine.length ? since + 1 : since) : M.n + (mine.length ? 1 : 0);
  return { n, since, due: [...due] };
};
DB.signed = m => { BK.mark = m; };
DB.onStored = (k, gone) => { if (BK.box && bkKeeps(k)) { BK.want.set(k, { gone: !!gone }); bkSoon(1500); } };
function bkSoon(ms) { if (!BK.timer) BK.timer = setTimeout(() => { BK.timer = 0; bkFlush(); }, ms); }
// One record after the other, read from the database as it is by then. A deletion reaches the copy only when the app deleted
// the record: one that is merely not there any more stays in the copy. One that cannot be read stays in want, so the copy is
// known to be behind. What cannot be written is tried again.
function bkFlush() {
  return BK.job || (BK.job = (async () => {
    const left = new Set();
    for (;;) {
      const k = [...BK.want.keys()].find(q => !left.has(q)) || BK.also.values().next().value, x = BK.want.get(k);
      if (k === undefined) break;
      BK.also.delete(k);
      let v;
      if (!x || !x.gone) { v = await DB.peek(k).catch(() => undefined); if (v === undefined) { if (x) left.add(k); continue; } }
      try { if (x && x.gone) await BK.box.drop(k); else await BK.box.put(k, JSON.stringify(v), BK.mark.n); }
      catch (e) { if (!x) BK.also.add(k); bkSay(bkWhy(e)); bkSoon(30000); return; }
      if (BK.want.get(k) === x) BK.want.delete(k);                          // not when it was changed meanwhile
    }
    bkSay('');
    if (!BK.want.size && BK.mark.due.length) await DB.note();               // the copy has it all
  })().finally(() => { BK.job = null; }));
}
const bkWhy = e => /ENOSPC/.test(String(e && e.message)) ? 'there is no room left on the disk' : 'writing to its folder failed';
function bkSay(bad) { if (BK.bad !== bad) { BK.bad = bad; if (FR.ready) frStatus(); } }
// At the start: what was not written before the app was closed, the battles the copy lacks, and the small records again, in
// case one of their files was damaged.
async function bkCatch() {
  if (!BK.box) return;
  try {
    const have = new Set((await BK.box.list()).map(x => x.key));
    for (const k of await DB.keys()) if (bkKeeps(k) && !(bkBattle(k) && have.has(k))) BK.also.add(k);
    await bkFlush();
  } catch (e) { bkSay(bkWhy(e)); setTimeout(bkCatch, 30000); }
}
// Clear saved stats empties the copy too, after the database, keeping any keys named in `keep`.
async function bkClear(keep = []) {
  const stay = Array.isArray(keep) ? keep.filter(bkKeeps) : [];
  BK.want.clear(); BK.also.clear(); BK.whole = { at: Date.now(), join: false };
  for (const k of stay) BK.want.set(k, { gone: false });
  if (!BK.box) return true;
  try {
    await BK.job;
    BK.want.clear(); BK.also.clear();
    for (const k of stay) BK.want.set(k, { gone: false });
    await BK.box.clear(stay);
    if (BK.want.size) await bkFlush();
    return true;
  } catch (e) {
    if (BK.want.size) bkSoon(1500);
    return false;
  }
}

/* ---------- putting it back ---------- */
async function bkList() {
  for (let left = 2; ; left--) try { return await BK.box.list(); } catch (e) { if (left <= 0) throw e; await new Promise(r => setTimeout(r, 300)); }
}
const bkAsk = (db, mode, fn) => new Promise((res, rej) => {
  const t = db.transaction('kv', mode, { durability: 'strict' }), rq = fn(t.objectStore('kv'));
  t.oncomplete = () => res(rq && rq.result); t.onabort = () => rej(t.error || new Error('the transaction was taken back'));
});
// born: 'damaged' when Chromium said it emptied the database, 'new' when it was not there, '' when it was. Throws when the
// database cannot be written to, when it is new and the copy cannot be listed, and when the copy has a newer record that
// cannot be read now; DB then treats everything as unread, so nothing is stored over it, and the next read tries again.
DB.fill = async (db, born) => {
  const [w, m, keys] = await new Promise((res, rej) => {
    const t = db.transaction('kv', 'readonly'), s = t.objectStore('kv'), rq = [s.get('whole'), s.get('mark'), s.getAllKeys()];
    t.oncomplete = () => res(rq.map(r => r.result)); t.onabort = () => rej(t.error || new Error('not read'));
  });
  const mark = Object.assign({ n: 0, since: -1, due: [] }, m), had = new Set(keys), due = new Map(mark.due), later = (w && w.later) || [];
  const all = BK.box ? await bkList().catch(e => { if (w) return []; throw e; }) : [];      // a database that is there does without
  BK.mark = mark; BK.known = false;
  for (const [k, gone] of due) if (!BK.want.has(k)) BK.want.set(k, { gone });
  const kept = all.filter(x => bkKeeps(x.key)), copy = kept.filter(x => x.n > mark.since);
  for (const x of kept) if (x.n <= mark.since && !had.has(x.key)) BK.want.set(x.key, { gone: true });      // cleared, and the app was closed before the copy was
  const lacks = x => (had.has(x.key) ? x.n > mark.n : due.get(x.key) !== true || x.n > mark.n);
  const want = copy.filter(x => x.key !== 'rp:index' && lacks(x) && !later.includes(x.key)).map(x => x.key).sort((a, b) => bkBattle(b) - bkBattle(a));
  const newer = copy.some(x => x.key === 'rp:index' && lacks(x));
  if (w && !want.length && !newer) { BK.whole = w.join || had.has('rp:index') || ![...had].some(bkBattle) ? w : Object.assign({}, w, { join: true }); BK.known = true; return; }
  const battles = new Set([...had].filter(bkBattle)), back = [], gone = [], wait = [], busy = {};
  let put = 0, unread = 0;
  for (let i = 0; i < want.length; i += 6) {
    if (!FR.ready) $('#app').innerHTML = `<section class="empty"><h2>Putting your saved data back</h2><p><i class="spin"></i>${int(i)} of ${int(want.length)}. ${w ? 'The database on this computer had lost it' : 'The database on this computer was empty'}, so it is filled from the copy Deck Log keeps.</p></section>`;
    const keys = want.slice(i, i + 6), got = await Promise.all(keys.map(k => bkParse(k).catch(() => busy)));
    await bkAsk(db, 'readwrite', s => {
      keys.forEach((k, j) => {
        if (got[j] === undefined || got[j] === busy) return;
        s.put(got[j], k);
        if (bkBattle(k)) for (const p of ['rp:tr:', 'rp:ros:', 'rp:sh:', 'rp:hm:']) s.delete(p + k.slice(3));      // made again from this one
      });
    });
    keys.forEach((k, j) => {
      const v = got[j];
      if (v === busy && had.has(k)) throw new Error('the copy has a newer one, which cannot be read now');
      if (v === undefined) BK.want.set(k, { gone: !had.has(k) });           // damaged there: dropped, or written again
      if (bkBattle(k)) { if (v !== undefined && v !== busy) { put++; battles.add(k); } else if (!had.has(k)) unread++; }
      else if (v === busy) wait.push(k); else if (v !== undefined) back.push(k); else if (!had.has(k)) gone.push(k);
    });
  }
  // The list goes in last, in one step with the mark that all of it is there. It loses the rows of battles that could
  // not be put back, and battles without a row join it later (bkJoin).
  let list = null, missing = unread;
  if (newer) {
    const rows = await bkParse('rp:index');
    if (Array.isArray(rows)) { list = rows.filter(r => r && battles.has('rp:' + r.id)); missing = Math.max(unread, rows.length - list.length); }
  }
  const rows = new Set((list || (had.has('rp:index') ? await bkAsk(db, 'readonly', s => s.get('rp:index')) : null) || []).map(r => 'rp:' + r.id));
  const at = Date.now(), said = w ? put || unread || back.length || gone.length : want.length || list;      // a list alone says nothing: a battle was removed, say
  const lost = said ? { at, n: w ? put : battles.size, missing, back, gone, part: !!w } : !w && born === 'damaged' ? { at, none: true } : null;
  const whole = { at, join: (copy.length > 0 || !!w) && [...battles].some(k => !rows.has(k)), lost: lost || (w && w.lost) || null, later: later.concat(wait) };
  const sign = { n: Math.max(mark.n, ...copy.map(x => x.n)), since: mark.since, due: [...BK.want].map(([k, x]) => [k, x.gone]) };
  await bkAsk(db, 'readwrite', s => { if (list) s.put(list, 'rp:index'); s.put(whole, 'whole'); if (BK.box) s.put(sign, 'mark'); });
  BK.whole = whole; BK.mark = sign; BK.known = true;
  if (lost && FR.ready) setTimeout(render);
};
// Battles the list does not name (they were put back, or the list was damaged): each gets its row, as when it was analysed.
// One that was removed goes for good.
let bkJoining = null;
function bkJoin() {
  return bkJoining || (bkJoining = (async () => {
    if (!(await rpLoaded()) || !BK.whole.join) return;
    const rows = new Set(RP.list.map(r => 'rp:' + r.id)), removed = new Set((await bkPeek('rp:dismissed')) || []);
    let left = false;
    for (const k of (await DB.keys()).filter(x => bkBattle(x) && !rows.has(x))) {
      let a;
      try { a = await DB.read(k); } catch (e) { left = true; continue; }
      if (a && removed.has(a.file)) await DB.del(k); else if (rpKnown(a)) await rpStore(a);
    }
    await bkMark({ join: left });
    render();
  })().catch(() => { /* the disk: the next start goes on with it */ }).finally(() => { bkJoining = null; }));
}

/* ---------- what the app says about it ---------- */
const BK_PARTS = [['notes', 'your notes'], ['hist:', 'daily totals'], ['snaps:', 'session snapshots'], ['dr:sample', 'the averages behind DR'], ['rp:dismissed', 'which battles you had removed']];
// On Home and in Battles, until it is closed.
function bkNote() {
  const L = BK.whole.lost;
  if (!L) return '';
  const and = n => (n.length > 1 ? n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1] : n[0] || ''), names = keys => BK_PARTS.filter(([p]) => (keys || []).some(k => k.startsWith(p))).map(x => x[1]);
  const back = names(L.back), gone = and(names(L.gone)), old = and(names(L.old)), put = (L.n || !L.part ? [plural(L.n, 'battle')] : []).concat(L.part && back.length ? back : []);
  const text = L.none ? '<b>Deck Log’s saved data was damaged and is gone.</b> The database on this computer could not be opened and was emptied, and there was no copy of it yet. Battles whose replays are still in the game’s folder can be analysed again in Battles. Deck Log keeps a copy from now on.'
    : (!L.part ? `<b>Deck Log’s saved data was lost and has been put back.</b> The database on this computer was damaged or missing, so it was filled again from the copy Deck Log keeps: ${put[0]}${back.length ? `, with ${and(back)}` : ''}.`
      : put.length ? `<b>Some of Deck Log’s saved data was lost and has been put back.</b> The database on this computer did not have the last changes any more, as after a power cut, so they came from the copy Deck Log keeps: ${and(put)}.`
        : '<b>Some of Deck Log’s saved data was damaged.</b>')
      + (L.missing ? ` ${plural(L.missing, 'battle')} could not be put back; if the replays are still in the game’s folder, they can be analysed again in Battles.` : '') + (gone ? ` Damaged in the copy too, so gone: ${gone}.` : '') + (old ? ` The copy was a moment older, so the last change may be missing: ${old}.` : '');
  return `<div class="banner" id="bk-note" role="status"><p>${text}</p><button class="btn" data-act="bk-ok">OK</button></div>`;
}
// In the status bar, whatever tab shows.
function bkStatus() {
  const L = BK.whole.lost;
  if (L) return `<span class="fr-bad" title="Home says what happened.">${L.none ? 'Saved data was lost' : L.part && !L.n && !L.back.length ? 'Saved data was damaged' : 'Saved data was put back'}</span>`;
  return BK.bad ? `<span class="fr-bad" title="${esc(`The copy of your battles, notes and daily totals could not be written: ${BK.bad}. What you see is stored; only the copy is behind. It is tried again every half minute.`)}">No copy written</span>` : '';
}
// In Settings, under Saved data.
async function bkSettings() {
  const el = $('#s-copy');
  el.textContent = '';
  if (!BK.box) return;
  try {
    const all = await BK.box.list(true), n = all.filter(x => bkBattle(x.key)).length, at = Math.max(0, ...all.map(x => x.at));
    el.textContent = `A copy is kept beside it, in case the database gets damaged: ${all.length ? `${plural(n, 'battle')}, your notes and daily totals, last written ${clock(at)}` : 'nothing written yet'}.${BK.bad ? ` The last try failed: ${BK.bad}.` : ''}`;
  } catch (e) { el.textContent = 'The copy kept beside it could not be read.'; }
}
document.addEventListener('click', e => {
  if (!(e.target.closest && e.target.closest('[data-act="bk-ok"]'))) return;
  bkMark({ lost: null }); render();
});
