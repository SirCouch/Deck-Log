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
```

There is no linter, bundler or transpile step. The page files in `src/renderer/` are served exactly as written. CI (`.github/workflows/test.yml`) runs both test suites on Node 22 and Python 3.11.

Running the engine from a terminal needs a checkout of `Monstrofil/replays_unpack` at `tools/replay/replays_unpack` (gitignored) and `pycryptodomex`; the unit tests need neither.

## Architecture

### Three processes, a narrow bridge

- **Main** (`src/main/main.js`): serves the page over a private `decklog://app` scheme, watches the replay folder, downloads PR expected values and new parser definitions, and persists `settings.json` / `window.json` in userData. `files.js` and `gamefiles.js` are plain Node with no Electron imports so the tests can `require` them; keep them that way.
- **Preload** (`src/preload/preload.js`): exposes `window.decklogDesktop` with seven methods (`desk:*` IPC channels plus the `replays:new` event). The renderer is sandboxed with no Node access. Adding a capability means touching three places: `handle(...)` in main.js, the preload bridge, and the caller in the renderer. Handlers refuse any sender not on `decklog://app`.
- **Renderer** (`src/renderer/`): `calc.js`, `app.js`, `replays.js` are classic scripts loaded in that order and **share one global scope** (no modules, no imports). `calc.js` is pure maths with a `module.exports` guard at the bottom so Node tests load the same file; new pure functions must be added to that export list to be testable. `app.js` owns stats, storage (`LS` = localStorage for small settings, `DB` = IndexedDB for bulk data) and rendering; `replays.js` owns everything replay-related and uses helpers defined in the other two.

### The decklog:// file server is a router, not just static files

`serve()` in main.js plus `assetPath()` in files.js map URLs to several sources:

- `/replay/defs/index.json` is synthesised: bundled versions merged with ones downloaded to userData. `?recheck` forces a network check for new definitions first.
- `/replay/defs/<version>.zip` prefers the userData copy over the bundled one.
- `/maps/<key>.png|json` reads minimap images out of the user's World of Warships install (`gamefiles.js`), located from the replay folder. Nothing from the game is stored in this repo.
- `/data/expected.json` is the userData copy of the WoWS Numbers averages.
- Everything else resolves inside `src/renderer/` or `replay/` via `within()`, which rejects path escapes.

### Content Security Policy constrains how the page is written

The CSP (set in main.js on the HTML response) forbids inline scripts, `<style>` blocks and inline event handlers; only `style="..."` attributes are allowed. `connect-src` is limited to the three Wargaming API hosts. Consequences:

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
- **Summary format version.** `ENGINE_VERSION` in `decklog_replay.py` and `RP_ENGINE` in `replays.js` must match (also `engine` in `replay/defs/index.json`, written by the bundle script). `rpKnown()` in `replays.js` decides which stored formats the page still reads (currently 3 and 4: format 3 only lacks `torps` and `secFire`); summaries with any other `v` are discarded. Bump both numbers when the summary shape changes, and keep an old format in `rpKnown()` only if the page really copes without the new fields. Trend records derived from summaries have their own `TREND_V`.
- **Duplicated model.** `rpTravel` in `replays.js` mirrors `predict_travel` in the engine (target motion prediction); change them together.
- **Untrusted pickles.** Replays contain pickled data; the engine reads it only through `safe_loads` (a restricted unpickler that builds no objects). `test/test_decklog_replay.py` guards this; never replace it with `pickle.loads`.
- **Shims.** `tools/replay/shims/` stubs `lxml` and `packaging` so upstream replays_unpack imports under Pyodide without those packages.

### Parser definitions for new game versions

Each game patch changes the replay format. Installed apps fetch new `defs/<version>.zip` files from this repo's `replay/defs` on the default branch via `UPDATE_BASE`. In source, `package.json` has `decklog.updateBase: ""` (updates off); the release workflow (`build-desktop.yml`) rewrites it to the raw.githubusercontent URL at build time. If `replay/` moves, that URL must move with it. A change to engine code (`engine.zip`) only reaches users through a new installer.

### Stats side

- Battle totals travel as six-element arrays `[battles, wins, damage, frags, xp, survived]` (`CORE` in calc.js); `derive()` turns them into averages.
- Wargaming API requests are queued in `app.js` to stay under the 10 requests/second limit for Mobile-type application IDs.
- A player card can also be built with no API request: `openReplayPlayer` in `app.js` makes the same player object as `fetchPlayer` from replay trend records (`replayCard` in calc.js), marked `replay: true` with id `rp:<name>`. Code that reopens a player must go through `reopenPlayer`, and views hide XP for these cards. `shipInfo` falls back to the ship name, tier and class stored with each replay when there is no encyclopedia.
- `DECKLOG_TEST_API` points the page at a mock API and is also added to the CSP `connect-src`.

## Packaging

electron-builder packs `src/main` and `src/preload` into the asar, and ships `src/renderer` and `replay` as `extraResources`. That is why main.js computes `ROOT`/`PAGE_DIR` differently when `app.isPackaged`; a new top-level folder needed at runtime must be added to `build.files` or `build.extraResources` in package.json.
