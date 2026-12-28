# AGENTS.md — AI Coding Guide for TG Paywall

This repository is designed to be **AI-ready**: you (Claude Code, Cursor, Codex, Antigravity, etc.) can safely customize, localize, extend, and deploy this Telegram paywall bot for a client **without turning it into spaghetti or breaking payment security**.

## 1. Architecture Boundaries (Never Mix Layers)

```text
domain/                 # Pure business rules & FSMs (NO Telegram SDK, NO SQL, NO fetch)
  money.value-object.ts        # Zero-decimal (XTR) vs 2-decimal fiat, moneyEquals, toMinorUnits
  plan.aggregate.ts            # Multi-resource bundles: resources[] (channel + chat)
  payment-order.aggregate.ts   # Billing FSM: pending -> paid | failed | refunded
  membership.aggregate.ts      # Access FSM: active | expired | revoked + extend/hasAccessTo

application/            # Thin orchestration (load -> call domain -> save -> notify)
  commands/                    # createPlan, createOrder, confirmPayment, grantManualAccess, revoke*
  queries/                     # checkAccess, findActiveMembership, findExpiringMemberships, list*
  features/                    # SotaJS DI port contracts (PlanManagement, Billing, Membership, Payment, Telegram, Messaging, Logging)

infrastructure/         # External I/O only
  adapters/                    # SQLite (4 adapters), grammY bot, Telegram HTTP API, 6 payment providers
  webhook-verifier.ts          # Fail-closed cryptographic webhook verification

config.ts               # All env / white-label settings
paywall.composition.ts  # Composition root (DI wiring)
index.ts                # Main entrypoint (grammY bot + webhook server + expiration/reminder worker)
```

## 2. Hard Invariants (MUST NOT BREAK)

Before finishing any edit, run **`bun run typecheck && bun test`**. Both must exit `0`.

1. **No business logic in `infrastructure/adapters/grammy-bot.ts`:** bot handlers only parse Telegram updates, call commands/queries from `application/`, and format replies.
2. **Fail-closed webhooks (`I1`):** never accept a payment webhook without cryptographic verification using `crypto.timingSafeEqual` (or provider API confirmation). Always pass `paidAmount` / `paidCurrency` to `confirmPaymentCommand` when available.
3. **Never drop a paying user (`I2`):** `createOrderCommand` saves `pending` order BEFORE calling `paymentProvider`. `confirmPaymentCommand` must stay idempotent and self-healing.
4. **Kick without permanent ban (`I3`):** `RealTelegramAdapter.revokeTelegramAccess` MUST call `banChatMember` followed by `unbanChatMember({ only_if_banned: true })` so expired users can renew and rejoin.
5. **Money VO for amounts:** always use `toMinorUnits(money)` from `domain/money.value-object.ts` (Telegram Stars `XTR` is zero-decimal; never hardcode `* 100`).
6. **Per-membership fault isolation:** background workers must catch per-user Telegram API errors so one bad chat never blocks revoking other expired users.

## 3. Common Customization Recipes

### A. Brand & Localize for a Client (Zero-Risk)
1. Copy `.env.example` → `.env` and set `APP_NAME`, `DEFAULT_CURRENCY`, `PAYMENT_RETURN_URL`, `BOT_TOKEN`, `ADMIN_ID`, `PAYMENT_PROVIDER`.
2. Edit default copy in `application/queries/get-formatted-message.query.ts` (`DEFAULT_TEMPLATES`) and button labels in `infrastructure/adapters/grammy-bot.ts`.
3. Never hardcode client names or secrets in source files — read from `getConfig()`.

### B. Add a New Payment Provider (e.g. CryptoBot, Tribute, CloudPayments)
1. Create `infrastructure/adapters/<name>-payment.adapter.ts` implementing `FeaturePorts<typeof PaymentFeature>` using `toMinorUnits(input.money)`.
2. Export it from `infrastructure/index.ts`.
3. Add fail-closed signature verification in `infrastructure/webhook-verifier.ts`.
4. Add env fields to `config.ts`, `.env.example`, and wire in `paywall.composition.ts`.
5. Add valid + forged webhook tests in `webhook-verifier.test.ts`.

### C. Add a New Domain Feature (e.g. Promo Codes, CRM Hook, CSV Export)
1. Put domain rules/invariants in `domain/` first and cover them in `domain.test.ts`.
2. Add ports (if external I/O is needed) in `application/features/`.
3. Orchestrate in `application/commands/` or `application/queries/`.
4. Wire UI in `infrastructure/adapters/grammy-bot.ts`.
5. Add headless E2E coverage in `e2e.integration.test.ts` (runs in ~90 ms with no Telegram UI needed).

## 4. Verification Commands

```bash
bun run typecheck            # Must pass with 0 errors
bun test                     # Runs domain, SQLite, webhook security, and E2E integration tests
SQLITE_PATH=:memory: bun run index.ts   # Local end-to-end simulation without BOT_TOKEN
```
