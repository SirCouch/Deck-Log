# Phase 2: is the data stored and moved safely?

```
replay file -> worker (codec, Pyodide engine) -> summary rp:<id> --+--> list entry  rp:index
                                                                   +--> trend       rp:tr:
WoWS Numbers averages -> expected.json (latest only) --------------+--> ships       rp:sh:
Wargaming API -> player cards, snapshots, dr:sample                +--> heatmap     rp:hm:
replays_unpack -> daily job -> replay/defs -> installed apps       +--> line-up     rp:ros:
```

The summary is the source; the rest is derived from it and carries its own version number. That is a sound design.

| Store | Size of one battle (as JSON) |
| --- | --- |
| Summary | about 0.6 MB |
| Everything derived | about 0.03 MB |
| On disk | about 0.4 MB |

## Finding 1: one measure, several answers (fixed)

PR is added up separately in `trendStats`, `sessionStats` and `replayCard`, each with its own rule for a battle with no result
(phase 1, finding 1). The skills call this training-serving skew: the same feature computed two ways. One function should decide
which battles count and how, and all three should call it. `battleSum` now does, and a test checks that the screens agree.

## Finding 2: a failed save looks like a success (fixed)

`DB.put` in `app.js` listened for the request, not for the transaction. On a full disk the request succeeds and the transaction
then aborts. Run against a stand-in database that does this, the app's own code finished without an error and the battle was
gone on the next read. This has not been seen happening in real use.

The fix: a write now waits for the transaction. A battle used to take six separate writes; it now takes one, with its records
and the battle list, so none of it can be saved without the rest. When that fails the import stops, the reason is shown and the
battles left stay waiting in the replay folder. Removing a battle is one write too. Notes and other small values stay in memory
and are tried again every half minute.

While testing this, a real failed write in Electron came as `DataError` ("Failed to write blobs"), not as the
`QuotaExceededError` the stand-in used. Both are handled.

Still open: small settings and the Trends targets are in localStorage, which does not report a failed write to the page.

## Finding 3: parser updates reach players untested (fixed)

`update-replay-parser.yml` takes the newest replays_unpack every day, rebuilds `replay/` and pushes to the default branch.
Installed apps download new `defs/*.zip` from there.

- No test runs in that job, and GitHub does not start other workflows for a push made with the job's own token. So `test.yml` never sees it.
- The zips contain Python (`constants.py`) that the engine runs. It is confined to the Pyodide worker, which limits the harm.
- The app checks only that the file is a zip over 20 KB.
- The replays_unpack commit used is printed to the log and not kept.

The fix: the job now tests the bundle it has built before it publishes it (phase 5, finding 1), and the commit message names the
parser commit. For a game version with no test replay yet, the definitions are compared with the newest version that has one, in
everything the engine reads. Across 15.2 to 15.11 nothing it reads had changed shape, so this should seldom stop an ordinary patch.

Still open:

- A new version whose results table has moved without losing a name passes. Only a replay of that version shows it.
- Installed apps use the new definitions with the engine they came with, and the job tests them with the newest engine.
- Fixed with blocker 12 (gates.md): the app itself checked only that a download is a zip over 20 KB. It now checks its SHA-256 against
  the published list, and each battle against the ships its own header names.

## Finding 4: the averages move and no history is kept (fixed 28 December 2026)

One ship's average damage fell by 7% in two weeks as more people played it. The same battles in it score **125 points more for
damage and kills** on the new averages than on the old ones, with no change in play.

Every screen uses the latest averages (`libMc` and `inData` both evaluate against `state.expected`), so one view is consistent with itself. To make ratings auditable across reference updates, `validateExpected` (`src/main/files.js`) now stamps a deterministic 12-character SHA-256 content hash (`sha`) and normalized timestamp (`time`), `refreshExpected` (`src/main/main.js`) archives up to 12 dated snapshots under `userData/expected-history/expected-<YYYY-MM-DD>-<sha>.json` via `writeAtomic`, and About Ratings (`src/renderer/app.js`) displays the active reference snapshot date and hash.

## Data contract, checked on every stored battle

| Rule | Broken by |
| --- | --- |
| `id` is unique; date and time are unique | 0 |
| Every list entry has a summary and trend, ship, heatmap and line-up records | 0 |
| Trend records are on the current version (5) | 0 |
| Main-battery hits are no more than shells; time alive is above zero | 0 |
| Damage is present and not negative | 0 |
| `kills` is present in the list entry | Entries of formats 3 and 4; 0 after the fix |
| A rated battle has a result, or is marked unknown | False draws in formats 3 and 4; 0 after the fix |
| Upgrades and captain skills are present | Not recorded by formats 3 and 4 |
| The results screen is present | Missing when the battle was left early or is in an old format |

Some battles are still in old formats. The app analyses a battle again only while its replay file is in the game's folder, so for
any whose file has gone, the summary is the only copy.

## Finding 5: clock skew, automated parser PR gating, and storage hardening (fixed 24 December 2026)

Re-auditing Phase 2 at `v0.3.0` uncovered two Gate 2 blockers and six storage/integrity bugs, all fixed and covered by tests:

- **`addReading` backward clock-skew history wipe (blocker, fixed).** When the local clock moved earlier than stored `hist` days (`at < latest` while `last > at`), `from` fell back to `ymdAt(at)` and `h.days.filter(d => d.date < from)` deleted newer stored history days. Fixed in `calc.js` by clamping `from` against both `latest` (when `rawTo < latest`) and the highest stored date with fewer battles (`floor`), and never dropping stored days with `d.s[0] < s[0]`.
- **Unreviewed daily push to `main` in `update-replay-parser.yml` (blocker, fixed).** Split the workflow into a read-only `build` job (`permissions: contents: read`, rebuilds `replay/` and runs `npm test` + `unittest`) and a `propose` job (`needs: build`, `contents: write`, `pull-requests: write`) that pushes to branch `update-replay-parser` and opens/updates a PR via `gh pr create` instead of pushing straight to `main`. Enforced in `test/release.test.js`.
- **Atomic `Clear saved stats` preserving `notes`, resetting DR sample, and confirming destructive clear (fixed).** `DB.clear(keep)` now clears and re-inserts `keep` (`[['notes', MT.notes]]`) inside one strict IndexedDB transaction (`DB.sign` advances `since = M.n + 1` and `n = since + 1`); `backup.clear(keep)` (`src/main/backup.js`) leaves `notes` on disk while removing cleared records; `frClear` calls `drReset()` to cancel `sampleTimer` and clear `state.sample`/`seen`/`extra`; `#s-clear` now requires a two-click confirmation (`Click again to confirm`, 6 s timeout).
- **Crash-safe `writeAtomic` and `validateExpected` (fixed).** `writeAtomic` in `src/main/files.js` now `fsyncSync`s the temp file descriptor before rename. `validateExpected(raw, prev)` validates finite positive damage (`< 5e6`), frags (`[0, 20)`), win rate (`(0, 100]`), minimum 200 ships, timestamp monotonicity (`raw.time >= prev.time`), and rejects `>30%` ship-count drops vs the prior cached copy.
- **Dismissed-list retry and negative `homeId` caching (fixed).** `rpDeskBoot` tracks `RP.desk.dismissedUnread` when `DB.get('rp:dismissed')` fails at startup, hides waiting imports while unreadable, and retries `rpDismissedReady()` on refresh and live replay events. `hoAccount` (`src/renderer/home.js`) no longer caches `id: 0` in `LS.homeId`.

## Finding 6: mode-scoping consistency, synchronous `bkClear` flush, and hot-update hardening (fixed 28 December 2026)

- **Consistent PvP vs. PvE mode scoping across summary cards (fixed).** `battleSum` and `sessionStats` (`src/renderer/calc.js`) now track `rated` and `unrated` counts and compute `ratedOnly` when rated (Random/Ranked) and unrated (Co-op/Operations) battles are mixed. Unless `LIB.allModes` (*Count All Game Modes in the Records*) is enabled, Session (`library.js`), Battles overview (`libSum`), and Home Session (`home.js`) scope headline Win rate, Won–lost, Avg damage, and Avg kills to rated battles alongside PR and MC, with an explicit `unratedSay` disclosure note. Player-card MC copy in `app.js` also states *"recorded Random battle"* explicitly.
- **Zero-window `notes` backup flush on `Clear saved stats` (fixed).** `bkClear` (`src/renderer/backup.js`) now awaits `bkFlush()` synchronously instead of scheduling `bkSoon(1500)`, eliminating the 1.5 s window where preserved `notes` on disk still carried `n <= mark.since`.
- **Spectator Scoreboard PR and atomic `params4` cache write (fixed).** `inData` (`src/renderer/inspect.js`) now prefers `m.winner === p.team` when `m.winner != null` (preventing 0-win PR on spectator replays without `myTeam`) and updates the Scoreboard PR caption at line 264. `src/main/main.js` writes `params4-<build>.json` atomically via `writeAtomic`, and `src/main/defs.js` enforces `MIN_DEFS_ENGINE = 6` (`remote.minEngine <= myEngine`) before downloading remote `defs/*.zip`.

## What holds up

- The shipped engine matches its source, and rebuilding the bundle gives deterministic zip archives byte for byte (`test_replay_bundle.py`).
- `ENGINE_VERSION`, `RP_ENGINE`, `defs/index.json`, and test fixtures all say `12`, enforced by `test_replay_bundle.py`.
- Cross-language motion-model parity between Python `predict_travel` and JS `rpTravel` is now enforced to `1e-12` in both `test/test_decklog_replay.py` and `test/calc.test.js`.
- The app's storage is marked persistent, so Chromium will not clear it when the disk runs low.
- A copy beside the database holds what cannot be had again. The two are compared at every start, so a database that is empty, partly missing or a moment older gets back what the copy knows (gates.md, blockers 10 and 13).

Kafka, schema registries, lakehouse tables and online feature stores do not apply: one writer, one reader, one machine.
