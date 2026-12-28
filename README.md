# TG Paywall

**Open-source Telegram subscription bot for private channels — built for freelancers and agencies who deploy paid communities for clients.**

Handles the full subscription lifecycle: **payment → one-time join-request invite → automatic approval → expiration check → kick (without permanent ban) so users can renew anytime.**

```text
Subscriber clicks "Pay" → Payment verified (webhook signature / Telegram Stars)
→ Subscription activated → Bot sends join-request invite link
→ Bot auto-approves join request → Background worker expires & kicks overdue users
```

## Quick Start

### 1. Local Simulation (no bot token needed)

```bash
git clone <your-repo-url> tg-paywall
cd tg-paywall
bun install
bun run start
```

### 2. Run a Real Bot

```bash
cp .env.example .env
# Set BOT_TOKEN, ADMIN_ID, APP_NAME, DEFAULT_CURRENCY, and PAYMENT_PROVIDER
bun run start
```

### 3. Docker Compose (recommended for client deployments)

```bash
cp .env.example .env
docker compose up -d --build
curl http://localhost:4000/health
```

See [docs/CLIENT_HANDOVER.md](docs/CLIENT_HANDOVER.md) for the complete freelancer deployment and handover checklist, [INVARIANTS.md](INVARIANTS.md) for our business-invariant release gate, and [docs/USE_CASES_AND_CJM.md](docs/USE_CASES_AND_CJM.md) for CJM and feature parity vs. analogous services.

## Vibe-Code Your Own Bot (AI-Ready)

This repo is built to be customized safely with **Claude Code, Cursor, Codex, or Antigravity** — without turning into AI spaghetti:

1. Clone the repo and open it in your AI coding tool (it reads [AGENTS.md](AGENTS.md) / [CLAUDE.md](CLAUDE.md) automatically).
2. Pick a ready-made prompt from [docs/AI_PROMPTS.md](docs/AI_PROMPTS.md) (brand & translate, add CryptoBot/Tribute, add promo codes, CRM webhook, CSV export).
3. Run `bun run typecheck && bun test` (~90 ms) — the domain boundaries and invariant tests immediately catch any broken payment or access logic.

## Features

- **White-label by default** — configure `APP_NAME`, `DEFAULT_CURRENCY`, `PAYMENT_RETURN_URL`, and live `/admin` message templates without editing code.
- **Secure join-request gating** — creates join-request invite links and auto-approves only paid, active subscribers.
- **Re-subscribable expiration** — background worker removes expired users via `banChatMember` + `unbanChatMember (only_if_banned: true)`, so they are kicked without a permanent ban.
- **Fail-closed webhook verification** — centralized signature verification in `infrastructure/webhook-verifier.ts` using `crypto.timingSafeEqual` (Stripe, YooKassa, Robokassa, Prodamus, Mock).
- **Idempotent payment confirmation** — duplicate webhook retries are safely ignored instead of failing.
- **Database flexibility** — zero-config SQLite by default (`DATABASE_TYPE=sqlite`), optional PostgreSQL (`DATABASE_TYPE=postgres`).
- **Multiple payment providers**:
  - `telegram_stars` (native XTR payments, zero external setup or webhook needed)
  - `stripe` (Checkout Sessions + `Stripe-Signature` HMAC verification)
  - `yookassa` (API payments + shared-secret or API status verification)
  - `robokassa` (MD5 `SignatureValue` verification)
  - `prodamus` (HMAC-SHA256 `Sign` verification)
  - `mock` (local development with HMAC-SHA256 `X-Signature`)

## Architecture

Hexagonal Architecture (Ports & Adapters), DDD, and CQRS on vendored `@sotajs/core`:

```text
domain/                 # Money VO, Plan (multi-resource), PaymentOrder (Billing), Membership (Access FSM)
application/
  commands/             # createPlan, createOrder, confirmPayment, grantManualAccess, revokeMembership, revokeExpiredMemberships
  queries/              # listPlans, findActiveMembership, listActiveMemberships, findExpiringMemberships, checkAccess, getFormattedMessage
  features/             # DI port definitions (PlanManagement, Billing, Membership, Payment, Telegram, Logging, Messaging)
infrastructure/
  adapters/             # SQLite (Plan/Order/Membership/Template), grammY, Telegram API, Payment Providers
  webhook-verifier.ts   # Strict HMAC/MD5/API webhook verification
config.ts               # Centralized env/white-label config
paywall.composition.ts  # Composition root (DI wiring)
index.ts                # Main entrypoint (bot + webhook server + expiration/reminder worker)
payment-handler.ts      # Serverless payment webhook entrypoint
handler.ts              # Serverless Telegram webhook entrypoint
```

## Development

```bash
bun run typecheck   # TypeScript strict check
bun test            # Domain, SQLite adapter, webhook security & Telegram adapter tests
```

## Contributing

Contributions welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add a payment adapter or submit a PR.

## License

[MIT](LICENSE)
