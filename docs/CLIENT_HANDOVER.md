# Client Handover Guide (For Freelance Developers)

A concise checklist for deploying and handing over **TG Paywall** to a client.

## 1. Collect From the Client

- **Bot token** from `@BotFather` (created on the client's Telegram account).
- **Client's numeric Telegram ID** for `ADMIN_ID` (via `@userinfobot` or similar).
- **Private channel/group ID** (e.g. `-1001234567890`). Make sure the bot is added as an **Administrator** with permissions to **Invite users via link** and **Ban users**.
- **Branding details**: `APP_NAME`, `DEFAULT_CURRENCY`, welcome/payment/decline copy.
- **Payment credentials**:
  - **Telegram Stars** (`PAYMENT_PROVIDER=telegram_stars`, `DEFAULT_CURRENCY=XTR`): no external keys needed.
  - **Stripe**: `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET`.
  - **YooKassa**: `YOOKASSA_SHOP_ID` + `YOOKASSA_SECRET_KEY` (+ optional `YOOKASSA_WEBHOOK_SECRET`).
  - **Robokassa**: `ROBOKASSA_LOGIN` + `ROBOKASSA_PASS1` + `ROBOKASSA_PASS2`.
  - **Prodamus**: `PRODAMUS_SHOP_ID` + `PRODAMUS_SECRET`.

## 2. Deploy

1. Copy `.env.example` to `.env` and fill in the client's values.
2. Run `docker compose up -d --build`.
3. Verify health endpoint: `GET https://<your-domain>/health` → `{"ok": true, ...}`.
4. Point the payment provider's webhook URL to `https://<your-domain>/webhook/payment`.

## 3. Configure in Telegram

1. Send `/admin` from the client's `ADMIN_ID` account.
2. Create subscription plans (name, price, duration in days, channel ID).
3. Edit message templates if needed (`📝 Templates`).
4. Share the generated deep link (`https://t.me/<bot>?start=<planId>`) for each plan.

## 4. Verify End-to-End

- [ ] Test a real minimal payment (or Stars / test mode).
- [ ] Confirm the invite link is delivered and uses join requests.
- [ ] Verify the join request is approved automatically for the paying user.
- [ ] Verify an unpaid account's join request is declined.
- [ ] Confirm an expired or manually revoked user is removed **and can rejoin after paying again**.
- [ ] Back up `./data/paywall.sqlite` (or enable automated Postgres backups).
