# Coswaifus Telegram Bot

A small read-only Telegram assistant for the Coswaifus archive. It searches the public
catalog and opens works on the Coswaifus website. It does not write to the archive and
does not use admin credentials.

## Features

- 18+ confirmation before use (with a polite decline option)
- Main menu with quick choices: Trending, Latest, Popular, Random, Collections, Tags,
  Creators, Search and Help
- `/search <keyword>` across titles, creators, characters, tags and collections
- `/trending`, `/latest`, `/popular`, `/random`, `/collections`, `/tags`, `/creators`
- Paginated result lists with inline work buttons and ranked top picks
- Collection, tag and creator browsers with links to the website
- Work details with stats, tags, website link, related collection and cover preview
- Friendly fallbacks for empty catalogs, missing results and unavailable API
- Telegram Stars payments: Supporter badge and stacked Premium time (perks in the bot only)
- NOWPayments crypto checkout alongside Stars: Premium 1 month (30 days) and 2 months (60 days) (hosted invoice, IPN webhook, status fallback)

## Requirements

- Node.js 22 or newer
- A Telegram bot token from @BotFather
- The Coswaifus API reachable from the machine running the bot

## Configuration

Copy `.env.example` to `.env` and set the values:

```ini
TELEGRAM_BOT_TOKEN=123456:replace-me
COSWAIFUS_API_BASE=http://127.0.0.1:5173
COSWAIFUS_PUBLIC_URL=https://example.test
CATALOG_TTL_MS=60000
ADMIN_TELEGRAM_IDS=
SUPPORT_USERNAME=
PAYMENTS_DB_PATH=data/payments.db

NOWPAYMENTS_API_KEY=
NOWPAYMENTS_IPN_SECRET=
NOWPAYMENTS_API_BASE=https://api.nowpayments.io/v1
NOWPAYMENTS_IPN_URL=
NOWPAYMENTS_IPN_PORT=5288
NOWPAYMENTS_IPN_PATH=/nowpayments/ipn
NOWPAYMENTS_PRICE_PREMIUM_30=5.00
NOWPAYMENTS_PRICE_PREMIUM_60=9.00
```

- `TELEGRAM_BOT_TOKEN` — bot token. Keep this file private (`chmod 600 .env`).
- `COSWAIFUS_API_BASE` — base URL of the archive API.
- `COSWAIFUS_PUBLIC_URL` — public website URL used in links. If the archive is only
  reachable over Tailscale or another private network, Telegram users outside that
  network cannot open the links. Set this to a publicly reachable URL when one exists.
- `CATALOG_TTL_MS` — catalog cache lifetime in milliseconds (default 60000).
- `ADMIN_TELEGRAM_IDS` — comma-separated Telegram user IDs allowed to run `/paystats` and
  `/refund` (for example `7181808530`). Keep the real value only in the local `.env`.
- `SUPPORT_USERNAME` — optional Telegram username for `/paysupport`. When empty, the bot
  says to contact the bot owner without inventing a handle.
- `PAYMENTS_DB_PATH` — SQLite ledger path (default `data/payments.db`). The `data/` folder
  is created automatically and is git-ignored; never commit the database.
- `NOWPAYMENTS_API_KEY` — NOWPayments API key from the owner's NOWPayments account. When
  empty, crypto checkout is disabled and the bot shows a friendly message instead of
  creating an invoice. Never commit a real key.
- `NOWPAYMENTS_IPN_SECRET` — IPN secret from NOWPayments Store Settings, used to verify the
  `x-nowpayments-sig` HMAC-SHA512 signature. Never commit a real secret.
- `NOWPAYMENTS_API_BASE` — NOWPayments API base, default
  `https://api.nowpayments.io/v1`. Use `https://api-sandbox.nowpayments.io/v1` for sandbox.
- `NOWPAYMENTS_IPN_URL` — public HTTPS callback URL that NOWPayments will POST IPN events to,
  for example `https://bot.example.com/nowpayments/ipn`. It must route to the bot's IPN
  listener (`NOWPAYMENTS_IPN_PORT` / `NOWPAYMENTS_IPN_PATH`).
- `NOWPAYMENTS_IPN_PORT` — local HTTP listener port for IPN callbacks (default `5288`).
- `NOWPAYMENTS_IPN_PATH` — local listener path (default `/nowpayments/ipn`).
- `NOWPAYMENTS_PRICE_PREMIUM_30`, `NOWPAYMENTS_PRICE_PREMIUM_60` — USD prices for the two
  crypto Premium packages. Defaults are `$5.00` for 1 month (30 days) and `$9.00` for
  2 months (60 days); change them in `.env` when final prices are confirmed.
- Optional `NOWPAYMENTS_SUCCESS_URL` / `NOWPAYMENTS_CANCEL_URL` — redirect targets after the
  hosted invoice. They default to `COSWAIFUS_PUBLIC_URL`, then `https://t.me`.

The bot never logs the bot token, NOWPayments API key or IPN secret.

## Run

```bash
npm install
npm start
```

Run one instance only. Telegram long polling rejects a second poller for the same bot
with `409 Conflict`.

For a longer-lived process, use a service manager. Example user systemd unit:

```ini
[Unit]
Description=Coswaifus Telegram bot
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/data/workspace/coswaifus-telegram-bot
ExecStart=/usr/bin/node --env-file=.env src/index.js
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=default.target
```

Then:

```bash
systemctl --user daemon-reload
systemctl --user enable --now coswaifus-telegram-bot.service
```

## Tests

```bash
npm test
npm run check
```

## Telegram Stars payments

Packages live in one place, `PACKAGES` in `src/payments.js`:

| Package | Price | Perk |
| --- | --- | --- |
| `supporter` | 25 ⭐ | One-time payment, permanent ☕ Supporter badge |
| `premium_30` | 75 ⭐ | 💎 Premium for 30 days |
| `premium_90` | 200 ⭐ | 💎 Premium for 90 days |

Premium perks are inside the bot only (badge, active time, `/status`). Website integration is
not part of this change. Premium days stack on top of remaining time; Supporter is permanent.

### How it works

- `/premium` (alias `/store`, menu button ⭐ Premium) shows packages and your current status.
  Age confirmation (18+) is required first.
- Choosing a package creates a pending order in SQLite and sends a Telegram Stars invoice
  (`currency: "XTR"`, no provider token, single-chat invoice).
- `pre_checkout_query` validates the payload, owner, status, 15-minute expiry, currency and
  amount using only the local database, then approves or rejects with a friendly message.
  Pre-checkout never grants access.
- `successful_payment` verifies the same fields, stores `telegram_payment_charge_id`,
  activates the entitlement and sends a receipt. Replaying the same charge is ignored.
- `/status` (alias `/mystatus`) shows the badge, Premium expiry and recent purchases.
- `/terms` and `/paysupport` (alias `/support`) explain digital goods, Telegram processing,
  that Telegram support cannot help with bot purchases, and how to ask for a refund.
- Admin only (`ADMIN_TELEGRAM_IDS`): `/paystats` shows totals and `/refund <charge_id>` calls
  `refundStarPayment`, marks the refund and shortens/revokes the matching perk. Refunds are
  idempotent.

Telegram Stars orders expire after 15 minutes. Pending, paid, cancelled and expired stars
orders plus crypto orders, entitlements and refunds are stored in the SQLite ledger
(`src/ledger.js`). Crypto orders stay pending until NOWPayments reports a final status via
IPN or `/status` reconciliation. Keep `PAYMENTS_DB_PATH` on persistent storage and back it
up.

### Testing

```bash
npm test          # unit tests use temporary databases, never data/payments.db
npm run check     # syntax checks
```

The automated tests cover invoice parameters, payload uniqueness, pre-checkout approve and
reject cases, idempotent `successful_payment`, Premium stacking, permanent Supporter,
refunds, the admin guard and stats. NOWPayments tests mock provider HTTP calls and IPN
requests, and cover invoice creation, disabled-config messaging, IPN signature verification,
idempotent finished events, failed/expired/refunded/partially-paid statuses, status
reconciliation, the HTTP IPN listener and migration of existing Stars databases.

For real Stars testing:

1. Unit tests and `npm run check` locally.
2. Telegram test environment (test account / test bot) to exercise the Stars invoice flow
   without spending real Stars.
3. Live test with the smallest amount first (a 1–5 ⭐ test package or temporary price), then
   refund it from the admin account with `/refund <charge_id>` and confirm the perk is
   removed. Do not run this from a worktree while the production bot is polling.

### Withdrawing Stars

Telegram Stars earned by a bot are not paid out as cash directly. The usual path is: bot
balance → withdraw to Fragment → TON wallet → sell TON on an Indonesian exchange → rupiah.
Check current Telegram, Fragment and exchange requirements before relying on this.

## NOWPayments crypto payments

Crypto payments are a second payment method alongside Telegram Stars. Both use the same
SQLite ledger and entitlement code, so a paid crypto order unlocks the same Premium
entitlement as Stars. Crypto checkout offers two Premium packages only:

| Crypto package | Duration | Default USD price | Entitlement |
| --- | --- | --- | --- |
| `premium_30` | 1 month (30 days) | `$5.00` (`NOWPAYMENTS_PRICE_PREMIUM_30`) | Same Premium entitlement as Stars `premium_30` |
| `premium_60` | 2 months (60 days) | `$9.00` (`NOWPAYMENTS_PRICE_PREMIUM_60`) | Same Premium entitlement as Stars `premium_30`/`premium_90` paths |

Crypto does not sell the permanent Supporter badge, and the existing Telegram Stars packages
(`supporter`, `premium_30`, `premium_90`) stay unchanged.

### Setup

1. Create a NOWPayments account, set your payout wallet, and generate an API key.
2. Generate an IPN secret in NOWPayments Store Settings. Save it immediately; it may only be
   shown in full once.
3. Put `NOWPAYMENTS_API_KEY` and `NOWPAYMENTS_IPN_SECRET` in the local `.env` only. The owner
   must supply both values; no real keys are stored in the repository.
4. Expose the IPN listener on a public HTTPS URL. The bot starts a small `node:http` listener
   on `NOWPAYMENTS_IPN_PORT` at `NOWPAYMENTS_IPN_PATH` when both the API key and IPN secret
   are set. Put `NOWPAYMENTS_IPN_URL` in `.env` with that public URL (for example behind a
   reverse proxy) and restart the bot. The callback URL is sent with every invoice as
   `ipn_callback_url`.
5. Check the USD prices in `NOWPAYMENTS_PRICE_*`. The defaults are placeholders the owner can
   change without touching code: `premium_30=5.00` (1 month / 30 days) and
   `premium_60=9.00` (2 months / 60 days).
6. For sandbox testing, set `NOWPAYMENTS_API_BASE=https://api-sandbox.nowpayments.io/v1` and
   use sandbox keys/secrets.

### How it works

- `/premium` (alias `/store`, menu button ⭐ Premium) keeps the Telegram Stars packages
  unchanged and adds a Crypto section with the two Premium packages (1 month / 30 days and
  2 months / 60 days), each with a button such as
  `Pay with crypto (NOWPayments) · 1 month · $5.00`. Age confirmation (18+) is required
  first. Crypto orders grant Premium time only (never the Supporter badge).
- Tapping a crypto button creates a pending `method = 'crypto'` order in SQLite and calls
  `POST {NOWPAYMENTS_API_BASE}/invoice` with `x-api-key` and JSON body containing
  `price_amount`, `price_currency: "usd"`, `order_id`, `order_description`,
  `ipn_callback_url`, `success_url` and `cancel_url`.
- The bot replies with the package, USD price, order id and an inline URL button
  `Pay with crypto ↗` pointing to the hosted `invoice_url`. The bot never collects card or
  wallet details; NOWPayments' hosted page handles wallet selection and payment.
- Missing `NOWPAYMENTS_API_KEY` disables crypto checkout gracefully. Provider errors cancel
  the pending order and show a friendly failure message.
- IPN callbacks are received at `NOWPAYMENTS_IPN_PATH` on `NOWPAYMENTS_IPN_PORT`. The raw JSON
  body is parsed, keys are sorted recursively and stringified with `JSON.stringify`, then
  HMAC-SHA512 is computed with `NOWPAYMENTS_IPN_SECRET` and compared to
  `x-nowpayments-sig`. Invalid or missing signatures are rejected with HTTP 403.
- On a valid IPN, the order is located by `order_id` (or `invoice_id` / `payment_id`).
  `finished` and `confirmed` mark the order paid and grant the same entitlement as Stars
  (idempotent on repeated events). `failed`, `expired` and `refunded` mark the order without
  granting access; a refunded event for an already-paid order also adjusts the perk.
  `partially_paid` and in-progress statuses keep the order pending and record
  `provider_status` / `actually_paid`. Valid events return HTTP 200 quickly.
- `/status` (alias `/mystatus`) also acts as a fallback: for each pending crypto order it
  re-queries `GET {NOWPAYMENTS_API_BASE}/payment/{payment_id}` or
  `GET {NOWPAYMENTS_API_BASE}/invoice/{invoice_id}` with `x-api-key` and reconciles missed
  IPNs. Errors keep the order pending and never block the status reply.
- Admin `/paystats` keeps Telegram Stars totals separate and shows a
  `₿ Crypto (NOWPayments)` section with paid/pending counts and USD volume.
- Admin `/refund <charge_id>` remains Telegram Stars-only. Crypto refunds are done in the
  NOWPayments dashboard; `/refund` on a crypto order/payment id explains this instead of
  calling Telegram.

Crypto order fields (`method`, `invoice_id`, `payment_id`, `pay_currency`, `actually_paid`,
`provider_status`, `price_amount`, `price_currency`, timestamps and statuses) are stored in
the same `orders` table. Existing databases are migrated automatically on startup and
existing Stars orders keep working. Keep `PAYMENTS_DB_PATH` backed up.

## Scope

This is the discovery MVP with bot-side payments. It intentionally does not implement
downloads, website accounts, daily rewards or site-side VIP access: the current Coswaifus
archive does not expose those public capabilities. The bot reads the public catalog API only.

For previews, Telegram needs to fetch the cover URL from the public URL. When the media
is private or only available on a private network, the bot replies that the preview is
unavailable instead of failing silently.