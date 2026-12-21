# Phase 5: the Python engine's code quality

Scope: `tools/replay/*.py`, mainly `decklog_replay.py` (1,632 lines).

| Check | Result |
| --- | --- |
| Unit tests | 20, all pass |
| Coverage of `decklog_replay.py`, with branches | **15%**, now 88% |
| `analyze_stream` | About 670 lines, cyclomatic complexity **344**, no test runs it |
| `_play`, the packet reader | No test runs it |
| Type hints | None. `mypy` reports 7 errors |
| `ruff` (bugs, complexity, broad excepts, upgrades) | 68 findings including the tests; no formatter or linter in CI |
| Errors swallowed in silence | 6 places |
| Mutable default arguments, bare `except:` | None |
| Secrets in the code | None. The Blowfish key is the game's own, public in replays_unpack |
| Untrusted pickles | Safe: `safe_loads` builds no objects, and five tests guard it |

For comparison, `calc.js` has 99.7% line coverage.

## Finding 1: the part that matters most is not tested (fixed)

The tests cover the edges: unpickling, the container, torpedo paths, damage kinds, builds. The function that turns a battle into
a summary never runs in CI. The phase 1 comparison shows its output is right today, and nothing would notice if a change broke it.

The fix is one characterisation test: a real replay with its names replaced, the summary it should give, and a comparison of the
fields the app depends on. It should also run in the daily parser job before anything is pushed. After that, `analyze_stream`
can be split up safely. Splitting it first would be a risk with nothing to catch a mistake.

Done with two replays in `test/replays`: a whole Random battle, and the first 70 seconds of an operation with bots, which has no
results. The whole summary is compared, not chosen fields. `tools/replay/make_fixture.py` takes the people out: 31 players in the
two battles. A separate search of both files for every player in all the replays on the machine found none.

## Finding 2: errors that disappear

| Line | What is lost if it fails |
| --- | --- |
| 539 | An update to your damage, so damage reads low when there is no results screen |
| 651 | Consumable charges |
| 1229 | The entity that holds the winner, so the battle has no result |
| 1252 | A capture zone |
| 1281 | The score and the capture rules |
| 1498 | Part of your damage total |

None needs to stop the analysis. Each should add to a `warnings` list in the summary, so a format change after a patch shows up.

## Finding 3: three Python versions

CI tests on 3.11, the app runs 3.14.2 inside Pyodide, and the daily job uses whatever the runner has. Testing on 3.14 as well
would close the gap. The test replays now run on the app's own 3.14 in Pyodide.

## Not worth doing here

The skill asks for a `src/` package, a Dockerfile, a lockfile, a Makefile and dependency injection. The engine is one file with
no third-party packages inside the app, shipped in a zip. Those would add parts without making a number more correct.
`pycryptodomex` is used only when running the engine from a terminal.
