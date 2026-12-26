# Business Invariants & Release Gate

Instead of relying on line coverage alone, TG Paywall defines "done" by a small set of **must-not-break business invariants**. A release is ready for client deployments only when every critical invariant (`I1–I4`) is **Proven** by automated tests in CI.

| ID | Invariant | Status | Proof / Test |
|---|---|---|---|
| **I1** | **No access without a verified, matching payment** (fail-closed signatures, replay window on Stripe, amount & currency match when provided, expired subs denied immediately) | ✅ Proven | `webhook-verifier.test.ts`, `e2e.integration.test.ts` (`I1: rejects payment confirmation...`), `paywall.test.ts` (`checkAccessQuery rejects expired...`) |
| **I2** | **A paying user always gets access** (pending record saved before payment call, Telegram invite created before final completion, retries self-heal if subscription is `active` without an `AccessGrant`, duplicate deliveries are idempotent) | ✅ Proven | `e2e.integration.test.ts` (`I2: self-heals on retry...`, `runs complete lifecycle...`), `paywall.test.ts` (`should handle duplicate payment confirmations idempotently`) |
| **I3** | **Expired or revoked users lose access but can renew anytime** (background worker expires & kicks via `banChatMember` + `unbanChatMember(only_if_banned: true)`, re-subscription grants fresh access) | ✅ Proven | `e2e.integration.test.ts` (`runs complete lifecycle...`), `webhook-verifier.test.ts` (`RealTelegramAdapter.revokeTelegramAccess kicks...`) |
| **I4** | **Concurrent webhook deliveries do not create duplicate invites or grants** (in-process per-`subscriptionId` serialization) | ✅ Proven | `e2e.integration.test.ts` (`I4: serializes concurrent confirmPaymentCommand...`) |
| **I5** | **All storage adapters satisfy the same contract** | ⚠️ Partial | SQLite proven (`sqlite-adapters.test.ts`). PostgreSQL adapters are not yet tested in CI (no Postgres service container). |
| **I6** | **Live Telegram UI smoke check** (`grammy-bot.ts` + real `BOT_TOKEN` + real channel permissions) | ⏳ Manual | See [docs/CLIENT_HANDOVER.md](docs/CLIENT_HANDOVER.md) checklist. |

## Known Scope Limits (Honest Multi-Instance Note)

- The `I4` mutex in `confirm-payment.command.ts` is **in-process**. If you run multiple bot replicas against PostgreSQL, add a unique database constraint on `access_grants(subscription_id)` or a transactional lock (`SELECT ... FOR UPDATE`).
- `Stripe-Signature` enforces a 5-minute replay window (`toleranceSeconds = 300`). Robokassa/Prodamus/Mock verify cryptographic signatures without a timestamp window.

## PR Rule

Every behavioral PR should answer: *Which invariant does this touch, and which test proves it still holds?*
