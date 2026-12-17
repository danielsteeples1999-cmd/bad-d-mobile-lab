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
