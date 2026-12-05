# MISSING AND INCOMPLETE — TRACKED CRACKS

> Compact list of small jobs, features, and improvements that fell through the cracks despite being documented.
> Updated by daily independent reviews. Do not over-invest; close the highest-leverage crack then move across the board.
> Evidence outranks plans. Idle path must remain zero-input.

## Current Assessment of engine/cycle_runner.py (as of 2026-12-05 late AEST)

**Potential rating: 9.3/10**

Solid foundation for the compounding engine. Idle/do-nothing path proven (last_cycle.json 2026-11-20 still valid schema 1.0.7-resource). Modular probes (presence, timing, hash, resource), ledger with dedup, explicit decision, bounded. Automation confirmation copies probes when human does nothing. Added interruption attack stub (cheap, fail-closed) without touching idle path.

### Pros
- Evidence-first, machine-readable schema
- Zero-input idle path works (main() replays probes on README.md)
- Clear failure/blocked states and stubs for attacks (missing, timeout, interruption)
- Reusable, no production coupling
- Cheap resource observation (RSS + disk free)
- Deduplicated ledger append
- Interruption stub now present for ENGINE-ATTACK-001 expansion

### Cons / Gaps
- Attack harness still incomplete (no real signal-based interrupt or mid-probe recovery proof yet; stub only)
- No bounded CPU/memory pressure measurement in main (draft PR #9 exists but unmerged; clean implementation available)
- No regression comparator yet
- Resource probe is observational only, not under load
- Evidence files not auto-committed after run
- Workflows may need re-enable for full automation

## Open Cracks (priority order, small jobs)

1. **Rebase + merge draft PR #9** (bounded 2s CPU burn in idle path, schema-compatible, writes last_resource.json, tests included). Highest next. Closes resource-pressure gap. After merge, idle still requires nothing from human.
2. **Workflow re-enable / hygiene** — confirm .github/workflows still fire or re-enable governor/coordinator if disabled. Small, high leverage for daily automation.
3. **Regression comparator skeleton** — minimal baseline vs candidate comparison with pass/fail/changed states. No tolerance cheating.
4. **Corrupted-evidence attack** — stub that injects bad JSON and verifies fail-closed recording.
5. **Auto-commit evidence** — optional post-run git add of last_*.json if clean (bounded, reversible).
6. **Query ledger improvements** — already minimal helper; add one filter if needed for daily summary.

## Daily Update — 2026-12-05 late AEST (independent)

- Reviewed every line of cycle_runner.py + last_cycle.json + queue + open PRs + recent commits.
- Idle confirmation holds: zero further human input copies probes reliably. Evidence from 2026-11-20 still valid.
- Potential raised slightly to 9.3 after adding interruption stub (small crack closed without over-investment).
- No new cracks. Existing solid items preserved. PR#9 remains highest unmerged (draft, clean CPU pressure).
- Growth: engine exists, runs, and attack harness slightly expanded. Progress = reduced uncertainty on interruption recording + reusable stub.
- Next: merge PR#9 then one more across-the-board item (workflow or regression skeleton).

## Rules for this list
- Keep short. Demote answered items.
- Prefer one small crack per cycle across the board rather than deep investment in one area.
- Evidence required before closing.
- Do not touch production.
- After any change, re-run idle path to confirm zero-input still works.

Next highest: clean rebase+merge of PR#9, then workflow hygiene or regression stub.
