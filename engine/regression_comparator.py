#!/usr/bin/env python3
"""
ENGINE-REGRESSION-001 — Minimal Baseline vs Candidate Comparator

Small skeleton for tracked crack. Compares two evidence JSON files (or dicts).
States: pass (identical key metrics), fail (regression detected), changed (non-critical diff).
No tolerance cheating. Evidence-first. Does not touch production or idle path.

Usage: python engine/regression_comparator.py baseline.json candidate.json
"""

import json
import sys
from typing import Any, Dict

def compare(baseline: Dict[str, Any], candidate: Dict[str, Any]) -> Dict[str, Any]:
    """Minimal comparison on status, duration, probes presence."""
    result = {"status": "pass", "details": [], "schema": "1.0.0-reg"}
    if baseline.get("status") != candidate.get("status"):
        result["status"] = "fail"
        result["details"].append(f"status mismatch: {baseline.get('status')} -> {candidate.get('status')}")
    # Simple duration check (no tolerance)
    b_dur = baseline.get("duration_s", 0)
    c_dur = candidate.get("duration_s", 0)
    if abs(b_dur - c_dur) > 0.5:  # hard bound, not soft tolerance
        result["status"] = "changed" if result["status"] == "pass" else result["status"]
        result["details"].append(f"duration changed: {b_dur} -> {c_dur}")
    # Probe keys
    b_probes = set(baseline.get("probes", {}).keys())
    c_probes = set(candidate.get("probes", {}).keys())
    if b_probes != c_probes:
        result["status"] = "changed" if result["status"] == "pass" else "fail"
        result["details"].append(f"probe keys diff: {b_probes ^ c_probes}")
    if not result["details"]:
        result["details"].append("identical on checked fields")
    return result

def main():
    if len(sys.argv) != 3:
        print("Usage: python regression_comparator.py baseline.json candidate.json")
        sys.exit(1)
    with open(sys.argv[1]) as f:
        base = json.load(f)
    with open(sys.argv[2]) as f:
        cand = json.load(f)
    out = compare(base, cand)
    print(json.dumps(out, indent=2))
    # Write evidence
    with open("engine/last_regression.json", "w") as f:
        json.dump(out, f, indent=2)

if __name__ == "__main__":
    main()
