# BAD-D entitlement gate: plan (PayPal)

Status: built and tested in the local runtime. NOT deployed. No Cloudflare or PayPal account has been touched.

## Goal
Serve the monthly app build only to paying customers. Non-payment suspends access. An admin can cut off or
restore one customer at any time. Monthly version upgrades must not reset anyone's access.

## Files
| File | Purpose |
|---|---|
| `src/index.js` | The Worker: gate, PayPal webhook, admin status, admin link |
| `test/entitlement.test.mjs` | 96 unit tests (KV, assets, PayPal, Stripe, Cloudflare's keys, the email provider and the login box faked) |
| `test/e2e.mjs` | 60 checks in the REAL local runtime (`wrangler dev`), with real signed Access tokens, against fake PayPal, Stripe and Cloudflare-keys servers |
| `test/e2e-login.mjs` | 36 checks of the built-in email login in the REAL local runtime: a real SQLite Durable Object, a fake email provider |
| `wrangler.jsonc` | KV binding, assets in `app/`, `workers_dev` off, PayPal settings (sandbox by default) |
| `app/index.html` | Placeholder. Replace with each monthly build |

Run: `npm test` (96/96), `npm run e2e` (96/96: Access suite 60 + login suite 36), `npm run check` (wrangler 4.162.0 dry-run build).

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
   Access policy, because Access only emails a login code to addresses its policy allows. (Stripe customers
   type their own email at checkout, so it must match the email they will log in with; otherwise link by hand.)

## Trust model
- **Identity is the signed Cloudflare Access token, verified by the Worker itself** (`Cf-Access-Jwt-Assertion`).
  The Worker checks: RS256 only (the token's own `alg` is never trusted), the signature against the keys
  published at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` (fetched from the configured team
  domain only, cached 10 minutes, refetched for an unknown key id at most every 30 seconds), the issuer, the
  audience (a different Access application for customers and for admin), expiry and not-before (30 s skew),
  and that it carries a user email. A plain `Cf-Access-Authenticated-User-Email` header is never trusted once
  `ACCESS_TEAM_DOMAIN` is set, so even a request that bypasses Access, or a mistaken Access policy, cannot
  forge an identity. See
  [Cloudflare: validate JWTs](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).
- **Fails closed.** With `ACCESS_TEAM_DOMAIN` unset, or set without the matching audience, the Worker answers
  503 to everything. If Cloudflare's keys can't be fetched on a cold start it answers 503. The test-only switches
  (`ALLOW_UNVERIFIED_ACCESS_HEADER`, `ACCESS_CERTS_URL`) are not in `wrangler.jsonc` and a test fails if they are added.
- **Admin routes need the admin Access application's audience as well as an email on `ADMIN_EMAILS`.** A customer's
  token (wrong audience) cannot be used on `/admin`, even from an admin's own account.
- **Deny by default.** No record, a corrupt record or an unknown status means no access.
- **Writers are the verified PayPal webhook and the admin routes only.**
- **Customers' PayPal email must match their login email**, or an admin must link them.

## Two providers side by side (Daniel, 8 Dec: "PayPal and a card, side by side; email login first, card next")
Both feed the same records, so a customer can be paying through either.

| | PayPal | Stripe (cards, Google Pay) |
|---|---|---|
| Webhook route | `/webhook/paypal` | `/webhook/stripe` |
| How a delivery is verified | PayPal's own verify API (needs the API credentials) | HMAC-SHA256 with the endpoint's signing secret, 5-minute tolerance, any `v1` signature may match (secret rotation), other schemes ignored |
| Then | read the subscription from PayPal | read the subscription from Stripe (`expand[]=customer`) with a restricted API key |
| Whose email | PayPal's verified payer email | the email the customer typed at checkout (NOT verified by Stripe) |
| Grace | `ACTIVE` with failed payments | `past_due` |
| Suspended | `SUSPENDED`, `EXPIRED`, cancelled after period | `unpaid`, `canceled`, `paused`, `incomplete_expired` |
| Cancel at period end | cancelled -> works out the end from last payment + plan interval | `cancel_at_period_end` or `cancel_at` -> `ending` until that time (Stripe ends it itself too) |

**Subscription ownership.** A record remembers which subscription set it (`pp:...` or `st:...`). A different
subscription may *grant* access, but may never *downgrade* a record that currently grants access and that it does
not own. This closes three holes: a late event from an old cancelled subscription cutting off someone who
re-subscribed; a stranger typing a victim's email into a Stripe checkout and then cancelling; and a PayPal and a
Stripe subscription for the same email fighting. It has tests (and a must-fail check).

### Setup order
1. **Email login first (no payments yet).** Create the Access applications under "Access setup". Test with a
   dummy record set by hand through `/admin/status`: a person signs in with an emailed code, gets the app when
   active, and is refused when suspended. Nothing is charged at this stage.
2. **Card next (Stripe, test mode).** Create the product with one monthly AUD price. Use Stripe Checkout or a
   Payment Link, and in the dashboard's payment methods turn on cards and Google Pay. Add the webhook endpoint
   `https://<gate-host>/webhook/stripe` for `customer.subscription.created`, `.updated`, `.deleted`, `invoice.paid`
   and `invoice.payment_failed`. Save the signing secret and a restricted key (read Subscriptions and Customers).
   Test with Stripe's test cards, then a real Google Pay card in test mode on a phone or Chrome.
3. **PayPal alongside (sandbox).** As described in "Deployment" below. Both providers can go live independently.
4. **Failed payments (Stripe).** In Stripe's billing settings set the retry schedule so the subscription fails after
   the 3rd failed attempt, and the action when retries run out to "mark as unpaid" (or cancel). Confirm the exact
   number in test mode: Stripe counts the first attempt, so "3 failed payments" means the original try plus 2 retries.
5. **Cancelling (Stripe).** Give customers the Stripe customer portal with "cancel at end of billing period" so
   cancelling keeps access until the paid month ends.

**Google Pay caveat (unconfirmed).** Stripe says Google Pay is compatible with its products including recurring
payments ([Stripe Google Pay](https://docs.stripe.com/google-pay)), but the support table has a footnote about
methods not supported in Checkout subscription mode that I could not read. Test Google Pay in a Stripe test-mode
Checkout subscription before promising it.

## Choose ONE lock: Cloudflare Access, or the built-in email login
Set exactly one. If both are on, or the chosen one is half-configured, the Worker answers 503 to everything.

| | A. Cloudflare Access | B. Built-in email login |
|---|---|---|
| Setting | `ACCESS_TEAM_DOMAIN` + two AUD tags | `AUTH_MODE` = `email` |
| Cost | free to 50 users, then about $7 per user per month (forum reports; check live pricing) | no per-customer fee; you pay an email provider for the sign-in emails |
| Who runs the login | Cloudflare | this Worker (more code that is yours to trust) |
| Needs | Zero Trust account, 3 Access applications | an email provider with a verified sending domain, 2 secrets |

### B. How the built-in email login works
1. The customer enters their email at `/login`. **A code is only emailed to an address that has an access record
   (active, grace or ending) or is an admin.** Every other address gets the same answer and no email, so the form
   can't be used to spam strangers or to find out who your customers are. The sending happens after the answer is
   returned, so response time doesn't give it away either.
2. The code is 6 digits, from the platform's secure random source, valid 10 minutes, **single use**, and stored only as
   an HMAC. A newer code replaces the older one.
3. **Limits live in a Durable Object, one per email address**, which handles that address's requests strictly one at
   a time, so parallel guessing can't beat them: **5 wrong guesses kills the code; 5 codes per hour per email.**
   (A Worker plus KV could not promise this: KV is eventually consistent.)
4. A correct code sets a signed session cookie: `__Host-` prefix, `HttpOnly`, `Secure`, `SameSite=Lax`, 14 days. The
   cookie is an HMAC-signed token (`AUTH_SECRET`). Changing `SESSION_EPOCH` signs everyone out at once.
5. **A session is not an entitlement.** Every request still checks the customer's record, so a suspended customer is
   cut off immediately even with a valid cookie.
6. **Admin routes need an admin email and a session signed in within the last 12 hours** (older ones must sign in again).
7. **Cross-site protection:** every `/auth/*` and `/admin/*` POST must be JSON, same-origin (an `Origin` or
   `Sec-Fetch-Site: cross-site` from another site is refused).
8. The login page sends a per-response CSP nonce, no framing, no caching.

**Known limits of B (honest):**
- **Logout is client-side.** The cookie is cleared, but a stolen cookie stays valid until it expires (14 days) or you
  change `SESSION_EPOCH`. Suspending the customer's record still blocks it at once.
- **Someone can annoy a customer.** Anyone who knows a customer's email can ask for codes (up to 5 an hour) and burn
  guesses on them, which can make that customer's next sign-in fail for a while. They cannot get in. Customers already
  signed in are unaffected. Add a Cloudflare rate-limiting rule on `/auth/request` for a per-IP limit (the Worker
  limits per email, not per IP).
- **An admin is whoever can read the admin mailbox**, plus a fresh code within 12 hours. Use a mailbox with its own
  two-step sign-in.
- **Email deliverability is now your problem:** sender domain verified (SPF and DKIM from your provider) or codes land
  in spam.
- **Cloudflare's own email sending** is another option (a Workers binding; public beta; the free plan only sends to
  verified addresses, sending to anyone needs Workers Paid; see
  [Cloudflare Email Service](https://developers.cloudflare.com/email-service/)). The Worker uses a plain HTTP email API in
  the Resend style ([Resend send email](https://resend.com/docs/api-reference/emails/send-email)); a Cloudflare adapter is a
  small change if you prefer it.

## Access setup (option A; important: two applications)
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
1. **Google Pay at Checkout.** Settled as Stripe, pending the sandbox test in "Setup order" step 2 (Google Pay in a
   Stripe subscription Checkout). If it is not offered there, we use Stripe's Payment Element, which is a small page change.
2. **Terms.** Add the draft clauses in `AU_NOTES.md` to your terms of service (a lawyer should check them).

## Not verified (honest limits)
- Never run against real PayPal. Field names (`billing_info.failed_payments_count`, `billing_info.last_payment.time`,
  `plan_id`, `billing_cycles[].frequency`, `subscriber.email_address`, `billing_agreement_id`) and verify-API behaviour come from PayPal's docs and my knowledge, and are
  exercised only against a fake PayPal. The sandbox checks above are what settle them.
- The paid-through date is an estimate (last payment plus one interval), not read from PayPal directly,
  so it can be a day or so off around month ends or after plan changes. The sandbox check above settles this.
- No deployment, no Access policy, no real KV. Re-run the acceptance checks after deploy.
