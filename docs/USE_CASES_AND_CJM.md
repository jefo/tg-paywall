# Use Cases & CJM (vs. Analogous Services)

A practical map of the three Customer Journeys in a Telegram paywall bot and an honest comparison with established services (**Tribute, Paywall, BotHelp, Salebot, LaunchPass, Memberful**).

---

## 1. Subscriber CJM

| Stage | Goal | Current TG Paywall |
|---|---|---|
| **1. Discovery** | Lands from channel post / ad via deep link (`?start=<planId>`) or `/start` | ✅ Deep links + `/start` menu |
| **2. Selection** | Compares plans (duration, price, currency) | ✅ Plan list & direct plan card |
| **3. Payment** | Pays in-app (Telegram Stars) or via card/provider redirect | ✅ Stars (`XTR`), Stripe, YooKassa, Robokassa, Prodamus |
| **4. Onboarding** | Gets one-time join-request link and instant auto-approval | ✅ `createChatInviteLink(creates_join_request: true)` + auto-approve |
| **5. Active use** | Checks remaining days / status via bot | ✅ `My Subscription` |
| **6. Pre-expiration** | Gets reminder before access ends (e.g. T-3d, T-1d) | ✅ `findExpiringSubscriptionsQuery` + worker DMs (`expiring_soon`) |
| **7. Expiration** | Loses access without permanent ban; notified how to renew | ✅ Kick without ban + `subscription_expired` DM |
| **8. Renewal / Re-entry** | Pays again and returns seamlessly | ✅ Proven in `e2e.integration.test.ts` |

---

## 2. Client / Community Owner CJM

| Stage | Goal | Current TG Paywall |
|---|---|---|
| **1. Setup** | Creates plans (name, price, duration, channel ID) | ✅ `/admin` wizard |
| **2. Branding** | Edits welcome / payment / decline messages without developer | ✅ `/admin → Templates` |
| **3. Distribution** | Copies deep links for each plan | ✅ `/admin → Plans` |
| **4. Operations** | Views active subscribers, manually revokes access | ✅ `/admin → Subscribers` |
| **5. Exceptions** | Grants free/VIP/manual access or extends a subscription | ✅ `grantManualAccessCommand` + `/admin → Grant Access` |
| **6. Growth** | Runs promo codes, trials, referrals, broadcasts | 📋 Roadmap |
| **7. Reporting** | Exports subscribers/revenue CSV, views churn & MRR | 📋 Roadmap |

---

## 3. Freelancer / Developer CJM

| Stage | Goal | Current TG Paywall |
|---|---|---|
| **1. Clone & trial** | Runs locally in under 2 minutes with no secrets | ✅ `bun run start` (simulation) |
| **2. Configure** | Sets client branding, DB, payment keys via `.env` | ✅ `.env.example` + `config.ts` |
| **3. Deploy** | Ships to VPS with one command | ✅ `docker compose up -d --build` |
| **4. Verify** | Trusts payments won't be forged or drop paid users | ✅ `INVARIANTS.md` + CI (`typecheck` + tests) |
| **5. Handover** | Gives client a clear checklist without rewriting docs | ✅ `docs/CLIENT_HANDOVER.md` |
| **6. Maintain / extend** | Adds custom payment provider or DB without touching domain | ✅ Hexagonal ports + `CONTRIBUTING.md` |

---

## 4. Feature Gap Matrix (Analogues vs. TG Paywall v0.1)

| Capability | Analogues | TG Paywall v0.1 | Priority |
|---|---|---|---|
| One-time join-request gating | All | ✅ | Core |
| Kick without permanent ban (renewable) | All | ✅ | Core |
| Signed webhook verification (fail-closed) | All | ✅ | Core |
| Self-healing payment confirmation + idempotency | Mature SaaS | ✅ | Core |
| Telegram Stars (zero-KYC setup) | Tribute | ✅ | Core |
| Pre-expiration reminders (T-3d / T-1d) + expired DM | All | ✅ | **P1** (done) |
| Manual grant / extend subscription (`/admin`) | Paywall / BotHelp | ✅ | **P1** (done) |
| Multi-channel bundles (1 plan → N chats) | Tribute / LaunchPass | ✅ | Core (`Plan.resources[]`) |
| Promo codes & discounts | Memberful / Salebot | 📋 | **P2** |
| Trial periods (field exists in `Plan` schema) | All | 📋 | **P2** |
| Recurring auto-billing | Tribute / Stripe Billing | 📋 | **P2** |
| Broadcasts to active / expired segments | BotHelp / Salebot | 📋 | **P3** |
| Revenue/churn CSV export | Paywall / Memberful | 📋 | **P3** |
| PostgreSQL contract tests in CI | — | ⏸ | Deferred until requested |
| i18n (`en` / `ru`) | — | 📋 | **P2** |
