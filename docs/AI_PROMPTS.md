# AI Vibe-Coding Prompts for TG Paywall

Copy-paste any prompt below into **Claude Code, Cursor, Codex, or Antigravity** after cloning the repo. Every prompt points the agent to `AGENTS.md` and enforces `bun run typecheck && bun test` so your customizations stay clean and safe.

---

## 1. Brand & Localize the Bot for Your Channel

```text
Read AGENTS.md first.
Customize this TG Paywall bot for my paid Telegram community:
- Brand name: "<YOUR BRAND>" (keep it configurable via APP_NAME in .env)
- Language: Russian (translate all user-facing messages, buttons, and DEFAULT_TEMPLATES)
- Currency: RUB (or XTR for Telegram Stars)
- Tone: concise, friendly, no salesy fluff
- Add a welcome FAQ button in /start answering: "What's inside?", "How do I renew?", "Support: @your_support"

Do not break any invariants in AGENTS.md. Run `bun run typecheck && bun test` and show the result.
```

---

## 2. Connect a New Payment Provider (e.g. CryptoBot / Tribute / CloudPayments)

```text
Read AGENTS.md and CONTRIBUTING.md first.
Add a new payment provider adapter for <PROVIDER_NAME>:
1. Implement FeaturePorts<typeof PaymentFeature> in infrastructure/adapters/<provider>-payment.adapter.ts using Money / toMinorUnits.
2. Add fail-closed webhook signature verification in infrastructure/webhook-verifier.ts using crypto.timingSafeEqual.
3. Wire env config in config.ts, .env.example, and paywall.composition.ts.
4. Add unit tests in webhook-verifier.test.ts covering both valid signatures and rejected forged payloads.

Run `bun run typecheck && bun test` until everything is green.
```

---

## 3. Add Promo Codes / Launch Discounts

```text
Read AGENTS.md first.
Implement promo codes with percentage or fixed discounts:
1. Add a clean PromoCode aggregate/entity in domain/ with invariants (expiration, maxUses, active flag) and unit tests in domain.test.ts.
2. Persist via a new SQLite adapter + port contract with tests in sqlite-adapters.test.ts.
3. Apply valid promo codes when creating a PaymentOrder (using Money VO).
4. Add /admin flow to create/deactivate promo codes and a user button to enter a promo code before paying.
5. Add headless E2E tests in e2e.integration.test.ts for valid, expired, and exhausted promo codes.

Verify with `bun run typecheck && bun test`.
```

---

## 4. Send Paid Leads to Your CRM / Google Sheets / Admin Chat

```text
Read AGENTS.md first.
When a payment is confirmed (confirmPaymentCommand):
- Send a clean notification to ADMIN_ID in Telegram (userId, plan name, paid amount, validUntil).
- Add an optional CRM_WEBHOOK_URL env var in config.ts and .env.example; if set, POST a JSON payload asynchronously without blocking user access if the CRM is down.
- Add an E2E test proving that a failing CRM webhook does NOT prevent the user from receiving their invite link.

Verify with `bun run typecheck && bun test`.
```

---

## 5. Export Active Subscribers & Revenue to CSV

```text
Read AGENTS.md first.
Add CSV export for /admin:
- Create a read-only query in application/queries/ exporting active Memberships and paid PaymentOrders with proper CSV escaping.
- Wire an "Export CSV" button in /admin that sends the file via grammY InputFile.
- Add unit tests verifying CSV formatting and escaping.

Verify with `bun run typecheck && bun test`.
```
