# BAD-D Tool Integrations — 2026-12-17

## TinyFish

Status:
- Installed/connected: YES (ChatGPT connector available for this session).
- Tested: YES — public-web search succeeded; read-only fetch of the public GitHub profile `danielsteeples1999-cmd` succeeded and extracted repository names including `bad-d-mobile-lab` and `BAD-D-AUDIO-FORGE`.
- Browser automation: AVAILABLE as a tool, NOT YET TESTED against a BAD-D application.
- Wallet observed: US$10 available at test time; auto-reload unconfigured.
- Cost observed in wallet rates: browser US$0.002/minute; agent US$0.016/step; hobby search/fetch listed at US$0. Do not assume all actions are free; check rates before metered runs.
- Scope: public research, JavaScript-rendered page extraction, one-off browser workflows, and public-page monitoring.
- Limitation: not a replacement for Playwright regression suites or Chrome DevTools console/network inspection.

Safety:
- Use public lab/prototype targets only for tests.
- Never modify private production, publish, merge, deploy, or spend on paid runs without explicit user approval.
- Report separately: available / connected / tested / implemented / verified.

## Existing connected systems relevant to BAD-D

- GitHub connector: engineering source of truth; this note is stored in the public lab repository, not production.
- Notion connector: project brain and navigation.
- Cloudflare connector: available; do not infer a feature is implemented or verified merely because account access exists.

## Next candidate: Context7

Recommendation: HIGH PRIORITY. Context7 supplies current, version-specific library/framework documentation during implementation, reducing stale API assumptions and avoidable rework.

ChatGPT:
- Context7 plugin is available in the connector directory and a connection suggestion has been sent.
- State: AVAILABLE / CONNECTION REQUESTED; NOT YET CONNECTED or tested. User approval is required.

Claude Code alternative:
- Guided setup: `npx ctx7@latest setup`
- Official Claude Code plugin option: `/plugin install context7@claude-plugins-official`
- Hosted MCP endpoint: `https://mcp.context7.com/mcp`
- Official instructions: https://context7.com/docs/installation

Setup requires user-side OAuth approval. Do not claim installed until the relevant client reports it connected. Context7 is a documentation lookup tool, not a code-quality scanner or test runner.

## Next engineering-test gap

Playwright MCP remains the higher-value follow-up for repeatable browser regression testing, but it must be installed in the development environment and exercised against the public lab before it is marked verified. TinyFish browser automation and Playwright have different jobs; avoid treating them as duplicates.

## Evidence boundary

This record documents only the connection and tests actually performed on 2026-12-17. No BAD-D source code was changed by these checks. No private production repository was accessed or modified.


## Context7 — connected and tested

Status:
- Installed/connected: YES (ChatGPT connector tools available in this session).
- Tested: YES — library resolution and documentation retrieval both succeeded.
- Test target: MDN Web Docs, library ID `/mdn/content`.
- Test question: current browser Web Audio API guidance for AudioContext, AnalyserNode, FFT/frequency analysis, and autoplay/user-gesture handling.
- Evidence returned: AudioContext may begin suspended and should be resumed from a user gesture; AnalyserNode exposes configurable FFT size, decibel range, and smoothing; MDN also documents interrupted AudioContext recovery in iOS Safari.
- BAD-D value: current browser API references for audio capture/analysis and compatibility-sensitive implementation decisions. This helps avoid stale API assumptions but does not test BAD-D's own implementation.
- Limitation: documentation retrieval only; no source code was changed or tested.

Next action: use Context7 when implementing or reviewing browser APIs, audio libraries, frameworks, or SDKs. Resolve the library/version first, then retrieve documentation for the specific API being changed.

## Current next-tool selection

- Playwright MCP remains the best next engineering capability for repeatable browser regression testing. It is not installed or verified in this ChatGPT session; likely setup is in the development environment.
- Searching for easy-install code-quality/security integrations next. Prefer a low-friction connector that can inspect a repository without requiring a paid hosted deployment. No candidate is approved or installed by this note.


## Next candidate evaluated: PostHog

Status: AVAILABLE in the ChatGPT connector directory; NOT YET CONNECTED or integrated into BAD-D.

Why it ranks next:
- One connection can expose product analytics, feature flags, error tracking, logs, surveys, and session replay context to the assistant.
- Particularly useful to BAD-D for finding real user-facing failures, understanding which controls/features are used, and eventually rolling back problematic features with flags.
- Official PostHog search result reports 100,000 free exception events/month for Error Tracking. Usage limits and current pricing must be rechecked in the account before enabling collection or paid usage.
- Connector alone does not instrument BAD-D. The application still needs a PostHog SDK/configuration and explicit event/privacy design. Do not collect audio, raw recordings, personal data, or sensitive session content by default.
- Recommendation: connect the ChatGPT PostHog connector first; then assess whether to add minimal error-only instrumentation to a public lab build. Keep replay and broad analytics off until reviewed.

Official references:
- https://posthog.com/error-tracking/pricing
- https://posthog.com/faq

Decision: PostHog is the easiest useful next connector found in the current directory. It is an observability/feedback layer, not a substitute for Playwright, static security scanning, or source-control evidence.


## Playwright — next engineering tool

Evaluation date: 2026-12-17.

Status:
- Official Playwright project and documentation checked: YES.
- ChatGPT connector/plugin found: NO in the plugin search performed.
- Installed in Claude Code or BAD-D repository: NOT VERIFIED.
- BAD-D browser tests run: NO.
- Source code or workflow changed: NO.

Why this is the next tool:
- Playwright Test provides repeatable end-to-end regression tests across Chromium, Firefox, and WebKit, with isolated browser contexts, auto-waiting assertions, and trace/report tooling.
- Playwright MCP gives an AI agent structured browser control using accessibility snapshots. This is useful for exploratory testing and for an agent to inspect and operate the public prototype.
- These are complementary: the MCP server is the agent's browser-control interface; Playwright Test is the repeatable test runner and evidence generator.
- TinyFish remains useful for external web research and one-off browser workflows; it is not a replacement for a committed regression suite.

Claude Code setup command from official Playwright documentation:
`claude mcp add playwright npx @playwright/mcp@latest`

Prerequisites:
- Node.js 20 or newer.
- Claude Code CLI.
- The MCP server is available in the next Claude Code session after setup; browser binaries download on first use.

For repository regression tests, official Playwright setup is:
`npm init playwright@latest`
This should be run only after inspecting the target repository structure and existing package scripts. Do not initialize a second test framework or overwrite existing configuration.

Official references:
- https://playwright.dev/docs/getting-started-mcp
- https://playwright.dev/mcp/clients/claude-code
- https://playwright.dev/docs/intro
- https://github.com/microsoft/playwright-mcp

Recommended first validation:
1. Add the MCP server in Claude Code.
2. Run a harmless test against the official Playwright TodoMVC demo to confirm the MCP browser starts and can navigate/interact.
3. Separately inspect the public BAD-D lab repository structure before adding Playwright Test.
4. Create a small smoke suite for load, main navigation, audio-context user-gesture startup, core controls, and console errors.
5. Save test output/traces and link the evidence in GitHub/Notion.

Safety boundary:
- Do not target the private production repo.
- Do not install dependencies, edit test configuration, add GitHub Actions, or deploy without a separately approved public-lab change.
- Do not claim Playwright is installed or tested until the user-side Claude Code session confirms it.


## Pre-Playwright readiness check — 2026-12-17

- Public lab repository confirmed: `danielsteeples1999-cmd/bad-d-mobile-lab`; default branch `main`; visibility `public`; repo is not archived.
- Existing `TOOL_QUALITY_STANDARD.md` already defines the quality gate and explicitly names Playwright and Vitest as candidates. Do not create a duplicate test framework or duplicate the tool contract.
- GitHub code search on the default branch found no `vitest.config` or `playwright.config` matches. This is a search result, not proof that no tests or configs exist; the repository file tree still needs a direct inventory before adding dependencies.
- Root `package.json` lookup returned 404. Treat this as “not found at repository root”, not proof that no nested package exists.
- `CLAUDE_EXECUTIVE_BRAIN.md` already gives a priority order: mobile startup reliability, runtime failure reproduction, RAM/chopping/crash behaviour, memory lifetime, adaptive scan governor, then checkpoint/recovery and audio stability. First smoke tests should follow that order rather than testing random UI features.
- Context7 status is CONNECTED and TESTED in ChatGPT. It successfully resolved MDN and retrieved Web Audio API guidance. Documentation retrieval only; BAD-D code has not been tested or changed by Context7.

### Next low-friction execution plan

1. While Claude is unavailable, use GitHub and read-only inspection to inventory the public lab's actual HTML entry points and existing test assets.
2. Prepare a small, ordered smoke-test checklist and expected evidence format; do not add packages or workflows yet.
3. When Claude is available, install the Playwright MCP browser interface, validate it on the public TodoMVC demo, then run a first read-only inspection of the public BAD-D lab.
4. Only after the repository inventory, choose whether Playwright Test, Vitest, or a lightweight standalone harness is the smallest correct test runner.
5. Feed failures into Context7 for API guidance, preserve fixes and test evidence in GitHub, and later connect PostHog only after approval and a privacy-safe instrumentation plan.

No application code, dependencies, workflows, production files, deployments, or paid runs were changed in this readiness check.
