# BAD-D entitlement gate: plan

Status: built and tested locally. NOT deployed. No Cloudflare account has been touched.

## Goal
Serve the monthly app build only to paying customers. Non-payment suspends access. An admin can
cut off or restore one customer at any time. Monthly version upgrades must not reset anyone's access.

## What is in this directory
| File | Purpose |
|---|---|
| `src/index.js` | The Worker: entitlement check, billing webhook, admin switch |
| `test/entitlement.test.mjs` | 16 local tests (KV and assets faked, no account needed) |
| `wrangler.jsonc` | Config: KV binding, assets directory `app/`, `workers_dev` off |
| `app/index.html` | Placeholder. Replace with each monthly build |

Local checks run: `npm test` (17/17 pass), `npm run check` (wrangler 4.162.0 dry-run builds), and an
end-to-end run in the real local runtime (`wrangler dev`, then `npm run e2e`: 19/19 pass).

### Bug found by the end-to-end run (fixed)
The unit tests use a fake assets binding and passed, but in the real runtime Cloudflare serves a
static file that exists in `app/` BEFORE the Worker runs. `GET /` returned the app with no login
and no payment. Fix: `"run_worker_first": true` in `wrangler.jsonc`. A unit test now fails if that
setting is removed. Lesson: re-run the e2e after the live deploy too (acceptance checks below).

## Trust model
- **Identity comes from Cloudflare Access.** Access checks the user and sets
  `Cf-Access-Authenticated-User-Email`. The Worker trusts that header ONLY because Access sits in
  front of it. If the Worker were reachable without Access, anyone could forge the header.
  Hence `workers_dev: false`, and the route must be covered by an Access application.
- **Deny by default.** No record, a corrupt record or an unknown status means no access.
- **Writers are the webhook and the admin route only.** Both verify before they write.
- **Stale events are ignored.** Each record keeps the time of the event that set it. An older
  webhook event cannot overwrite a newer one. An admin change is stamped with the current time,
  so it wins over earlier webhook events.
- **Replays are refused.** Webhook signatures expire after 5 minutes.

## Record states
| Status | Meaning | Access |
|---|---|---|
| `active` | Paid, in good standing | app served |
| `grace` | Payment failed, still inside the grace window | app served, `X-Entitlement: grace` header |
| `suspended` | Cancelled, unpaid past grace, or set by admin | 403 |

Events mapped now (provider-neutral; adjust once the provider is chosen):
- `invoice.paid` -> active
- `invoice.payment_failed` -> grace
- `customer.subscription.deleted` -> suspended

Grace length is NOT enforced in code. The provider's retry schedule decides when a failed payment
becomes `suspended`. Set it to a `customer.subscription.deleted` (or an admin suspend) at the end of
the grace window. This is a decision for Daniel (see open questions).

## Monthly version upgrades
1. Build the new app file.
2. Replace `app/index.html` with it (or the new build's assets) and deploy.
3. Records live in KV, keyed by email, so access carries over. Nothing is reset.
4. Keep the previous build in git so a bad upgrade can be rolled back by redeploying it.

## Deployment (Daniel's steps; needs his Cloudflare account)
1. Create a KV namespace. Put its id in `wrangler.jsonc` (replace `REPLACE_WITH_KV_NAMESPACE_ID`).
2. Set the webhook secret, from the billing provider's dashboard:
   `npx wrangler secret put WEBHOOK_SECRET`
3. Set the admin email(s) in `wrangler.jsonc` `vars.ADMIN_EMAILS` (comma-separated). It is empty
   now, which disables the admin route entirely.
4. Create a Cloudflare Access application covering the Worker's route. Allow customers (for example
   by email list or identity provider) and admins. The webhook path must bypass Access, because
   the billing provider calls it without a login: give `/webhook/billing` a bypass policy that
   accepts only the provider's signed requests, or serve it from a separate route with no Access.
5. Deploy: `npx wrangler deploy` (from this directory, on a branch that was reviewed).
6. Run the acceptance checks below on the live Worker with a dummy customer before any real one.

## Acceptance checks (run on the live Worker)
- [ ] Opening the app with no Access login is refused.
- [ ] A dummy customer with no record is refused.
- [ ] Setting the dummy customer `active` lets them in.
- [ ] A failed-payment webhook (signed) sets `grace` and the app still loads with the grace header.
- [ ] A cancellation webhook sets `suspended` and the app refuses them.
- [ ] A replayed webhook (old timestamp) is refused.
- [ ] A non-admin calling `/admin/status` is refused.
- [ ] Hitting the Worker's workers.dev or direct URL without Access does not serve the app.

## Open questions for Daniel
1. **Billing provider.** Which one (Stripe, Gumroad, or other)? The webhook adapter is written for a
   neutral shape, and needs mapping to the provider's real events and signature format.
2. **Grace length.** How many days after a failed payment before suspension?
3. **Customer login.** Access requires each customer to sign in (email code or identity provider).
   That's the proper gate, but it is a step for customers. Is that acceptable?
4. **Terms.** Your terms of service should say that access ends on non-payment. Check that wording.
5. **Jurisdiction and email.** Confirm where you sell (the timezone in our notes suggests Australia)
   for the notice wording on suspension.

## Not done (on purpose)
- No real billing provider adapter. It needs the provider chosen.
- No deployment. It needs Daniel's account and his decision on the open questions.
- No secrets anywhere in the repo. The webhook secret and any API token go through the environment
  secrets, not the code or chat.
