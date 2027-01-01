# Business Invariants & Release Gate

TG Paywall defines release readiness by **explicit, testable business invariants** across its three independent boundaries: **Payments**, **Entitlements (`Membership`)**, and **External Delivery (`DeliveryJob` Outbox)**.

Automated invariants (`I1–I6`) run in CI on every commit against both **SQLite** and **PostgreSQL 16**. Live Telegram UI verification (`I7`) is tracked separately and never mixed into automated pass counts.

---

## Automated Release Gate (CI)

| ID | Boundary | Invariant | Automated Proof |
|---|---|---|---|
| **I1** | Payments | **Fail-closed verification & exact money matching.** Unsigned, forged, or replayed (>5 min Stripe) webhooks are rejected with `401`. Amount and currency are verified via `Money` VO (`XTR` 1:1, fiat 2 decimals); mismatched payments cannot activate an order. | `webhook-verifier.test.ts`, `domain.test.ts` |
| **I2** | Payments | **Intent vs. attempts & two-level deduplication.** A failed `PaymentTransaction` leaves `PaymentOrder` `pending` so another provider can complete it. Duplicate webhooks `(provider, event_id)` and duplicate settlements `(provider, external_payment_id)` never create duplicate transactions or outbox jobs. | `domain.test.ts`, `storage-contract.test.ts`, `e2e.integration.test.ts` |
| **I3** | Entitlements | **Effective access across overlapping memberships.** `Access(u, r, t) = ∃ m: m.userId = u ∧ r ∈ m.resources ∧ m.hasAccessTo(r, t)`. Expiring or revoking Membership A never kicks user `u` from resource `r` while Membership B still covers `r` — checked both at enqueue and again under lock inside the worker before kick. | `domain.test.ts`, `e2e.integration.test.ts` |
| **I4** | Outbox / Reliability | **Transactional outbox & at-least-once recovery (no false exactly-once promise).** Webhook handler commits `PaymentTransaction + Membership + DeliveryJob` in one DB transaction and returns `200 OK` without synchronous Telegram calls. `issue_invite` and `send_invite_dm` are separate jobs so DM retries (`429 retry_after` / `5xx`) never mint duplicate invite links. | `storage-contract.test.ts`, `e2e.integration.test.ts`, `artifacts/failure-recovery-trace.json` |
| **I5** | Outbox / Crash Safety | **Fencing tokens & uncertain external effects.** Stale workers are rejected by SQL `WHERE fencing_token = ?`. If a worker crashes *after* `externalCallStartedAt` on a non-idempotent `issue_invite`, lease recovery transitions the job to `unknown` (never blind retry); operator must reconcile (`resolve`) or explicitly force replay (`--force-unknown`) with full operational audit. | `domain.test.ts`, `storage-contract.test.ts`, `e2e.integration.test.ts` |
| **I6** | Storage & Concurrency | **Identical SQLite / PostgreSQL contracts & multi-instance safety.** One shared `storage-contract.test.ts` passes on both `SqliteUnitOfWork` and `PostgresUnitOfWork` (`FOR UPDATE SKIP LOCKED`, `pg_advisory_xact_lock`), proving rollback atomicity, disjoint worker claims, parallel webhook deduplication, and zero lost days on concurrent renewals. | `storage-contract.test.ts` |

---

## Manual Verification (Separate from CI)

| ID | Scope | Status | Checklist |
|---|---|---|---|
| **I7** | Live Telegram Bot API smoke check (`grammy-bot.ts` + real `BOT_TOKEN` + real channel admin permissions + live `chat_join_request` approval & `banChatMember`/`unbanChatMember(only_if_banned: true)` kick) | ⏳ Manual | [docs/CLIENT_HANDOVER.md](docs/CLIENT_HANDOVER.md) |
