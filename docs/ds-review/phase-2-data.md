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

## Finding 4: the averages move and no history is kept

One ship's average damage fell by 7% in two weeks as more people played it. The same battles in it score **125 points more for
damage and kills** on the new averages than on the old ones, with no change in play.

Every screen uses the latest averages, so one view is consistent with itself. A PR noted last week cannot be compared with one
shown today, or reproduced. Keeping a dated copy of the averages for the ships played would fix that.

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

## What holds up

- The shipped engine matches its source, and rebuilding the bundle gives the same 16 files byte for byte.
- `ENGINE_VERSION`, `RP_ENGINE` and `defs/index.json` all say 9. No test enforces it.
- The two copies of the motion model (`predict_travel`, `rpTravel`) agree to a median 2.8 m, which is the rounding of the stored inputs. No test enforces that either.
- The app's storage is marked persistent, so Chromium will not clear it when the disk runs low.
- A copy beside the database holds what cannot be had again. The two are compared at every start, so a database that is empty, partly missing or a moment older gets back what the copy knows (gates.md, blockers 10 and 13).

Kafka, schema registries, lakehouse tables and online feature stores do not apply: one writer, one reader, one machine.
