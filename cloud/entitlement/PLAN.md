# BAD-D entitlement gate: plan (PayPal)

Status: built and tested in the local runtime. NOT deployed. No Cloudflare or PayPal account has been touched.

## Goal
Serve the monthly app build only to paying customers. Non-payment suspends access. An admin can cut off or
restore one customer at any time. Monthly version upgrades must not reset anyone's access.

## Files
| File | Purpose |
|---|---|
| `src/index.js` | The Worker: gate, PayPal webhook, admin status, admin link |
| `test/entitlement.test.mjs` | 37 unit tests (KV, assets and PayPal faked) |
| `test/e2e.mjs` | 33 checks in the REAL local runtime (`wrangler dev`) against a fake PayPal server |
| `wrangler.jsonc` | KV binding, assets in `app/`, `workers_dev` off, PayPal settings (sandbox by default) |
| `app/index.html` | Placeholder. Replace with each monthly build |

Run: `npm test` (37/37), `npm run e2e` (33/33), `npm run check` (wrangler 4.162.0 dry-run build).

The e2e run found a real bug the unit tests missed: Cloudflare serves a file that exists in `app/` BEFORE the
Worker runs, so `GET /` gave the app to anyone. Fixed with `run_worker_first: true`. Tests were checked to
fail when that setting is broken (unit guard + 8 e2e checks fail), then restored.

## How PayPal is handled (and why)
PayPal has no shared signing secret, so a webhook can only be checked by asking PayPal.
1. **Verify.** The Worker sends the delivery's PayPal headers plus the raw body to PayPal's
   `verify-webhook-signature` API (OAuth client id + secret, and the webhook id). Only `SUCCESS` passes.
   The raw body is spliced in as text so its bytes are what PayPal signed. The cert URL must be https on
   `paypal.com` (defence in depth).
2. **Treat the webhook as a trigger only.** After verification the Worker reads the subscription from PayPal
   and decides from PayPal's current `status`, not from the webhook payload. This makes out-of-order, duplicate
   and replayed deliveries harmless, and means we do not depend on where PayPal puts fields in each event.
3. **Map status.**
   | PayPal subscription | Entitlement |
   |---|---|
   | `ACTIVE`, no failed payments | `active` |
   | `ACTIVE` with `billing_info.failed_payments_count` > 0 | `grace` (app still served) |
   | `SUSPENDED`, `EXPIRED` | `suspended` |
   | `CANCELLED`, paid period not over | `ending`: app served (`X-Entitlement: ending`) until the period ends |
   | `CANCELLED`, paid period over or unknowable | `suspended` |
   | `APPROVAL_PENDING`, `APPROVED`, anything else | no change |
4. **Whose record?** PayPal's verified payer email, or an admin link (`/admin/link`) from a subscription id
   to the customer's login email. A subscription cannot name its own login email, because then one customer
   could cancel a subscription under another's email and suspend them (this has a test).
5. **Retries.** If PayPal can't be reached, the Worker answers 503/502 and writes nothing, so PayPal retries.
6. **Admin hold.** A hand suspension with `hold: true` is not undone by a later PayPal "active" event.

Events handled: `BILLING.SUBSCRIPTION.*` (activated, re-activated, payment failed, suspended, cancelled,
expired, and others) and `PAYMENT.SALE.COMPLETED` (renewals). Everything else is ignored.

## Decisions made (Daniel, 8 Dec)
1. **Cancel at the end of the paid period.** On `CANCELLED` the Worker works out when the paid period ends:
   the subscription's `billing_info.last_payment.time` plus one interval of the plan (read from PayPal's plan).
   Until then the record is `ending` and the app is served. The end time is checked on every request, so
   access stops on time without any event or timer. If the end time can't be worked out (no last payment,
   plan not found) the Worker fails closed: `suspended` now, with the reason "paid-through date unknown,
   check by hand", and an admin can restore with `/admin/status`. If PayPal can't be reached the Worker
   answers 502 and PayPal retries.
2. **Grace ends at 3 failed payments.** Set `payment_failure_threshold` to 3 when creating the PayPal plan.
   Failures 1 and 2 leave the subscription `ACTIVE` with a failed count, so the customer stays in `grace` and
   keeps access; at the 3rd PayPal sets the subscription `SUSPENDED`, which this Worker turns into `suspended`.
   The code has no timer of its own for grace, so PayPal's retry schedule decides how many days that is.
3. **Customers sign in through Cloudflare Access.** Yes. No change to the build.

## Trust model
- **Identity comes from Cloudflare Access** via `Cf-Access-Authenticated-User-Email`. That header is only
  trustworthy if the Worker is unreachable without Access: `workers_dev` is off and an Access application
  must cover the route. Check this after deploy.
- **Deny by default.** No record, a corrupt record or an unknown status means no access.
- **Writers are the verified PayPal webhook and the admin routes only.**
- **Customers' PayPal email must match their login email**, or an admin must link them.

## Deployment (needs Daniel's accounts)
1. **PayPal (sandbox first).** In the PayPal developer dashboard create an app, then a webhook pointing at
   `https://<your-gate-host>/webhook/paypal`, subscribed to the subscription events and `PAYMENT.SALE.COMPLETED`.
   Note the app's client id, client secret and the webhook id. When you create the subscription plan, set
   `payment_failure_threshold` to 3 (a plan setting in PayPal; the code relies on PayPal doing the suspending).
2. **KV.** Create a KV namespace. Put its id in `wrangler.jsonc` (replace `REPLACE_WITH_KV_NAMESPACE_ID`).
3. **Settings.** In `wrangler.jsonc` set `PAYPAL_CLIENT_ID`, `PAYPAL_WEBHOOK_ID` and `ADMIN_EMAILS`
   (comma-separated; empty disables the admin routes).
4. **Secret.** `npx wrangler secret put PAYPAL_CLIENT_SECRET`. Never put it in the repo or in chat.
5. **Access.** Create a Cloudflare Access application for the route: customers and admins may sign in.
   `/webhook/paypal` must NOT require a login (PayPal can't sign in), so give that path a bypass policy.
   Its protection is the PayPal verification.
6. **Deploy:** `npx wrangler deploy`. Then run the live checks below in sandbox, then repeat with a live
   PayPal app (`PAYPAL_API_BASE` = `https://api-m.paypal.com`, with its own client id, secret and webhook id).

## Live acceptance checks (sandbox, then live)
- [ ] The app is refused with no Access login, and refused on the Worker's direct URL.
- [ ] A sandbox subscriber with no record is refused.
- [ ] Subscribing in the sandbox (webhook fires, real verification) makes the buyer `active`.
- [ ] A failed sandbox payment gives `grace`: the app still loads with `X-Entitlement: grace`.
      Confirm in the sandbox whether `failed_payments_count` returns to 0 after a successful retry.
- [ ] After the 3rd failed sandbox payment PayPal suspends the subscription and the buyer is refused.
- [ ] Cancelling the sandbox subscription mid-period leaves the buyer `ending`: the app still loads with
      `X-Entitlement: ending`, and the stored end time matches the real paid-through date (last payment plus
      one plan interval). Compare it with what PayPal shows for the next billing date.
- [ ] A cancelled buyer is refused once that end time passes (set the plan to a short interval in sandbox to see it).
- [ ] Re-subscribing restores access.
- [ ] A webhook with a forged body or headers is refused (401).
- [ ] An admin hold survives a PayPal "active" event, and a non-admin is refused on `/admin/*`.
- [ ] A customer whose PayPal email differs from their login: link with `/admin/link`, then they get in.

Sandbox note: PayPal's postback verification does not work for the dashboard's *mock* events, only for real
sandbox activity, so test with a real sandbox subscription.

## Monthly upgrades
Replace `app/index.html` (or the assets in `app/`) with the new build and redeploy. Records are in KV, so
nobody's access resets. Keep the previous build in git to roll back.

## Open questions for Daniel
1. **Matching emails.** Customers must log in with the email they use at PayPal, or you link them by hand with
   `/admin/link` (or I add a self-service link step). Which do you want?
2. **Terms and notice.** Terms should say access ends on non-payment and at the end of the paid period on
   cancellation. Suspension and email wording depends on where you sell (the timezone in our notes suggests
   Australia).
3. **Plan interval.** Is the monthly price a single monthly plan? The paid-through date is computed from the
   plan's billing interval, so plans with trials, discounts or changed intervals need a sandbox check.

## Not verified (honest limits)
- Never run against real PayPal. Field names (`billing_info.failed_payments_count`, `billing_info.last_payment.time`,
  `plan_id`, `billing_cycles[].frequency`, `subscriber.email_address`, `billing_agreement_id`) and verify-API behaviour come from PayPal's docs and my knowledge, and are
  exercised only against a fake PayPal. The sandbox checks above are what settle them.
- The paid-through date is an estimate (last payment plus one interval), not read from PayPal directly,
  so it can be a day or so off around month ends or after plan changes. The sandbox check above settles this.
- No deployment, no Access policy, no real KV. Re-run the acceptance checks after deploy.
