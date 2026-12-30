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

The bot never logs the token.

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

Orders expire after 15 minutes. Pending, paid, cancelled and expired orders plus
entitlements and refunds are stored in the SQLite ledger (`src/ledger.js`). Keep
`PAYMENTS_DB_PATH` on persistent storage and back it up.

### Testing

```bash
npm test          # unit tests use temporary databases, never data/payments.db
npm run check     # syntax checks
```

The automated tests cover invoice parameters, payload uniqueness, pre-checkout approve and
reject cases, idempotent `successful_payment`, Premium stacking, permanent Supporter,
refunds, the admin guard and stats.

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

## Scope

This is the discovery MVP with bot-side payments. It intentionally does not implement
downloads, website accounts, daily rewards or site-side VIP access: the current Coswaifus
archive does not expose those public capabilities. The bot reads the public catalog API only.

For previews, Telegram needs to fetch the cover URL from the public URL. When the media
is private or only available on a private network, the bot replies that the preview is
unavailable instead of failing silently.