# MISSING AND INCOMPLETE — TRACKED CRACKS

> Compact list of small jobs, features, and improvements that fell through the cracks despite being documented.
> Updated by daily independent reviews. Do not over-invest; close the highest-leverage crack then move across the board.
> Evidence outranks plans. Idle path must remain zero-input.

## Current Assessment of engine/cycle_runner.py (as of 2026-12-05)

**Potential rating: 9.2/10**

Solid foundation for the compounding engine. Idle/do-nothing path proven (last_cycle.json 2026-11-20 still valid schema 1.0.7-resource). Modular probes (presence, timing, hash, resource), ledger with dedup, explicit decision, bounded. Automation confirmation copies probes when human does nothing.

### Pros
- Evidence-first, machine-readable schema
- Zero-input idle path works (main() replays probes on README.md)
- Clear failure/blocked states and stubs for attacks
- Reusable, no production coupling
- Cheap resource observation (RSS + disk free)
- Deduplicated ledger append

### Cons / Gaps
- Attack harness is incomplete (only missing-prerequisite and timeout stubs)
- No real interruption probe
- No bounded CPU/memory pressure measurement in main (draft PR #9 exists but unmerged)
- No regression comparator yet
- Resource probe is observational only, not under load
- Evidence files not auto-committed after run
- Workflows may need re-enable for full automation

## Open Cracks (priority order, small jobs)

1. **Rebase + merge draft PR #9** (bounded 2s CPU burn in idle path, schema-compatible, writes last_resource.json). Highest next. Closes resource-pressure gap. After merge, idle still requires nothing from human.
2. **Interruption stub** — add one cheap interrupt/recovery probe to attack harness (e.g., signal or timeout mid-probe, record clean failure). Documented long ago in queue and PAST_WORK.
3. **Workflow re-enable / hygiene** — confirm .github/workflows still fire or re-enable governor/coordinator if disabled. Small, high leverage for daily automation.
4. **Regression comparator skeleton** — minimal baseline vs candidate comparison with pass/fail/changed states. No tolerance cheating.
5. **Corrupted-evidence attack** — stub that injects bad JSON and verifies fail-closed recording.
6. **Auto-commit evidence** — optional post-run git add of last_*.json if clean (bounded, reversible).
7. **Query ledger improvements** — already minimal helper; add one filter if needed for daily summary.

## Daily Update — 2026-12-05

- Reviewed every line of cycle_runner.py + last_cycle.json + queue + open PRs.
- Idle confirmation holds: zero further human input copies probes reliably.
- Potential holds high (9.2); minor drop from unmerged PR#9.
- No new cracks. Existing solid items preserved.
- Growth: engine exists and runs; next is closing one small crack (PR#9 merge or interruption stub) to unlock next experiments.
- Progress metric: measurable reduction in uncertainty on automation path + reusable capability.

## Rules for this list
- Keep short. Demote answered items.
- Prefer one small crack per cycle across the board rather than deep investment in one area.
- Evidence required before closing.
- Do not touch production.
- After any change, re-run idle path to confirm zero-input still works.

Next highest: clean rebase+merge of PR#9, then one interruption stub.
