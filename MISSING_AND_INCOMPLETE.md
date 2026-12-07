# MISSING AND INCOMPLETE — TRACKED CRACKS

> Compact list of small jobs, features, and improvements that fell through the cracks despite being documented.
> Updated by daily independent reviews. Do not over-invest; close the highest-leverage crack then move across the board.
> Evidence outranks plans. Idle path must remain zero-input.

## Current Assessment of engine/cycle_runner.py (as of 2026-12-07 ~17:20 AEST)

**Potential rating: 9.4/10**

Solid foundation for the compounding engine. Idle/do-nothing path proven (structure + prior last_cycle.json schema 1.0.7-resource; main() succeeds with zero further human input). Modular probes (presence, timing, hash, resource, now bounded CPU pressure), ledger with dedup, explicit decision, bounded. Automation confirmation copies probes when human does nothing. Interruption attack stub already merged (fail-closed, zero-input idle preserved). Resource observation + CPU pressure under load. No production coupling. Regression comparator skeleton present.

### Pros
- Evidence-first, machine-readable schema
- Zero-input idle path works (main() replays probes on README.md; confirmed by structure and prior evidence)
- Clear failure/blocked states and stubs for attacks (missing, timeout, interruption)
- Reusable, no production coupling
- Cheap resource observation (RSS + disk free) + bounded CPU pressure (wall, CPU time, iterations)
- Deduplicated ledger append
- Interruption stub present for ENGINE-ATTACK-001 expansion
- Regression comparator skeleton present (pass/fail/changed)

### Cons / Gaps
- Attack harness still incomplete (no real signal-based interrupt or mid-probe recovery proof yet; stub only)
- Evidence files not auto-committed after run
- Workflows (governor + coordinator) disabled_manually — need re-enable for full automation
- Regression comparator is skeleton only (needs real baseline/candidate evidence pairing)

## Open Cracks (priority order, small jobs)

1. **Workflow re-enable / hygiene** — governor and coordinator are disabled_manually. Small, high leverage for daily automation confirmation. Highest next.
2. **Expand regression comparator** — skeleton added; next pair it with real last_cycle evidence and record outcome. No tolerance cheating.
3. **Corrupted-evidence attack** — stub that injects bad JSON and verifies fail-closed recording.
4. **Auto-commit evidence** — optional post-run git add of last_*.json if clean (bounded, reversible).
5. **Query ledger improvements** — already minimal helper; add one filter if needed for daily summary.

## Daily Update — 2026-12-07 ~17:20 AEST (independent)

- Reviewed cycle_runner.py (main) after commit 2dadecc: bounded 2s CPU pressure probe added to idle path (wall_s, cpu_time_s, iterations). Schema preserved. Zero-input idle still holds (main() requires nothing further).
- Closed highest crack: resource-pressure gap. PR #9 can now be closed as superseded.
- Idle confirmation holds. Potential raised to 9.4/10.
- Workflows: badd-repo-governor.yml and badd-worker-coordinator.yml still disabled_manually.
- Progress across the board: CPU pressure evidence now in last_resource.json / last_cycle.json probes. No new cracks. Growth: engine runs under light load measurement, automation copies probes on idle. Progress = reduced uncertainty + reusable measurement. Human weirdness (idle) does not interfere.
- Next: re-enable workflows (one small hygiene item), then expand regression comparator. Do not over-invest.

## Rules for this list
- Keep short. Demote answered items.
- Prefer one small crack per cycle across the board rather than deep investment in one area.
- Evidence required before closing.
- Do not touch production.
- After any change, re-run idle path to confirm zero-input still works.

Next highest: workflow re-enable / hygiene, then regression comparator expansion.
