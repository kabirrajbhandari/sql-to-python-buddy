# SQL → Python Buddy™ — Pro tier setup (owner guide)

**Model:** the **offline engine is free forever** (deploy `index.html` + `vendor/`
statically — no server, no cost). The **hosted ✦ AI mode is the paid "Pro" tier**,
served by `server.js`, with a small daily **free trial** so people can taste it.

Nothing below is required to run the free app. Configure it only when you want
to sell Pro.

## How it works
1. Anonymous users get `SQLBUDDY_FREE_AI_DAILY` AI conversions/day (per IP).
2. When they hit the limit, the app shows an **Upgrade to Pro** modal.
3. **Upgrade** → `POST /api/checkout` → Stripe Checkout (you host the price).
4. On payment, Stripe calls `POST /api/stripe-webhook` → the server mints a
   random **Pro token** and stores it in `.licenses.json`.
5. The success page claims the token (`/api/claim?session_id=…`), saves it in
   the browser, and sends it as `Authorization: Bearer <token>` with AI
   requests → the server lifts the daily limit.

## Environment variables
| Var | Purpose | Example |
|---|---|---|
| `ANTHROPIC_API_KEY` | Your key — pays for all AI conversions | `sk-ant-…` |
| `SQLBUDDY_PROD` | Turns on production safety (disables in-app key entry) | `1` |
| `SQLBUDDY_FREE_AI_DAILY` | Free AI conversions/day per IP (0 = pure paid) | `5` |
| `SQLBUDDY_APP_URL` | Public URL (for Stripe redirect back) | `https://buddy.example.com` |
| `SQLBUDDY_PRICE_LABEL` | Shown in the upgrade modal | `$9/mo` |
| `STRIPE_SECRET_KEY` | Stripe secret key | `sk_live_…` |
| `STRIPE_PRICE_ID` | The Price you created in Stripe | `price_…` |
| `STRIPE_MODE` | `subscription` or `payment` (one-time) | `subscription` |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the webhook endpoint | `whsec_…` |

Billing endpoints return **501** until `STRIPE_SECRET_KEY` + `STRIPE_PRICE_ID`
are set, so the app is safe to run without them.

## Stripe setup (once)
1. Create a **Product + Price** in the Stripe dashboard → copy the `price_…` id.
2. Add a **webhook endpoint** → `https://<your-app>/api/stripe-webhook`,
   event `checkout.session.completed` → copy the `whsec_…` signing secret.
3. Set the env vars above and start the server in prod:
   `SQLBUDDY_PROD=1 STRIPE_SECRET_KEY=… STRIPE_PRICE_ID=… STRIPE_WEBHOOK_SECRET=… ANTHROPIC_API_KEY=… node server.js`
4. Test with Stripe **test mode** keys first (`sk_test_…`, card `4242 4242 4242 4242`).

## Security notes
- `.anthropic-key` and `.licenses.json` are **never served** (blocked in the
  static handler) — verified.
- The webhook **verifies Stripe's signature** (HMAC-SHA256) before minting a
  license — a forged call is rejected with 400.
- In-app key entry (`/api/set-key`) is **disabled** whenever `SQLBUDDY_PROD` is
  on, so no visitor can overwrite your shared key.
- Tokens are opaque random strings; losing `.licenses.json` invalidates all Pro
  tokens (back it up). For real scale, move licenses to a database.

## Not included (deliberate — add when you have traction)
- User accounts / login (tokens are anonymous, device-bound).
- Subscription lifecycle (cancellations/refunds revoking tokens) — wire more
  Stripe events into the webhook when needed.
- A database (this uses a JSON file — fine for early sales, swap later).
