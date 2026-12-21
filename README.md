# Deck Log

A personal World of Warships stat tracker and replay analyser for Windows.
It reads straight from Wargaming's public API, so there is no server in the
middle to wait on, and it watches the game's replay folder so every battle is
analysed as soon as it ends.

- A desktop window with tabs: Home, Battles and Match are always there, and every player and
  every battle you open gets a tab of its own, so two players or two battles stay open side by
  side in the strip and each comes back as you left it. Up to twelve at once; past that the tab
  you looked at longest ago makes room. Drag a tab along the strip to put it somewhere else. The
  tabs are there again the next time Deck Log opens (or only Home, if you choose that in Settings).
- A find box in the tab strip (Ctrl K): a player on the server, a player counted from your
  replays, or an analysed battle by map, ship or player name. In a window under about 1180 pixels
  wide it folds into a magnifier, and Settings into an icon, so more tabs fit.
- A player's tab in three panes: on the left the name, All / Solo / Division, Personal Rating
  (PR), Deck Rating (DR) and Match Contribution (MC) each on its band scale, the career figures and
  the views (Overview, Ships, Trends, Session); in the middle the view; on the right an inspector
  for whatever row or day is picked there. ↑ and ↓ move the pick, ✕ closes the inspector until the
  next pick. **Compare with a player** at the foot of the left pane sets another player beside
  this one (see side by side below). In a window under about 1180 pixels wide the left pane lies
  along the top instead.
- The Battles tab in three panes as well: on the left its views (Battles, Ships, Maps, Trends,
  Session) with that view's search, filters and list; in the middle the battle, ship table, map
  or chart picked there; on the right an inspector where the view has one. A battle picked in the
  list shows in the middle without a tab of its own; double-click it, or press **Open in a tab**,
  to give it one.
- A battle's own tab: a bar across the top with the result, the map, what the battle was and its
  five views, and under it the panes each view needs. The Scoreboard and Builds show the player
  picked in the inspector; Replay has the two teams on the left and its events, display options or
  drawing tools on the right; Armour has the ship and its salvos on the left and the salvo's
  figures on the right; Compare has the two players and everyone in the battle on the left, one
  section in the middle and that section's figures on the right.
- Side by side (Ctrl \, or the button beside +): a battle shows two of its views at once, say
  the Scoreboard beside the Replay, and a player is set beside the player whose tab you looked at
  before, both in one tab (with no other player open, find one and they are set beside it).
  Linked, the two sides follow each other: the player picked on the
  Scoreboard is ringed on the Replay map, and two players' lists are sorted and filtered together,
  with a ship picked in one picked in the other and both players' figures in it compared under
  them. **Swap sides**, **Change** on a player's side to put another open player there, drag the
  line between the sides to share the width, and **Close split** (or Ctrl \ again) for one tab
  each.
- Every ship: battles, win rate, damage, kills, PR and DR, filtered by name, class, tier and
  battles; its inspector sets win rate, damage and kills against the server average for that ship
  and lists the ship's records, and opens the analysed battles you had in it
- Breakdown by class and tier, each with its share of your battles; the inspector shows a class
  by tier (or a tier by class) and its ships, and opens them in Ships
- Trends: win rate, damage, kills, survival or XP plotted over four weeks, 90 days, 180 days or
  everything saved, each day and over the days up to it, against your career, with the other
  figures as small lines to chart instead; battles per day, where a day picked shows in the
  inspector beside its week and your career, with the days before and after; and Recent, 7, 30, 90 and 180 day totals, each with its
  difference from the battles before that period. ▲ better and ▼ worse stand only beside a difference
  larger than chance explains, going by how much your days differ; a difference without a mark can be
  chance. A week of 30 battles shows a gain of 30% in damage about three times in four, and hardly ever
  one in win rate. Wargaming's API no longer says anything about past days, so Deck Log keeps its own
  daily totals: each time it loads a player it saves their career totals on your computer, and the
  battles since the time before go on the day of the last one. The history therefore starts when
  Deck Log first loaded the player. Your own account (the one Home is about) is loaded at every
  start and every half hour; another player only when you open or refresh them. A period is left
  out when the totals of the day it starts from are not known.
- Trends from your own replays: when the open player has analysed replays, the Trends tab can
  count battles from **My replays** instead of the saved daily totals; until you choose, it uses
  whichever knows more battles of the last four weeks. My replays uses no Wargaming
  request: win rate, damage, kills and survival of the Random battles you recorded (XP is left
  out, and battles with no analysed replay are missing).
- Home: your own account at a glance. This session's figures and its ships, the battle being
  played with each team's average win rate and PR, your career PR, DR and MC on their band scales,
  your last four weeks (win rate, damage or kills, each day and over seven days, with the battles
  per day), your latest battles and the players you opened before. Home is about the name set in
  Settings (**Your name in the game**), or when that is empty the player who recorded the newest
  analysed replay. With an application ID the career comes from Wargaming, and the four weeks from
  the saved daily totals or the analysed replays, whichever knows more; without one, both come
  from that player's analysed replays.
- Your own stats with no application ID: a card for any player who recorded analysed replays
  (from Home, or the find box), the same card (overview, ships, PR, Solo / Division, Trends,
  Session) counted from those replays alone. Only Random battles with an analysed replay are in
  it, XP is left out, and ship names are the game's internal ones until an application ID is added.
- Session tracking: what you played this session, per ship, with PR and the difference from
  your career (▲ and ▼ again only beyond chance), beside the last seven days; a ship picked shows its session beside its career and
  its share of the session. **Start a new session**
  counts from zero; until you press it the first time, a session starts after your last break
  of four hours or more.
- Saved stats show instantly on reopen, then refresh in the background
- Match in three panes: when a battle loads, the battle on the left with the two teams' averages
  set against each other (win rate, PR, DR, battles in the ship), average PR by class and the
  players you have met before; everyone in the middle with their Random battle win rate, PR, DR,
  average damage and battles, in the ship they are in or for the whole account; and the player
  picked in the inspector, with the battles you met them in and your note on them
- Replays: new battles are analysed when they finish. Each opens on a scoreboard of every
  player (damage dealt and taken by type, spotting and potential damage, ribbons, achievements,
  who damaged and sank whom, chat), and any two players can be compared on positioning, aim
  and angling

## Install

Download `Deck Log Setup x.y.z.exe` (or the portable zip) from the
repository's Releases page. The build is not code-signed, so Windows
SmartScreen asks before the first run: choose **More info**, then **Run anyway**.

Then:

1. **Get a Wargaming application ID** (free; only needed to look up players through Wargaming,
   not for stats counted from your own replays). Sign in at
   <https://developers.wargaming.net/applications/>, add an application and
   choose the **Mobile** type. The Server type only answers fixed IP addresses.
2. **Open Deck Log**, go to Settings (top right, or Ctrl comma), paste the
   application ID and choose your server. It is stored on your computer only.
3. **Replays:** Deck Log looks for the `replays` folder in the usual install
   places. If it does not find it, choose it once in Settings.

Keyboard: Ctrl K puts the cursor in the find box, Ctrl comma opens Settings,
Ctrl W closes the tab showing, Ctrl Tab and Ctrl Shift Tab (or Ctrl Page Down and Ctrl Page Up)
go to the next and the previous tab, Ctrl 1 to 8 go to a tab by its place (Ctrl 9 to the last
one), Ctrl Shift Page Up and Page Down move the tab showing along the strip, Ctrl \ sets two
players or two views of a battle side by side and back again. F6 and Shift F6 take the keyboard
round the tab strip and the panes, landing on the row picked in each; in the strip, ← → Home and
End move along the tabs, Enter shows one and Delete closes it. The middle mouse button closes a tab
too.

## What the app does in the background

- **Watches the replay folder** and analyses each battle when it ends, then
  refreshes your stats. Replays from the last 24 hours that arrived while the
  app was closed are analysed at start. Replays you remove from the library are
  not imported again by themselves, also when one was being analysed again as
  you removed it. **Clear saved stats** stops the analysis under way, and the
  replays left wait in the folder.
- **Downloads the Personal Rating averages** from
  [WoWS Numbers](https://wows-numbers.com/personal/rating) at most once a day.
- **Picks up parser data for new game versions**, and corrections to what it
  has, from this repository's `replay/defs` folder: at start, and again when a
  replay cannot be read with the data that is here. So a game patch does not
  need a new installer. This needs the repository to be public. A patch that
  changes the parser's core code (`replay/engine.zip`) does need a new
  installer.
- **Does not add a battle its parser data does not fit.** Each replay names its
  ships in plain text; when the analysis does not find them, or the results
  screen has more or fewer figures a row than the parser data has names for
  them, the battle waits in the replay folder, the Battles tab and the status bar
  say so, and Deck Log tries again at each start and as soon as it has corrected
  data. So it does when the results screen disagrees with what the replay itself
  recorded: kills the kill feed does not show, your damage far from your own
  client's count, or a winner the battle did not announce. That is what parser
  data with two names swapped looks like.
- **Reads a battle again when the parser data that read it is corrected**, as
  long as its replay is still in the folder. Each battle keeps which file of
  parser data read it. The new reading takes the place of the old one only when
  it changes none of the players, their kills and damage or the result, or when
  it agrees better with what the replay recorded. Otherwise the battle keeps what
  it had, and the Battles tab says so.

The page inside the app has no Node or file-system access. It can ask the main
process for exactly nine things (list and read `.wowsreplay` files inside the
chosen folder, choose the folder, read the line-up of the battle being played, and so on), and a content policy limits it to
its own files and Wargaming's API.

Settings, window position and downloaded data live in `%APPDATA%\Deck Log`.
Stats, sessions and analysed replays live in the app's own storage; **Clear
saved stats** in Settings empties it and closes the player and battle tabs
(your notes on players, the application ID and the other settings stay).

## Match

The game keeps a `tempArenaInfo.json` in the replay folder from the moment a battle loads until
it ends, naming every player and ship. Deck Log reads it and asks Wargaming for each player's
Random battle stats: 26 requests for a 12 v 12 battle (one for the accounts, one for their
totals, one per player for their ships). Click a player, or move with ↑ and ↓, to show them in
the inspector: their figures in the ship and for the whole account, each battle of yours they were
in (against you or on your team, won or lost, which opens that battle), and a box for your note.
Double-click a player, or press **Open in a tab**, to open their full stats in a tab.

- The stats need an application ID. Times met and notes work without one.
- Met before lists the players in this battle who were in your analysed replays, most often met
  first. Whether they were with you or against you is known for replays analysed from this
  version on; older ones are read again in the background the first time Match needs them.
- The file does not say which server the battle is on; players are looked up on the server
  chosen at the top of the window.
- Times met counts the analysed replays a player appears in, so it grows as replays are analysed.
- Notes are kept on your computer per server and player name, so a player who changes name
  loses theirs. If the saved notes cannot be read at the moment, what you write is kept, also over a
  restart, and joins them once they can. **Clear saved stats** leaves them alone.
- Clans are not shown, and bots and hidden profiles have no stats.

## Replays

The game writes a `.wowsreplay` after every battle, in the `replays` folder of
the install. You can also add files by hand or drop them on the window, and pick
any two players in a battle to compare. Files are read on your computer and
never uploaded.

A battle opens on its **Scoreboard**, laid out like the Replay Inspector of
[WoWs Toolkit](https://github.com/landaire/wows-toolkit) and using its rules for every figure.
Allies and enemies are listed with: player (ship class, division letter, clan tag in the clan's
colour, hidden-profile and disconnection marks), ship, captain skill points, PR, MC, base XP, raw
XP, kills, observed damage, actual damage, received damage, spotting damage, potential damage,
hits, heals, distance travelled and time lived. Actual, received, spotting and potential damage
have a bar for the player's share of the team's total, and actual and received damage a thin bar
split by weapon. Hover a figure for its breakdown: damage by type with percentages, the parts of
PR and MC, the kills, the skills by point cost. Click a heading to sort (descending, ascending,
then back to ship class), drag a heading to move its column, and right-click a heading to choose
the columns.

Click a row, or move along the rows with ↑ and ↓, for that player in the inspector on the right:
damage, spotting and potential damage with their share of the team, base XP, kills, when the ship
was sunk, PR and MC, damage dealt by type, accuracy, what it sank and what sank it, the build
(captain skills by point cost, upgrades, consumables used and left, signals), ribbons,
achievements, fires, floods and citadels, damage received by type, and the damage to and from each
ship with its share. The recording player shows until another is picked, and for them the credits
and experience of the battle as well (premium, bonuses, service, ammunition, signals, and ship,
free and commander XP). ✕ closes the inspector until the next pick. Right-click a row to
open the build in ShipTool or WoWs ShipBuilder, copy a build link, open the player's WoWS Numbers
page or their Deck Log card, set a nickname or a note (the same notes as the Match view), and copy
the cell, the row or the table as text or Markdown.

Above the table are the two teams' damage, **Chat**, **Timeline** and **Export**. Chat and the
timeline open in the inspector in place of the player, and ✕ goes back to the player. The timeline lists heavy damage (more than a quarter of a ship's health inside three
seconds), sinkings, capture areas contested, being captured and captured, radar, changes of team
advantage and disconnections; filter it by kind or search it, and click an event to see that
moment on the map. **Export** copies the table as text or Markdown, or saves the results as JSON
or CSV in the toolkit's export shapes.

**MC** is the toolkit's Match Contribution (version 6): damage with destroyer and submarine
damage counted 1.2 times, kills, share of the team's damage, fire drawn, spotting, objective
points, anti-air and critical bursts, about 1,130 for an average battle. The toolkit's
torpedo-warning bonus is left out, so a destroyer that spotted torpedoes for its team scores a
little lower here. Most of this comes from the results the game sends at the end of the battle,
so a battle has no MC when the recording stopped before then; observed damage, heals, consumables
and bursts hold only what the recorder's client saw. It uses the same averages as PR, the ones
Deck Log has now, on every screen. So a battle's MC is the same in the list, in Session, on Home and
on its Scoreboard, and all of them move a little when the WoWS Numbers averages are updated.

A mean of MC over several battles counts those too, with an estimate: damage and kills as above,
and the rest from the class, the minutes alive and the damage against what the team's ships average.
Without them the mean would leave out the battles you were sunk in and left, usually the worst ones.
A **~** before the figure says there are estimates in it, and the text beside it how many. Tried on
battles with their results, the estimate is typically 134 points off for one battle, and near the
truth over many.

**DR** (Deck Rating) is Deck Log's own rating in the manner of WN8 in World of Tanks: the player's
own performance first, on the same scale and colour bands as PR (1,150 is average). Each part is
the player's total against what the average player would have in the same ships over the same
battles: damage (550 points at the average), kills (190), win rate (100, under a tenth, and it
stops counting at 1.8 times that), spotting damage (110), potential damage (90) and capture and
defence points (110). Damage, kills and win rate use the WoWS Numbers averages. Nobody publishes
averages for the other three, so Deck Log builds its own from the accounts it looks up (each player
card and each Match line-up, every account counted once, kept on this computer). A ship joins in
once it has been seen on five accounts, and those three parts weigh in by the share of the battles
they are known for, so DR starts as damage, kills and wins and fills out with use. It is on the
Stats page beside PR (overall, by class, by tier, by ship) and in the Match view.

The Stats page shows MC as an account figure beside PR: the mean over the Random battles that
player recorded and Deck Log analysed, overall, by ship class, by tier and by ship, following the
All / Solo / Division switch. Unlike PR it has no win term. Wargaming's API cannot supply it, so it
covers only battles with a replay here, and other players' cards do not have it. "About the
ratings" gives the PR of the same battles, to compare it with.

A battle has five tabs: Scoreboard, Replay, Builds, Armour and Compare two players.

**Replay** plays the whole battle on the map, in the manner of the toolkit's replay renderer:
every ship as a hull pointing where it heads (the recorder, division mates, allies and enemies
each in their own colour), with health bars, names, a wedge where the guns point, a flame mark
on a burning ship and the consumables in use (RADAR, HYDRO, SMOKE, HEAL and so on) under it.
Capture areas show their owner and fill as they are captured, smoke screens and aircraft are
drawn, shells carry a tip coloured by ammunition, and torpedoes run with their wakes. Over the
map are the score with each side's time to win, the battle clock, the team advantage, the kill
feed, the chat and the result. An enemy that is not detected stays, dimmed, where it was last
seen; a cross marks a wreck.

Under the map: a time slider, start and end, previous and next event, ten seconds back and
forward, play, and speeds from 1 to 60 times. Space plays and pauses, Left and Right step ten
seconds (with Shift, to the previous or next event), Up and Down change the speed. The wheel
zooms on the pointer, dragging pans and a double-click resets. The two teams, with each ship's
health as the battle plays, are in the left pane. **Events**, **Display** and **Draw** open in the
inspector: Events lists the battle's events to jump to, Display switches each layer on or off
(also ship names, heat trails, speed trails, sightlines and the team rosters), and Draw has an arrow, freehand,
line, circle, rectangle, triangle, a ruler in kilometres, a ship marker and an eraser, in six
colours. Right-click a ship to show its trail, open it on the scoreboard or compare it.

With a World of Warships install, a circle shows the reach of radar, hydroacoustic search, a
hydrophone or submarine surveillance while it is in use, and a ship's menu adds its range
circles: detection (with the concealment upgrade and skills of its build), main battery and
secondaries (with their range upgrades and skills), torpedoes, radar and hydro. These come from
the install's `GameParams.data`, read once per game update (a few seconds) and kept as a small
file in the app's data folder. Torpedo range is the longest of the ship's torpedo options, as
in the toolkit. There is no video export and no merged view of several players' replays.

**Builds** lists what every ship in the battle was fitted with: the upgrade in each slot as a short
code made from the initials of its name (Main Battery Modification 3 is MBM3; **Full names**
spells them out), the captain's skills as a small grid of the class's skills with those taken lit
and the points spent, and the consumables. Click a player for the whole build in the inspector:
each upgrade with its code and name, the skill grid with every skill taken and its cost, the
consumables and signals, and links to every build of that ship in the Battles tab, ShipTool and
ShipBuilder. **Copy** copies every build in the battle as text. Names come from your World of
Warships install; without one the game's internal names are shown.

**Armour** sends every recorded shell hit again through the struck ship's real armour, after the
armour viewer of WoWs Toolkit. Pick a ship in the left pane and whether to see the hits it took or
dealt, then a salvo from the list under it; the salvo fills the middle, and the inspector shows the range the shells really flew, their flight time, angle of fall, arrival speed and the
penetration left at that range (from the firing ship's own shell in the game files), and the angle
the target really presented. A picture of the target as the shell saw it is coloured by what a shell
landing on each spot does (citadel, penetration, overpenetration, ricochet, no penetration), which
gives the chance of each result for a shell that hits; dots mark where the salvo's shells really
struck, and a cross the area where they would have done most. Below, each shell is followed plate
by plate (thickness, angle to the plate, armour to defeat against what the shell brings, ricochet
chance, where the fuse fired) and set beside the result the server reported. **Show in Replay**
in the inspector goes to that moment on the map; times are on the battle clock, as in Replay.

The salvo opens with a 3D armour model you can turn (drag), zoom (wheel) and move (right drag):
the ship's hull, superstructure, turrets and secondary mounts read from the game files, coloured
by plate thickness on the game's own scale as in the WoWs Toolkit armour viewer. Each shell is a
numbered line arriving at its real angle of fall over a level reference line, with a marker on
every plate it struck (green, yellow or red by how close the strike was to a ricochet), its path
on through the ship, and a white marker where the fuse fired. Parts of the ship can be hidden,
the armour made see-through, and every recorded hit on the ship shown at once. Pointing at a
plate gives its thickness.

What it rests on, measured on real battles: the angle to the plate that the server reports agrees
with a plate of the model on the shell's line within about 1 degree for half of the hits and 3
degrees for three quarters. The server also reports the velocity a shell left its first contact
with, and a shell turned as a mirror would turn it is taken to have glanced off and is followed
from there. The model's final result matches the server's for roughly 55 to 60 in 100 AP hits.
The gaps: main turrets are turned to where the ship was aiming when the shell landed, all
together and each within its arc, which is right for a ship that has had time to train its guns
and not for one still turning them; secondary mounts stand as built (a hit whose recorded angle
fits no plate is marked); the hull is the ship's top one, whatever was fitted; a ship's
position between position reports is estimated; the replay does not name the ship a shell struck
(it is the enemy whose hull the impact lies on); high explosive hits all carry one result code;
the target's roll and pitch are ignored; and a replay holds only what the recording player's
client was sent. It needs the World of Warships install beside the replay folder.

In the Battles tab, **Ships** adds every analysed battle up by ship, all players together or only
the recording player: battles, win rate, damage, kills, main-battery hit rate, lead and miss
(from the salvos the recorder's client saw), and how often the ship was hit broadside. The ship
types are on the left; a ship picked shows in the inspector who sailed it in which battle (click
one to see that battle), then the share of its recorded builds carrying each upgrade per slot,
each captain skill and each consumable. **Popularity matrix** puts the ships of one type against the skills or upgrades,
each cell the percentage of that ship's builds with it. Battles analysed before builds were read
are analysed again by themselves when their replay file is still in the folder.

**PR** on the scoreboard, in the battle list and in the session is the toolkit's: the Personal
Rating formula applied to the battle's damage, kills and result against the ship's server
averages. Each player is rated by their own team's result, so the same battle gives everyone the same PR
whoever recorded it. A session's PR, like every PR of more than one battle, is the formula applied once to
the totals of its battles, as WoWS Numbers does it, and not the average of the battles' own PRs.

**PR and DR in Match** are never those of a battle: each player is rated by their averages in the ship they are
in, or over their whole account, whichever is picked above the teams, and a team by the average of its players.

**Battles with no result.** When you leave a battle, nearly always after being sunk, the game writes its
replay then, and adds the result to the same file when the battle ends, minutes later, if the game is
still running. Deck Log reads the battle again when its replay changes, also at the next start when
it changed while Deck Log was closed, as long as the replay is still in the folder. A battle whose
replay never got its result, or was read by an older Deck Log and is gone from the folder, has none.
Such a battle still counts everywhere your recorded battles are
added up (the battle list's totals, Session, Home, Trends, Targets, Ships and a card counted from
replays): its damage and kills as they are, and as 35% of a win, which is how often the team of a
sunk player won (3,003 players in 196 Random battles), or half a win if the ship was still afloat.
Session, Home, Trends, Targets and the card say how many there are. Leaving them out would drop your worst battles and make PR read
too high.

**A battle you rejoined.** When the game loses its connection and you go back into the battle, it
writes a second replay of it, with its own start time. Deck Log counts the two as one battle, by the
game's own number of the battle in each replay: it keeps the replay that has the result, else the
later one, and does not analyse the other again; removing the battle removes both. Battles an older
Deck Log stored twice become one at the next start, when the same players are in both with the same
ships.

**When the disk is full.** Deck Log needs about half a megabyte for each analysed battle. If something
cannot be saved, the status bar says *Not saved* in red until saving works again. A battle that could
not be saved is not added to the list: its replay stays waiting in the folder, and you can analyse it
again once there is room. Notes and the like are tried again every half minute while Deck Log is open.

**When saved battles cannot be read.** The status bar says *Saved data not read* in red, and the Battles
tab and Home offer *Try again*. Nothing stored is changed meanwhile, and no new battle is added to it. A
single battle, the list, your notes and the rest are taken from the copy described next where it has
them. A battle damaged in both stays in the list and says so when you open it; notes or totals damaged
in both are gone, and Home and Battles say so.

**When the saved data itself is lost.** A power cut can damage the database Deck Log runs on, and the
browser engine then empties it. So Deck Log also keeps a copy of what cannot be had again, in the
`backup` folder of `%APPDATA%\Deck Log`: the analysed battles and their list, your notes, the daily
totals, the session snapshots and the averages behind DR. It is written a moment after each change and
takes about 0.2 MB a battle. When the database is found damaged or missing, the next start fills it
again from the copy (a few seconds for 300 battles), and Home and Battles say what was put back and
what was not until you press OK. The same happens when only a part is missing or the last changes are,
which is what a power cut leaves more often: at each start Deck Log compares the database with the
copy, and puts back what the copy knows better. Settings shows how many battles the copy holds and when it was last
written. It is on the same disk, so it does not help when the disk itself fails; to be safe from that,
copy the folder elsewhere now and then. **Clear saved stats** empties it too, except for your notes.
The settings, the application ID and the targets are not in it.

**Battles** lists every analysed battle in the left pane: grouped by date or by ship (or not at
all) under headings with the number of battles and the win-loss record, which counts Random and
Ranked battles unless you choose all modes from a heading's menu. A row shows the map, the
damage, the ship, the time, the kills and a dot in the battle's PR colour, with a bar for the
result; point at it for the mode, PR and MC, division mates, the battle's length and whether the
ship survived. Click a battle to see it in the middle, or
move along the list with ↑ and ↓; with none picked the middle has the replay folder, the totals
and the search help. Right-click a battle to open it in a tab on a chosen view, set or add it to
the session, copy its name, or remove it (when the disk refuses the removal, the battle stays and
Deck Log says so); right-click a heading to put the whole group in the session.

**Session** adds a set of battles up: battles, wins and losses, average damage and frags, PR
and MC, the best game by kills and by damage, free XP, credits earned and net credits, then a
table and a bar chart by ship, and the battles themselves. A manual session holds the battles
that finish while Deck Log is open plus whatever you set or add from the list, and is kept
between runs; "Since the app opened" holds only the battles started since then. Filter by solo
or division play, and copy the ship table as Markdown or CSV.

The library has a **search** box. Any word looks in the map, ship and player names; `win`,
`loss` and a class (`dd`, `ca`, `bb`, `cv`, `ss`) work by themselves; `map:`, `ship:`,
`player:`, `mode:`, `div:`, `tier:`, `class:`, `result:` and `date:2026-12` look in one field;
and `damage`, `kills`, `hit`, `pr`, `mc` and `tier` compare with `>=`, `<=`, `>`, `<` or `=`
(`damage>=100k`). The line under it gives the win rate and the average damage, PR and MC of
what is listed.

**Compare two players** has the detailed measures, with its own map. Players A and B, and everyone in
the battle by damage, are in the left pane: click a player to make them B, or swap A and B. Its four
sections, Positioning, Aim, Salvo review and Angling, show one at a time in the middle, with that
section's figures for both players in the inspector beside a glance at the other three. What it
measures, for every ship the recording player's client could see:

- **Positioning.** Track on the map with a time slider, distance to the nearest
  spotted enemy over time, how far the ship pushed toward the enemy spawn,
  distance sailed, time alive, and how much of the time an island stood between
  the ship and its nearest spotted enemy.
- **Shells and torpedoes on the map.** Press **Play** under the map (5 to 40 times battle speed)
  or drag the time slider: main-battery salvos and secondary-gun fire fly from the gun to where
  they landed, and every torpedo the recorder's client saw runs along its recorded track,
  including the course changes of homing torpedoes, and is marked where it struck a ship. Each
  takes the colour of player A, player B, A's team or the other team.
- **Names, health and events.** Tick **Names and health** for a name and a health bar by every
  ship in view, and read the last sinkings and chat lines under the map as the battle plays.
  Detection and gun range circles are not drawn: ship ranges are not in the replay.
- **Islands and sightlines.** The map shows the real islands, and at any moment
  a line from player A to each enemy whose position is known: solid over open
  water, dashed red where an island is in the way.
- **Aim.** For each main-battery salvo, where the shells landed relative to the
  ship they were aimed at when they arrived: ahead or behind along the target's
  course (lead), long or short, and the hit rate by range.
- **Salvo review.** One salvo at a time: the target's speed, course, heading,
  turn rate and rudder when the guns fired, the shell's muzzle velocity and
  flight time, the path the target really took, and two predictions of where it
  would be when the shells arrived: holding course and speed, and continuing
  its turn. Compare both with where the shells fell. The map shows the same
  20-second predictions for the two compared ships at any moment.
- **Angling.** For each shell that struck a ship, the direction it came from
  relative to the bow, and for armour-piercing shells whether it penetrated,
  bounced or overpenned.
- **Trends.** The Trends view adds up the battles you recorded over the last 24
  hours, 7, 14 and 30 days and all time, like the player card's Trends tab:
  results, aim (hit rate, lead, miss distance, hit rate by range), turning
  targets from the salvo review, angling and positioning. It adds up one kind of battle
  (Random, Operation, Co-op, Ranked and so on), the one you play most until you pick another or
  all of them, and says how many battles that leaves out. Filter by class or
  ship, pick a measure in the left pane to plot it over 30 days, 90 days or everything (each day, a line
  over the 7, 14 or 30 days up to each day, and all analysed battles for
  comparison), and read a day-by-day table. Typical values are medians over
  every salvo in the period, not averages of battles.
- **Targets & compare.** In Trends, the same measures and more as a table, each judged against a target
  you can change for a ship, a class or every ship, with your battles split into columns by an upgrade
  slot, a captain skill, periods or the session. Under each figure is its range: the true figure would be
  in it 19 times in 20, going by how much your battles differ from each other and from day to day. ▲ and ▼
  mark a difference from the first column too large for chance, allowing for how many measures are
  compared; with no mark it can be chance. Above the table it says what is clear, how large a difference
  would have to be to show, and what else changed between two builds, such as another slot, a skill, the kind of battle or the
  date. The battles of one day are alike, so with only a few days of play it marks nothing and says so. To
  test an upgrade fairly, change only that and play both on the same days: a gain of 7 points of accuracy
  then shows with about 85 battles of each. With whole days of one and whole days of the other, that many
  show it only half the time. Copy the table as Markdown or CSV.
- **Maps.** The Maps view adds up where ships spent their time on each map over
  every analysed battle, as a heatmap over the map with a layer for each ship
  type: one colour per type, or the shown types together. The maps are listed
  on the left, by name or most played; the inspector turns layers on and off and
  gives each type's five busiest squares, which the map outlines. Filter by
  everyone, the recorder's team, the enemy team or the recorder alone, and by
  game mode; point at a square for each type's share of time there, and open
  the battles played on the map from the inspector. Enemy ships count
  only while they were spotted, bots and the pre-battle countdown are left out.
  Use **Analyse all** in the replay folder bar to bring in your older replays.

About the turn-aware prediction: it holds the turn rate the ship was showing
when the guns fired, and its change of speed for three seconds. Across four
test replays (about 2,900 salvos at turning targets) a hold-course lead point
was a median 66 to 79 m from where the target really was at impact, and the
turn-aware point 28 to 39 m. Steering the prediction by the commanded rudder
angle instead was tried and was less accurate, so the rudder is displayed but
does not drive the prediction.

Limits worth knowing:

- A replay holds one client's view. Enemies disappear while unspotted and shots
  are missing when the shooter was out of view. For a full picture of a good
  player's aim, use a replay recorded by that player.
- A shell is drawn along the straight line from the gun to the centre of where its salvo landed,
  at an even pace; the real arc and each shell's own spread are not drawn. An enemy torpedo
  appears from where the recorder's client first saw it, not from where it was launched. A
  torpedo whose end was not recorded is run out to the range others of its type reached in that
  battle. Battles analysed before this was added are analysed again by themselves at start, as long
  as their replay file is still in the replay folder; otherwise add the file again by hand.
- Replays do not say whether a shell was AP or HE. A shell type counts as
  armour-piercing once it produces a penetration, ricochet, citadel or overpen
  in that battle.
- Islands are read from your World of Warships install (`minimap.png` and
  `space.settings` of each map, inside the game's `res_packages` archives), so
  the replay folder must be the `replays` folder of that install. Nothing is
  copied into this repository, and new maps appear after a game update without
  a new Deck Log build.
- Sightlines are judged on the flat map: a line counts as blocked when it
  crosses land on the map image. Island height is not known, so a low rock
  counts the same as a mountain, and shells arcing over an island still count
  as blocked.
- Each game patch changes the replay format. `replay/defs` carries the last
  twelve versions, and `.github/workflows/update-replay-parser.yml` pulls new
  ones from the parser project every day.

How it works: `replay/worker.mjs` undoes the file's Blowfish layer in JavaScript
and hands the packet stream to `tools/replay/decklog_replay.py`, which runs in a
worker on [Pyodide](https://pyodide.org/) (bundled in `replay/pyodide/`, about
13 MB, so no Python install is needed). Packet decoding is
[replays_unpack](https://github.com/Monstrofil/replays_unpack) by Monstrofil
(MIT). Replay files contain pickled data; the engine reads it with a restricted
unpickler that refuses to build any object, so a replay from a stranger cannot
run code.

For a large batch, the same engine runs from a terminal and the app accepts its
output (add the `.decklog.json` files like replays):

```
git clone --depth 1 https://github.com/Monstrofil/replays_unpack tools/replay/replays_unpack
pip install pycryptodomex
python tools/replay/decklog_replay.py path/to/*.wowsreplay   # writes .decklog.json next to each
```

## Development

```
npm install
npm start        # run from source
npm test         # JavaScript tests (Node's built-in runner)
python -m unittest discover -s test -p "test_*.py"   # replay engine tests
npm run dist     # build the Windows installer into dist/
```

Layout:

```
src/main/       Electron main process: decklog:// file server, replay folder watcher, downloads,
                gamefiles.js (reads map images out of the game's archives),
                backup.js (the copy of the saved battles and notes)
src/preload/    the nine-method bridge the page may call
src/renderer/   the page: index.html, app.css, calc.js (pure maths), app.js (stats), frame.js (tab strip,
                status bar, find box, Settings), replays.js, match.js,
                inspect.js (the scoreboard), render.js (the Replay tab), library.js (the Battles tab:
                battle list, session), heatmap.js (its Maps view), home.js (Home),
                split.js (side by side), skillgrid.js (captain skill costs)
replay/         analysis worker, engine.zip, defs/ per game version, Pyodide runtime
tools/replay/   engine source and the script that rebuilds replay/
tools/ui/       screenshots of every screen and a scripted walk through the tabs, for checking layout work
test/           tests
```

The page files are served as they are; there is no build step.
`python tools/replay/build_bundle.py <replays_unpack checkout> replay` rebuilds
`replay/engine.zip`, `replay/defs/` and the worker modules from `tools/replay/`.

Environment variables for testing: `DECKLOG_USER_DATA` (a throwaway profile
folder), `DECKLOG_REPLAY_DIR` (replay folder), `DECKLOG_HEADLESS` (no window),
`DECKLOG_TEST_API` (point the page at a mock Wargaming API),
`DECKLOG_GAME_DIR` (the World of Warships install to read maps from),
`DECKLOG_EXPECTED_URL` and `DECKLOG_UPDATE_BASE` (data sources).

`node tools/ui/shots.js` saves a picture of every screen to `tools/ui/out/`, at
the default window size and the smallest one, in dark and light, using the
built-in sample player and sample battle. It also reports console errors,
failed requests, content that is wider than its room and text fainter than WCAG
AA allows against what is behind it.
`node tools/ui/walk.js` opens players and battles in tabs the way a person
would, with Wargaming's API answered by the script: two players loading at
once, a battle finishing while another tab shows, closing tabs, a restart,
the keyboard, dragging a tab, Settings, a lost database, Clear saved stats. Both need Playwright,
which is not installed with the app:
`npm install --no-save playwright && npx playwright install chromium`. The
Test workflow runs both on every pull request.

Releases: run the **Build desktop app** workflow from the Actions tab, or push
a tag like `v0.3.0`. It runs the whole Test workflow, builds the installer and a
portable zip, starts the built app and has it read a test battle, and then
publishes a release; when any of that fails, nothing is published. To check a
build of your own: `node tools/ui/packaged.js "dist/win-unpacked/Deck Log.exe"`
(needs Playwright, but no browser). The workflow points the build at this
repository's `replay/` folder for parser updates; if `replay/` ever moves, move
that URL with it, or installed copies stop receiving new game versions.

## Notes

- Regions: NA, EU and Asia.
- Mobile-type application IDs are limited to 10 requests a second per IP. The app
  queues its requests to stay under that. A player refresh is 6 requests.
- Not affiliated with Wargaming, WoWS Numbers or the replays_unpack project.
