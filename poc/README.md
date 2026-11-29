# poc/ — detector proofs of concept (DETECTOR-POC-001)

Five small detectors, each tested on a **synthetic** signal whose answer is known in advance. No song audio, no app code.

Run: `python3 poc/detectors_poc.py --self-test` (exit 0 = PASS)

| Detector | Idea ID | What it measures |
|---|---|---|
| `true_peak_dbtp` | LDN-TRUE-PEAK | inter-sample peak (4x oversampled) |
| `mono_collapse_db` | idea 6 | level lost when a stereo mix sums to mono |
| `pitch_shift_cents` | idea 8 | pitch change measured from audio |
| `hf_drift_per_10min` | idea 2 | top-end trend over a long set (fatigue) |
| `find_stalls` | idea 10 | audio/timer stalls from block timestamps |

Limits, stated plainly:
- Tested on synthetic signals only. Not yet checked against real music, so thresholds are not calibrated.
- The self-test expectations were set before the run. Three first-draft failures were my own test-writing mistakes (one wrong expected value, one wrong count, one too-weak test signal), fixed without changing the detectors.
