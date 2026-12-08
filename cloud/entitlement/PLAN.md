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
4. **Australia, single monthly plan.** One plan means one billing interval: the paid-through date is last payment
   plus one month. Australian notes and draft terms wording are in `AU_NOTES.md`.
5. **Customers log in with their PayPal email.** The Worker keys each record to the PayPal payer email, so a
   login with that same email just works with no linking. See "Access setup" below: this needs a deliberate
   Access policy, because Access only emails a login code to addresses its policy allows.

## Trust model
- **Identity comes from Cloudflare Access** via `Cf-Access-Authenticated-User-Email`. That header is only
  trustworthy if the Worker is unreachable without Access: `workers_dev` is off and an Access application
  must cover the route. Check this after deploy.
- **Deny by default.** No record, a corrupt record or an unknown status means no access.
- **Writers are the verified PayPal webhook and the admin routes only.**
- **Customers' PayPal email must match their login email**, or an admin must link them.

## Access setup (important: two applications)
Cloudflare Access sends a one-time PIN only to an address that a policy allows
([OTP docs](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)).
We cannot list every customer's email in Access, so:
- **Application 1, the app (`/*`):** Include rule = Login method "One-time PIN". Anyone who can receive a code
  at an email address gets signed in, which proves they own that address. That is deliberately broad, and
  Cloudflare's docs warn about this pattern in general, so it is safe ONLY because the Worker is the real gate:
  no record for that email means 403. Do not rely on Access alone for anything here.
- **Application 2, the admin routes (`/admin/*`):** Include rule = your admin email address(es) only. The more
  specific path takes precedence, so a customer who signs in cannot even reach `/admin/*`. The Worker also checks
  `ADMIN_EMAILS`, so there are two locks.
- **`/webhook/paypal`:** a bypass policy (PayPal can't sign in). Its protection is PayPal's own verification.
- Check how your Cloudflare account's default login method is set (new organisations may default to Cloudflare's
  own identity provider rather than OTP). OTP must be an enabled login method for this to work.
- Customers could also be offered "Sign in with Google", but only the email matters, and it must equal their
  PayPal email. OTP avoids that mismatch.

## Deployment (needs Daniel's accounts)
1. **PayPal (sandbox first).** In the PayPal developer dashboard create an app, then a webhook pointing at
   `https://<your-gate-host>/webhook/paypal`, subscribed to the subscription events and `PAYMENT.SALE.COMPLETED`.
   Note the app's client id, client secret and the webhook id. When you create the subscription plan, set
   `payment_failure_threshold` to 3 (a plan setting in PayPal; the code relies on PayPal doing the suspending).
2. **KV.** Create a KV namespace. Put its id in `wrangler.jsonc` (replace `REPLACE_WITH_KV_NAMESPACE_ID`).
3. **Settings.** In `wrangler.jsonc` set `PAYPAL_CLIENT_ID`, `PAYPAL_WEBHOOK_ID` and `ADMIN_EMAILS`
   (comma-separated; empty disables the admin routes).
4. **Secret.** `npx wrangler secret put PAYPAL_CLIENT_SECRET`. Never put it in the repo or in chat.
5. **Access.** Create the applications described in "Access setup" above (app, admin, and the webhook bypass).
6. **Deploy:** `npx wrangler deploy`. Then run the live checks below in sandbox, then repeat with a live
   PayPal app (`PAYPAL_API_BASE` = `https://api-m.paypal.com`, with its own client id, secret and webhook id).

## Live acceptance checks (sandbox, then live)
- [ ] The app is refused with no Access login, and refused on the Worker's direct URL.
- [ ] A customer who signs in with a code emailed to them (OTP) and has no record is refused by the Worker (403).
- [ ] A customer signed in by OTP cannot reach `/admin/status` or `/admin/link` (blocked by Access, before the Worker).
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
1. **Google Pay.** You mentioned Google Pay. Two readings, and I have assumed neither is needed yet:
   - *Customers paying with Google Pay:* PayPal's Australian subscription pages list PayPal, and cards or bank
     accounts through the guest flow, but not Google Pay
     ([PayPal subscriptions](https://www.paypal.com/au/cshelp/article/merchant-subscription-faqs-help289)). Braintree's
     docs say Google Pay recurring billing depends on how the card is stored
     ([Braintree Google Pay](https://developer.paypal.com/braintree/articles/guides/payment-methods/google-pay)). I could not
     confirm Google Pay works for PayPal subscriptions, so confirm with PayPal before promising it. Real Google Pay
     subscriptions would likely mean a second billing provider, which is a second adapter.
   - *Logging in with a Google account:* possible in Access, but the Google email must equal the PayPal email.
   Which did you mean?
2. **Terms.** Add the draft clauses in `AU_NOTES.md` to your terms of service (a lawyer should check them).

## Not verified (honest limits)
- Never run against real PayPal. Field names (`billing_info.failed_payments_count`, `billing_info.last_payment.time`,
  `plan_id`, `billing_cycles[].frequency`, `subscriber.email_address`, `billing_agreement_id`) and verify-API behaviour come from PayPal's docs and my knowledge, and are
  exercised only against a fake PayPal. The sandbox checks above are what settle them.
- The paid-through date is an estimate (last payment plus one interval), not read from PayPal directly,
  so it can be a day or so off around month ends or after plan changes. The sandbox check above settles this.
- No deployment, no Access policy, no real KV. Re-run the acceptance checks after deploy.
