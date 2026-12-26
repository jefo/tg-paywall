# Quick Start: Deploy TG Paywall in 10 Minutes

This guide takes you from zero to a working Telegram subscription bot.

## Prerequisites

| What | How to Get |
|---|---|
| **Bun** or **Docker** | [bun.sh](https://bun.sh) / Docker Engine |
| **Telegram Bot Token** | [@BotFather](https://t.me/BotFather) → `/newbot` |
| **Admin Telegram ID** | [@userinfobot](https://t.me/userinfobot) |
| **Private Channel** | Create one in Telegram and add the bot as Admin (`Invite users via link`, `Ban users`) |

## 1. Clone & Configure

```bash
git clone https://github.com/jefo/tg-paywall.git
cd tg-paywall
cp .env.example .env
```

Edit `.env`:
- `APP_NAME` — your client's brand name
- `BOT_TOKEN` — token from `@BotFather`
- `ADMIN_ID` — numeric Telegram ID of the bot admin
- `DEFAULT_CURRENCY` — `XTR` (for Telegram Stars), `RUB`, `USD`, etc.
- `PAYMENT_PROVIDER` — `telegram_stars` (zero external setup), `stripe`, `yookassa`, `robokassa`, `prodamus`, or `mock`

## 2. Run

### Option A: Docker Compose (recommended for production)

```bash
docker compose up -d --build
curl http://localhost:4000/health
```

### Option B: Directly with Bun

```bash
bun install
bun run start
```

> Leave `BOT_TOKEN` empty to run a local end-to-end simulation without calling Telegram.

## 3. Create Plans & Test

1. Open your bot in Telegram and send `/admin` from the `ADMIN_ID` account.
2. Click **Create Plan** and follow the 4 steps (name, price, duration in days, channel ID starting with `-100...`).
3. Share the generated deep link (`https://t.me/<bot>?start=<planId>`) with subscribers.
4. For webhook-based providers (Stripe, YooKassa, Robokassa, Prodamus), point their webhook URL to `https://<your-domain>/webhook/payment`.

See [CLIENT_HANDOVER.md](CLIENT_HANDOVER.md) for the full freelancer deployment checklist.

## Troubleshooting

| Problem | Fix |
|---|---|
| Bot doesn't respond | Verify `BOT_TOKEN` is set and valid |
| Invite link creation fails | Make sure the bot is an Admin in the channel with `Invite users via link` |
| Expired user isn't removed | Make sure the bot has `Ban users` permission |
| Webhook returns `401` | Check the provider's signing secret in `.env` (`STRIPE_WEBHOOK_SECRET`, `YOOKASSA_WEBHOOK_SECRET`, `ROBOKASSA_PASS2`, `PRODAMUS_SECRET`) |

Need help? [Open an issue on GitHub](https://github.com/jefo/tg-paywall/issues).
