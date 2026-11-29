#!/usr/bin/env python3
"""DETECTOR-POC-001: five small detector proofs of concept, each tested on a SYNTHETIC signal with a known answer.

No song audio, no app code. Each detector is a plain function. Run the self-test:

    python3 poc/detectors_poc.py

Detectors (backlog / idea IDs in brackets):
  1. true_peak_dbtp        [LDN-TRUE-PEAK]  inter-sample peak via 4x oversampling
  2. mono_collapse_db      [idea 6]         how much level is lost when a stereo mix is summed to mono
  3. pitch_shift_cents     [idea 8]         pitch change measured from audio, not assumed from the rate
  4. hf_drift_per_10min    [idea 2]         long-set top-end trend (ear fatigue)
  5. find_stalls           [idea 10]        audio/timer stalls from block timestamps (underrun)
"""
import sys
import numpy as np
from scipy.signal import resample_poly, butter, sosfilt

FS = 48000


def true_peak_dbtp(x, oversample=4):
    """Peak of the signal after 4x oversampling, in dBTP. Catches inter-sample peaks the sample peak misses."""
    y = resample_poly(np.asarray(x, dtype=float), oversample, 1)
    return 20 * np.log10(max(np.max(np.abs(y)), 1e-12))


def sample_peak_dbfs(x):
    return 20 * np.log10(max(np.max(np.abs(np.asarray(x, dtype=float))), 1e-12))


def mono_collapse_db(left, right):
    """Level change when L and R are summed to mono, versus the average of the two channels' RMS.
    0 dB = no loss. Strongly negative = the mix cancels in mono (phone speaker, Bluetooth mono)."""
    l, r = np.asarray(left, float), np.asarray(right, float)
    mono = 0.5 * (l + r)
    avg_rms = 0.5 * (np.sqrt(np.mean(l * l)) + np.sqrt(np.mean(r * r)))
    mono_rms = np.sqrt(np.mean(mono * mono))
    return 20 * np.log10(max(mono_rms, 1e-12) / max(avg_rms, 1e-12))


def pitch_shift_cents(x, fs, f_expected):
    """Measured frequency of the strongest partial near f_expected, in cents relative to f_expected.
    Uses a Hann window and parabolic interpolation of the FFT peak."""
    x = np.asarray(x, float) * np.hanning(len(x))
    n = (1 << int(np.ceil(np.log2(len(x))))) * 4
    spec = np.abs(np.fft.rfft(x, n))
    freqs = np.fft.rfftfreq(n, 1 / fs)
    band = (freqs > f_expected * 0.8) & (freqs < f_expected * 1.2)
    k = np.argmax(np.where(band, spec, 0))
    a, b, c = spec[k - 1], spec[k], spec[k + 1]
    delta = 0.5 * (a - c) / (a - 2 * b + c) if (a - 2 * b + c) != 0 else 0.0
    f_meas = freqs[k] + delta * (freqs[1] - freqs[0])
    return 1200 * np.log2(f_meas / f_expected)


def hf_drift_per_10min(x, fs, window_s=30.0, hf_hz=4000.0):
    """Trend of high-frequency share (above hf_hz) across the whole signal, in share points per 10 minutes.
    Positive = top end is growing over time (listening fatigue risk)."""
    x = np.asarray(x, float)
    sos_hi = butter(4, hf_hz, btype="highpass", fs=fs, output="sos")
    hi = sosfilt(sos_hi, x)
    w = int(window_s * fs)
    n = len(x) // w
    shares = np.array([np.sum(hi[i * w:(i + 1) * w] ** 2) / max(np.sum(x[i * w:(i + 1) * w] ** 2), 1e-12) for i in range(n)])
    t_min = (np.arange(n) + 0.5) * window_s / 60.0
    slope = np.polyfit(t_min, shares, 1)[0]  # share per minute
    return slope * 10.0


def find_stalls(block_times_s, expected_period_s, tolerance=2.5):
    """Gaps between audio block callbacks longer than tolerance x the expected period. Returns (time_s, gap_ms)."""
    t = np.asarray(block_times_s, float)
    gaps = np.diff(t)
    bad = np.where(gaps > tolerance * expected_period_s)[0]
    return [(round(float(t[i + 1]), 3), round(float(gaps[i] * 1000), 1)) for i in bad]


# ---------------------------------------------------------------- self-test on synthetic signals with known answers

def _self_test():
    fails, rows = [], []

    def check(name, got, want, tol):
        ok = abs(got - want) <= tol
        rows.append((name, got, want, tol, ok))
        if not ok:
            fails.append(name)

    # 1 true peak: a quarter-rate sine at 45 degrees has sample peaks of 0.707 but a true peak of 1.0.
    n = np.arange(FS)
    s = np.sin(2 * np.pi * (FS / 4) / FS * n + np.pi / 4)
    check("1a sample peak of the 45-degree quarter-rate sine (dBFS)", sample_peak_dbfs(s), -3.01, 0.1)
    check("1b true peak of the same sine (dBTP), must exceed the sample peak", true_peak_dbtp(s), 0.0, 0.25)
    check("1c a plain 1 kHz sine has no inter-sample excess", true_peak_dbtp(np.sin(2 * np.pi * 1000 * n / FS)) - sample_peak_dbfs(np.sin(2 * np.pi * 1000 * n / FS)), 0.0, 0.1)

    # 2 mono collapse: identical channels lose nothing; phase-inverted channels cancel.
    tone = np.sin(2 * np.pi * 220 * n / FS)
    check("2a identical L and R: no mono loss (dB)", mono_collapse_db(tone, tone), 0.0, 0.05)
    collapse = mono_collapse_db(tone, -tone)
    ok2b = collapse < -60.0  # a phase-cancelled mix must be flagged; the exact floor is numerical, not a claim
    rows.append(("2b phase-inverted L and R: mono collapse is flagged (dB, must be below -60)", collapse, -60.0, None, ok2b))
    if not ok2b:
        fails.append("2b")

    # 3 pitch shift measured from audio, for a rate change of 1.05 applied by resampling.
    base = np.sin(2 * np.pi * 440 * np.arange(FS * 4) / FS)
    shifted = resample_poly(base, 100, 105)  # plays 5% faster -> pitch up
    want_cents = 1200 * np.log2(1.05)
    check("3 measured pitch shift for rate 1.05 (cents)", pitch_shift_cents(shifted[:FS * 2], FS, 440 * 1.05), 0.0, 3.0)
    check("3b ...and the measured shift versus 440 Hz is the rate's cents (cents)", pitch_shift_cents(shifted[:FS * 2], FS, 440), want_cents, 3.0)

    # 4 HF drift: a 30-minute signal whose top end grows steadily vs one with a flat top end.
    rng = np.random.default_rng(0)
    t = np.arange(FS * 60 * 30) / FS
    body = 0.3 * np.sin(2 * np.pi * 220 * t)
    hf_noise = rng.standard_normal(len(t))
    grow = np.clip(t / t[-1], 0, 1)
    fading_in = body + 0.10 * grow * np.sin(2 * np.pi * 8000 * t)  # top end grows from 0 to 0.1 over 30 min
    flat = body + 0.02 * np.sin(2 * np.pi * 8000 * t)
    rising = hf_drift_per_10min(fading_in, FS)
    steady = hf_drift_per_10min(flat, FS)
    ok4 = rising > 0.001 and rising > steady + 0.001
    rows.append(("4a rising top end is detected (trend, share pts per 10 min) vs steady", rising, steady, None, ok4))
    if not ok4:
        fails.append("4a")

    # 5 stalls: 11.6 ms blocks with two injected 80 ms and one 300 ms stall.
    period = 512 / FS
    times = np.arange(0, 60, period)
    for at in (12.0, 33.0):
        times[times > at] += 0.08
    times[times > 45.0] += 0.3  # a 300 ms stall after 45 s
    stalls = find_stalls(times, period)
    check("5a stalls found: two 80 ms and one 300 ms, as injected (count)", len(stalls), 3, 0)
    check("5b the 300 ms stall is the largest reported (ms)", max(g for _, g in stalls), 300.0 + period * 1000 - 0.0, 15.0)

    print("DETECTOR-POC-001 self-test")
    for name, got, want, tol, ok in rows:
        tol_s = "" if tol is None else f" +/-{tol}"
        print(f"  {'PASS' if ok else 'FAIL'}  {name}: got {got:.3f}, want {want:.3f}{tol_s}" if isinstance(got, float) else f"  {'PASS' if ok else 'FAIL'}  {name}: got {got}, want {want}{tol_s}")
    print("STATUS:", "PASS" if not fails else "FAIL " + "; ".join(fails))
    return 0 if not fails else 1


if __name__ == "__main__":
    if "--self-test" in sys.argv or len(sys.argv) == 1:
        sys.exit(_self_test())
    print(__doc__)
