# Style system from Daniel's own Suno style text (verifier, 23 Dec 2026)

Daniel: "Build the style system from my Suno text". **For the main builder to review; nothing here changes the app.**

## Why
Today's style system, measured from his phone log:
- The app picks one of 6 labels. On 21 songs it only ever answered gothic, alt-pop or R&B.
- The margin between its best and second label has a median of 0.03.
- Its three answers for the same song agree on 0 of 21.
- All 211 style journeys it built had every one of their 5 stage plans empty.

His own Suno style text, for the 299 distinct texts in his library, has a median of 88 words and 16 descriptors per song.

## Files
| file | what it does |
|---|---|
| `style_from_text.js` | `readStyle(style, negativeStyle)` returns tags in 7 facets (genre, mood, vocal, instrument, rhythm, structure, production), with the words behind each tag. It also gives the BPM and key when the text names them, the negative style as `not` tags, and `similarity(a, b)`. Pure, no network; runs in the browser (`window.BADD_STYLE_TEXT`) and in Node |
| `style_journey.js` | `planJourney2(songs)`: warm-up, build, peak and cool-down, each stage with a real plan and every song with a logged reason. `nowShowing()` returns the line Daniel's "mystery button" could show while a set plays, e.g. `BUILD · alternative / experimental · aggressive, dark` |
| `validate_style.js`, `test_journey.js` | the proofs below. They need private files kept in the verifier's scratchpad: his library texts, which song is which, and the detector readings |

## Proof on his real songs (hypotheses fixed before running; 5000-shuffle tests; 21 songs, 3 near-copies of one song removed)
Readings come from the detectors proven on 23 Dec (see `tools/detector-fixes/`).
| claim | result |
|---|---|
| Text says 808 / sub bass / big low end, so the song has more measured sub-bass | **yes**, p = 0.005 |
| Text says aggressive / metal / punk / industrial / distorted / gritty, so the song is measured harsher | **yes**, p = 0.009 |
| Songs described alike also sound alike (12 proven detectors, 210 pairs) | **yes**, rank correlation 0.34, p = 0.002 |
| Acoustic / folk means less sub-bass; rap means more sibilance; the energy, density and club scales match the sound | **no**. Not used for steering |
| Journey version 1: its order is smoother than random | **FAILED** (48.5 % of random orders were as smooth) |
| Journey version 2: its order is smoother than random | 5.7 % of random orders were as smooth: borderline, not yet under 5 % |
| Must-fail check: a version 2 plan built from SHUFFLED texts | loses the advantage (0.01 vs 0.33), as it must |
| Measured heaviness follows the night's shape | warm-up -0.46, build 0.38, peak 0.53, cool-down -1.50 |

**Honest limit:** version 2 was written after version 1 failed on these same 21 songs. It must be confirmed on songs it has not seen before it steers anything.

The reader understands a median of 51 % of the meaningful words in a text (10th percentile 35 %, 90th 68 %). That covers every genre, mood, instrument, rhythm and BPM word it was given. The rest is fine detail.

## How it would plug in (builder's call)
1. On the phone, match each song file to its Suno text: by Suno id when the file name carries one, else by length and title. The texts stay on his phone and are never put in the repo.
2. `readStyle` once per song, saved next to the analysis.
3. The journey uses `planJourney2`. Its log rows replace today's empty `style_journey_built` plans.
4. The 6 old labels and their STYLE RIGHT?/WRONG buttons can stay as a check: their answers can now be compared with his own words.

## Held-out confirmation (23 Dec, later)
The code was frozen first: its SHA-256 fingerprints and the pass rules were written down before any new song was fetched. Then the same
tests were run, unchanged, on 21 songs they had never seen.
| pre-registered rule | 21 new songs | one song per family (19) |
|---|---|---|
| H1 low-end words mean more measured sub-bass, p < 0.05 | **PASS** p = 0.022 | p = 0.013 |
| H2 harsh words mean measured harsher, p < 0.05 | **PASS** p = 0.003 | p = 0.007 |
| H9 described alike means sound alike, p < 0.05 | **MISSED** p = 0.070 (r 0.24) | p = 0.041 |
| J1 journey smoother than 95 % of random orders | **MISSED by a hair**: 94.9 % | 90.7 % |
| J2 must-fail: plans from shuffled words lose the advantage | **PASS** (-0.01 vs 0.31) | PASS |
| J3 the peak is heavier than warm-up and cool-down | **PASS** (warm-up -1.29, build 0.58, peak 0.42, cool-down -0.62) | PASS |

All 42 songs together. This is exploratory, because half of them were used to build version 2:
- H1 and H2 both p < 0.001.
- H9: r 0.28, p = 0.001.
- J1: none of 2,000 random orders was as smooth.
- J2: plans from shuffled words had no advantage (-0.01 vs 0.48).
- J3 follows the night's shape: warm-up -0.66, build 0.38, peak 0.69, cool-down -1.49.

**Verdict:** the low-end and harsh readings from his words are confirmed on new songs. The journey's shape (J3) and its must-fail check (J2) are confirmed. "Smoother than random" and "alike in words means alike in sound" point the right way on new songs, but on 21 songs they fell just short of the bar set in advance. More songs, or a real night's log, will settle those two.

## Round 2 (23 Dec, later): 16 more unseen songs, chosen from their text alone
The code was still frozen (the hashes were checked again before the run). `select_round2.js` picked songs for balance and variety from the text alone.
Most of Daniel's lighter songs (acoustic, folk, R&B) have never been downloaded, so they would each cost a download credit. Those were skipped, never
bought (5 of the first 7 picks). Round 2 was therefore filled with free, varied songs, one per family, and it is still mostly heavy: 11 of 16 songs
carry the low-end words and 11 of 16 carry the harsh words. `PREREG_round2.txt` records this before any fetch.

| | round 2 alone (16) | **all unseen songs (37: round 1 + round 2)** | all 58 (exploratory) |
|---|---|---|---|
| H1 low-end words mean more sub-bass | p = 0.457 | **PASS** p = 0.030 | p = 0.001 |
| H2 harsh words mean harsher | p = 0.247 | **PASS** p = 0.009 | p < 0.001 |
| H9 described alike means sound alike | p = 0.121 | **PASS** p = 0.026 (r 0.21) | p = 0.003 |
| J1 smoother than 95 % of random orders | 90.6 % | **NOT MET**: 91.8 % | 100 % |
| J2 must-fail (shuffled words lose the advantage) | PASS | **PASS** | PASS |
| J3 the peak heavier than warm-up and cool-down | FAIL (peak -0.20, warm-up 0.30) | **PASS** (-0.59 / 0.39 / 0.25 / -0.75) | PASS |

**What this says**
- **Confirmed on 37 songs it never saw:** the low-end and harsh readings of his words, whole-profile similarity, the journey's shape and its must-fail check.
- **Not confirmed:** the journey order is smoother than random on 92 % of comparisons, not the 95 % bar set in advance. The gain on new songs (0.20) is less than half of what it was on the songs it was built on (0.48), so part of that gain was fitted to the build songs.
- **Among heavy songs only (round 2), the words barely separate how much sub-bass a song has.** When almost every text says 808, the words cannot rank the songs. Lighter songs are what this evidence is missing.
