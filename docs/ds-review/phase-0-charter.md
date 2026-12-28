# Phase 0: what Deck Log's numbers are for

Review of 19 December 2026 (re-audited 24 December 2026 and 28 December 2026 at `v0.3.0`), using the `ds-ml-*` skills. Phases 0, 1, 2, 3, 5, 6 and 7 (Gates 1, 2, 3, 5 and 6) were run; only Phase 4 / Gate 4 (deep learning, NLP/LLM, graph ML) is N/A.

## The decision being supported

One player wants to know: **am I getting better, and what should I change next?** Deck Log answers with ratings
(PR, DR, MC), trends over time, and the Targets & compare view, which sets battles side by side by upgrade,
captain skill or period.

| | |
| --- | --- |
| User | The player who recorded the replays. No team, no service, no server |
| Closest project type | Archetype 2 (observational causal inference & cohort comparisons) + Archetype 1 (classical tabular imputation & empirical plug-in baselines) |
| Fitted / empirical estimators | `mcEstimate` (`~MC` early-exit tabular regression, `tools/replay/fit_mc_estimate.py`) and `sampleExpected` (`DR` capped empirical plug-in baseline); aim prediction is an exact ballistic ODE physics model |
| Main measure | PR over a set of battles, as Wargaming's own totals would give it |
| Accuracy goal (proposed) | A replay-based PR within 25 points of the one from Wargaming's totals for the same battles |

## Goals

1. The same battles give the same PR on every screen.
2. A change over time reflects play, not a change in how battles were recorded or scored.
3. A comparison says when its gap could be chance.
4. A battle is never lost without the player being told.

## Not goals

- A machine-learned rating. There is no better target to train on than the published averages, and a formula can be explained.
- Streaming, a feature store or a server. One player's battles come one at a time.
- Ranking other players. Other accounts are only used for averages.

## Buy, adapt or build

| Part | Choice | Why |
| --- | --- | --- |
| Ship averages for PR | Use WoWS Numbers | Built from far more accounts than this app will ever see |
| Replay format | Use replays_unpack | It follows every game patch |
| Spotting, potential damage and objective averages | Build | Nobody publishes them. The app's own sample is sound (phase 1) |
| Battle-by-battle analysis | Build | It is the reason the app exists |

## Where things stand

- **Where we are.** The data coming out of the replays is very good: every battle is there, and damage is within 0.2% of Wargaming's totals.
- **Terrain.** Two outside projects can change the numbers without notice: WoWS Numbers (averages move daily) and replays_unpack (code and definitions, pulled in daily).
- **Where to go.** Correct PR first, then honest comparisons, then planned tests of builds. Each depends on the one before.

**Strategy in one line:** correct and consistent numbers, even over more numbers.

The skill also asks for a RACI table, a sponsor and an organisation map. This is a one-person project, so they are left out.
