# Gate reports

Reviewed across ten runs through 28 December 2026 (`v0.3.0`) under `ds-ml-orchestrator` (Phases 0–7) and `ds-ml-review-gates` (Gates 1–6). The skills ask for many separate files; here each phase has one document holding the same content. Only Phase 4 / Gate 4 (deep learning, NLP/LLM, graph ML) is N/A by archetype.

| Gate | First–Third (19 Dec) | Fourth–Eighth (20 Dec) | Ninth run (24 Dec) | Tenth run (28 Dec 2026) | Blockers now |
| --- | --- | --- | --- | --- | --- |
| **1. Framing, maths, statistics, cause** | FAIL → FAIL → FAIL | **CONDITIONAL PASS** | **PASS** | **PASS** | none |
| **2. Data durability, schemas & feature skew** | FAIL → FAIL → FAIL | FAIL (×4) → **CONDITIONAL PASS** | **PASS** | **PASS** | none |
| **3. Classical tabular modeling & validation** | not run | not run | not run | **PASS** | none |
| **4. Deep learning, NLP/LLM & graph ML** | N/A | N/A | N/A | **PASS (N/A)** | none |
| **5. Python quality & reproducibility** | FAIL → **CONDITIONAL PASS** | not run | **PASS** | **PASS** | none |
| **6. System design, hot-update CI/CD & readiness** | not run | not run | not run | **PASS** | none |

## Tenth run, gates 1–6 (28 December 2026)

Full independent audit across **all 6 review gates** (activating Gate 3 for `mcEstimate` / `sampleExpected` and Gate 6 for the daily `update-replay-parser.yml` hot-update pipeline, `defs.js` remote fetcher, and reference-snapshot lifecycle). The initial tenth-run audit found **2 P0 blockers** (Gate 5: 30 `ruff` + 6 `mypy` static failures on the uncommitted Ninth Run tree; Gate 6: `update-replay-parser.yml` failing on Day-2 `git push --force-with-lease` due to missing remote-tracking branch fetch and `GITHUB_TOKEN` PRs never triggering `test.yml` UI/linter checks) and **16 P1 major findings** across Gates 1, 2, 3, 5 and 6. All 18 items (2 P0 + 16 P1) were remediated, covered by regression tests, and re-verified to clean **PASS** verdicts across every gate.

| Gate | Initial tenth-run audit | Remediations applied | Post-fix verdict |
| --- | --- | --- | --- |
| **Gate 1** | CONDITIONAL PASS (0 P0, 5 P1) | Fixed `figurePull` (`kind === 'mid'`) median tie collapse via adaptive quantile-bandwidth widening + SD fallback; added dynamic `All` comparison anchor in `cohortCompare` when `Today` has `< 5` (`SPREAD_MIN`) battles; fixed `drFrom` pre-0.5.12 extra-stat coverage inflation (`known += rb` instead of `known += b`); enforced `b.b >= SPREAD_MIN` on `periodChanges` prior baselines; added direct ship-mix standardization (`shipUsual` + `adjustMixChange`) to prevent Simpson's-paradox `▲`/`▼` marks under tier shifts, plus `trendNote` rolling-window noise/overlap qualification in `trendDraw` | **PASS** (0 P0, 0 open P1) |
| **Gate 2** | CONDITIONAL PASS (0 P0, 4 P1) | Unified PvP vs. PvE mode scoping across `battleSum`, `sessionStats` (`ratedOnly`), `libSum`, `libSessionView`, and `hoSession` with explicit `unratedSay` disclosure (and clarified Random-only scope on Player-card MC); made `bkClear` await `bkFlush()` synchronously to eliminate the 1.5 s `notes` backup `n <= since` window; fixed spectator Scoreboard PR (`m.winner === p.team`) and stale UI copy in `inspect.js`; stamped deterministic 12-char SHA-256 `sha` in `validateExpected` and archived bounded 12-snapshot `expected-history/` copies in `main.js` | **PASS** (0 P0, 0 open P1) |
| **Gate 3** | CONDITIONAL PASS (0 P0, 3 P1) | Added reproducible Phase 3 `GroupKFold(arena_id)` + Householder QR Ridge fitting/evaluation pipeline (`tools/replay/fit_mc_estimate.py` + `test/test_mc_model.py`); calibrated `mcEstimate` & `mcKept` (`LIB_V = 5`) with DD/SS priority-hit share (`ps`), early-exit DoT factor (`MC_EXIT_DOT = 1.03`), and early-sunk survival tapering (`sunk && alive < 540`); capped per-account weight in `sampleAdd`/`sampleExpected` at `SAMPLE_CAP = 200` battles | **PASS** (0 P0, 0 open P1) |
| **Gate 4** | PASS (N/A) | Verified Archetype 1/2 fast-path skip (exact ballistic ODE physics + low-dimensional tabular imputation; zero neural/LLM/GNN complexity warranted) | **PASS (N/A)** |
| **Gate 5** | FAIL (1 P0, 2 P1) | Eliminated all 30 `ruff` (`B023`, `B905`, `B007`) and all `mypy` errors across `decklog_replay.py`, `make_fixture.py`, and `test_replay_bundle.py`; enabled `check_untyped_defs = true` in `pyproject.toml`; decomposed `_play` and `analyze_stream` into 10 typed single-responsibility helpers; pinned `ruff==0.17.8` and `mypy==2.5.0` in `requirements-dev.txt`; added unified `npm run check` and rebuilt `replay/` deterministically | **PASS** (0 P0, 0 open P1) |
| **Gate 6** | FAIL (1 P0, 2 P1) | Added read-only `ruff` + `mypy` + Playwright `ui` (`shots.js` + `walk.js`) gating and `git fetch origin update-replay-parser:refs/remotes/origin/update-replay-parser \|\| true` before `--force-with-lease` in `.github/workflows/update-replay-parser.yml`; added `MIN_DEFS_ENGINE = 6` (`minEngine` in `replay/defs/index.json` + `src/main/defs.js` compatibility guard); switched `params4-<build>.json` cache write in `src/main/main.js` to crash-safe `writeAtomic` | **PASS** (0 P0, 0 open P1) |

| Verification check (post-fix, 28 December 2026) | Result |
| --- | --- |
| `npm run check` (`npm test` + `unittest` + `ruff` + `mypy`) | **Exit 0** — **229 / 229** JS & Pyodide worker tests, **46 / 46** Python tests, **0** `ruff` errors, **0** `mypy --check-untyped-defs` errors (4 source files) |
| `node tools/ui/walk.js` (headless Chromium end-to-end UI walk) | **55 / 55 steps `ok`** (0 console/page errors) |
| `python tools/replay/fit_mc_estimate.py` (Phase 3 benchmark ladder) | **Exit 0** — Dummy MAE `172.56` → Calibrated `mcEstimate` low-MC (`<600`) MAE `65.67` (vs. legacy `71.14`), QR Ridge OOF MAE `99.87` / bias `+0.34` |
| Bundle rebuild (`build_bundle.py tools/replay/replays_unpack replay`) | Deterministic `replay/engine.zip` + `replay/defs/index.json` (`minEngine: 6`); all 12 `defs/*.zip` verified |

## Ninth run, gates 1, 2 and 5 (24 December 2026)

Full independent re-audit of Phases 0, 1, 2 and 5 at `20e3c2c` initially identified 4 P0 blockers (2 in Gate 2, 2 in Gate 5) plus 11 P1 findings (5 empirically reproduced statistical bugs in Gate 1 and 6 storage/lifecycle bugs in Gate 2). All 4 P0 blockers and all 11 P1 findings were fixed, `replay/` was deterministically rebuilt via `build_bundle.py`, and Gates 1, 2 and 5 were re-run to clean **PASS** verdicts.

| Gate | Initial audit (`20e3c2c`) | Remediations applied | Post-fix verdict |
| --- | --- | --- | --- |
| **Gate 1** | CONDITIONAL PASS (0 P0, 5 P1) | Fixed `groupBattles` open-battle/draw WR skew; bumped `SH_V=4` in `shRecord` so real draws store `w: 0`; suppressed `figurePull`/`targetTable` `winRate` arrows on all-open columns and added unobserved open-battle Bernoulli variance; fixed `periodChanges` pooled $H_0$ variance (100%→0% shifts) and zero-variance non-share step detection; enabled `figureGap` zero-variance ratio comparisons while keeping `figureRange` null on zero variance | **PASS** (0 P0, 0 open P1) |
| **Gate 2** | FAIL (2 P0, 6 P1) | Fixed `addReading` backward clock-skew history wipe (P0); split `update-replay-parser.yml` into read-only `build` + PR-creating `propose` job instead of pushing straight to `main` (P0); added `fsyncSync` to `writeAtomic`; added `validateExpected` schema/bounds/drop/monotonicity checks; made `DB.clear(keep)` + `bkClear(keep)` preserve `notes` atomically; added `drReset()` on clear; added two-click confirmation on `#s-clear` (and updated `tools/ui/walk.js`); added `RP.desk.dismissedUnread` retry guard; stopped caching `homeId: 0` | **PASS** (0 P0, 0 open P1) |
| **Gate 5** | FAIL (2 P0, 3 P1) | Replaced all 9 broad `except Exception:` blocks in `decklog_replay.py` with narrow exception tuples, `logger.warning`, and bounded `summary['warnings']` (P0); removed global `logging.disable(logging.CRITICAL)` in favor of root/`replay_unpack` silencing (P0); added `encoding='utf-8'` to all text `open()` calls; added PEP-484 annotations to public APIs; added `pyproject.toml` and CI `ruff check` + `mypy` step in `.github/workflows/test.yml` (P0); locked `predict_travel` ↔ `rpTravel` parity to `1e-12` in both test suites; rebuilt `replay/` deterministically (`engine.zip` + `worker.mjs` only; all 12 `defs/*.zip` untouched) | **PASS** (0 P0; `analyze_stream` decomposition tracked as P1 backlog under characterization tests) |

| Verification check (post-fix) | Result |
| --- | --- |
| `npm test` (JS + Pyodide worker + release + CSP + UI structure) | **221 / 221 pass** (0 fail, 25.1 s) |
| `python -m unittest discover -s test -p "test_*.py"` | **43 / 43 pass** (0 fail, 5.4 s) |
| `node --check tools/ui/walk.js` | Clean |
| Python AST static audit (`tools/replay/*.py`, `shims/`, `test/test_*.py`) | 0 blind `except Exception`, 0 mutable defaults, 0 unused imports |
| Bundle rebuild (`build_bundle.py tools/replay/replays_unpack replay`) | Only `replay/engine.zip` and `replay/worker.mjs` changed; 0/12 `defs/*.zip` touched |

## Eighth run, gate 2

Blocker 16 is fixed (seventh run, below), and so is a way for Clear saved stats to bring battles back, found while repeating the earlier
checks. A new reviewer, who had seen no earlier finding, read and ran the code on its own copies. It found no blocker, two major findings,
both seen before and now reproduced, and several minor ones. Gate 2 passes on condition that the major findings are fixed before gate 6.

| Measured again, on a copy of the real data | Result |
| --- | --- |
| The stored battles against the data contract | No id or date twice, no record missing, none left over |
| A battle removed while battles are analysed again; Clear saved stats 0, 20, 60 and 120 ms before a battle is stored; a removal the disk refuses | Stays removed; nothing comes back, also after a restart (after the fix); stays, with a message |
| A battle's own file zeroed, the list's own file zeroed, the database a moment older than its copy, the file naming its parts missing | Nothing lost, and the app says so |
| Two replays read again for format 11 | Each names the parser data file in use, and is not outdated after |
| The database deleted; the copy damaged; the player's replays read again (reviewer) | All kept records back, byte for byte; every battle that could be put back, and the others said to be lost; the battles from format 10 to 11 with result, damage, kills and MC unchanged, the rejoined pair still one |
| Tests | 204 JavaScript and 34 Python, 52 steps of the walk, 402 pictures, all clean (also on the reviewer's copy) |

Major findings:

| # | Finding | Checked |
| --- | --- | --- |
| 1 | A battle analysed again replaces the stored one with no comparison, and the parser data of an older game version can be published changed with nothing testing it on a replay. The reviewer swapped two results names in the 15.11 file: the bundle tests, the replay test and the parser data tests all passed, and the app, given that file, overwrote more than half of the player's battles in the folder (kills to 0, MC down by hundreds of points) with no message. Only a replay still in the folder can be read right again. The same path runs at every engine change. (Seventh run, finding 3, seen from the other side.) | Reproduced by the reviewer |
| 2 | Match Contribution has two answers for one battle: the list, Session, the rail and Home keep the MC worked out with the averages of the day the battle was analysed; the Scoreboard works it out with today's. With the damage averages 7% lower, the drift measured for one ship over two weeks, the Scoreboard's MC is 81 above the stored one on average, 172 at most. A battle whose ship had no averages then is never worked out again. (Seventh run, finding 1.) | Reproduced by the reviewer |

Minor: Clear saved stats takes the notes out of the database for about a tenth of a second and puts them back after the copy is emptied, so
closing the app in that moment loses them, from the copy too (reproduced); it also leaves the rating sample in memory, and the next player
looked up writes all of it back (reproduced; `frClear` resets the ships and averages, not `state.sample`). The parser data zips are built
from a checkout with Windows line endings (checked: 111 to 114 of the 114 to 117 files in each zip, as committed), while the daily job on
Linux builds them with plain ones; each switch changes every file's checksum, so every installed app downloads all 12 and reads its battles
again. The start-up import still takes only the 3 newest replays of the last day. The restore notice counts a rejoined pair as two. The list
of removed files keeps the last 500. The averages get no range check. Looking for another replay of a battle read whole summaries into
memory (changed after the review: they are read without being kept).

**Finding 1 fixed on 20 December.** Nothing judged a reading of a battle, so parser data with two result names swapped was read wrong
without a word, and read again over a battle that had been right. Three figures of the results screen have a record of their own in the
replay: the kills (the kill feed), the recorder's damage (their client's counter) and the winner (as the battle announced it).

- The engine refuses a reading whose results are far from that record (`check_evidence`), as it refuses parser data that does not fit, so
  the app is told which file it was and reads the battle with another. The kills are checked in Random and Co-op battles, the kinds they
  were measured on; the tolerances are wide, so that no real battle is refused.
- Each summary keeps the record (format 12: `meta.dc`, `meta.bw`). A battle read again takes the place of the stored reading only when it
  changes none of the players, their kills and damage or the result, or agrees with the record better, which is a correction
  (`readingKeep` in calc.js). Otherwise it keeps what it had, is not read again by that engine with that file, and the Battles tab says so.
- The bundle test refuses parser data already published that has changed for a game version no test replay is of (against the last
  commit, line ends aside); the daily job runs it before it publishes. A change there needs a replay of that version, or someone to look
  at it and commit it.
- The bundle is built with plain line ends whatever the checkout, and a test holds it.

| Measured | Result |
| --- | --- |
| Kills against the kill feed, in the player's stored battles with results (Random and Co-op) | No player below the feed; in battles seen to the end, every row equal |
| The recorder's damage against their client's counter | Seen to the end, 0 to 1.5% above; left before the end, 0 to 34% above |
| The winner against the one the battle announced | The same in every battle that announced one |
| Two names swapped in the parser data, over the player's replays | Kills with the team's kills, or with shots fired, and damage with experience or with potential damage: every battle with results refused. Winner with kind of win: every battle that announced a winner. Spotting with potential damage: none (nothing to tell by) |
| The player's replays read again for format 12, on a copy of the real data | None with results changed its result, damage, kills or MC |
| The reviewer's case on that copy: the 15.11 file with the kills swapped for the team's, as if fetched | The file refused and dropped; the battles read with the app's own file, none changed (before: more than half overwritten) |
| Tests | 206 JavaScript and 40 Python, 53 steps of the walk, 402 pictures |
| Fault check | 19 faults put in the engine, the comparison, the import, the bundle test and the build; all 19 caught, one after a case was added to the unit test |

What it cannot see: figures the replay keeps no record of (spotting, potential damage, experience and the rest) swapped in parser data
are still read wrong. A battle read again with such data keeps its kills, damage and result, and the new reading says which file read
it. A battle left before the end announces no winner. Building with plain line ends changes every parser data file's checksum once:
an installed release fetches the 12 files once, and the battles of format 10 or later, which only this branch writes, are read again
once anyway, for format 12. One step of the walk had made an older state by storing a battle without its results over one with them.
The guard now refuses that, as it should, so the step takes the battle out first, and checks that it is refused.

## Seventh run, gate 2

Blockers 13, 14 and 15 stay fixed. A new reviewer, who had seen no earlier finding, read and ran the code on its own copies. It found one new
blocker, three major findings and eight minor ones. The blocker was repeated with separate scripts on the real data.

| Measured again, on a copy of the real data | Result |
| --- | --- |
| The player's replays, at the first start of this version | All read again. Most of those stored with no result now have one; every battle keeps the size it was read at. After a restart nothing is read again and the list is unchanged |
| The stored battles against the data contract | Nothing broken, no record missing, no record left over |
| A battle removed while battles are analysed again; Clear saved stats while a battle is stored; a removal the disk refuses | Stays removed; stays cleared; stays, with a message |
| A battle's own file zeroed, the list's own file zeroed, a database older than its copy, a record missing | Nothing lost, and the app says so |
| The database deleted; battle files deleted, zeroed and cut in half; the app killed while re-analysing; Clear while re-analysing (reviewer) | All battles back, identical; in step after a restart; nothing comes back after Clear |
| Tests | 203 JavaScript and 34 Python, 51 steps of the walk, all clean (also on the reviewer's copy) |

**Blocker 16 (gate 2): a battle the player disconnected from and rejoined is stored as two battles.** On a rejoin the game writes a second
replay of the same battle, with a new date and time in its header. The battle id is the header's date and time, the player and the map
(`decklog_replay.py`), and `rpStoreNow` treats a new id as a new battle. So the battle counts twice in the battle count, the win rate, PR,
Ships, Maps, Session and the times met, each copy with its share of a win, and the damage of the first part is counted twice: the second
recording's damage is the battle's running total. Nothing is said.

- **On the real data** (separate scripts): of the pairs of stored battles on the same map by the same player less than 40 minutes apart, all but one
  share no player. The one, a co-op battle, shares all its players, each with the same ship and the same entity number. Its
  second recording starts at clock 0 again, and its damage includes that of the first.
- The game's own number of the battle, `arenaUniqueId` in the arena state call, tells them apart: it is different for every other replay in
  the player's folder, and the same for exactly these two. (The number in the map packet is not: three different Random battles share one.) The engine
  does not read it now; the test replays have it blanked by `make_fixture.py`, whose originals are both in the player's folder.
- The one found was in co-op, so PR was not touched; in a Random battle it would be. No test covers it.

**Blocker 16 fixed on 20 December.** The engine reads the game's number of the battle (`arenaUniqueId`, the first argument of the arena
state call) into each summary as `meta.arena`. When a replay of a battle already in the list is stored, Deck Log keeps one battle: the
replay with the result, else the later one. The other's battle and records leave in the same save, and what is open of it (a tab, the pick in
the list, a place in the session) goes with them. The kept entry names the other replay, so it is not analysed again, does not wait in the
folder, and is removed with the battle. A battle without the number (stored before) is the same battle when the same players, each with the
same ship and entity number, are in both on the same map within an hour; pairs stored before are made one once, at the next start. The test
replays were made again from their originals with a made-up battle number, as `make_fixture.py` now writes one.

The summary format went to 11, not 10: the player's own Deck Log is built from this branch and had stored its battles as format 10 without
the number, which would never have been read again.

| On a copy of the real data | Before | Now |
| --- | --- | --- |
| The stored battles, at the first start (no replay folder) | One co-op battle in two rows | No battle twice; the co-op battle keeps the second recording, which has the result, and names the first |
| The player's replays in the folder | | Every battle read again for format 11, each with its own number; every file counts as analysed, none waits; no error |
| A restart | | Nothing changes |

Tests: 204 JavaScript (one new: a replay says which battle it is, the same in a second replay of it, another in another battle), 34 Python,
52 steps of the walk (one new: a rejoined battle is one battle in either order, with the earlier replay holding the result, after a restart
and when removed, added by hand, the other replay's tab and pick closed; a pair stored by an older Deck Log made one at a start; two battles
with the same players but different numbers, or one ship different, stay two), 402 pictures, all clean. Five older walk steps stored copies
of the sample battle under other ids, which are now taken for one battle; they give each copy a number of its own, as separate battles have.
Each of 16 parts of the fix broken on purpose is caught by the tests (the first time 15: keeping the later replay whatever its result was
not, until the walk added an earlier replay that has the result).

Found while repeating the earlier checks: the joining pass at the start reads battles, and one read while Clear saved stats runs brought a
cleared battle back, also after a restart. The cause was older: when a battle is not in the database,
`DB.spare` takes it from the copy, and between Clear emptying the database and emptying the copy the copy still had every battle. It now
takes no file from before the last Clear, the rule the start-up comparison already followed, and the pass waits for a Clear to end before
it reads. On the real data nothing comes back after Clear at 0, 20, 60 or 120 ms; the walk's Clear step reads a battle in that moment
and fails without the rule.

Major findings:

| # | Finding | Checked |
| --- | --- | --- |
| 1 | The MC kept with each list entry was worked out with the averages of the day the battle was stored, and is made again only when `LIB_V` changes; the Scoreboard and PR use today's. With the damage averages moved 3% and the kill averages 2%, 96% of the battles show another MC in the list, rail, Session and Home than on the Scoreboard (median 27 points). A minor finding of the sixth run, now measured | reproduced by the reviewer |
| 2 | Clear saved stats: one click, no confirmation, no undo, the copy emptied too. The sixth run's major 2 again | read by the reviewer |
| 3 | The daily job compares the shape of the parser data only for versions newer than the newest test replay. A changed file for 15.0 to 15.10 is published after the name and structure checks, every app fetches it, and the battles of that version still in the folder are read again with it: a file that reads values wrong replaces right summaries without a word. Extends the fifth run's major 5 and the sixth's major 3 | read by the reviewer |

Minor (the reviewer's): after an older database is put back, the notice also names daily totals, snapshots and the DR averages, which had not
changed (`bkCatch` writes small records again with the current change number; reproduced). A battle left early whose result never comes keeps
the damage the client counted, and the text explains only its share of a win. Ships counts the recorder's draw as part of a win, the other
screens as none (read; no draw in the data). Old battles use the armour and ranges of today's game. The parser data of 15.0 to 15.2 has empty
lists of ships, items and achievements, so their battles have no class, tier, build or MC. At a start only the three newest replays of the
last day are analysed; the rest wait, said only in the Battles tab. Records of removed battles come back from the copy as orphans (harmless,
left out). A heatmap record made empty is never made again when the map's size becomes known.

## Sixth run, gate 2

Blockers 13 and 14 and the fourth run's findings 5 and 6 stay fixed. A new reviewer, who had seen no earlier finding, read and ran the code on its
own copies. It found one new blocker, three major findings and five minor ones. The blocker was repeated with separate scripts on the real data;
the first major was checked in the code.

| Measured again, on a copy of the real data | Result |
| --- | --- |
| The stored battles against the data contract | Nothing broken, no record missing, no record left over |
| Two of the player's replays still in the folder, at the first start of format 10 | Analysed again; each says which parser data read it, the file in use, and is not counted as outdated after |
| A battle removed while battles are analysed again; Clear saved stats while a battle is stored; a removal the disk refuses | Stays removed; stays cleared; stays, with a message |
| A battle's own file zeroed, the list's own file zeroed, a database older than its copy, a record missing | Nothing lost, and the app says so |
| The app killed while battles were analysed again; 5 battle files deleted and 5 zeroed; the database older than its copy | List, battles, records and copy in step after a restart; all read back from the copy (reviewer) |
| Tests | 202 JavaScript and 34 Python, 50 steps of the walk, all clean (also on the reviewer's copy) |

**Blocker 15 (gate 2): a battle the player left is stored without its result for good, although the game writes the result into the replay
later.** When the player is sunk and goes back to port, the game finishes the replay file, and Deck Log reads it at once: no result. When the
battle ends, minutes later, the game writes the results into the same file. Deck Log never reads it again: the folder watcher announces a file
once (`seen` in `src/main/main.js`), the import skips files already in the list, and `rpDeskOutdated` does not count a missing result. So the
battle counts as 0.35 of a win (`OPEN_WIN`), its kills, damage and MC come from what the client saw or from estimates, and the app says it has
no result "because a replay stops when the player leaves" (`openSay`, app.js), which is not so.

- **On the real data** (separate scripts): some stored battles have no result, nearly all of them with the player sunk. Those
  whose replay is still in the folder were all stored with no results screen. Their files were last written 0.6 to 21.8 minutes after the
  recording stopped (median 6.8); those of battles with a result, 0.6 to 0.9 minutes. Read now with the shipped worker, most of them have a result.
- Format 10 happens to read those again, because their replays are still in the folder. The others' replays are gone, so they cannot be mended.
- Reproduced by the reviewer in the app with a file written as the game leaves it, then replaced by the whole file: the result was still missing
  after 45 seconds and after a restart.

**Blocker 15 fixed on 20 December.** The folder watcher announces a replay again when its size changes after it was announced, and each list
entry keeps the size of the file it was read from. A battle with no result is read again when its replay is not that size: at once while Deck
Log runs, and at the next start when the game wrote to it while Deck Log was closed. Entries stored before have no size and are read once
more. A reading that fails keeps what the battle had and is not tried again until the file changes again. The app no longer says that a
replay stops when the player leaves: it says the game had not added the result when Deck Log read it.

| Done, in the real app, with the anonymous test battle cut where its recorder "left" | Before | Now |
| --- | --- | --- |
| The file as the game writes it then | Stored with no result | Stored with no result |
| The results written into it while Deck Log runs | Still no result after 45 seconds and after a restart | Read again 4 seconds later: the win, the server's damage (58,913 against 16,867 counted by the client) |
| The results written while Deck Log is closed | No result for good | Read again at the start |
| Its replay unchanged | | Not read again |

Tests: 203 JavaScript (one new: the cut battle and the same file with its results added, through the shipped worker, are the same battle,
without and with its result), 34 Python, 51 steps of the walk (one new: read live, at a start, after a damaged change, and an older entry with
and without its result) and 402 pictures, all clean. A new helper, `test/replayfile.js`, makes the two files. The fix was broken in 10 places
in the page: the walk noticed all 10, one only once the file in it was dated two days back (the newest files of a start are read by another
path). Broken in the folder watcher (announcing a file once), the battle was not read again while the app ran and was at the next start; no
test in CI covers the watcher, which needs Electron, so that was seen only with the real app.

Major findings:

| # | Finding | Checked |
| --- | --- | --- |
| 1 | A removed battle comes back after a failed read at the start: `rpDeskBoot` reads `rp:dismissed` once, and when that fails the set stays empty for the session. The battle is offered as waiting, one click stores it, and it stays after a restart | reproduced by the reviewer; read |
| 2 | Clear saved stats empties the database and the copy in one click, with no confirmation and no undo, the daily totals included, which cannot be had again. A minor finding of earlier runs | read by the reviewer |
| 3 | Parser data with names swapped or out of date but of the same length still reaches players without a word: the daily job compares sets of names, and the app counts lengths. Since blocker 14 such battles are read again once the file is corrected, while their replays are still in the folder. Extends the fifth run's major 5 | read by the reviewer |

Minor (the reviewer's, read only): the averages get no check of range or units, and an older file can replace a newer one. One battle that does
not fit a good parser data file has that file refused for good on this computer, with no way to undo it. MC estimates use the averages of the day
the battle was stored. After going back to an older version, a battle in a format it does not know loses its row. Neither the release job nor
the daily job runs the walk.

## Fifth run, gate 2

Blocker 13 and major findings 5 and 6 of the fourth run stay fixed. A new reviewer, who had seen no earlier finding, read and ran the code
on its own copy of the code and of the real data. It found one new blocker and five major findings. The blocker was repeated in full with a
separate script, through the app's real path; three of the majors were checked in the code.

| Measured again, on a copy of the real data | Result |
| --- | --- |
| The stored battles against the data contract | Nothing broken, no record missing, no record left over |
| A battle removed while battles are analysed again; Clear saved stats while a battle is stored; a removal the disk refuses | Stays removed; stays cleared; stays, with a message (before and after in the fourth run's section) |
| A battle's own file zeroed, the list's own file zeroed, a database older than its copy, a record missing | As after blocker 13: nothing lost, and the app says so |
| Database deleted, log zeroed, data or index files cut or removed | All battles, notes, daily totals, snapshots and DR averages back each time, said in three places (reviewer) |
| A tenth of the copy cut short, then the database lost | Every battle whose file was whole back, the others reported missing (reviewer) |
| Replays cut short, altered or zeroed, 6 of them | All refused, nothing stored (reviewer) |
| Tests | 198 JavaScript and 30 Python, 49 steps of the walk and 402 pictures, all clean |

**Blocker 14 (gate 2): the parser data's results list is never checked against the battle's results, so a list that is out of step stores wrong
figures without a word.** The results screen comes in the replay as rows of values. The engine names them by position with the names in the
parser data's `constants.py` (`dict(zip(names, raw))`, `tools/replay/decklog_replay.py:1400`, and at 1455, 1474 and 1480 for the other tables).
Nothing compares the two lengths. In both test replays they match exactly (550 values for 550 names, and 18, 56 and 238), so the check would be
exact.

- **Repeated through the app's real path**: the shipped worker under Node, reading `test/replays/random-15.11` with the parser data as published, then
  with one name taken out of the public results list, with an index whose fingerprint matches, as the app would download it. As published: the
  recorder's damage 58,913, 104 shots, 35 hits. Changed: all 24 players stored with damage 0, the recorder with 0 shots, 0 hits and 0 experience,
  and no error. The roster check passes, because the roster comes from elsewhere. (A worker that has already read that version keeps its first
  file until Python is started again.)
- **The daily job would not see it.** For a version with no test replay, `problems` in `test/test_replay_bundle.py` compares sets of names, and the
  test at line 236 accepts a longer table on purpose. A game patch that adds a column the parser project has not added yet leaves the names as
  they were, and the job publishes.
- **A correction does not mend it.** A corrected file reaches new battles only: after one, the app reads again only battles that wait and
  battles of an older engine. Summaries do not say which parser data read them, so the wrong ones cannot even be found.
- Whether the parser project has ever been a column behind was not measured. The gate counts it because nothing stands between such a file
  and every player's stored battles.

**Blocker 14 fixed on 20 December.** Measured first: in all of the player's replays that have a results screen, in the parser project's
own 15.4 replay and in the test replay, every row of all seven tables has exactly as many values as its list has names. Then, through the
shipped worker:

| Done | Before | Now |
| --- | --- | --- |
| The test battle read with one name taken out of the public results list | Stored, all 24 players with damage 0, no error | Refused and kept waiting; the app is told which file; read exactly as expected once the file is corrected |
| The player's replays with that file | Stored with shifted figures (shown on one) | None stored; all wait |
| The player's replays with the published file | All read | All read, those with results with their damage; each says which file read it |
| Two names swapped, the lengths unchanged | Stored wrong, and nothing says by which file | Stored wrong, but saying by which file; read again once that file is corrected |
| A corrected file fetched in Settings while the analyser runs | The old one kept until the analyser starts again | Used for the next battle |

What changed:
- The engine refuses a battle whose results rows and names differ in length, as it refuses parser data that does not find the ships: the
  battle waits, the app asks for other data, and nothing is stored. A list the parser data does not have at all (games 15.0 and 15.1) is not
  read, as before.
- Each battle keeps which parser data file read it (summary format 10). When the file in use for its game version changes, the battle is
  read again if its replay is still in the folder; a re-read that fails keeps what the battle had and is tried again only with another file.
- The analyser looks at the index before each battle, so a corrected file is used at once.
- Format 10 means that, at the first start, the battles whose replays are still in the folder are analysed again. The
  others keep format 9 and do not say which file read them.

Tests: 202 JavaScript, 34 Python, 50 steps of the walk and 402 pictures, all clean. New: the results check (3 unit tests), a replay test with
data one name short and with two names swapped, a walk step for a battle read again after a correction, and a test that holds the engine's
and the page's format numbers, the index's and the test summaries' together. The fix was broken in 13 places, one at a time: the tests noticed
12, and the last (the page left at format 9) once that version test was added. Found on the way: a cleaner on this machine deletes files in
the temporary folder whose dates are more than about a week old, and copies made with their original dates lost them; the fifth run's
reviewer had finished before it ran.

Major findings:

| # | Finding | Checked |
| --- | --- | --- |
| 1 | Clear saved stats keeps the DR averages' sample in memory (`frClear` in frame.js resets neither `state.sample`, `state.seen` nor `state.extra`). The next account looked up writes the whole sample back, also after a restart. A minor finding of the fourth run, now shown to happen | reproduced by the reviewer; read |
| 2 | A battle stored while the sample player is open is given MC against the sample's made-up averages, and its list entry counts as complete (`xe` is true), so it keeps no MC and no estimate for good; built afresh it has one. The app then says the averages for that ship are missing | reproduced by the reviewer; read |
| 3 | PR on the Scoreboard gives every player the recorder's result (`won` in `inData`, inspect.js), so in every battle tried half the players' PR was about 650 off, high in wins and low in losses, also when the table is copied or exported. Ships counts each player's own result. The hover card says "1 won" for players who lost | reproduced by the reviewer; read |
| 4 | Damaged localStorage loses what was set by hand without a word: the Trends targets, the manual session, the application ID, Home's account, session starting points and notes typed but not stored. None of it is in the database or the copy | reproduced by the reviewer |
| 5 | The daily job takes the parser project at its newest commit and publishes with no review; each parser data file holds a `constants.py` that every installed app runs. Only the tests stand in the way, and nothing tells the maintainer when an app refuses a file. Extends the earlier majors on the job's token and the unrecorded commit | read by the reviewer |

Minor (the reviewer's, not repeated): Clear saved stats asks for no confirmation, although the daily totals cannot be had again, and a history
write already under way is not held back. With both the database and the copy gone the app starts as new with no notice, although localStorage
shows earlier use. Only the three newest replays finished while the app was closed are analysed by themselves, and only the Battles tab says
others wait. A summary in a format the app does not know (after going back to an older version) loses its row with "What was stored of this battle
is gone", although it is still stored. The roster check accepts a battle with up to half its ships missing. The list of removed battles keeps
500. settings.json, downloaded parser data and the averages are written without a flush. The averages get no check of units, and older ones
can replace newer ones.

## Fourth run, gates 1 and 2

Blockers 1 to 12 stay fixed, and so do the five major findings of the third run. Two new reviewers, who had not seen any earlier finding, read
and ran the code. They found one new blocker and seven major findings. The blocker and five of the seven were repeated in full with separate
scripts; findings 4 and 7 only as far as the last column says.

| Measured again, on a copy of the real data | Result |
| --- | --- |
| PR and win rate over the battles Wargaming also counts | The same on every screen, 7 points and 0.3 points below Wargaming's |
| MC over all rated battles | Counts every one, those without full results by the estimate |
| The stored battles against the data contract | Nothing broken, no record missing |
| Marks in Targets with nothing to find | 0 to 5.0% of columns |
| Card tables with any ▲ or ▼ and nothing to find | 0 to 2.0% |
| Database deleted, its log damaged, a table file cut in half | All battles, the notes, daily totals and snapshots back each time, and the app says so |
| Replays cut short, zeroed or altered, 17 of them | All refused (reviewer) |
| The app killed at five moments while storing | No half-stored battle (reviewer) |
| Tests | 196 JavaScript and 30 Python, all clean. The walk and the pictures were last run before this review, on the same code |

**Blocker 13 (gate 2): a damaged file reads as "nothing stored", and the app then throws away what it still has.** Chromium keeps a large value in a
file of its own. A write counts as done before that file is flushed to the disk (the default since Chrome 121), so a power cut can leave it full
of zeros. Such a value comes back as `null`, not as an error. `DB` in app.js turns that into "nothing stored", and from there:

- **One battle.** Opening it takes its row out of the list for good (`rpForget`), with no message. The copy beside the database still has the whole
  battle, and it is never put back.
- **The whole list.** It gets a file of its own at about 450 to 525 battles. For the
  test it was filled up to 525 with made-up rows and the file zeroed: the app says "No battles analysed yet", and the next battle stored writes a list of
  1 over the database and over the copy, which had 525. After a restart 1 row is left, with all the real battles still on the disk and no warning.
- **The database's `CURRENT` file missing.** No battle can be read, the list looks whole, nothing is said, and the one opened lost its row.

This is blocker 8 again, by another way in: that one was a read that fails, this one a read that says "empty". The damage was made by hand; no real
power cut was tried. The app never stores `null` itself, so the fix is to treat it as a failed read, and to ask the copy before dropping a row or
starting an empty list.

**Fixed on 20 December, with finding 5 below.** A `null` is a failed read, and the copy's record takes its place for battles, the list, notes, daily
totals, snapshots and the rating sample. Every change of these is now counted, the count is stored in the same step and each file of the copy
carries it in its name. So at each start the app sees whether the database is behind its copy or lacks a part of it, and puts that back before
anything is read or written. The same checks, with the app itself on a copy of the real data:

| Damage, made by hand | Before | Now |
| --- | --- | --- |
| One battle's file full of zeros | Its row dropped | Opens as usual, its row kept |
| The list's file full of zeros, 525 rows | "No battles analysed yet", then 1 row in the database and in the copy | 525 rows, and 525 in the copy |
| `CURRENT` missing | All but the list read as nothing, no message | The battles and the notes put back, and the app says so |
| The database as it was a moment earlier | Note gone from both, and a battle's row | Note and battle back, and the app says so |

Cost: storing a battle takes 21 to 24 ms where it took 16, because such writes now wait until they are on the disk; the comparison at the start
takes about 1 ms. What was damaged in both places is named in the notice, and a battle damaged in both keeps its row. What it does not cover: a
change lost in the 1.5 seconds before it reaches the copy, when the database loses it too; and the same disk holds both.

Tests: 198 JavaScript, 30 Python, 47 steps of the walk and 402 pictures, all clean. Three steps of the walk and two tests of the copy's files are
new. The fix was broken on purpose in 30 places, one at a time: the tests noticed 24, were made stricter, and then noticed the other 6. Found on the
way: six waits in the walk took a promise for a yes and waited for nothing, four of them older; they wait now, and their steps still pass.

**Major findings.** None blocks a gate by itself.

| # | Gate | Finding | Repeated |
| --- | --- | --- | --- |
| 1 | 1 | Overview and Session compare with the whole career, so a change of ships reads as "better". The last seven days show a large ▲ for damage, although the player's own earlier average in those same ships was higher than the week's. Of sessions of 10 ordinary battles 43% get ▲ for damage. The sentence is true, the impression is not | yes |
| 2 | 1 | Home's session and the Battles tab add Operations into damage, kills and win rate, but not into PR or MC beside them, and do not say so. One Operation among ten Random battles moves damage by 9% | yes |
| 3 | 1 | The sentence over every trend chart ("win rate went from … on Dec 1 to … today") says nothing of chance. With the same days in a random order it still reports 8.8 points at the median, and more than 22 one time in ten | yes |
| 4 | 2 | A battle read with faulty parser data that still names the right ships keeps its wrong figures after the data is corrected (58,913 damage stored as 0). Nothing records which file read a battle, so nothing can read it again. **Fixed with blocker 14** for battles whose replay is still in the folder; those stored before keep what they have | in part: the missing record was read, the 0 damage is the reviewer's test |
| 5 | 2 | After a power cut the database can be a moment older than its copy. The app does not notice and writes the older notes, list and totals over the copy. A note that was safe in the copy is gone from both; a battle stays in the copy and never returns. **Fixed with blocker 13, above** | yes |
| 6 | 2 | Removing a battle while older ones are analysed again brings it back, and it is no longer marked as removed. A battle stored within about a tenth of a second of Clear saved stats writes the old list back: every row, with one battle behind them, after a restart. **Fixed, below** | yes |
| 7 | 2 | The release job goes on when the JavaScript tests fail. Known from an earlier run and still open | read |

**Finding 6 fixed on 20 December, with the minor one of a removal the disk refuses.** The reviewer's tests again, with the app itself on a copy of
the real data, first with this fix taken out and then with it:

| Done by hand | Before | Now |
| --- | --- | --- |
| A battle removed while it and another are analysed again | Back in the list, and no longer marked as removed; the same after a restart | Stays removed, still marked; the same after a restart |
| A battle stored 0, 20, 60 or 120 ms after Clear saved stats | 0 rows on screen, but the whole list on the disk with 1 battle behind it; after a restart every row, all but one of them empty | 0 rows and 0 battles, also after a restart |
| A removal the disk refuses | The row goes without a word, and is back after a restart | The row stays, and the app says "Not removed, because writing to the disk failed (it may be full)" |

What changed:
- Removing a battle writes its row, the battle, its records and the mark that its file was removed in one step. A battle being analysed again
  is not stored when it was removed meanwhile, and one still waiting its turn is not analysed. Only a battle added by hand takes the mark away.
- Clear saved stats holds back every store and removal of a battle while it clears. A battle whose storing began before is then not stored,
  and the analyses under way stop; the replays wait in the folder. A battle that ends while it clears is stored after it, on its own. The
  records worked out from the battles wait too, so none is written for a battle being cleared.
- When the disk refuses a removal, the battle stays and the app says why.

Tests: 198 JavaScript, 30 Python, 49 steps of the walk and 402 pictures, all clean. Two steps are new, and the full-disk step now checks the
refused removal. The fix was broken on purpose in 14 places, one at a time: the walk noticed 13. The other is a line that, with the checks
before it, never runs for a removed battle, so nothing can notice it. Nor does any step force a record of Trends, Ships or Maps to be made
in the moment of a Clear; that wait was read, not tested. Found on the way: a wait in the new step gave Playwright a promise, which it waited
for, so the step first tested the moment after the Clear instead of during it.

## Third run, gates 1 and 2

Blockers 1 to 8 stay fixed. Two new reviewers, who had not seen any earlier finding, read and ran the code. They found four new
blockers, none of them made by the fixes. Each was then repeated with a separate script before it was counted.

| Measured again | Result |
| --- | --- |
| PR and win rate over the battles Wargaming also counts | The same on every screen, 7 points and 0.3 points below Wargaming's |
| Marks in Targets with nothing to find | 0 to 4.0% here, 0 to 2.5% in the reviewer's 14 layouts |
| The stored battles against the data contract | Nothing broken, no record missing |
| The battle list cannot be read at the start | Every battle stays on disk, a new one is refused, Try again brings all back |
| A battle's six writes failed one by one, and the app killed while storing | No half-stored battle (reviewer) |
| Tests | 167 JavaScript, 26 Python, 32 walk steps, 306 pictures, all clean |

**Blocker 9 (gate 1): MC leaves out the worst battles and does not say so. Fixed.** MC needs the results screen, so a battle you were sunk in and
left has none. This is blocker 1 again, for the other rating.

Every screen shows the MC of the others alone, without a word. Those without one, left early or in an old format, are the weaker ones: with
them estimated from damage, kills and survival (which explain 94% of MC) the mean is about a tenth lower. The Battles overview shows it
beside the number of all battles and a PR that does count them. Only the player card gives a number of battles, and nothing says that the
missing ones are the weak ones. What changed:

- A battle without its full results now counts with an estimate of its MC, from damage, kills, class and time alive, on every screen. On
  a copy of the real data the mean goes down by about a tenth, now over all rated battles.
- A mean with estimates in it carries a ~, and each screen says how many battles are behind it and how many of them are estimated. On a
  card from Wargaming, whose PR covers the career, "About the ratings" gives the PR of the same battles.
- A single battle still shows no MC when it has none: the estimate is good in a mean, not for one battle.

How well the estimate does is in phase-1-statistics.md, finding 5. Found on the way and fixed: in a small window the three ratings of a
card ran into each other when a band has a long name.

Tests after the fix: 176 JavaScript, 26 Python, 38 walk steps and 360 pictures, all clean.

**Blocker 10 (gate 2): a damaged database is emptied in silence. Fixed.** When Chromium finds the database damaged it deletes it and starts a new
one, and the app then says "0 battles analysed" with no warning. The last 4 KB of the log zeroed, as a power cut can leave it: every
battle gone at the first start. Its last 100 bytes missing: gone at the second. An undamaged copy was fine. The damage was made by
hand and has not been seen in real use. For a battle whose replay is no longer in the game's folder, the summary is the only copy.
What changed:

- Deck Log keeps a copy beside the database of what cannot be had again: battles, their list, notes, daily totals, session snapshots and
  the averages behind DR. It is written a moment after each change, one packed file per record. About 0.2 MB a battle, and 14 s in the
  background the first time, no pause longer than 28 ms.
- A database that is damaged or missing is filled again before anything reads it, and Home, Battles and the status bar say so until OK.
  Where there is no copy yet, they say that the data is gone.
- A single battle that cannot be read is taken from the copy as well.

Tried in the real app on copies of the real data: the end of the log zeroed, 100 bytes missing, the MANIFEST cut, a table file missing, the
whole folder missing. Each time all records came back the same, in about 3.4 s. Also killed twice in the middle of the filling (it goes
on at the next start), two battles and the notes damaged in the copy (named in the notice), the list damaged there (made again from the
battles) and the copy unreadable (nothing is written until Try again works).

Found on the way and fixed: what was opened before the start had finished was closed again at its end. That used to be a blink; filling a
database takes seconds. The app now takes no input until then.

Tests after the fix: 174 JavaScript, 26 Python, 37 walk steps and every picture, all clean.

What it does not cover: the copy is on the same disk, and the settings, the application ID and the targets are not in it.

**Blocker 11 (gate 2): the daily history request failed, and the app said you did not play. Fixed.** Home said "No Random battles in the
last four weeks", with all the battles of those weeks in the app, and no daily history had ever been saved. The cause: Wargaming has taken
`account/statsbydate` away. It answers METHOD_NOT_FOUND on all three servers, and `fetchPlayer` dropped that answer. Nothing else in its
API tells about past days. What changed:

- Deck Log keeps its own daily totals. Each load of a player is a reading, and the battles since the last one go on the day of the last
  battle. A period is left out when the totals of the day it starts from are not known.
- The history begins from the snapshots already kept for sessions. On a copy of the real data that brings back the battles
  since the first snapshot day by day, adding up to Wargaming's total exactly. So those days were not lost, as the third run first said.
- Home and Trends use the player's own replays while those know more of the last four weeks.
- With nothing to show, the app says since when it has totals and why, or that they could not be read.
- The account Home is about is loaded at every start and every half hour, whatever tab shows.
- The test server answers as Wargaming does, and the walk and the pictures fail on a request for a method that does not exist.

What stays: battles played on several days without Deck Log looking in between are all put on the last of those days, and the days before
the first look are known only from replays.

**Blocker 12 (gate 2): wrong parser definitions store empty battles, for good. Fixed.** The definitions of 15.9 published as 15.12 pass every
bundle test. Used on a 15.11 battle they give 0 players and no error, and the app stores that as an analysed battle. A
corrected file is never fetched, because the app already has that version, and a downloaded file beats the one in a new installer.
It takes a mistake in the parser project, which has not been seen, but then every player is hit and cannot get out of it. What changed:

- Each replay names its ships in plain text, whatever the definitions are. When fewer than half of them are read, the battle is refused. It
  is not stored; it waits in the replay folder, and the Battles tab and the status bar say so.
- Deck Log then asks for other definitions and reads the battle again. It also tries at each start, after another battle could be read, and
  when "Check for new ones" in Settings finds something. Battles stored empty before are analysed again when their replay is still there.
- The published list now names each file's SHA-256. A file that changed is fetched again, a download that does not match is not used, and a
  new installer's files count over older downloads. A "correction" that does not fit gives way to the app's own file.
- The daily job no longer publishes a version that lacks more names than it adds, as every older version does when passed off as a newer
  one. All 11 real patches in the bundle pass.

Tried in the real app with a local server in place of the repository: a faulty correction (the battle is read all the same, with the
app's own file), a faulty first file for a new version (the battle waits, and is read after Settings finds the right one, or at the next
start), and a new installer over a faulty download. No good battle is refused: all replays in the folder are read, and none of the
stored battles is without players.

Tests after the fix: 191 JavaScript, 30 Python, 39 walk steps and 366 pictures, all clean.

What it does not cover: a battle whose ships are read but whose results table has moved, which only a replay of that version shows. A copy
of the version just before passes the daily job; the app refuses the battles if it does not fit them. And data that makes the parser
stop with an error gives an error as before: the battle stays in the folder, but is not marked as waiting.

## Second run, gates 1, 2 and 5

The five fixes do what they were made for. Two reviewers who had not seen the author's conclusions then read the code, and found
three new blockers: 6 came with the fix of blocker 1, 7 is a case the fix of blocker 2 missed, and 8 was there all along. Each was
reproduced before it was counted.

| Measured again | Result |
| --- | --- |
| PR over the battles Wargaming also counts | The same on every screen, 7 points below Wargaming's |
| Marks in Targets with nothing to find, over 14 days or more | 0 to 4.8% |
| The stored battles against the data contract | Nothing broken, no record missing |
| Two battles analysed while Windows refuses the writes | Not listed, nothing half stored, "Not saved" shown, saved afterwards |
| Engine coverage, with branches | 88% |
| Replay bundle rebuilt from source | The same 22 files |
| Tests | 165 JavaScript, 26 Python, 29 walk steps, 282 pictures, all clean |

**Blocker 6 (gate 1, fixed the same day): guessed wins are shown as wins.** On a card counted from replays, the part of a win that a battle with no result
counts as goes into the number of wins, which some screens round and print. So a day with 3 won, 2 lost and 4 with no result (made-up
numbers) reads "4 wins, 5 losses" in Session, and the Trends day panel does the same. The win rate beside it is right. Fix: carry the
real wins, losses and battles with no result beside the share, and print those.

Fixed that way. Read in the app again, Session gives what was won, what was lost and what has no result, and the Trends day panel agrees
with the records on every day (its days are in UTC). The win rate and PR have not changed. Session now also says how such battles count.
Sessions on a card counted from replays start anew once, because the totals saved before do not hold the real results.

**Blocker 7 (gate 1, fixed the same day): with a few days in each column, chance is marked as real.** How alike the battles of a day are cannot be measured
from one day a column, and `dayLikeness` then takes it to be nothing. Whole days dealt to two columns, nothing to find:

| Days in each column | Any mark, one ship | Any mark, every ship |
| --- | --- | --- |
| 1 | 26% | 31% |
| 2 | 8% | 13% |
| 3 | 8% | 14% |
| 4 | 6% | 8% |
| 7 | 4% | 6% |

"The old upgrade yesterday, the new one today" is the first thing a player would try. Fix: with one day in each column make no marks and
say why; with a few, count a likeness no smaller than is usual. The reviewer rated this major. It is a blocker here because the screen
says "more than chance can explain" and is wrong about one time in four.

Fixed that way: with too few days known it marks nothing and says so, and otherwise it counts every likeness the days allow for,
with the player's other battles as evidence. The same dealing of whole days now marks 0 to 0.2% for the one ship and 0.1 to 4% for
every ship. The price: a real gain split by whole days takes more battles to show. Tables in phase-1-statistics.md, finding 3. The
advice in the app and README was wrong too: a fair test plays both builds on the same days, not one day each.

**Blocker 8 (gate 2, fixed the same day): one failed read can cut the battle list.** `DB` answers a read that failed as if nothing were stored. In the app, with one
read of the list made to fail at the start: an empty library, no warning, and after the next battle was saved the list on disk went
from every battle to 1. The summaries are still there, with nothing pointing at them. Not seen in real use. Fix: tell a failed
read from a missing key, show it, and write nothing back after one.

Fixed that way. A read is tried three times and then reported as failed, never as empty. The battle list, removed battles, notes,
rating sample, history and snapshots are not written again until they have been read. The Battles tab and Home say the battles could
not be read and offer Try again. In the app on real data, with the list made to fail, the list on disk stayed whole, and all came
back with Try again. With the files of five battles deleted, those five kept their rows and said so; the others opened. Writes now
go one after the other, so the half-minute retry no longer puts an older value over a newer one.

**Blockers 1 and 3 were fixed on 19 December 2026.** `battleSum` in `calc.js` now adds up recorded battles for every screen.
Run on the same battles in the app itself, Trends, Targets, Session, Home, the battle list's totals and the replay card all give the same PR
and win rate, 7 points and 0.3 points below Wargaming's totals. That is inside the 25-point goal in the charter.

**Blocker 4 was fixed on 19 December 2026.** A battle, its records and the list are now saved in one step or not at all, and the
status bar says when something was not saved. Tested in the app itself, with Windows refusing the writes: the battle was not
listed, nothing of it was left behind, the reason was shown, and it was saved once the writes were allowed again.

**Blocker 5 was fixed on 19 December 2026.** Two anonymous battles now run through the files that ship, and the daily job publishes
nothing that fails. Tried on copies: of five damaged parser updates all were held back, and an ordinary new version went through.
The tests run 88% of the engine's code, up from 15%.

**Blocker 2 was fixed on 19 December 2026.** Targets & compare now shows the range under each figure, marks only differences larger
than chance, and names what else changed between two builds. On this player's battles, splits with nothing to find got a mark at
most 5% of the time (16 to 58% without the correction). A real gap of 7 points of accuracy is found 88 to 96% of the time. Asked the
review's own question about one ship's upgrade, it says that nothing is clear, that other slots and skills changed too, and that
the battles all came later.

## Blockers

The first run's five and the last one, all fixed. 6 to 12, fixed too, are described with the run that found them.

| # | Gate | Blocker | Fix | Evidence |
| --- | --- | --- | --- | --- |
| 1 (fixed) | 1 | PR and win rate leave out battles you were sunk in and left: PR 178 points too high | Count every battle; treat old false draws as unknown | phase 1, finding 1 |
| 2 (fixed) | 1 | Targets compares builds with nothing to say a gap may be chance | Show the range for each column, and say when another slot or skill changed too | phase 1, findings 3 and 4 |
| 3 (fixed) | 2 | PR is worked out differently by screen: 178 points too high, 129 too low and, found during the fix, 118 too high in the battle list's totals, which averaged the PR of single battles | One shared function | phase 2, finding 1 |
| 4 (fixed) | 2 | A failed save is reported as a success | Wait for the transaction; tell the player | phase 2, finding 2 |
| 5 (fixed) | 5 | The engine's main function has no test, and the daily parser job publishes without running any | One real-replay test, also run in that job | phase 5, finding 1; phase 2, finding 3 |
| 13 (fixed) | 2 | A damaged file reads as "nothing stored": the battle's row is dropped, or the whole list is started afresh and the copy overwritten | Treat `null` as a failed read; ask the copy before dropping anything | fourth run, above |
| 16 (fixed) | 2 | A battle the player disconnected from and rejoined is stored as two: its first part's damage is counted twice | Read `arenaUniqueId` and keep one battle for each, the recording with the result, else the later one; remember the other file so it is not analysed again; for older battles, the same players with the same entity numbers | seventh run, above |
| 15 (fixed) | 2 | A battle the player left is stored without its result, and never read again when the game writes the result into the replay minutes later: most such battles still in the folder have one | Watch a replay again when it changes after it was read; count a battle with no result as outdated while its file is newer than when it was read | sixth run, above |
| 14 (fixed) | 2 | The parser data's results list is never checked against the battle's results: one name out of step and every figure of every battle of that version is stored wrong, without a word and for good | Refuse a battle whose rows and names differ in length, as for definitions that do not fit; record which file read each battle | fifth run, above |

## Major, not blocking

| Gate | Finding |
| --- | --- |
| 1 | **Fixed.** Third run: ▲ better and ▼ worse on the player card mark chance. With battles dealt at random, 85 to 92% of win rates got one, and the same signs in Targets mean "more than chance". Now 0 to 2% of tables have any (phase 1, finding 6) |
| 1 | **Fixed.** Third run: Targets mixes Co-op battles (they are Operations) with Random ones and does not name the mode among what else changed. Trends and Targets now add up one kind until another is picked, and the kind is named when it differs |
| 2 | **Fixed**, for Ships and Maps too; records left empty are made again. Third run: a battle saved while Trends is redrawn and other writes are waiting gets an empty trend record that is never built again (5 of 5 with the disk busy, 0 of 5 otherwise) |
| 2 | **Fixed.** Third run: a note typed while the notes cannot be read is lost, also when they can be read again later. It is now kept, also over a restart, and joins the others. Found with it and fixed: after typing a note, the first click on another player was lost |
| 2 | **Fixed.** Third run: an answer from Wargaming with no ships is kept as a snapshot of zero, and the whole career then counts as the next session. Such an answer is now refused with the reason, and snapshots it left are ignored |
| 2 | Fixed with blocker 8: the half-minute retry could write the old battle list over a newer one when a battle is saved in the same moment |
| 2 | New: the daily job runs the parser project's code with a token that can push to the default branch |
| 5 | New: the release workflow goes on when the JavaScript tests fail, because only the last command of that step counts. Settle it before the next release |
| 1 | Fixed: old list entries had no kills and Session counted them as zero |
| 1 | Accuracy by range band uses hits the client saw, 5% more than the results screen counts |
| 2 | No dated copy of the averages, so a past PR cannot be reproduced |
| 2 | The replays_unpack commit behind each bundle is not recorded |
| 2 | No test holds the two copies of the motion model together. (The engine version numbers: fixed with blocker 14) |
| 5 | Six places swallow errors in silence |
| 5 | No linter, formatter or type check in CI; tests run on 3.11 while the app runs 3.14 |

Minor. Those marked * are the reviewers' own tests and were not repeated:

- Blank 144 bytes of the map packet in the two public test replays: up to 123 of them are unexamined leftovers of the recording game. Do it before they are committed.
- Adding a test replay rewrites the expected results of the others without saying so.*
- The daily job can publish a bundle with older versions missing.*
- A battle whose removal could not be stored comes back after a restart. Repeated in the fourth run. **Fixed with finding 6**: the battle stays, and the app says so.
- Clear saved stats keeps the DR sample in memory, so it can be written back.* Now a major finding of the fifth run.
- A day's heading in the battle list is coloured by the old win rate rule.*
- The overview and Ships do not say that some results are unknown.*
- A draw counts as part of a win in Ships.*
- Targets: "▼" beside an empty win rate, "too few battles" where one column never varies, and an absurd "would have to differ by".*
- Targets: the marks allow for the number of measures but not of columns.* The text now says one or two "often" look different.

From the third run:

- Targets says "would have to differ by about" the least gap that could be marked; a true gap of that size is found only about half the time.*
- Targets: looking through many slots and skills is not allowed for. Over 26 meaningless splits, something was marked 35% of the time.*
- Targets: how alike the battles of a day are is taken from all ships together. If one ship depends on the day far more than the others, up to 64% are marked; with the likeness measured here, under 5%.*
- The advice on a fair test should say to take turns within a day: later battles of a day may be weaker.*
- Accuracy mixes the results screen with the client's count, which reads 2.4 points higher.* Citadels per battle covers only battles with a results screen.*
- The averages are accepted with 250 of 1,004 ships, which moves PR without a word.*
- MC in the battle list uses the averages of the day of analysis, the scoreboard today's.*
- One failed file read marks a replay as never to be tried again.* (That a removed battle comes back is major finding 6 of the fourth run.)
- A battle that cannot be read is left out of Trends without a word until a restart.*
- Clear saved stats during a rebuild of Trends leaves Trends broken until a restart.*
- Battles says "No battles analysed yet" while a slow read is still going on.*

From the fourth run:

- "Compare periods", the split used when no ship is picked, sets everything against Today, which can hardly show anything: damage and kills doubled today were marked 6% of the time. There is no "last seven days against before".*
- "With this many battles, PR would have to differ by…" blames the battles when the days are the limit.*
- Targets borrows how alike days are from the player's other ships. When those are steadier than the chosen ship, 9% of columns are marked with three days a side and nothing to find. Made-up data; real data shows none.
- The days built from old session snapshots end when the snapshot was taken, so some battles sit on the next day: the count after a given day can be a tenth too high. Readings taken since then go on the day of the last battle.
- "Last 7 days" counts other battles in the chart than in the table of the same page.* Home and the player card both say "This session" and count different battles.*
- The ship inspector colours a difference green or red after a single battle, the colours that elsewhere mean more than chance.*
- The README says a 30% gain in damage is found three times in four; with two weeks of days known it is one in three.*
- Clear saved stats deletes the notes and writes them back; if the app ends in that moment they are gone.*
- A ship played before its averages exist never gets an MC.*
- Wargaming answering once that it does not know Home's account is remembered for good, so that account gets no daily totals until another name is set.*
- With the PC's clock a week behind, one load drops the daily totals of that week, which cannot be fetched again (seen on the function alone).
- While a lost database is being filled again, a copy file that is only in use at that moment is reported as damaged.*

## Suggestions

- Leave the open player's own account out of the DR averages they are judged against.
- Say in the README that DR's weights are chosen by hand.
- Fill in exact results from account snapshots where two of them settle it.

## Passed

Formula conditioning, PR and win rate against Wargaming, the 35% rule for battles with no result, the DR sample, the chance marks in
Targets, the aim prediction, replay extraction, storing a battle, record versions and completeness, bundle reproducibility and pickle safety.

**Finding 2 fixed on 20 December.** The list kept each battle's MC as it was worked out on the day it was analysed. It now keeps what MC is
worked out from (`libExtra`: the damage that counts, the kills and the sum of the parts that do not use the averages; for a battle without
results, what the estimate needs), and the list, Session, the rail and Home work it out with the averages of now (`libMc`, `mcKept`), the
same sums in the same order as the Scoreboard. Two things beside it kept old figures as well: a Scoreboard that was open went on showing
the PR and MC of the averages it was first drawn with, and Home was not drawn again when new averages arrived. Entries of an older Deck
Log are made again from the stored battles at the first start; until then they show what they had.

| Measured, on a copy of the real data | Kept in the list before | Now |
| --- | --- | --- |
| Against the Scoreboard, with the averages of today | 42% of the battles off by 1 or more, 3 at most | All exactly equal |
| Against the Scoreboard, with the damage averages 7% lower (the reviewer's case) | 81 off on average, 172 at most | All exactly equal |
| Tests | | 207 JavaScript and 40 Python, 54 steps of the walk, 402 pictures |
| Fault check | | 7 faults put in the sums, the list, the stats page and the Scoreboard; all 7 caught |

The other rated battles have no MC of their own and count in means by the estimate, which follows the averages too. A mean of MC can
therefore move from one day to the next without a new battle, as PR always could.

**The walk's step on a database older than its copy** failed in the full run after this change, and as often with the change taken out. It
put the older database under the running app, which 4 seconds after a start writes its small records to the copy once more, so on a busy
computer the older notes landed in the copy. A power cut stops the app, so this is the step's doing. It now changes the database while no
page of the app is open. Three more races of the same step are fixed (a button that is gone because the app had read the list by itself, a
file looked for while it was replaced, a note read before it was written back). While other programs used much of the computer's memory,
the test browser's page crashed in some repeats of this step (7 of 32 in the worst round); in the 24 repeats after those programs had
finished, and in the full walk, it did not. No cause in the app was found.

**The release job (fourth run, finding 7) fixed on 20 December.** Its tests were one PowerShell step, which goes on after a command that
failed and counts only the last one. The job now runs in bash, a step for each suite, and waits for the whole Test workflow, pictures and walk
included. It also starts the built app and has it read a test battle (`tools/ui/packaged.js`) before it publishes: the packaged app
finds its files in other places than the one run from source, and nothing had tested that.

| Tried on copies of the project, the release itself only printed | Result |
| --- | --- |
| The old job with a JavaScript test made to fail | Goes on to `gh release create` |
| The new job with the same test | Stops at that test |
| `npm ci` and the build, for the first time with this branch's code | Installer and zip made; the built app reads the battle with the right figures |
| A built app without a page file, without a parser data file, with another update address | Each refused |
| Fault check | 7 faults put in the workflows, all caught by `test/release.test.js` |

Found with it: the parser data built on Windows and on the daily job's Linux still had other checksums after the line ends were made plain,
because a zip names the system that made it. Every installed app would have fetched all 12 files, and read its battles again, after the
first daily run. The bundle script now writes the same system on both; built on Ubuntu and on Windows, every file of the bundle is the same,
and a test holds it. Tests now: 210 JavaScript, 41 Python, 54 steps of the walk.

Not tried: the workflow on GitHub itself, which runs only when a release is made, and the installer (the unpacked app was started).

## Next

**PR by its definition (fifth run, finding 3) fixed on 20 December.** The Scoreboard rated every player with the recorder's result; each is
now rated by their own team's. The walk works all 24 PRs of the public test battle out again from what the replay recorded besides its results
(the kill feed and the announced winner), reads the battle as an enemy would have recorded it (the same 24 figures) and as a draw. The formula
and its floors are the same as WoWs Toolkit's `calculate_pr`; the page of WoWS Numbers itself turns automated requests away and was not read. A
session's PR stays the formula over its totals, like every other.

Blockers 13 to 16 and findings 4, 5 and 6 of the fourth run are fixed. Gate 2 passed on its eighth run, on condition, and both major
findings of that run are fixed. The release job is fixed too (fourth run, 7). Next: the other major findings of the fourth run (1, 2 and 3), the
fifth (1, 2, 4 and 5), the sixth (1 to 3) and the seventh (2), several of which are the same finding seen again.
