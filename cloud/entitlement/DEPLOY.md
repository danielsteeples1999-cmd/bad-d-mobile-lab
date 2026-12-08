# Deploying the entitlement gate: step by step

Nothing here has been run against your real accounts. Each step says what you should SEE, so you know it worked.
Do the steps in order. Steps marked STOP are safety checks: do not go on if they fail.

## 0. Before you start
You need:
- A **Cloudflare account** with a **domain on it** (the gate runs at a hostname such as `app.yourdomain.com`).
- A **Stripe account** (test mode is fine to begin) and a **PayPal developer account** (sandbox). You can start with one.
- **Node 22** and this repo on a computer. Check: `node -v` shows v22.
- Your **admin email address** (the one you will sign in with).

**Choose your lock.** There are two ways for customers to sign in. **Option A: Cloudflare Access** (step 5A) is
simplest but has a per-user cost after 50 users. **Option B: the built-in email login** (step 5B) has no per-customer
fee: customers get a 6-digit code by email. Pick ONE; the Worker refuses to run if both are on. See `PLAN.md`
"Choose ONE lock". The rest of this guide marks which steps belong to which option.

**Cost warning (Cloudflare Access, option A only).** Access is free for up to 50 users, and forum reports say the paid plan is
about $7 per user per month beyond that, for every seat
([Cloudflare Zero Trust pricing](https://www.cloudflare.com/plans/sase-zero-trust.md),
[community thread](https://community.cloudflare.com/t/what-happens-when-you-go-over-the-free-plan/806187)).
Every customer who signs in counts as a user. So this setup is fine for your first 50 customers, but at scale it
could cost as much as the subscription. Check the live pricing page first. If you expect more than 50 customers,
choose option B.

## 1. Get the code and prove it works on your machine
```
cd cloud/entitlement
npm install
npm test        # expect: 70 pass, 0 fail
npm run e2e     # expect: ALL PASS (60 checks; takes about a minute)
```
STOP if either fails.

## 2. Sign in to Cloudflare from the command line
```
npx wrangler login
```
A browser opens. Approve it. Then `npx wrangler whoami` should show your account.

## 3. Create the storage (KV)
```
npx wrangler kv namespace create ENTITLEMENTS
```
It prints an id (a long hex string). Open `wrangler.jsonc` and replace `REPLACE_WITH_KV_NAMESPACE_ID` with it.

## 4. Pick the hostname and set your admin email
In `wrangler.jsonc`:
- Remove the `//` in front of the `routes` line and put your hostname, for example `app.yourdomain.com`.
- Set `"ADMIN_EMAILS"` to your admin email (more than one: separate with commas).

Put the current build of the app at `app/index.html` (it is a placeholder now).

## 5A. Option A: set up Cloudflare Access BEFORE you deploy (this is the lock)
The Worker trusts the email Cloudflare Access puts on each request. If the Worker were public without Access,
anyone could fake that email. So build the lock first. In the Cloudflare dashboard open **Zero Trust**
(menu names move around, so use search if you do not see them):
1. Create your Zero Trust organisation if you have not (pick the free plan).
2. Under login methods, make sure **One-time PIN** is enabled. New organisations may default to Cloudflare's own
   login method instead.
3. **Access > Applications > Add an application > Self-hosted.** Create THREE applications for your hostname:
   | Application | Path | Policy |
   |---|---|---|
   | Admin | `app.yourdomain.com/admin` | **Allow**, Include: **Emails** = your admin email only |
   | Webhooks | `app.yourdomain.com/webhook` | **Bypass**, Include: **Everyone** (PayPal and Stripe cannot sign in; their own signature checks protect this path) |
   | App | `app.yourdomain.com` (everything else) | **Allow**, Include: **Login methods** = One-time PIN |
   The App policy is deliberately broad: anyone who can receive a code is signed in, and the Worker then
   refuses anyone without a paid record. See `PLAN.md` "Access setup".
4. **Give the Worker the three values it needs to check Access's signed token.** Open each of the Admin and App
   applications and copy its **Application Audience (AUD) Tag** (the two are different). Your **team domain** is
   `<your team name>.cloudflareaccess.com` (shown in Zero Trust settings). Put them in `wrangler.jsonc`:
   ```
   "ACCESS_TEAM_DOMAIN": "yourteam.cloudflareaccess.com",   // no https://
   "ACCESS_APP_AUD":     "<AUD tag of the App application>",
   "ACCESS_ADMIN_AUD":   "<AUD tag of the Admin application>",
   ```
   Until all three are set the Worker refuses everything with a 503, which is the safe default.

## 5B. Option B: set up the built-in email login (instead of 5A)
1. **An email provider.** The Worker sends the code through an email API in the Resend style. Create an account, add your
   sending domain and add the DNS records the provider shows you (SPF and DKIM). Wait until it says the domain is
   **verified**: until then, codes may not arrive. Create an API key.
2. **Settings** in `wrangler.jsonc` `vars` (leave all three `ACCESS_*` values empty):
   ```
   "AUTH_MODE": "email",
   "EMAIL_FROM": "BAD-D <login@yourdomain.com>",    // an address on the verified domain
   "ADMIN_EMAILS": "you@yourdomain.com",
   ```
   If your provider's API address is not Resend's, also set `EMAIL_API_URL` (a variable, not in the file by default).
3. **Two secrets** (you paste each value when asked):
   ```
   openssl rand -base64 48        # prints a long random string: copy it
   npx wrangler secret put AUTH_SECRET
   npx wrangler secret put EMAIL_API_KEY
   ```
4. **Rate limit (recommended).** In the Cloudflare dashboard add a rate-limiting rule on the path `/auth/request` (for
   example, a handful of requests per minute per IP). The Worker already limits per email address, not per IP.
5. The Durable Object that holds the codes is created for you by the first deploy (the migration is in `wrangler.jsonc`).

## 6. First deploy
```
npx wrangler deploy
```
You should see the URL of your hostname. Then run these two checks.

**STOP check A (the lock holds).** Open `https://app.yourdomain.com` in a private browser window. You must be
sent to an Access sign-in page, not shown the app.

**STOP check B (a forged email does not work).** Run:
```
curl -i -H "Cf-Access-Authenticated-User-Email: you@yourdomain.com" https://app.yourdomain.com/
```
You must get a redirect to Access sign-in, or a JSON `sign in required` (401). The Worker now verifies Access's
signed token itself, so a forged header is refused even if the Access lock were missing. If you see the app,
stop and tell me. If you see `identity unavailable` (503), the three values in step 5.4 are missing or wrong
(for example the team domain still has `https://`, or an AUD tag was copied from the wrong application).

**If you chose option B, use these checks instead of A, B and C:**
- **B-1 (the lock holds).** In a private window open `https://app.yourdomain.com`: you must land on the sign-in page, not the app.
  From the command line, `curl -i https://app.yourdomain.com/` must return `401 sign in required`.
- **B-2 (a forged header does nothing).** The `curl` with `Cf-Access-Authenticated-User-Email` below must return 401.
- **B-3 (no email to strangers).** On the sign-in page enter an address that is NOT yours or a customer's: you get the
  normal "a code is on its way" message and **no email arrives**. Then enter your admin email: the code arrives within a
  minute (check spam). If it never arrives, the provider's domain is not verified or `EMAIL_FROM` is wrong: look at
  `npx wrangler tail` for "sign-in email failed".
- **B-4 (sign in).** Enter the code: you are signed in. The app is refused (`access not active`) because you have no
  customer record yet: correct. Step 7 fixes that.

**STOP check C (the signed token works; option A only).** Sign in through the browser and load the app (after the dummy
customer in step 7). If a signed-in browser gets `sign in required` or `identity unavailable`, the team domain or
the App AUD tag is wrong. `npx wrangler tail` shows each request while you test.

## 7. Prove the email login with a dummy customer (no payments yet)
Sign in at your hostname (option A: Access sends the code; option B: the sign-in page sends it). You are refused ("access not active"): correct,
you have no record. Now grant yourself access by hand (this writes to the live KV, so note `--remote`):
```
npx wrangler kv key put "cust:you@yourdomain.com" '{"status":"active","eventTimeMs":1,"reason":"manual test"}' --binding ENTITLEMENTS --remote
```
Reload: you should see the app. Now suspend yourself the same way with `"status":"suspended"`: you should be
refused again. This is also your **emergency switch**: you can always do this from the command line, even if
the admin page is broken.

## 8. Stripe (cards and Google Pay), test mode first
1. In Stripe (test mode): create a product with ONE monthly price in AUD. Turn on cards and Google Pay in the
   payment methods settings.
2. Create a **Payment Link** or **Checkout** for that price. Add a customer portal that allows
   "cancel at end of billing period".
3. Billing settings: set retries so the subscription fails after the **3rd failed payment** (the original try plus
   2 retries), and the action when retries run out to **mark as unpaid** (or cancel). Confirm the number in test mode.
4. **Developers > Webhooks > Add endpoint:** URL `https://app.yourdomain.com/webhook/stripe`. Events:
   `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`,
   `invoice.paid`, `invoice.payment_failed`. Copy the **signing secret** (starts `whsec_`).
5. Create a **restricted API key** with read-only access to Subscriptions and Customers (starts `rk_`).
6. Store both as secrets (it asks you to paste each value, so nothing goes in the repo or in chat):
   ```
   npx wrangler secret put STRIPE_WEBHOOK_SECRET
   npx wrangler secret put STRIPE_API_KEY
   ```
7. Pay with a Stripe test card, then with Google Pay if your browser offers it (test mode). Sign in with the
   SAME email you typed at checkout. You should see the app.

## 9. PayPal (sandbox), alongside
1. PayPal developer dashboard: create a sandbox app. Note the **client id** and **client secret**.
2. Create a subscription plan with ONE monthly price and `payment_failure_threshold` = 3.
3. Add a webhook to the app: URL `https://app.yourdomain.com/webhook/paypal`, subscribed to the subscription
   events (activated, re-activated, payment failed, suspended, cancelled, expired) and `PAYMENT.SALE.COMPLETED`.
   Note the **webhook id**.
4. In `wrangler.jsonc` fill `PAYPAL_CLIENT_ID` and `PAYPAL_WEBHOOK_ID`. Then:
   ```
   npx wrangler secret put PAYPAL_CLIENT_SECRET
   npx wrangler deploy
   ```
5. Subscribe with a sandbox buyer account (a real sandbox purchase; the dashboard's mock events are not
   accepted by PayPal's verification). Sign in with the buyer's PayPal email. You should see the app.

## 10. The acceptance checks
Work through the list in `PLAN.md` ("Live acceptance checks") with test customers in both providers: grace,
the 3rd failure, cancel mid-period (access continues until the end date, then stops), re-subscribe, forged
webhook (must be refused), and a non-admin refused at `/admin`.

To watch what the Worker does while you test: `npx wrangler tail`.

## 11. Going live
Only after step 10 passes. Repeat steps 8 and 9 with LIVE Stripe and PayPal (new keys, new webhook endpoints,
new webhook secrets; for PayPal set `PAYPAL_API_BASE` to `https://api-m.paypal.com` and use the live app's
client id, secret and webhook id). Then run a real small payment yourself and cancel it.

## 12. Each month (new app version)
```
cp <new build>.html app/index.html
npm test
npx wrangler deploy
```
Customers' access carries over (it is in KV, not in the build). If a build is bad: `npx wrangler rollback`.

## Using the admin switch with option B (it is a browser session, not an Access login)
Sign in with your admin email, then open your browser's developer tools console on the site and run, for example:
```
fetch('/admin/status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'customer@example.com',status:'suspended',hold:true,reason:'manual'})}).then(r=>r.json()).then(console.log)
```
(status can be `active`, `grace` or `suspended`; `/admin/link` takes `{email, subscriptionId}`.) An admin session older than 12 hours is
refused: sign in again. The command-line method below always works.

## Emergency: cut one customer off now
```
npx wrangler kv key put "cust:customer@example.com" '{"status":"suspended","eventTimeMs":9999999999999,"hold":true,"reason":"manual"}' --binding ENTITLEMENTS --remote
```
`hold: true` stops a later payment event from restoring them. To restore, write the same key with `"status":"active"`.

## Known gaps to close before many customers
- **Access seat cost** above 50 customers (option A only; option B has none).
- **Option B logout** only clears the browser's cookie; to end every session at once change `SESSION_EPOCH`.
- **Real PayPal and Stripe field names** are only tested against fakes. Step 10 settles them.
