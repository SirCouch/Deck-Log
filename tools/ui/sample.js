// A still page that wears the frame's styles (the .fr rules in app.css) with all three panes: the
// app draws the tab strip and the status bar itself now (index.html, frame.js) but gives every tab
// one pane so far, so the left pane, the inspector and the narrow-window layout are shown here.
// shots.js serves it under the app's content policy, so it has no script and no style block. It
// goes once the app's own tabs have their panes.
'use strict';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SHIPS = ['Shimakaze', 'Gearing', 'Yamato', 'Montana', 'Des Moines', 'Zao', 'Hindenburg', 'Khabarovsk', 'Grozovoi', 'Conqueror', 'Republique', 'Henri IV',
  'Worcester', 'Minotaur', 'Harugumo', 'Daring', 'Kleber', 'Kremlin', 'Stalingrad', 'Yueyang', 'Midway', 'Hakuryu', 'Audacious', 'Venezia'];
const OPEN = [['Sample_Captain', '#44B300'], ['Sample_Rival', '#FFC71F'], ['Two Brothers', 'win'], ['North', 'loss'], ['A_Player_With_A_Very_Long_Name_Indeed', '#02C9B3'],
  ['Fault Line', 'win'], ['Hotspot', 'loss'], ['Teammate_6', '#FE7903'], ['Trident', 'win'], ['Shatter', 'loss'], ['Opponent_4', '#318000'], ['Okinawa', 'win']];

// q: tabs (how many are open, 0 to 12), on (which one shows, counted from 0, or a pinned name),
// left and side (0 leaves that pane out), wleft and wside (pane widths in px).
function framePage(q) {
  const num = (k, d) => q.has(k) && isFinite(+q.get(k)) ? +q.get(k) : d;
  const n = Math.max(0, Math.min(OPEN.length, num('tabs', 3))), on = q.get('on') || '0';
  const sel = key => `role="tab" tabindex="0" aria-selected="${String(key) === on}"`;
  const tab = ([name, mark], i) => `<div class="fr-tab" ${sel(i)}><i class="fr-sq${mark[0] === '#' ? `" style="background:${mark}` : ' ' + mark}"></i><span class="nm">${esc(name)}</span><button class="fr-x" type="button" aria-label="Close ${esc(name)}">✕</button></div>`;
  const rows = SHIPS.map((s, i) => `<tr><td class="ship">${esc(s)}</td><td>${240 - i * 7}</td><td>${(58 - i * 0.4).toFixed(1)}%</td><td>${(71000 - i * 1300).toLocaleString('en-US')}</td><td>${(1.2 - i * 0.02).toFixed(2)}</td></tr>`).join('');
  const left = num('left', 1) ? `<aside class="fr-left" aria-label="Player"><div><b>Sample_Captain</b><div class="count">NA · last battle 25 min ago</div></div><div class="seg"><button type="button" aria-pressed="true">All</button><button type="button" aria-pressed="false">Solo</button><button type="button" aria-pressed="false">Division</button></div><div class="count">Overview · Ships · Trends · Session</div></aside>` : '';
  const side = num('side', 1) ? `<aside class="fr-side" aria-label="Selected ship"><div><b>Shimakaze</b><div class="count">Tier X destroyer</div></div><div class="count">240 battles · 58.0% · 71,000 average damage</div><div class="count">The inspector: what is picked in the middle pane is shown in full here.</div></aside>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Deck Log frame sample</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<div class="fr">
  <header class="fr-strip">
    <div class="fr-brand">Deck Log</div>
    <div class="fr-pins" role="tablist" aria-label="Pinned tabs"><div class="fr-tab" ${sel('home')}>Home</div><div class="fr-tab" ${sel('battles')}>Battles<span class="n">214</span></div><div class="fr-tab" ${sel('match')}><i class="fr-live"></i>Match</div></div>
    <div class="fr-open" role="tablist" aria-label="Open tabs">${OPEN.slice(0, n).map(tab).join('')}</div>
    <button class="fr-tool add" type="button" aria-label="Open a player or a battle in a new tab">+</button>
    <button class="fr-tool" type="button" aria-pressed="false" aria-label="Show two tabs side by side" title="Side by side  Ctrl \\"><span class="fr-two"><i></i><i></i></span></button>
    <label class="fr-find"><input type="search" placeholder="Open a player or battle" aria-label="Open a player, ship or battle"><kbd>Ctrl K</kbd></label>
    <button class="fr-set" type="button">NA · Settings</button>
  </header>
  <div class="fr-body">
    <div class="fr-panes" style="--fr-left:${num('wleft', 264)}px;--fr-side:${num('wside', 340)}px">
      ${left}
      <main class="fr-main"><table><thead><tr><th class="ship">Ship</th><th>Battles</th><th>Win rate</th><th>Damage</th><th>Kills</th></tr></thead><tbody>${rows}</tbody></table></main>
      ${side}
    </div>
  </div>
  <footer class="fr-status"><span>Watching C:\\Games\\World_of_Warships\\replays</span><span>214 battles analysed</span><span>Server averages from today</span><span class="end">Game 15.11</span></footer>
</div>
</body>
</html>
`;
}

module.exports = { framePage };
