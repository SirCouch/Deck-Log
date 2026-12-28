# Phase 5: the Python engine's code quality

Scope: `tools/replay/*.py` (`decklog_replay.py`, `build_bundle.py`, `make_pi.py`, `make_fixture.py`, `fit_mc_estimate.py`), `tools/replay/shims/**/*.py`, and `test/test_*.py`. Re-audited and hardened on 28 December 2026 (`v0.3.0`).

| Check | Result (28 Dec 2026) |
| --- | --- |
| Unit, bundle & MC model tests | **46**, all pass (`python -m unittest discover -s test -p "test_*.py"`) + **22** Pyodide worker tests inside `npm test` (**229 / 229** JS tests) |
| Broad `except Exception:` / bare `except:` | **0** (all 9 broad catches replaced with narrow exception tuples + `logger.warning` + bounded `summary['warnings']`) |
| Global `logging.disable(logging.CRITICAL)` | **Removed** (replaced with targeted root & `replay_unpack` silencing so `decklog_replay`'s logger stays live) |
| Explicit UTF-8 `open(..., encoding='utf-8')` | **100%** of text file I/O in `tools/replay/` |
| Pinned linters & strict body type checking | `requirements-dev.txt` (`ruff==0.17.8`, `mypy==2.5.0`), `check_untyped_defs = true` in `pyproject.toml`, **0 `ruff` errors** and **0 `mypy` errors** across 4 source files, enforced in `npm run check`, `test.yml`, and `update-replay-parser.yml` |
| Cross-language `predict_travel` ↔ `rpTravel` parity | Locked to `1e-12` in `test/test_decklog_replay.py` and `test/calc.test.js` |
| Mutable default arguments, unused imports, loop-closure hazards | **0** (`B023`, `B905`, `B007` all clean) |
| `_play` & `analyze_stream` SRP decomposition | Decomposed into 10 typed single-responsibility helpers (`_subscribe_stream_events`, `_build_roster`, `_build_tracks_and_clock`, `_classify_shells`, `_analyze_salvos`, `_analyze_secondaries_and_torps`, `_analyze_hits`, `_sample_tracks_and_health`, `_extract_arena_state`, `_decode_post_battle`) with byte-identical replay bundle outputs |
| Secrets in the code | None. The Blowfish key is the game's own, public in `replays_unpack` |
| Untrusted pickles | Safe: `safe_loads` builds no objects (`_SafeUnpickler`), guarded by unit tests |

For comparison, `calc.js` has ~99.7% line coverage.

## Finding 1: the part that matters most is not tested (fixed)

The tests cover the edges: unpickling, the container, torpedo paths, damage kinds, builds. The function that turns a battle into
a summary never runs in CI. The phase 1 comparison shows its output is right today, and nothing would notice if a change broke it.

The fix is one characterisation test: a real replay with its names replaced, the summary it should give, and a comparison of the
fields the app depends on. It should also run in the daily parser job before anything is pushed. After that, `analyze_stream`
can be split up safely. Splitting it first would be a risk with nothing to catch a mistake.

Done with two replays in `test/replays`: a whole Random battle, and the first 70 seconds of an operation with bots, which has no
results. The whole summary is compared, not chosen fields. `tools/replay/make_fixture.py` takes the people out: 31 players in the
two battles. A separate search of both files for every player in all the replays on the machine found none.

## Finding 2: errors that disappear (fixed 24 December 2026)

All 9 broad `except Exception:` blocks in `decklog_replay.py` (data tables `_items_table`, `_names_table`, `_ships_table`, plus packet handlers `on_damage_stat`, `on_charges`, entity-name/missions scans, and `my_damage` accumulation) now catch only narrow, expected exception tuples, emit warnings to `logging.getLogger('decklog_replay')`, and record up to 50 diagnostic entries in `summary['warnings']` (omitted when empty so clean replays remain byte-for-byte identical to golden fixtures). Global `logging.disable(logging.CRITICAL)` was removed from `decklog_replay.py`, `make_fixture.py`, and `tools/replay/web/worker.mjs` in favor of silencing `root` and `replay_unpack` loggers while keeping `decklog_replay`'s module logger alive.

## Finding 3: three Python versions, SRP decomposition & pinned CI quality gate (fixed 28 December 2026)

CI tests on CPython 3.11 and runs the shipped Pyodide 3.14.2 worker in `npm test` (`22` worker tests). `requirements-dev.txt` pins `ruff==0.17.8` and `mypy==2.5.0`, `pyproject.toml` enforces `[tool.ruff]` (`E, F, W, B, BLE`) and `[tool.mypy]` (`check_untyped_defs = true`), `_play` and `analyze_stream` are decomposed into typed single-responsibility helpers, and `npm run check` runs the entire JS + Python + `ruff` + `mypy` checklist in one command (mirrored in both `.github/workflows/test.yml` and `.github/workflows/update-replay-parser.yml`).

## Not worth doing here

The skill asks for a `src/` package, a Dockerfile, a lockfile, a Makefile and dependency injection. The engine is one file with
no third-party packages inside the app, shipped in a zip. Those would add parts without making a number more correct.
`pycryptodomex` is used only when running the engine from a terminal.
