# A60 verification (verifier: Claude), 8 Dec 2026

Build tested: A60 `3d4c22e5d2c5` (customer copy `bcb0c56424fe`), commit `8a704539` of `bad_d_meomory`, clean checkout, re-run by the verifier.
New in A60: **STYLE DNA labels** (switch `styleDnaLab`) and **detector pack 5** (switch `detPackLab`), both prototype only, both log or label only.

## Verdict in one paragraph
The builder's claims hold: every probe I re-ran passes, the customer copy cannot switch the new features on, and the detectors read the made-up songs right.
But STYLE DNA has **one serious flaw and four smaller ones that the builder's probe does not test**: when the phone is full, SAVE looks as if it worked and the label is lost without a word. All five are confirmed in a real browser or by running the code, and each has a test now (the Cue test array in this folder).

## What I re-ran and what it said
| Check | Result |
|---|---|
| Build ids in the files (`3d4c22e5d2c5`, `bcb0c56424fe`) | match, once each |
| Customer copy: saved settings that try to turn STYLE DNA and the detector pack ON | both stay OFF (start-up code run for real; browser probe V4 too) |
| STYLE DNA probe `dna_1` (S1 to S8, C, E) | PASS |
| Same probe on A59 (must fail) | fails as it must |
| Detector probe `det_1`, packs 1 to 5, in the app | PASS, worst song 912 ms (limit 1500; builder saw 1019) |
| Same probe on A58 (must fail) | fails as it must |
| Node score cards, pack 5 | ALL PASS |
| Node score cards, packs 1 to 4 | ALL PASS |
| Packs 1 to 4, same numbers as before (Node) | 0 changed of 19,115 fields |
| Packs 1 to 4, same numbers in the app, A58 to A60 | 0 changed of 17,072 fields |
| `note_1` (note taps) | PASS |
| Carried probes, on a quiet machine, one after another: a54 17/17, a53 15/15, a52 10/10, auto-weird 16/16 | all PASS (the builder's own sweep had failed a54 B4 to B7 because the probe pressed PLAY before the song loaded; on a quiet run it passes, which matches their explanation) |
| Browser probe on A59 (must fail) | reports PROBLEM V1 and PROBLEM V2/V3/V5/V6/V7 (no STYLE DNA button), as it must |

## New findings (not tested by the builder's probes)
| # | Finding | How sure | How bad | Test that catches it |
|---|---|---|---|---|
| F1 | **A save on a full phone is silently lost.** SAVE closes the sheet as if it worked, the new label is not stored, nothing is said. The code ignores the answer of its own write (`dnaWrite` returns false) and still writes the decision row `style_dna`, so the record says "labelled" when it is not. | Confirmed: Node (T06, T06b) and a real browser with the phone really full (V2) | **Serious**: Daniel's time is lost, and the learner would train on wrong data | `a60_bot_suite.cjs` T06, T06b; probe V2 |
| F2 | **More than 8 styles are silently cut to 8.** The sheet lets a person pick 10; `r.fam = fam.slice(0, 8)` keeps 8; the deck shows 8; no message. | Confirmed: T05, V3 | Medium (a hybrid song may have more than 8 styles; the 9th and 10th vanish) | T05, V3 |
| F3 | **SWITCH-UP records duplicates and drops marks quietly.** Two taps 0.06 s apart make two marks (V6: closest two marks 0 s apart). After 64 marks the oldest are dropped; the screen says "64 switch-ups marked" after 70 taps. The SWITCH-UPS reading counts these marks, so duplicates inflate it. | Confirmed: T07d, T07c, V6 | Medium | T07d, T07c, V6 |
| F4 | **The once-a-second repaint grows with the square of the library.** Measured on a desktop browser: 0.4% of a core at 200 songs, 2.4% at 500, 4.9% at 1,000, 20% at 2,000. A phone is likely several times slower (my assumption, not measured). | Confirmed on desktop; the phone figure is an estimate | Low to medium: fine up to a few hundred songs, a battery and smoothness problem above about 1,000 | probe V8 |
| F5 | **A renamed copy of a song does not keep its label** (a label is filed under fingerprint + file name). | Confirmed (V5) | Low; partly a design choice (two songs can share a name) | V5 |
| F6 | **Escape does not close the sheet**; no keyboard handling at all. | Confirmed (V7) | Low (phones have no Escape key; matters on a tablet with a keyboard) | V7 |
| F7 | **What leaves the phone** when a label is saved: the song's FILE NAME and the typed Suno words go in the decision row. | Fact (T12) | Information: tell Daniel | T12 |

## Worries I checked and ruled out
- **Early label lost?** I suspected a label made the moment the song loads would be filed under a key that changes once the song is analysed. It is not: the library entry already carries the fingerprint when the button turns on (V1).
- **Hostile song name or Suno text?** The escaper blocks `<`, `>`, `"` and `'` (T09); the sheet builds HTML in one place and the song name goes through it.
- **Customer copy?** Forced off by the start-up list, and by running that start-up code (T02, T02b), and in a real browser (V4).
- **Old style picks?** The six styles the app already knew are all in the list of 28 (T11b).

## Smallest fixes (the builder decides)
- F1: check `dnaWrite(o)`; if it fails, `return false` BEFORE the decision row and show "Could not save: the phone is full".
- F2: allow all 28, or stop the person at the limit in the sheet with a message.
- F3: ignore a tap less than 0.5 s after the last mark; tell the person when the 64 limit is reached.
- F4: build a lookup table of the library once per repaint and repaint only when something changed.
- F5 and F6: decide with Daniel (F5), add an Escape handler (F6).
A fixed copy with F1, F2 and F3 repaired passes all 18 suite checks (`a60_bot_suite.cjs` on the verifier's variant), so the tests can be satisfied.

## Files in this folder
- `a60_bot_suite.cjs`: the Node-only suite (no browser). `node a60_bot_suite.cjs --build <A60.html> --customer <customer.html> --id <id> --out result.json`.
- `a60_verifier_probe.cjs`: the browser probe (Playwright + Chromium), checks V1 to V8.
- `CUE_TEST_CARDS_A60.md` and `cards.json`: the job cards for the Cue bots, in plain words. `make_cards.py` writes both from one list.
- `verifier_probe_A60_result.json`: the probe's answers on A60.

## How I know the tests are good (tested the tests)
- On the OLDER build A59 (no STYLE DNA) the suite FAILS T01, T02c and T03, as it must.
- On a customer copy with `styleDnaLab` removed from the forced-off list it FAILS T02 and T02b.
- On a copy with a broken escaper it FAILS T09; with `trap` renamed it FAILS T10 and T11b.
- On a copy with F1, F2 and F3 repaired it passes 18 of 18.
- Run twice, the suite writes identical `result.json` files (no dates, paths or times in them).
- I followed every Node card exactly as written, copy-pasting only what the card says: each command worked and printed what the card promises.
- Two of my own probe lines were wrong at first (a false OK on the full-phone check, a crash on the customer check). Both were found and fixed before the numbers above.
