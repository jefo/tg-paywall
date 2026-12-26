# Contributing to TG Paywall

Thank you for contributing! This project uses **Bun**, **TypeScript (strict)**, **grammY**, and a **Hexagonal Architecture (Ports & Adapters)** powered by vendored `@sotajs/core`.

## Local Setup

```bash
bun install
bun run typecheck
bun test
bun run start   # runs console simulation when BOT_TOKEN is empty
```

## Adding a Payment Adapter

1. Create `infrastructure/adapters/<provider>-payment.adapter.ts` implementing `FeaturePorts<typeof PaymentFeature>`:
   ```ts
   paymentProvider(input: {
     subscriptionId: string;
     amount: number;
     currency: string;
   }): Promise<{ paymentUrl: string; externalId: string }>;
   ```
2. Add strict webhook signature verification for your provider in `infrastructure/webhook-verifier.ts` using `crypto.timingSafeEqual`. Never trust unsigned webhook payloads.
3. Wire the provider into `config.ts` and `paywall.composition.ts`.
4. Add unit/contract tests covering both valid signatures and rejected/forged payloads.
5. Document required env vars in `.env.example` and `README.md`.

## Pull Request Checklist

- `bun run typecheck` exits with `0` errors.
- `bun test` passes all existing and new tests.
- No hardcoded secrets, client names, or personal URLs.
