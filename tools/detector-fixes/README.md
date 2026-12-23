# Detector fixes for review (verifier, 23 Dec 2026)

Daniel asked for every detector to be confirmed on real music, then for fixes to send to the main builder for review.
**Nothing here changes the app.** It is a patch for the builder to read, test and decide on.

## What is here
| file | what it is |
|---|---|
| `detector_fixes_23dec.patch` | changes to `tools/release/a56_det.js` and `a57_det.js` on `claude/prototype-all-001` (applies cleanly to 78ae33cb) |
| `run_det.cjs` | runs the app's own detector code (packs 1-6, built the way `tools/detectors/score.cjs` builds it) on any real audio file |
| `make_variants.py` | makes 27 copies of a song, each with ONE known change (6 dB of mud, a hi-hat, +25 cents, a 12 % tempo step, a fade ...) |
| `evaluate.py` | scores every detector against those known changes and against Suno's own analysis (tempo, meter, sections) |

No audio, song names or Suno ids are in this folder. The songs and Suno's readings of them stay in the verifier's private scratchpad.

## The four fixes, and what they did on 3 real songs (81 changed copies + MP3 copies + a 2-song join)
| fix | detector | before | after |
|---|---|---|---|
| FIX-TEMPO | RHY-13 tempo changes | 4-9 "changes" in songs Suno reads as steady (octave slips such as 195 -> 96 BPM); a real 12 % step missed on 3 of 3 | 0-1 on steady songs; the real step found on 1 of 3 (still missed on 2) |
| FIX-DRIFT | RHY-06 tempo drift | a 114 -> 127 BPM rise read +2.7 BPM/min, and -3.6 on the same song's MP3 | 5 of 5 checks pass, including the rise and the MP3 copy |
| FIX-REP + FIX-REP2 | STR-08 repetition | the same 30 s played four times read 0 % on 2 of 3 songs | 93 / 50 / 25 %; real choruses still read 0 (Suno re-draws each chorus a little, and the 0.9 match is strict) |
| FIX-BACKBEAT | RHY-12 half-time (gate for pattern, syncopation, fills, swing, tempo check) | no answer on any real song | **still no answer**. Diagnosis: voices and guitars fill the 1-5 kHz snare band, so only 39-54 % of its on-beat hits fall on beats 2 and 4 (50 % is an even spread). The threshold was NOT lowered to make it pass; the snare detector itself needs to tell a drum hit from a sung note |

Lab cards with the patch: packs 1-6 ALL PASS. `same_answers.cjs`: 0 of 1,344 answers changed.
Real-song checks: 173 -> 177 pass before the repetition change; the repetition change adds 2 more.
One new failure to look at: DNA-01 chaos moved more than 15 % between a WAV and its MP3 on one song (it reads the drift and tempo-change results that changed).

## Still broken or silent (not fixed here)
meter, chords, chord changes, drum pattern, syncopation, fills, half-time, swing and tempo check give no answer on real songs.
switch-ups and characters missed two different songs joined at 1:00.

## Re-run
1. `node run_det.cjs <repo> <bpm> song.wav` prints every detector's answer.
2. `python3 make_variants.py song.wav s01 <bpm> var/` makes the changed copies.
3. `run_det.cjs` on each copy, then `python3 evaluate.py`. It needs a private `truth.json` of Suno's readings: the verifier has it.
