# Business Invariants & Release Gate

Instead of relying on line coverage alone, TG Paywall defines "done" by a small set of **must-not-break business invariants**. A release is ready for client deployments only when every critical invariant (`I1–I5`) is **Proven** by automated tests in CI.

| ID | Invariant | Status | Proof / Test |
|---|---|---|---|
| **I1** | **No access without a verified, matching payment** (fail-closed signatures, 5-minute replay window on Stripe, `PaymentOrder.assertPaymentMatches` via `Money` VO, expired memberships denied immediately by `Membership.computed.hasAccessTo`) | ✅ Proven | `domain.test.ts`, `webhook-verifier.test.ts`, `e2e.integration.test.ts` |
| **I2** | **A paying user always gets access** (order saved before provider call, invites issued for every resource in `Plan.resources[]`, retries self-heal if order is `paid` without `inviteIssued`, duplicate deliveries are idempotent) | ✅ Proven | `e2e.integration.test.ts` (`I2: self-heals...`, `runs full multi-channel bundle lifecycle...`) |
| **I3** | **Expired or revoked users lose access across all bundled resources, and renewal extends the same Membership** (`banChatMember` + `unbanChatMember(only_if_banned: true)`, renewal creates a new `PaymentOrder` and calls `Membership.extend()`) | ✅ Proven | `domain.test.ts`, `webhook-verifier.test.ts`, `e2e.integration.test.ts` |
| **I4** | **Concurrent webhook deliveries do not create duplicate invites** (in-process per-`orderId` serialization) | ✅ Proven | `e2e.integration.test.ts` (`I4: serializes concurrent confirmPaymentCommand...`) |
| **I5** | **All storage adapters satisfy their port contracts** (`SqlitePlanAdapter`, `SqliteOrderAdapter`, `SqliteMembershipAdapter`, `SqliteTemplateAdapter`) | ✅ Proven | `sqlite-adapters.test.ts` |
| **I6** | **Live Telegram UI smoke check** (`grammy-bot.ts` + real `BOT_TOKEN` + real channel permissions) | ⏳ Manual | See [docs/CLIENT_HANDOVER.md](docs/CLIENT_HANDOVER.md) checklist. |

## PR Rule

Every behavioral PR should answer: *Which invariant does this touch, and which test proves it still holds?*
