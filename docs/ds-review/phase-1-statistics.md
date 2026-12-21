# Phase 1: are the statistics right?

Data: one player's recorded battles over about three weeks, nearly all Random or Ranked. The player's own results are left out of these notes:
what is given is how far the app was off, and how often its tests are wrong. Ground truth: Wargaming's account totals, from the snapshots Deck Log keeps.

## Finding 1: PR leaves out your worst battles (fixed)

When you are sunk and leave, the replay holds no result. Trends drops those battles from PR and win rate.

| The same battles, against Wargaming's totals | Counts every battle | PR | Win rate |
| --- | --- | --- | --- |
| Trends, Targets (`trendStats`) | no | **+178** | +3.5 points |
| Replay card, Home without an application ID (`replayCard`) | no | +178 | +3.5 points |
| Session (`sessionStats`) | yes | -129 | +5.7 points |
| Battle list's totals (`libSum`), found during the fix | no | +118 | +5.7 points |
| **Every screen after the fix** | yes | **-7** | **-0.3 points** |

- The battles left out are clearly weaker than the rest (permutation p = 0.0001 for damage). All of them ended with the ship sunk.
- An error of 178 points is enough to move a player up a band.

**Why it bends trends.** Summary formats 3 and 4 recorded the same situation as a draw. Every "draw" in the data is a
battle where the ship was sunk and the player left. Those are counted, as not won; newer ones are dropped. So a trend that spans the
two formats can show a change more than twice as large as the real one, and hide a dip on the way.

**The fix.** Damage and kills count from every rated battle. A battle with no result counts as 35% of a win if the ship was sunk.
That is how often the team of a sunk player won, over 3,003 other players in Random battles (95% interval 34% to 37%).
It is measured on the other players so that it is not fitted to this one, whose own figure lies close to it. A ship still
afloat counts as half a win; that is rare. A format 3 or 4 "draw" with winner -2 was a battle still running, and now has no result.

Account snapshots could also fill in exact results: some of the unknown ones lie between two snapshots that settle them.

## Finding 2: Session counts missing kills as zero (fixed)

Older entries in the battle list have no `kills`, though their trend records do. `sessionStats` reads the blank as 0,
which took some 30 points off PR.

## Finding 3: most comparisons cannot be told from chance (fixed)

Battles vary a lot: in one ship, the standard deviation of damage is 38% of its average.

| Battles | How far PR lies from the player's true one, 95% of the time |
| --- | --- |
| 10 | up to 480 either way |
| 20 | 336 |
| 50 | 222 |
| 100 | 154 |

| To detect (80% power, 5% level) | Battles needed with each build |
| --- | --- |
| 150 PR | 457 |
| 300 PR | 115 |
| 3 points of accuracy | 140 |
| 5 points of accuracy | 51 |

Accuracy is the better measure for testing a build. Shells in one battle are not independent, so the effective sample is
4.4 times smaller than the shell count suggests; use battles, not shells, for any interval.

Targets & compare shows up to 27 measures. With no real difference, one or two would still look significant at the 5% level.

**The fix.** Every figure has its 95% range under it, and a difference from the first column is marked only when it is larger than
chance, allowing for the number of measures (Holm's test, for each column).

| Splits of one ship's battles with nothing to find | Any mark | Without the correction |
| --- | --- | --- |
| Two thirds and one third, at random | 2.1% | 54% |
| 10 and 10 | 2.0% | 43% |
| 5 and many | 0.0% | 16% |
| Whole days, half of them dealt to either side | 4.8% | 58% |

The first version failed the last two cases, with 17% and 70%, so two things were added. Battles of one day are alike (a correlation of 0.54 for
the share of HE shells, 0.17 for penetrations, 0.06 for PR), which is now measured and counted. And a column of a few battles is
not taken to be steadier than the other column shows battles to be.

**Few days (gate 1, blocker 7).** A few days cannot tell how alike the battles of a day are. The first version then took them to be
not alike at all. Now every degree of likeness gets a weight by how well it fits, the player's other battles count as evidence, and
when fewer than about five days are known nothing is marked and the reason is said. Whole days with nothing to find, dealt at random:

| Days on each side | One ship, before | Now | Every ship, before | Now |
| --- | --- | --- | --- | --- |
| 1 | 27.5% | 0.0% | 27.0% | 4.0% |
| 2 | 8.4% | 0.1% | 14.4% | 1.9% |
| 3 | 7.5% | 0.2% | 12.8% | 0.5% |
| 4 | 7.0% | 0.1% | 10.3% | 0.3% |
| 7 | 5.0% | 0.0% | 7.0% | 0.1% |

On made-up players, whose every measure is alike within a day by anything from 0 to 0.8, 0 to 7% are marked (before: up to 100%).

What it can find, by how the battles were split (one ship's battles with a gain in accuracy added to one side):

| Split | +5 points | +7 | +10 | +15 |
| --- | --- | --- | --- | --- |
| Half the battles against the other half at random, both builds on the same days | 62% | 98% | 100% | 100% |
| Whole days, half of them on either side, the same number of battles | 13% (before 60%) | 53% (93%) | 100% | 100% |
| 3 whole days and 3 others | 0% (5%) | 3% (26%) | 27% (71%) | 88% (96%) |

So a fair test plays both builds on the same days. The lower figures for whole days are the price of few false marks. One day against
all battles is marked only for a very large difference (about a quarter of the days at +25 points).

Still open: the range for the share of HE shells is too narrow (it holds the true figure 47% of the time over one day, 72% over 14),
because whole days go by with one kind of ammunition. Over 14 days the one for penetrations holds 88%. All measures together
average 97%.

## Finding 4: whether a change of upgrade helped has no answer in this data (the app now says so)

The question: did moving one slot of one ship from one upgrade to another help? Eleven measures were compared. PR was nowhere near a
difference (p = 0.41). The two smallest p were 0.045 and 0.049, which is what chance would be expected to turn up
among eleven; neither survives a correction for that, nor does the first survive allowing for the date.

```
date (practice, opponents, patch) --> the slot
date ------------------------------> result
other slots, captain skills -------> result      (changed within two days of the slot)
the slot --------------------------> result      (the question)
```

- **No overlap.** Every battle with the old upgrade came before every battle with the new one, so practice and upgrade cannot be separated.
- **Other changes.** Two other slots changed within a day or so of this one, and captain skills changed several times.
- **Placebo test.** Made-up change dates inside the old build give gaps in PR larger than the real one.

**A test that would answer it.** Change one thing only. Before each day's play, flip a coin for which upgrade to fit. Judge it on
accuracy, decided beforehand. Plan for 51 battles with each to catch a 5-point change, or 140 for 3 points.

The screen now names each other slot and captain skill that differs in a quarter of the battles or more, says when one build's
battles nearly all came later, and gives the advice above. It cannot take these effects out of the figures, and does not claim to.

## Finding 5: MC left out your worst battles too (fixed)

MC is made from the results screen. A battle you were sunk in and left has none, and battles read by older versions of Deck Log lack
parts of it. The mean was taken over the rest and shown without a word.

Those left out are the weaker ones, so the mean over the rest was too high, by about a tenth. Every screen now counts all rated battles:
those with their full results by their own MC, those left early or read by an older version by an estimate.

**The estimate.** Damage and kills are most of MC and are always known, so they count exactly. The rest (share of the team's damage, fire
drawn, spotting, objectives) is read off three things that are also known: damage against what the ships of the team average, the
class, and the minutes alive. It was fitted on all 3,998 players of the battles with full results, and tried on battles kept out
of the fit, ten groups in turn.

| Estimated from | Explained | Typical error, one battle | Off for the recorder, on average | When sunk |
| --- | --- | --- | --- | --- |
| Damage and kills, and a constant | 93.5% | 230 | | -194 |
| Damage in the own ship, class, time alive | 97.6% | 141 | -60 (±22) | -77 (±35) |
| **Damage against the team's average, class, time alive** | 97.8% | 135 | -12 (±22) | -27 (±34) |

The second one is too low for a recorder whose ships deal more damage on average than the other ships of the team: the same
part of their average is a larger share of the team's damage. So the estimate compares with the team.

A second check: the older battles do have part of their results. What MC can be made of there, with the usual worth of the parts they lack
(ships spotted, objectives, anti-air) added, is within 2% of what the estimate says.

With the recorder's own errors drawn at random for the battles that are estimated, the mean of all battles moves by 10 at most either way.

**Limits.** Fitted on tiers 8 to 11 of Random battles with one player in all of them. Too high by about 41 for players with an MC under 400. When
the toolkit changes its formula, the figures must be fitted again; a unit test compares the two on made-up teams.

## Finding 6: the arrows on the player card marked chance (fixed)

Trends, the Overview's last seven days and Session marked a figure ▲ or ▼ when it moved by 1 point, 2% or 0.03 kills. The same signs in
Targets mean "more than chance". They now mean that everywhere.

Wargaming gives totals only, so the app knows sums by day and no single battles. The test therefore works on days: how much their
averages differ, allowing for days whose battles are alike, as in Targets. All figures of a table are tested together. The difference is
still shown, without a sign when it can be chance.

The player's Random battles, with nothing to find, dealt to the days again 600 times. Share of figures marked:

| What the app knows | Win rate, before | Damage | Kills | Survival | Now, each figure | Now, tables with any mark |
| --- | --- | --- | --- | --- | --- | --- |
| Replays alone | 92% | 81% | 85% | 100% | 0 to 1.7% | 2.2% |
| 5,000 battles before, 60 days of totals | 44% | 38% | 41% | 47% | 0 to 0.5% | 1.7% |
| 5,000 battles before, 12 days | 79% | 61% | 74% | 84% | 0 to 0.1% | 0.2% |
| 500 battles before, 8 days | 88% | 76% | 85% | 90% | 0 to 0.3% | 0.7% |

With whole days dealt instead, 0.2 to 0.8% of tables have a mark (before: 48 to 93% of the figures).

What it finds, after 5,000 battles, when the change is real:

| Change | Within the last 7 days | Within the last 30 |
| --- | --- | --- |
| Damage +15% | 12% | 83% |
| Damage +30% | 78% | 100% |
| Win rate +15 points | 0% | 9% |
| Win rate +25 points | 13% | 100% |

**Limits.** The test is stricter than it needs to be, since 5% of tables could have a mark. Win rate says little over a week: that is the
size of luck in 30 battles, not a fault of the test. A mark does not say why: new ships count as much as better play.

In the same step Trends and Targets stopped adding up different kinds of battle. A few of the player's battles are Operations (`pve`; the
third review called them Co-op). Targets' false marks, measured again on 300 splits each: 2.0% at random, and by whole days 6.1% (1 a side),
3.7% (2), 0.3% (4) and 0.3% (7), with 5% intended.

## What holds up

| Check | Result |
| --- | --- |
| Damage, kills and survival from replays | Damage within 0.2% of Wargaming's; kills differ by 1, survival by 1 battle |
| PR scale | Everyone else in these battles averages 1,028, against a nominal 1,150. Usable; about a tenth low |
| DR's own averages | About 2,000 accounts, nearly every ship usable. Spotting and potential damage agree with replay line-ups to 11% and 1% |
| The player in their own average | Up to 16% of a ship's sample. Small effect today |
| Overlap between rating parts | Condition number 2.0. Damage and kills overlap somewhat (r = 0.52) |
| Turn-aware aim prediction | Median miss 34 m on turning targets against 82 m for a straight course (gain 48 m, interval 46 to 50) |

Two smaller points. DR's weights are set by hand, not estimated, and should be described that way. The client sees 5% more hits
than the results screen counts, so accuracy by range band reads slightly higher than overall accuracy.

## Limits

One player, a few weeks, mostly one class. The figures for noise and sample size are for one ship.
