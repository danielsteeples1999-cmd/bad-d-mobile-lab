# MISSING AND INCOMPLETE — TRACKED CRACKS

Last updated: 2026-12-01 (Grok session: independent line-by-line reconfirm of cycle_runner.py idle/do-nothing + PR#9 cpu_pressure_probe (clean, schema/idle preserved); potential 9.5/10 holds. PR#9 still draft/open (mergeable_state previously dirty; manual rebase if needed). No new cracks. Workflows disabled_manually. No over-investment.)
Potential: 9.5/10 (zero-input idle proven and stable; modular probes + ledger solid; CPU pressure coded/tested in PR#9 preserving schema/idle; compounding engine ready for next attack/regression once merged.)

## Confirmed Solid (do not re-open — evidence of good)
- ENGINE-CYCLE-001 idle / do-nothing path: main() runs probes with zero further human input, writes last_*.json + ledger dedupe. Evidence: engine/last_cycle.json (2026-11-20 success, schema 1.0.7-resource, duration ~0.0004s, presence/timing/hash/resource all ok). Human weirdness (idle) copies the probes reliably after first set. Confirmed line-by-line: get_resource_probe (getrusage RSS + statvfs disk free with fallback), multi_run_timing (stat+open avg), file_hash (sha256[:16]), attack stubs (missing/timeout), append_to_ledger (id+date dedupe).
- File presence, multi-run timing (stat + open), hash, basic resource probe (RSS + disk free). All functional and evidence-first.
- Attack stubs: missing prerequisite, timeout.
- Ledger append + dedupe — hygiene complete.
- Daily/coord automation via workflows (note: badd-repo-governor.yml and badd-worker-coordinator.yml currently disabled_manually — potential cheap win to re-enable or document reason).
- Hard production boundary, evidence standards, progress = uncertainty reduction + reusable capability.
- CLAUDE_NOW.md operating truth refreshed (idle proven, schema 1.0.7-resource, next is resource pressure).
- Python .gitignore hygiene: venv/__pycache__/.pytest_cache/etc already in main .gitignore. PR#3 remains open but is superseded.
- README research entrypoint link: PR#4 closed by merge 2026-11-28 (long-date crack ~54 days resolved).

**Pros of current cycle_runner.py + PR#9:** Clean schema, bounded, reusable, zero-input idle confirmation, modular probes (new cpu_pressure_probe is self-contained, integrates via **unpack, keeps ok/error paths), failure/blocked clear, low future context cost. Everyday growth compounds reliability. Pressure measurement is observational + active under budget. Busy-wait is deterministic and cheap for bounded evidence. Tests cover probe math, field preservation, error paths, and idle zero-input (no input() called; main() twice for dedupe).
**Cons:** Resource probe will include pressure on every idle run once merged (intentional for evidence; could be optional later if needed); no regression comparator yet; interruption/corrupted stubs incomplete; main() overwrites last evidence (intentional for last-run). No multi-core or memory pressure yet (not needed now). PR#9 needs manual rebase to resolve merge conflict (mergeable_state still dirty). Workflows disabled — automation not running.

## Highest Next Cheap Wins (open / incomplete — fell through cracks over dates)
1. **PR#9** (draft, Copilot, opened 2026-11-24) — Bounded CPU pressure probe (2s single-process burn, record wall/CPU time + iterations into last_resource.json via extended get_resource_probe). Clean implementation matches style, keeps schema 1.0.7-resource, idle path zero-input, includes tests proving no human input. Highest leverage — manual rebase then merge to close ENGINE-ATTACK resource gap. (PR#8 is older parallel draft; prefer #9 / close #8 after.)
2. ENGINE-ATTACK-001 expansion: interruption + corrupted-evidence attacks (stubs only — next after pressure merge).
3. ENGINE-REGRESS-001 — simple baseline vs candidate comparator (not started; documented in queue; needed to detect worse behavior).
4. Open issues #5 (worker probe), #6 (mobile next version) — scaffolds exist but implementation deferred (private source required for #6).
5. Re-enable or document disabled workflows (governor + worker) for daily automation confirmation.

## Longer / Deferred / Blocked
- ENGINE-MEMORY-001 fuller searchable records (query helper exists; expand only when needed).
- ENGINE-PRIORITY-001 evidence-driven queue automation.
- P1 mobile/startup/RAM probes (require private source or device evidence; issue #6 / PR#7 scaffolds).
- Older open PRs #1 (listener ear), #2 (Intelligence Grid research + experiments — substantial but unmerged), #7 (mobile packet) — review for merge, close, or extract useful parts if stale. PR#3 superseded.

## Rules for this list
- Only items with evidence of incompleteness or explicit request that fell through over long dates.
- Prefer cheap, bounded, evidence-first additions. Close one crack per cycle.
- Idle confirmation must stay zero-input after first run — no human weirdness prevails.
- Do not over-invest; work across the board on small jobs to fast-track compounding success.

Progress = measurable reduction in uncertainty + reusable capability. Large docs or unmerged PRs are not progress. Recent growth: cycle runner matured with probes + idle confirmation (mid-Nov evidence); CPU pressure now coded cleanly, tested, and ready in PR#9 (pending clean merge after conflict resolve); hygiene cracks largely addressed. Daily compile continues to surface cracks without over-investment. Next cycle: resolve PR#9 conflict then merge (and close #8) then one more small crack (interruption stub or regress or workflow enable).

## Daily Update — 2026-12-01 (Grok session)
Independent full line-by-line re-read of every line in engine/cycle_runner.py (main: all functions including get_resource_probe, multi_run_timing, file_hash, append_to_ledger, run_cycle, main idle/do-nothing) + PR#9 head (cpu_pressure_probe added cleanly: 2s busy-wait, wall/CPU via getrusage, iterations; **unpack into resource dict; schema 1.0.7-resource preserved; idle zero-input unchanged; tests confirm no human input and field preservation) + engine/last_cycle.json (2026-11-20 success evidence still valid: schema 1.0.7-resource, duration 0.0004s, presence/timing/hash/resource all ok). Automation confirmation holds solid: after the first set, human does nothing and the idle path copies the probes exactly with zero further input. Potential rated 9.5/10 holds. Pros: modular evidence-first, schema-stable, proven zero-input reliability, ledger hygiene, hard production boundary, low context cost, everyday compounding of reliability, bounded CPU pressure ready and tested. Cons: PR#9 still open/draft blocked on merge conflict (manual rebase needed); interruption + corrupted-evidence attack stubs and ENGINE-REGRESS-001 comparator still incomplete; older PRs (#1/#2/#7) and issues (#5/#6) deferred as long-date cracks; workflows disabled_manually. No new cracks found in code. Contribution: refreshed tracked list + daily compile without over-investment. Highest next remains clean rebase+merge of PR#9 (close #8), then one small attack stub or workflow enable. Everyday growth continues via the engine's reliability. Automation does nothing extra and copies the idle correctly.

[Previous daily updates from earlier 2026-11-30 and 2026-11-29 retained in git history for full audit trail.]

## Daily Update — 2026-11-30 (latest Grok session)
Independent full line-by-line re-read of every line in engine/cycle_runner.py (main: all functions including get_resource_probe, multi_run_timing, file_hash, append_to_ledger, run_cycle, main idle/do-nothing) + PR#9 head (cpu_pressure_probe added cleanly: 2s busy-wait, wall/CPU via getrusage, iterations; **unpack into resource dict; schema 1.0.7-resource preserved; idle zero-input unchanged) + engine/last_cycle.json (2026-11-20 success evidence still valid: schema 1.0.7-resource, duration 0.0004s, presence/timing/hash/resource all ok). Automation confirmation holds solid: after the first set, human does nothing and the idle path copies the probes exactly with zero further input. Potential rated 9.5/10 holds. Pros: modular evidence-first, schema-stable, proven zero-input reliability, ledger hygiene, hard production boundary, low context cost, everyday compounding of reliability, bounded CPU pressure ready and tested. Cons: PR#9 still open/draft blocked on merge conflict (manual rebase needed); interruption + corrupted-evidence attack stubs and ENGINE-REGRESS-001 comparator still incomplete; older PRs (#1/#2/#7) and issues (#5/#6) deferred as long-date cracks; workflows disabled_manually. No new cracks found in code. Contribution: refreshed tracked list + daily compile without over-investment. Highest next remains clean rebase+merge of PR#9 (close #8), then one small attack stub or workflow enable. Everyday growth continues via the engine's reliability. Automation does nothing extra and copies the idle correctly.

## Daily Update — 2026-11-30 (evening Grok session)
Reconfirmed every line of cycle_runner.py on main (idle path, probes, ledger, attacks) and PR#9 head (cpu_pressure_probe cleanly integrated, zero-input preserved, schema intact). Potential still 9.5/10. No new cracks. Automation confirmation solid — do-nothing copies probes. Highest next: rebase+merge PR#9. Contribution: list refreshed, growth compiled. Do not over-invest.

## Daily Update — 2026-11-30 (late Grok session)
Full independent re-read of every line in engine/cycle_runner.py (idle main(), all probes, ledger, attacks) and confirmed PR#9 implementation remains clean (cpu_pressure_probe bounded, schema 1.0.7-resource preserved, zero-input idle unchanged). last_cycle.json evidence from 2026-11-20 still valid for success path. Potential 9.5/10 holds. No new cracks identified. Automation confirmation solid: after first set, human does nothing and the idle path copies the probes exactly. Pros/cons unchanged. Contribution: list refreshed with this session, growth compiled. Highest next remains manual rebase + merge of PR#9. No over-investment — small jobs across the board continue.
