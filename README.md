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
```

- `TELEGRAM_BOT_TOKEN` — bot token. Keep this file private (`chmod 600 .env`).
- `COSWAIFUS_API_BASE` — base URL of the archive API.
- `COSWAIFUS_PUBLIC_URL` — public website URL used in links. If the archive is only
  reachable over Tailscale or another private network, Telegram users outside that
  network cannot open the links. Set this to a publicly reachable URL when one exists.
- `CATALOG_TTL_MS` — catalog cache lifetime in milliseconds (default 60000).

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

## Scope

This is the discovery MVP. It intentionally does not implement downloads, VIP membership,
daily rewards or user accounts: the current Coswaifus archive does not expose those
public capabilities. The bot reads the public catalog API only.

For previews, Telegram needs to fetch the cover URL from the public URL. When the media
is private or only available on a private network, the bot replies that the preview is
unavailable instead of failing silently.