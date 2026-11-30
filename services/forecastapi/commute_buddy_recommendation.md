# Commute Buddy: when to leave

How `decide()` in [`commute_advisor.py`](commute_advisor.py) picks the "Best time to leave" on the
Commute Buddy card, and every scenario it is tested against
([`tests/test_commute_advisor.py`](tests/test_commute_advisor.py), `SCENARIOS`). This is app logic
for the card, not a measured forecast result.

## The rule in one line

**Go at the first good-enough slot. Otherwise, wait only if each 6 minutes of waiting saves at least 1 minute of crossing.**

## Inputs

- Leave-home slots every 30 min for the next ~4.5 h. Each slot is the forecast crossing time for a
  driver who leaves home then. The model forecasts the route start, and we subtract
  `APPROACH_MIN` = 30 min for the drive to the Causeway.
- Candidates are the slots you can still make (leave-home time >= now). The first candidate is the
  soonest slot, which the card shows as "Now".

## Steps

| Step | Rule | `basis` |
| --- | --- | --- |
| 1. Good enough | The **earliest** candidate with trip <= `GOOD_ENOUGH_MIN` (30 min) wins straight away, even if later slots are faster. | `good_enough` |
| 2. Worth the wait? | Otherwise each candidate scores `trip + wait / WAIT_PER_MIN_SAVED` (wait = minutes after the soonest slot). The lowest score wins, and the earliest wins a tie. | `soonest` if the soonest slot wins, else `worth_the_wait` |
| 3. Priority | If step 2 picks a slot **earlier** than the good-enough slot, step 2 wins: an earlier slot that is barely worse is not skipped for a good-enough one. | - |
| 4. Span | The span runs from the pick through the next slots that stay within 2 min of it (`GOOD_WINDOW_MIN`, either way). For a good-enough pick it also covers slots that stay <= 30 min. | - |
| 5. Card number | "N min expected" is the pick's own trip time, i.e. leaving at the start of the span. | - |

### What the ratio means (`WAIT_PER_MIN_SAVED` = 6)

| You would wait | It must save more than |
| --- | --- |
| 30 min | 5 min |
| 1 h | 10 min |
| 2 h | 20 min |
| 3 h | 30 min |
| 4 h | 40 min |

At exactly break-even the soonest slot wins. A higher ratio makes the advice more patient (more
waiting is accepted per minute saved), and a lower one makes it more eager to go now. Both knobs
are env vars on forecast-api: `WAIT_PER_MIN_SAVED` (default 6) and `GOOD_ENOUGH_MIN` (default 30,
the top of the "good time to cross" band in the LLM prompt).

## Scenarios

Leave-home slots every 30 min from 15:00 SGT, page opened at 15:00. "Old" is the rule this
replaces: the earliest 1-hour run in the fastest quarter of slots, else the quickest hour, with the
span's mean as the number.

| # | Situation | Slots from 15:00 (min) | Old card | New card | Why |
| --- | --- | --- | --- | --- | --- |
| A | **The complaint**: flat for 3 h, then slightly better | 32, 32, 32, 32, 32, 32, 29, 29, 29 | 6:00-7:30 PM, 29 min | **Now - 6:00 PM, 32 min** (`soonest`) | 18:00 saves 3 min for 180 min of waiting; it would need more than 30. Score now 32 vs 18:00 at 29 + 30 = 59. |
| B | Break-even: 30 min wait for exactly 5 min | 38, 33, 40, 45 | 3:00-4:00 PM, 36 min | **Now - 3:30 PM, 38 min** (`soonest`) | 38 vs 33 + 5 = 38. A tie goes to now. |
| C | Just worth it: 30 min wait for 5.1 min | 38, 32.9, 40, 45 | 3:00-4:00 PM, 36 min | **3:30-4:00 PM, 33 min** (`worth_the_wait`) | 38 vs 32.9 + 5 = 37.9. |
| D | Good enough now, much better later | 28, 22, 18, 17 | 4:00-5:00 PM, 18 min | **Now - 5:00 PM, 28 min** (`good_enough`) | 28 <= 30, so go. Every later slot is also <= 30, so the span runs to 5 PM. |
| E | Jam now, good enough in 30 min, even better after | 45, 29, 14, 14 | 4:00-5:00 PM, 14 min | **3:30-5:00 PM, 29 min** (`good_enough`) | 15:30 is the first slot <= 30, so take it. The card does not wait an extra 30 min for 14. |
| F | Jam now, clears in an hour | 60, 55, 35, 34, 40 | 4:00-5:00 PM, 35 min | **4:00-5:00 PM, 35 min** (`worth_the_wait`) | 16:00 saves 25 min for 60 min of waiting (needs 10). 16:30 at 34 is within 2 min, so the span includes it. |
| G | Big jam, relief in 3 h | 70 x6, 35, 35 | 6:00-7:00 PM, 35 min | **6:00-7:00 PM, 35 min** (`worth_the_wait`) | Saves 35 min for 180 min (needs 30). Score 70 vs 35 + 30 = 65. |
| H | Bad jam, relief in 3 h, not enough | 50 x6, 25, 25 | 6:00-7:00 PM, 25 min | **Now - 6:00 PM, 50 min** (`soonest`) | Saves 25 min for 180 min (needs 30). Score 50 vs 25 + 30 = 55. Step 1 skips 25 because the soonest slot beats it in step 2. |
| I | Getting worse | 30.5, 35, 45, 55 | 3:00-4:00 PM, 33 min | **Now - 3:30 PM, 31 min** (`soonest`) | Nothing later is faster. 30.5 is just above good enough. |
| J | Smooth all afternoon | 25, 20, 18, 22, 29, 31 | 3:30-4:30 PM, 19 min | **Now - 5:30 PM, 25 min** (`good_enough`) | Go now. The span runs while slots stay <= 30 and ends before 17:30 (31). |
| K | Small dip soon, relief late | 40, 36, 48, 55, 50, 30 | 3:00-4:00 PM, 38 min | **Now - 3:30 PM, 40 min** (`soonest`) | 15:30 saves 4 (needs 5). 17:30 at 30 saves 10 for 150 min (needs 25). |

### Live forecasts, 13 Nov 2026, page opened 14:57 SGT

The first reachable leave-home slot is 15:10.

| Direction | Slots from 15:10 (min) | Old card | New card | Why |
| --- | --- | --- | --- | --- |
| To Johor | 38.7, 35.3, 39.3, 45.7, 47.1, ... | 3:10-4:40 PM, 38 min | **3:10-3:40 PM, 39 min** | 15:40 saves 3.4 min for 30 min (needs 5). |
| To Singapore | 35.6, 44.8, 50.5, 49.6, 47.3, 43.6, 36.9, 31.9, 28.5 | 6:40-7:40 PM, 30 min | **3:10-3:40 PM, 36 min** | The best later slot, 19:10 at 28.5, saves 7.1 min for 240 min (needs 40). |

## Judgement calls to revisit

- **H**: a 50-minute "bad jam" now beats 25 min in 3 hours at ratio 6. If that feels wrong, raise
  `WAIT_PER_MIN_SAVED` (at 8, 3 h needs 22.5 min saved, so H would wait). Or add a rule that never
  says "go now" into a slot above 45 min when a good-enough slot exists.
- **D and E**: good enough beats "much better soon". That is the stated product choice: once a
  crossing is good, say go.
- The ratio is the same at every hour of the day. It does not know that a 3-hour wait at 5 PM costs
  your evening.
