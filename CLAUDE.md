# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Deck Log is a Windows Electron app: a World of Warships stat tracker (Wargaming public API) and replay analyser (`.wowsreplay` files parsed by a Python engine running on Pyodide in a web worker). README.md has the user-facing description, the measured limits of the replay analysis, and the `DECKLOG_*` environment variables for testing.

## Commands

```
npm install
npm start                                            # run from source (electron .)
npm test                                             # JS tests, Node's built-in runner
node --test test/calc.test.js                        # one test file
node --test --test-name-pattern="derive" test/calc.test.js   # one test by name
python -m unittest discover -s test -p "test_*.py"   # replay engine tests
python -m unittest test.test_decklog_replay.SafeUnpicklerTest   # one Python test class
npm run dist                                         # Windows installer + zip into dist/
python tools/replay/build_bundle.py <replays_unpack checkout> replay   # regenerate replay/
node tools/ui/shots.js                               # pictures of every screen into tools/ui/out/ (needs Playwright)
node tools/ui/shots.js --only battle --size 1000x640 --theme dark   # some screens, one size, one theme
```

There is no linter, bundler or transpile step. The page files in `src/renderer/` are served exactly as written. CI (`.github/workflows/test.yml`) runs both test suites on Node 22 and Python 3.11.

Running the engine from a terminal needs a checkout of `Monstrofil/replays_unpack` at `tools/replay/replays_unpack` (gitignored) and `pycryptodomex`; the unit tests need neither.

## Architecture

### Three processes, a narrow bridge

- **Main** (`src/main/main.js`): serves the page over a private `decklog://app` scheme, watches the replay folder, downloads PR expected values and new parser definitions, and persists `settings.json` / `window.json` in userData. `files.js`, `gamefiles.js` and `gameparams.js` are plain Node with no Electron imports so the tests can `require` them; keep them that way.
- **Preload** (`src/preload/preload.js`): exposes `window.decklogDesktop` with nine methods (`desk:*` IPC channels plus the `replays:new` and `arena:change` events). The renderer is sandboxed with no Node access. Adding a capability means touching three places: `handle(...)` in main.js, the preload bridge, and the caller in the renderer. Handlers refuse any sender not on `decklog://app`.
- **Renderer** (`src/renderer/`): `calc.js`, `skillgrid.js`, `app.js`, `replays.js`, `match.js`, `inspect.js`, `render.js`, `armor3d.js`, `armor.js`, `library.js`, `heatmap.js` are classic scripts loaded in that order and **share one global scope** (no modules, no imports). `calc.js` is pure maths with a `module.exports` guard at the bottom so Node tests load the same file; new pure functions must be added to that export list to be testable. `app.js` owns stats, storage (`LS` = localStorage for small settings, `DB` = IndexedDB for bulk data) and rendering; `replays.js` owns everything replay-related and uses helpers defined in the other two; `match.js` owns the Match view (the battle being played, from the game's `tempArenaInfo.json` via `desk:arena`, plus notes under the `notes` key and per-replay rosters under `rp:ros:<id>` for the times-met count). `inspect.js` owns the battle Scoreboard tab (`inView`): the WoWs Toolkit-style table, hover cards, row and column menus, copy, export, chat and timeline panels; its sums (`detailLines`, `damageMix`, `prParts`, `matchContribution`, `economics`, `battleState`, `teamAdvantage`, `matchTimeline`) are in calc.js and follow landaire/wows-toolkit (MIT), so change them only to track that project. `render.js` owns the battle Replay tab (`rvTab`, `rvNow` for the map at one moment, `rvOverlay` for score, clock, kill feed and chat; display toggles under `rvOpt`, zoom, pan, drawing tools), again after the toolkit's renderer; the Compare tab still uses `rpMap`/`rpNow` in replays.js. `armor.js` owns the battle Armour tab (`arTab`): every recorded shell hit sent again through the struck ship's armour model with the firing ship's shell, beside the server's result; its sums (`shellFly`, `shellTable`, `shellAt`, `rawPen`, `rayPlates`, `shellThrough`, `shellOutcome`, `hitPlates`, `hitRun`, `armorGrid`) are in calc.js and follow the toolkit's `ballistics.rs`, so change them only to track that project. `armor3d.js` is that tab's WebGL view (`a3Mount`, one canvas kept across renders and moved into `#ar-3d`): the armour coloured by the game's thickness scale, shell lines, strike markers and fuse points after the toolkit's armour viewer, orbit camera, plate picking through `rayPlates`. `library.js` owns the Battles list (`rpLibrary`, `rpLibRows`: grouping, row elements, row and group menus) and the Session view (`libSessionView`); list entries carry extra fields from `libExtra` under their own `LIB_V`, rebuilt from stored summaries by `libBackfill`, and the sums are `groupBattles` and `sessionStats` in calc.js. `heatmap.js` owns the Maps tab under Replays (`hmView`, `hmDraw`): every battle's ship tracks added up by map into a heatmap drawn on a canvas under the islands, one layer per ship type; each battle keeps a record under `rp:hm:<id>` with its own `HM_V` (written by `hmStore` from `rpStore`, rebuilt by `hmPrepare`), and the sums are `heatRecord`, `heatMaps`, `heatSum`, `heatBlur`, `heatTop` and `heatSquares` in calc.js. `skillgrid.js` (captain skill point costs) and `tools/replay/consumable_ids.json` (consumable type ids by game version) are generated from that project's data and need refreshing when a patch changes them.

### The decklog:// file server is a router, not just static files

`serve()` in main.js plus `assetPath()` in files.js map URLs to several sources:

- `/replay/defs/index.json` is synthesised: bundled versions merged with ones downloaded to userData. `?recheck` forces a network check for new definitions first.
- `/replay/defs/<version>.zip` prefers the userData copy over the bundled one.
- `/maps/<key>.png|json` reads minimap images out of the user's World of Warships install (`gamefiles.js`), located from the replay folder. Nothing from the game is stored in this repo.
- `/data/expected.json` is the userData copy of the WoWS Numbers averages.
- `/game/params.json` is ship ranges cut out of the install's `content/GameParams.data` by `gameparams.js` (a pickle read with its own `unpickle`, which builds plain data only and never resolves a class; keep it that way). main.js runs it in a worker thread once per game build and keeps the result in userData as `params-<build>.json`; it always answers, with `found: false` when there is no install. `render.js` uses it for range and consumable circles (`rvRanges`). The same file carries every gun shell's ballistic numbers (`shells`, by projectile id; `shellOf`) and, kept out of the answer to the page, each ship's hull model path, plate thicknesses and armoured mounts (`armor`; turrets and secondary guns with their own thicknesses, placed by `placeMounts` on the hull's `HP_` nodes read from `content/assets.bin` with `assetIndex`). The cache is `params4-<build>.json`; rename it again when the shape changes.
- `/game/armor/<ship id>.json` is one ship's armour: triangles read from the `.geometry` files beside the hull model and from each mount's model moved to its hardpoint (`armorTriangles`, `shipArmor` in `gameparams.js`; mount plates get keys above bit 24; `parts` lists each mount's triangles, pivot, built bearing and arc so the page can turn main turrets), mm per plate key, and the zone of each plate from the collision material names in `src/main/armor_materials.json` (`zoneOf`; both copied from the toolkit, refresh when a patch adds materials). It always answers, with `found: false` when there is none.
- `/game/names.json` is the game's own English names for ships, upgrades, captain skills, consumables and achievements, read from the install's `global.mo` (`gameNames` in `gamefiles.js`); it always answers, with `found: false` when there is no install. The page looks names up with `gameName` in calc.js.
- Everything else resolves inside `src/renderer/` or `replay/` via `within()`, which rejects path escapes.

### Content Security Policy constrains how the page is written

The CSP (`contentPolicy` in files.js, set by main.js on the HTML response) forbids inline scripts, `<style>` blocks and inline event handlers; only `style="..."` attributes are allowed. `connect-src` is limited to the three Wargaming API hosts. Consequences:

- UI events are wired through `data-act` attributes and delegated listeners, never `onclick=`.
- HTML is built as template strings; run user/API text through `esc()`.
- The page cannot fetch any other host. Anything else (WoWS Numbers, GitHub) must be fetched in main and exposed via the bridge or the file server.
- `test/renderer.test.js` enforces these rules statically and will fail on violations.

### Replay pipeline

1. Main announces a finished replay (`replays:new`) once the file has stopped growing; `temp.wowsreplay` and files under 1 KB are ignored.
2. `replays.js` reads the bytes through the bridge and posts them to `replay/worker.mjs` (module worker).
3. The worker undoes the container and Blowfish layer in JS (`codec.mjs`), boots Pyodide, unpacks `engine.zip`, lazily unpacks the `defs/<version>.zip` matching the replay's game version, then calls `decklog_replay.analyze_decrypted`.
4. The engine returns a JSON summary that the page stores in IndexedDB and draws.

Things that span files here:

- **`replay/` is generated output.** The sources are `tools/replay/decklog_replay.py`, `tools/replay/web/{worker,codec}.mjs`, `tools/replay/shims/` and `map_sizes.json`. Edit those and rerun `build_bundle.py`; do not hand-edit `replay/worker.mjs`, `replay/codec.mjs` or `engine.zip` (`codec.mjs` has the Blowfish pi table substituted in for `__PI__` at build time). A daily workflow (`update-replay-parser.yml`) reruns the bundle against upstream and commits `replay/`, so hand edits there get overwritten. The bundle is deterministic (fixed zip timestamps).
- **Summary format version.** `ENGINE_VERSION` in `decklog_replay.py` and `RP_ENGINE` in `replays.js` must match (also `engine` in `replay/defs/index.json`, written by the bundle script). `rpKnown()` in `replays.js` decides which stored formats the page still reads (currently 3 to 9: format 3 lacks `torps` and `secFire`, 3 and 4 lack the scoreboard fields in `res` (`d`, `rd`, `rib`, `vs`, ...), `chat` and the cause in `deaths`, and 3 to 5 lack each player's `build` (`up`, `sk`, `co`) and ship code `si`; 3 to 6 lack the format 7 data: the game's own result fields per player (`dx`, `rx`, `hx`, `bxp`, `dist`, `ag`, `obj`, `aa`, `ssd`), `eco`, signals `sg` and skill numbers `ski` in `build`, `cn`, `cb`, `conn`, and the battle state over time: `score`, `capT`, `smoke`, `planes`, `cons`, `vis`, `burn`, `aim`; 3 to 7 lack the format 8 hit fields behind the Armour tab: the shell id `pid` (also on salvos), salvo `sv`, `sure`, range `rng`, the impact and the shell's heading in the struck ship's frame `hx hy hz bx bz`, and the server's exit velocity `vx vy vz` and fuse flag `det`; 3 to 8 lack the format 9 hit field `ty`, where the struck ship's guns pointed, which turns its turrets (`armorAimed`)); summaries with any other `v` are discarded. Bump both numbers when the summary shape changes, and keep an old format in `rpKnown()` only if the page really copes without the new fields. Trend records derived from summaries have their own `TREND_V`, and the per-battle ship records behind the Ships tab (`rp:sh:<id>`, built by `shRecord`, added up by `shipTable` in calc.js) their own `SH_V`.
- **Duplicated model.** `rpTravel` in `replays.js` mirrors `predict_travel` in the engine (target motion prediction); change them together.
- **Untrusted pickles.** Replays contain pickled data; the engine reads it only through `safe_loads` (a restricted unpickler that builds no objects). `test/test_decklog_replay.py` guards this; never replace it with `pickle.loads`.
- **Shims.** `tools/replay/shims/` stubs `lxml` and `packaging` so upstream replays_unpack imports under Pyodide without those packages.

### Parser definitions for new game versions

Each game patch changes the replay format. Installed apps fetch new `defs/<version>.zip` files from this repo's `replay/defs` on the default branch via `UPDATE_BASE`. In source, `package.json` has `decklog.updateBase: ""` (updates off); the release workflow (`build-desktop.yml`) rewrites it to the raw.githubusercontent URL at build time. If `replay/` moves, that URL must move with it. A change to engine code (`engine.zip`) only reaches users through a new installer.

### Stats side

- Battle totals travel as six-element arrays `[battles, wins, damage, frags, xp, survived]` (`CORE` in calc.js); `derive()` turns them into averages.
- Wargaming API requests are queued in `app.js` to stay under the 10 requests/second limit for Mobile-type application IDs.
- A player card can also be built with no API request: `openReplayPlayer` in `app.js` makes the same player object as `fetchPlayer` from replay trend records (`replayCard` in calc.js), marked `replay: true` with id `rp:<name>`. Code that reopens a player must go through `reopenPlayer`, and views hide XP for these cards. `shipInfo` falls back to the ship name, tier and class stored with each replay when there is no encyclopedia.
- Deck Rating (DR; `drFrom` in calc.js, `drView` and the DR columns in `app.js`, the DR column in `match.js`) is a WN8-style rating on the PR scale: damage, kills and a small capped win part against the WoWS Numbers averages, plus spotting damage, potential damage and capture/defence points (`RATE`, `rate`: extra `ships/stats` fields kept per ship under `r`) against averages Deck Log gathers itself. `drLearn` adds each account once, the first time its ships are fetched (player card or Match line-up), to `state.sample`, kept under `dr:sample`; `sampleExpected` turns that into `state.extra`. The weights are `DR_PARTS`.
- Match Contribution on the Stats page (`mcView`, the MC columns) is not from the API: `mcBattles` in `app.js` takes the `mc` kept with each battle-list entry (`libExtra`) for the Random battles the open player recorded, and `mcMean` in calc.js averages them by mode and ship.
- `DECKLOG_TEST_API` points the page at a mock API and is also added to the CSP `connect-src`.

### The desktop frame (being built)

The page is moving from one scrolling column to a desktop layout: a tab strip (Home, Battles and Match pinned, then one tab per open player or battle), up to three panes inside each tab, a status bar. Three pieces exist; nothing in the page uses the first two yet.

- **Tab strip logic** is in calc.js (`tabsNew`, `tabOpen`, `tabShow`, `tabClose`, `tabMove`, `tabSet`, `tabStep`, `tabAt`, `tabsGone`, `tabsSave`, `tabsLoad`): a strip is plain data `{ list, on, n }` and every function returns a new one. The coming `frame.js` only draws what they return. `tabsLoad` must keep turning any damaged stored value into an empty strip; bump `TAB_V` when the stored shape changes.
- **Frame styles** are the `.fr-*` rules at the end of app.css (the older `.tabs`/`.tab` are the player card's view tabs, a different thing). Pane widths come from `--fr-left` and `--fr-side` on `.fr-panes`. Width rules are container queries on `.fr-body`, not media queries, so half a window lays out like a small window; write new width rules the same way.
- **`tools/ui/shots.js`** takes a picture of every screen at 1320x900 and 1000x640, dark and light, and exits with 1 on a console error, a failed request, a page that scrolls sideways, a tab strip on two lines or a pane with content wider than itself. It serves the page through `assetPath` and `contentPolicy` from files.js, so a blocked inline script or style shows up as an error, and stands in for the bridge and for a machine with no game install (so no islands, range circles or armour model in its pictures). A new screen needs a step in `FLOWS`; a new bridge method needs adding to `bridge()` there. `tools/ui/sample.js` is a still page wearing the frame styles, and `test/ui.test.js` keeps it and the `.fr-*` rules using the same class names; delete the sample once the app draws the frame itself. Playwright is not a dependency of the app: `npm install --no-save playwright && npx playwright install chromium`.

## Packaging

electron-builder packs `src/main` and `src/preload` into the asar, and ships `src/renderer` and `replay` as `extraResources`. That is why main.js computes `ROOT`/`PAGE_DIR` differently when `app.isPackaged`; a new top-level folder needed at runtime must be added to `build.files` or `build.extraResources` in package.json.
