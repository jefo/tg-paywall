import { describe, it, expect } from "bun:test";
import { createHash, createHmac } from "crypto";
import {
	WebhookVerificationError,
	signMockWebhook,
	verifyAndParsePaymentWebhook,
} from "./infrastructure/webhook-verifier";
import { TelegramNativePaymentAdapter } from "./infrastructure/adapters/telegram-native-payment.adapter";
import { RealTelegramAdapter } from "./infrastructure/adapters/real-telegram.adapter";
import { ProdamusPaymentAdapter } from "./infrastructure/adapters/prodamus-payment.adapter";

const BASE_CONFIG = {
	signingSecret: "mock_secret",
	stripeWebhookSecret: "whsec_test",
	yookassaWebhookSecret: "yk_hook_secret",
	yookassaShopId: "shop_1",
	yookassaSecretKey: "yk_secret",
	robokassaPass2: "robo_pass2",
	prodamusSecret: "prodamus_secret",
};

describe("Webhook Verification Security", () => {
	it("rejects forged unsigned YooKassa payload", async () => {
		const req = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				event: "payment.succeeded",
				object: { id: "pay_1", metadata: { orderId: "ord_1" } },
			}),
		});
		await expect(verifyAndParsePaymentWebhook(req, BASE_CONFIG)).rejects.toThrow(
			WebhookVerificationError,
		);
	});

	it("accepts YooKassa payload with valid shared secret header", async () => {
		const req = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Webhook-Secret": "yk_hook_secret",
			},
			body: JSON.stringify({
				event: "payment.succeeded",
				object: {
					id: "pay_1",
					amount: { value: "990.00", currency: "RUB" },
					metadata: { orderId: "ord_1" },
				},
			}),
		});
		const res = await verifyAndParsePaymentWebhook(req, BASE_CONFIG);
		expect(res).toEqual({
			provider: "yookassa",
			orderId: "ord_1",
			externalPaymentId: "pay_1",
			paidAmount: 990,
			paidCurrency: "RUB",
		});
	});

	it("rejects forged/replayed Stripe payloads and accepts valid Stripe-Signature", async () => {
		const rawBody = JSON.stringify({
			type: "checkout.session.completed",
			data: {
				object: {
					id: "cs_1",
					client_reference_id: "ord_stripe",
					amount_total: 150000,
					currency: "rub",
				},
			},
		});
		const forged = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Stripe-Signature": "t=1700000000,v1=deadbeef",
			},
			body: rawBody,
		});
		await expect(
			verifyAndParsePaymentWebhook(forged, BASE_CONFIG),
		).rejects.toThrow(WebhookVerificationError);

		const t = String(Math.floor(Date.now() / 1000));
		const v1 = createHmac("sha256", "whsec_test")
			.update(`${t}.${rawBody}`)
			.digest("hex");
		const valid = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Stripe-Signature": `t=${t},v1=${v1}`,
			},
			body: rawBody,
		});
		const res = await verifyAndParsePaymentWebhook(valid, BASE_CONFIG);
		expect(res.provider).toBe("stripe");
		expect(res.orderId).toBe("ord_stripe");
		expect(res.paidAmount).toBe(1500);
		expect(res.paidCurrency).toBe("RUB");

		const oldT = String(Math.floor(Date.now() / 1000) - 600);
		const oldV1 = createHmac("sha256", "whsec_test")
			.update(`${oldT}.${rawBody}`)
			.digest("hex");
		const replayed = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Stripe-Signature": `t=${oldT},v1=${oldV1}`,
			},
			body: rawBody,
		});
		await expect(
			verifyAndParsePaymentWebhook(replayed, BASE_CONFIG),
		).rejects.toThrow(WebhookVerificationError);
	});

	it("verifies Robokassa MD5 SignatureValue", async () => {
		const sig = createHash("md5")
			.update("100.00:42:robo_pass2:shp_orderId=ord_robo")
			.digest("hex");
		const body = new URLSearchParams({
			OutSum: "100.00",
			InvId: "42",
			SignatureValue: sig,
			shp_orderId: "ord_robo",
		}).toString();

		const req = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body,
		});
		const res = await verifyAndParsePaymentWebhook(req, BASE_CONFIG);
		expect(res).toEqual({
			provider: "robokassa",
			orderId: "ord_robo",
			externalPaymentId: "42",
			paidAmount: 100,
		});
	});

	it("verifies Prodamus HMAC-SHA256 Sign header", async () => {
		const rawBody = JSON.stringify({
			sys: "tg_paywall",
			order_id: "ord_prod",
			out_sum: "500.00",
		});
		const sign = createHmac("sha256", "prodamus_secret")
			.update(rawBody)
			.digest("hex");
		const req = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "Content-Type": "application/json", Sign: sign },
			body: rawBody,
		});
		const res = await verifyAndParsePaymentWebhook(req, BASE_CONFIG);
		expect(res.provider).toBe("prodamus");
		expect(res.orderId).toBe("ord_prod");
		expect(res.paidAmount).toBe(500);
	});

	it("verifies Mock HMAC-SHA256 X-Signature and rejects unsigned", async () => {
		const rawBody = JSON.stringify({ orderId: "ord_mock" });
		const unsigned = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: rawBody,
		});
		await expect(
			verifyAndParsePaymentWebhook(unsigned, BASE_CONFIG),
		).rejects.toThrow(WebhookVerificationError);

		const sig = signMockWebhook(rawBody, "mock_secret");
		const signed = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-Signature": sig },
			body: rawBody,
		});
		const res = await verifyAndParsePaymentWebhook(signed, BASE_CONFIG);
		expect(res.orderId).toBe("ord_mock");
	});
});

describe("Payment & Telegram Adapter Contracts", () => {
	it("TelegramNativePaymentAdapter uses Money minor units (XTR = 1:1, no * 100)", async () => {
		const origFetch = globalThis.fetch;
		let sentBody: any = null;
		globalThis.fetch = (async (
			_url: string | URL | Request,
			init?: RequestInit,
		) => {
			sentBody = JSON.parse(String(init?.body));
			return new Response(
				JSON.stringify({ ok: true, result: "https://t.me/invoice/abc" }),
			);
		}) as unknown as typeof fetch;

		try {
			const adapter = new TelegramNativePaymentAdapter("tok", "", {
				productName: "My Club",
			});
			await adapter.paymentProvider({
				orderId: "ord_stars",
				money: { amount: 250, currency: "XTR" },
			});
			expect(sentBody.prices[0].amount).toBe(250);
			expect(sentBody.provider_token).toBe("");
			expect(sentBody.title).toBe("My Club");
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it("ProdamusPaymentAdapter serializes products properly (no [object Object])", async () => {
		const adapter = new ProdamusPaymentAdapter("myshop", "sec", {
			productName: "Club",
		});
		const { paymentUrl } = await adapter.paymentProvider({
			orderId: "ord_1",
			money: { amount: 100, currency: "RUB" },
		});
		expect(paymentUrl).not.toContain("object%20Object");
		expect(paymentUrl).toContain("products%5B0%5D%5Bname%5D=Club");
		expect(paymentUrl).toContain("signature=");
	});

	it("RealTelegramAdapter.revokeTelegramAccess kicks (ban + unban only_if_banned)", async () => {
		const origFetch = globalThis.fetch;
		const calls: Array<{ url: string; body: any }> = [];
		globalThis.fetch = (async (
			url: string | URL | Request,
			init?: RequestInit,
		) => {
			calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
			return new Response(JSON.stringify({ ok: true }));
		}) as unknown as typeof fetch;

		try {
			const adapter = new RealTelegramAdapter("bot_tok");
			await adapter.revokeTelegramAccess({
				userId: "12345",
				resourceId: "-100999",
			});
			expect(calls).toHaveLength(2);
			expect(calls[0].url).toContain("/banChatMember");
			expect(calls[1].url).toContain("/unbanChatMember");
			expect(calls[1].body.only_if_banned).toBe(true);
		} finally {
			globalThis.fetch = origFetch;
		}
	});
});
