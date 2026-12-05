# Deck Log

A personal World of Warships stat tracker and replay analyser for Windows.
It reads straight from Wargaming's public API, so there is no server in the
middle to wait on, and it watches the game's replay folder so every battle is
analysed as soon as it ends.

- Player search, overall stats and Personal Rating (PR)
- Every ship: battles, win rate, damage, kills, PR, and how you compare with the server average
- Breakdown by class and tier; All / Solo / Division
- Trends: win rate, damage, kills, survival or XP plotted over four weeks, 90 days, 180 days or
  everything saved, each day and over the days up to it, against your career; battles per day;
  and Recent, 7, 30, 90 and 180 day totals, each marked better or worse than the battles before
  that period. Wargaming keeps only about four weeks of daily history, so Deck Log saves it on
  your computer each time a player is opened or refreshed, and the longer periods appear as that
  saved history grows. If a player is not opened for more than four weeks, the days in between
  are a gap, and periods that would start inside it are left out.
- Trends from your own replays: when the open player has analysed replays, the Trends tab can
  count battles from **My replays** instead of Wargaming's history. That uses no Wargaming
  request: win rate, damage, kills and survival of the Random battles you recorded (XP is left
  out, and battles with no analysed replay are missing).
- Your own stats with no application ID: the Stats page lists the players who recorded your analysed
  replays, and opens the same card (overview, ships, PR, Solo / Division, Trends, Session) counted
  from those replays alone. Only Random battles with an analysed replay are in it, XP is left out,
  and ship names are the game's internal ones until an application ID is added.
- Session tracking: what you played this session, per ship, with PR. **Start a new session**
  counts from zero; until you press it the first time, a session starts after your last break
  of four hours or more.
- Saved stats show instantly on reopen, then refresh in the background
- Replays: new battles are analysed when they finish; compare any two players
  in a battle on positioning, aim and angling

## Install

Download `Deck Log Setup x.y.z.exe` (or the portable zip) from the
repository's Releases page. The build is not code-signed, so Windows
SmartScreen asks before the first run: choose **More info**, then **Run anyway**.

Then:

1. **Get a Wargaming application ID** (free; only needed to look up players through Wargaming,
   not for stats counted from your own replays). Sign in at
   <https://developers.wargaming.net/applications/>, add an application and
   choose the **Mobile** type. The Server type only answers fixed IP addresses.
2. **Open Deck Log**, go to Settings and paste the application ID. It is stored
   on your computer only.
3. **Replays:** Deck Log looks for the `replays` folder in the usual install
   places. If it does not find it, choose it once in the Replays view.

## What the app does in the background

- **Watches the replay folder** and analyses each battle when it ends, then
  refreshes your stats. Replays from the last 24 hours that arrived while the
  app was closed are analysed at start. Replays you remove from the library are
  not imported again by themselves.
- **Downloads the Personal Rating averages** from
  [WoWS Numbers](https://wows-numbers.com/personal/rating) at most once a day.
- **Picks up parser data for new game versions** from this repository's
  `replay/defs` folder, at start and again when a replay from an unknown
  version arrives, so a game patch does not need a new installer. This needs
  the repository to be public. A patch that changes the parser's core code
  (`replay/engine.zip`) does need a new installer.

The page inside the app has no Node or file-system access. It can ask the main
process for exactly seven things (list and read `.wowsreplay` files inside the
chosen folder, choose the folder, and so on), and a content policy limits it to
its own files and Wargaming's API.

Settings, window position and downloaded data live in `%APPDATA%\Deck Log`.
Stats, sessions and analysed replays live in the app's own storage; **Clear
saved stats** in Settings empties it.

## Replays

The game writes a `.wowsreplay` after every battle, in the `replays` folder of
the install. You can also add files by hand or drop them on the window, and pick
any two players in a battle to compare. Files are read on your computer and
never uploaded.

What it measures, for every ship the recording player's client could see:

- **Positioning.** Track on the map with a time slider, distance to the nearest
  spotted enemy over time, how far the ship pushed toward the enemy spawn,
  distance sailed, time alive, and how much of the time an island stood between
  the ship and its nearest spotted enemy.
- **Shells and torpedoes on the map.** Press **Play** under the map (5 to 40 times battle speed)
  or drag the time slider: main-battery salvos and secondary-gun fire fly from the gun to where
  they landed, and every torpedo the recorder's client saw runs along its recorded track,
  including the course changes of homing torpedoes, and is marked where it struck a ship. Each
  takes the colour of player A, player B, A's team or the other team.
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
- **Trends.** The Trends tab adds up the battles you recorded over the last 24
  hours, 7, 14 and 30 days and all time, like the player card's Trends tab:
  results, aim (hit rate, lead, miss distance, hit rate by range), turning
  targets from the salvo review, angling and positioning. Filter by class or
  ship, plot any measure over 30 days, 90 days or everything (each day, a line
  over the 7, 14 or 30 days up to each day, and all analysed battles for
  comparison), and read a day-by-day table. Typical values are medians over
  every salvo in the period, not averages of battles.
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
                gamefiles.js (reads map images out of the game's archives)
src/preload/    the seven-method bridge the page may call
src/renderer/   the page: index.html, app.css, calc.js (pure maths), app.js (stats), replays.js
replay/         analysis worker, engine.zip, defs/ per game version, Pyodide runtime
tools/replay/   engine source and the script that rebuilds replay/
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

Releases: run the **Build desktop app** workflow from the Actions tab, or push
a tag like `v0.3.0`. It runs the tests, builds the installer and a portable
zip, and publishes a release. The workflow points the build at this
repository's `replay/` folder for parser updates; if `replay/` ever moves, move
that URL with it, or installed copies stop receiving new game versions.

## Notes

- Regions: NA, EU and Asia.
- Mobile-type application IDs are limited to 10 requests a second per IP. The app
  queues its requests to stay under that. A player refresh is 6 requests.
- Not affiliated with Wargaming, WoWS Numbers or the replays_unpack project.
