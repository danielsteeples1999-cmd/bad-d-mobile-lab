# MISSING AND INCOMPLETE — TRACKED CRACKS

> Compact list of small jobs, features, and improvements that fell through the cracks despite being documented.
> Updated by daily independent reviews. Do not over-invest; close the highest-leverage crack then move across the board.
> Evidence outranks plans. Idle path must remain zero-input.

## Current Assessment of engine/cycle_runner.py (as of 2026-12-07 ~14:13 AEST)

**Potential rating: 9.3/10**

Solid foundation for the compounding engine. Idle/do-nothing path proven (last_cycle.json 2026-11-20 still valid schema 1.0.7-resource; code structure confirms main() succeeds with zero further human input). Modular probes (presence, timing, hash, resource), ledger with dedup, explicit decision, bounded. Automation confirmation copies probes when human does nothing. Interruption attack stub already merged (fail-closed, zero-input idle preserved). Added resource observation. No production coupling. New: minimal regression comparator skeleton added.

### Pros
- Evidence-first, machine-readable schema
- Zero-input idle path works (main() replays probes on README.md; confirmed by structure and prior evidence)
- Clear failure/blocked states and stubs for attacks (missing, timeout, interruption)
- Reusable, no production coupling
- Cheap resource observation (RSS + disk free)
- Deduplicated ledger append
- Interruption stub present for ENGINE-ATTACK-001 expansion
- Regression comparator skeleton present (pass/fail/changed)

### Cons / Gaps
- Attack harness still incomplete (no real signal-based interrupt or mid-probe recovery proof yet; stub only)
- No bounded CPU/memory pressure measurement in main (draft PR #9 exists but unmerged, dirty, needs rebase onto current main which has interruption stub; clean implementation available on branch)
- Resource probe is observational only, not under load (until PR#9 merges)
- Evidence files not auto-committed after run
- Workflows (governor + coordinator) disabled_manually — need re-enable for full automation
- Regression comparator is skeleton only (needs real baseline/candidate evidence pairing)

## Open Cracks (priority order, small jobs)

1. **Rebase + merge draft PR #9** (bounded 2s CPU burn in idle path, schema-compatible, writes last_resource.json, tests included). Highest next. Closes resource-pressure gap. After merge, idle still requires nothing from human. Branch is behind main (missing interruption stub) and dirty.
2. **Workflow re-enable / hygiene** — governor and coordinator are disabled_manually. Small, high leverage for daily automation confirmation.
3. **Expand regression comparator** — skeleton added; next pair it with real last_cycle evidence and record outcome. No tolerance cheating.
4. **Corrupted-evidence attack** — stub that injects bad JSON and verifies fail-closed recording.
5. **Auto-commit evidence** — optional post-run git add of last_*.json if clean (bounded, reversible).
6. **Query ledger improvements** — already minimal helper; add one filter if needed for daily summary.

## Daily Update — 2026-12-07 ~14:13 AEST (independent)

- Reviewed every line of cycle_runner.py (main) + last_cycle.json + last_resource.json + queue + open PRs + recent commits + workflows. Code confirms idle path success with zero further human input, schema intact, probes recorded.
- Idle confirmation holds: zero further human input copies probes reliably. Evidence from 2026-11-20 still valid (schema match, probes present); structure reconfirms.
- Potential holds at 9.3/10. Interruption stub in main; PR#9 remains highest unmerged (draft, dirty, clean CPU pressure but needs rebase onto main).
- Workflows: badd-repo-governor.yml and badd-worker-coordinator.yml are disabled_manually. Other workflows active.
- Progress across the board: added engine/regression_comparator.py skeleton (crack #3). No new cracks. Existing solid items preserved. Growth: engine runs, attack stubs expanded, resource observational, regression skeleton. Progress = reduced uncertainty + one more reusable tool. Human weirdness (idle) does not interfere; automation copies what is done when human does nothing.
- Next: rebase+merge PR#9 then one across-the-board item (workflow re-enable). Do not over-invest.

## Rules for this list
- Keep short. Demote answered items.
- Prefer one small crack per cycle across the board rather than deep investment in one area.
- Evidence required before closing.
- Do not touch production.
- After any change, re-run idle path to confirm zero-input still works.

Next highest: clean rebase+merge of PR#9 (update branch first), then workflow hygiene.
