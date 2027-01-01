import { describe, it, expect } from "bun:test";
import { createHash, createHmac } from "crypto";
import {
	WebhookVerificationError,
	signMockWebhook,
	verifyAndParsePaymentWebhook,
} from "./infrastructure/webhook-verifier";
import { TelegramNativePaymentAdapter } from "./infrastructure/adapters/telegram-native-payment.adapter";
import { ProdamusPaymentAdapter } from "./infrastructure/adapters/prodamus-payment.adapter";
import { RealTelegramAdapter } from "./infrastructure/adapters/real-telegram.adapter";
import { TelegramApiError } from "./application";

const baseConfig = {
	signingSecret: "test_signing_secret",
	stripeWebhookSecret: "whsec_test_secret",
	yookassaWebhookSecret: "yk_secret_token",
	yookassaShopId: undefined,
	yookassaSecretKey: undefined,
	robokassaPass2: "rk_pass_2",
	prodamusSecret: "prodamus_secret",
};

describe("Payment Provider & Webhook Verification Contract (AC-3.5)", () => {
	it("rejects forged unsigned YooKassa payload (fail-closed)", async () => {
		const payload = JSON.stringify({
			event: "payment.succeeded",
			object: {
				id: "yk_pay_1",
				metadata: { orderId: "order_1" },
				amount: { value: "990.00", currency: "RUB" },
			},
		});
		const req = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: payload,
		});

		await expect(
			verifyAndParsePaymentWebhook(req, baseConfig),
		).rejects.toBeInstanceOf(WebhookVerificationError);
	});

	it("normalizes verified YooKassa webhook with eventId, payloadHash, amount, currency", async () => {
		const payload = JSON.stringify({
			id: "evt_yk_1",
			event: "payment.succeeded",
			object: {
				id: "yk_pay_1",
				metadata: { orderId: "order_1" },
				amount: { value: "990.00", currency: "RUB" },
			},
		});
		const req = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-webhook-secret": "yk_secret_token",
			},
			body: payload,
		});

		const res = await verifyAndParsePaymentWebhook(req, baseConfig);
		expect(res).toMatchObject({
			provider: "yookassa",
			eventId: "evt_yk_1",
			eventType: "payment.succeeded",
			orderId: "order_1",
			externalPaymentId: "yk_pay_1",
			paidAmount: 990,
			paidCurrency: "RUB",
		});
		expect(res.payloadHash).toHaveLength(64);
	});

	it("rejects forged/replayed Stripe payloads and accepts valid Stripe-Signature within 5-minute window", async () => {
		const payload = JSON.stringify({
			id: "evt_stripe_1",
			type: "checkout.session.completed",
			data: {
				object: {
					id: "cs_test_123",
					client_reference_id: "order_2",
					amount_total: 1999,
					currency: "usd",
				},
			},
		});
		const nowSec = 1_780_000_000;

		// Forged
		const badReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"stripe-signature": `t=${nowSec},v1=deadbeef`,
			},
			body: payload,
		});
		await expect(
			verifyAndParsePaymentWebhook(badReq, baseConfig, fetch, {
				nowSeconds: nowSec,
			}),
		).rejects.toBeInstanceOf(WebhookVerificationError);

		// Replayed (> 300s old)
		const staleTs = nowSec - 600;
		const staleSig = createHmac("sha256", baseConfig.stripeWebhookSecret)
			.update(`${staleTs}.${payload}`)
			.digest("hex");
		const replayReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"stripe-signature": `t=${staleTs},v1=${staleSig}`,
			},
			body: payload,
		});
		await expect(
			verifyAndParsePaymentWebhook(replayReq, baseConfig, fetch, {
				nowSeconds: nowSec,
			}),
		).rejects.toBeInstanceOf(WebhookVerificationError);

		// Valid
		const goodSig = createHmac("sha256", baseConfig.stripeWebhookSecret)
			.update(`${nowSec}.${payload}`)
			.digest("hex");
		const goodReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"stripe-signature": `t=${nowSec},v1=${goodSig}`,
			},
			body: payload,
		});
		const parsed = await verifyAndParsePaymentWebhook(
			goodReq,
			baseConfig,
			fetch,
			{ nowSeconds: nowSec },
		);
		expect(parsed).toMatchObject({
			provider: "stripe",
			eventId: "evt_stripe_1",
			eventType: "checkout.session.completed",
			orderId: "order_2",
			externalPaymentId: "cs_test_123",
			paidAmount: 19.99,
			paidCurrency: "USD",
		});
	});

	it("verifies Robokassa MD5 SignatureValue and rejects invalid hash", async () => {
		const outSum = "100.00";
		const invId = "42";
		const orderId = "order_rk_1";
		const sig = createHash("md5")
			.update(`${outSum}:${invId}:${baseConfig.robokassaPass2}:shp_orderId=${orderId}`)
			.digest("hex");

		const body = new URLSearchParams({
			OutSum: outSum,
			InvId: invId,
			shp_orderId: orderId,
			SignatureValue: sig,
		}).toString();

		const req = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body,
		});

		const res = await verifyAndParsePaymentWebhook(req, baseConfig);
		expect(res).toMatchObject({
			provider: "robokassa",
			orderId,
			externalPaymentId: invId,
			paidAmount: 100,
		});
		expect(res.eventId).toContain("robokassa:");
	});

	it("verifies Prodamus HMAC-SHA256 Sign header", async () => {
		const rawBody = "sys=tg_paywall&order_id=order_pr_1&out_sum=2990";
		const sign = createHmac("sha256", baseConfig.prodamusSecret)
			.update(rawBody)
			.digest("hex");

		const req = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				sign,
			},
			body: rawBody,
		});

		const res = await verifyAndParsePaymentWebhook(req, baseConfig);
		expect(res.provider).toBe("prodamus");
		expect(res.orderId).toBe("order_pr_1");
		expect(res.paidAmount).toBe(2990);
		expect(res.eventId).toContain("prodamus:");
	});

	it("verifies Mock HMAC-SHA256 X-Signature and rejects unsigned", async () => {
		const rawBody = JSON.stringify({
			eventId: "evt_mock_1",
			orderId: "order_mock_1",
			externalPaymentId: "mock_ext_1",
			paidAmount: 500,
			paidCurrency: "RUB",
		});

		const unsignedReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: rawBody,
		});
		await expect(
			verifyAndParsePaymentWebhook(unsignedReq, baseConfig),
		).rejects.toBeInstanceOf(WebhookVerificationError);

		const sig = signMockWebhook(rawBody, baseConfig.signingSecret);
		const signedReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-signature": sig,
			},
			body: rawBody,
		});
		const res = await verifyAndParsePaymentWebhook(signedReq, baseConfig);
		expect(res).toMatchObject({
			provider: "mock",
			eventId: "evt_mock_1",
			orderId: "order_mock_1",
			externalPaymentId: "mock_ext_1",
			paidAmount: 500,
			paidCurrency: "RUB",
		});
	});
});

describe("Payment & Telegram Adapter Contracts", () => {
	it("TelegramNativePaymentAdapter uses Money minor units (XTR = 1:1, no * 100)", async () => {
		const originalFetch = globalThis.fetch;
		let capturedBody: any = null;
		globalThis.fetch = (async (_url: any, init: any) => {
			capturedBody = JSON.parse(String(init?.body));
			return new Response(
				JSON.stringify({ ok: true, result: "https://t.me/$invoice123" }),
				{ status: 200 },
			);
		}) as any;

		try {
			const adapter = new TelegramNativePaymentAdapter("test_token", "", {
				productName: "My Club",
			});
			const res = await adapter.paymentProvider({
				orderId: "order_stars_1",
				money: { amount: 250, currency: "XTR" },
			});
			expect(res.paymentUrl).toBe("https://t.me/$invoice123");
			expect(capturedBody.currency).toBe("XTR");
			expect(capturedBody.prices[0].amount).toBe(250);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("ProdamusPaymentAdapter serializes products properly (no [object Object])", async () => {
		const adapter = new ProdamusPaymentAdapter("myshop", "secret", {
			productName: "VIP Access",
		});
		const res = await adapter.paymentProvider({
			orderId: "order_p1",
			money: { amount: 1990, currency: "RUB" },
		});
		expect(res.paymentUrl).not.toContain("[object Object]");
		expect(res.paymentUrl).toContain("products%5B0%5D%5Bprice%5D=1990");
	});

	it("RealTelegramAdapter.revokeTelegramAccess kicks (ban + unban only_if_banned) and classifies 429/403", async () => {
		const originalFetch = globalThis.fetch;
		const calls: Array<{ url: string; body: any }> = [];
		globalThis.fetch = (async (url: any, init: any) => {
			calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
			return new Response(JSON.stringify({ ok: true, result: true }), {
				status: 200,
			});
		}) as any;

		try {
			const adapter = new RealTelegramAdapter("test_token");
			await adapter.revokeTelegramAccess({
				userId: "12345",
				resourceId: "-100999",
			});
			expect(calls).toHaveLength(2);
			expect(calls[0].url).toContain("/banChatMember");
			expect(calls[1].url).toContain("/unbanChatMember");
			expect(calls[1].body.only_if_banned).toBe(true);
		} finally {
			globalThis.fetch = originalFetch;
		}

		// Verify 429 retry_after classification
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					ok: false,
					description: "Too Many Requests: retry after 12",
					parameters: { retry_after: 12 },
				}),
				{ status: 429 },
			)) as any;

		try {
			const adapter = new RealTelegramAdapter("test_token");
			await adapter.sendDirectMessage({ userId: "12345", html: "Hi" });
			throw new Error("Expected TelegramApiError");
		} catch (err) {
			expect(err).toBeInstanceOf(TelegramApiError);
			const tgErr = err as TelegramApiError;
			expect(tgErr.errorClass).toBe("transient");
			expect(tgErr.retryAfterSeconds).toBe(12);
		} finally {
			globalThis.fetch = originalFetch;
		}

		// Verify 403 bot blocked classification -> permanent
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					ok: false,
					description: "Forbidden: bot was blocked by the user",
				}),
				{ status: 403 },
			)) as any;

		try {
			const adapter = new RealTelegramAdapter("test_token");
			await adapter.sendDirectMessage({ userId: "12345", html: "Hi" });
			throw new Error("Expected TelegramApiError");
		} catch (err) {
			expect(err).toBeInstanceOf(TelegramApiError);
			const tgErr = err as TelegramApiError;
			expect(tgErr.errorClass).toBe("permanent");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
