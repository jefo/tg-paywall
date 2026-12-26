import { createHash, createHmac, timingSafeEqual } from "crypto";
import type { AppConfig } from "../config";

export interface VerifiedPaymentWebhook {
	provider: "stripe" | "yookassa" | "robokassa" | "prodamus" | "mock";
	subscriptionId: string;
	externalPaymentId: string;
	paidAmount?: number;
	paidCurrency?: string;
}

export class WebhookVerificationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WebhookVerificationError";
	}
}

function safeEqualHexOrUtf8(a: string, b: string): boolean {
	const bufA = Buffer.from(a);
	const bufB = Buffer.from(b);
	if (bufA.length !== bufB.length) return false;
	return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies Stripe-Signature header: t=<timestamp>,v1=<hmac_sha256(t + "." + rawBody, secret)>
 * Rejects signatures outside the replay-protection tolerance window (default 300s).
 */
export function verifyStripeSignature(
	rawBody: string,
	header: string | null,
	secret: string,
	options: { toleranceSeconds?: number; nowSeconds?: number } = {},
): boolean {
	if (!header || !secret) return false;
	const parts = Object.fromEntries(
		header.split(",").map((pair) => {
			const [k, ...v] = pair.trim().split("=");
			return [k, v.join("=")];
		}),
	);
	if (!parts.t || !parts.v1) return false;
	const timestamp = Number.parseInt(parts.t, 10);
	if (!Number.isFinite(timestamp)) return false;

	const toleranceSeconds = options.toleranceSeconds ?? 300;
	const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
	if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
		return false;
	}

	const expected = createHmac("sha256", secret)
		.update(`${parts.t}.${rawBody}`)
		.digest("hex");
	return safeEqualHexOrUtf8(expected, parts.v1);
}

/**
 * Verifies Robokassa result URL MD5 signature:
 * MD5(OutSum:InvId:Pass2:shp_subscriptionId=...)
 */
export function verifyRobokassaSignature(
	body: Record<string, unknown>,
	pass2: string,
): boolean {
	const outSum = String(body.OutSum ?? "");
	const invId = String(body.InvId ?? "");
	const subId = String(body.shp_subscriptionId ?? "");
	const sig = String(body.SignatureValue ?? "").toLowerCase();
	if (!outSum || !invId || !subId || !sig || !pass2) return false;
	const expected = createHash("md5")
		.update(`${outSum}:${invId}:${pass2}:shp_subscriptionId=${subId}`)
		.digest("hex")
		.toLowerCase();
	return safeEqualHexOrUtf8(expected, sig);
}

/**
 * Verifies Prodamus webhook HMAC-SHA256 signature from Sign header.
 */
export function verifyProdamusSignature(
	rawBody: string,
	signHeader: string | null,
	secret: string,
): boolean {
	if (!signHeader || !secret) return false;
	const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
	return safeEqualHexOrUtf8(expected.toLowerCase(), signHeader.toLowerCase());
}

/**
 * Signs and verifies mock/demo webhook payloads using HMAC-SHA256 over rawBody.
 */
export function signMockWebhook(rawBody: string, secret: string): string {
	return createHmac("sha256", secret).update(rawBody).digest("hex");
}

export function verifyMockSignature(
	rawBody: string,
	signatureHeader: string | null,
	secret: string,
): boolean {
	if (!signatureHeader || !secret) return false;
	const expected = signMockWebhook(rawBody, secret);
	return safeEqualHexOrUtf8(expected, signatureHeader);
}

/**
 * Parses and strictly verifies an incoming payment webhook Request.
 * Fails closed: unsigned or forged payloads always throw WebhookVerificationError.
 */
export async function verifyAndParsePaymentWebhook(
	req: Request,
	config: Pick<
		AppConfig,
		| "signingSecret"
		| "stripeWebhookSecret"
		| "yookassaWebhookSecret"
		| "yookassaShopId"
		| "yookassaSecretKey"
		| "robokassaPass2"
		| "prodamusSecret"
	>,
	fetchImpl: typeof fetch = fetch,
): Promise<VerifiedPaymentWebhook> {
	const rawBody = await req.text();
	const contentType = req.headers.get("content-type") || "";

	let body: Record<string, any>;
	if (contentType.includes("application/json")) {
		try {
			body = JSON.parse(rawBody);
		} catch {
			throw new WebhookVerificationError("Invalid JSON payload");
		}
	} else {
		const params = new URLSearchParams(rawBody);
		body = Object.fromEntries(params.entries());
	}

	// 1. Stripe
	if (body.type === "checkout.session.completed") {
		if (!config.stripeWebhookSecret) {
			throw new WebhookVerificationError(
				"STRIPE_WEBHOOK_SECRET is not configured",
			);
		}
		if (
			!verifyStripeSignature(
				rawBody,
				req.headers.get("stripe-signature"),
				config.stripeWebhookSecret,
			)
		) {
			throw new WebhookVerificationError("Invalid Stripe signature");
		}
		const subscriptionId =
			body.data?.object?.client_reference_id ||
			body.data?.object?.metadata?.subscriptionId;
		if (!subscriptionId) {
			throw new WebhookVerificationError("Missing subscriptionId in Stripe event");
		}
		const amountTotal = body.data?.object?.amount_total;
		const currency = body.data?.object?.currency;
		return {
			provider: "stripe",
			subscriptionId: String(subscriptionId),
			externalPaymentId: String(body.data?.object?.id || body.id || ""),
			paidAmount:
				typeof amountTotal === "number" ? amountTotal / 100 : undefined,
			paidCurrency:
				typeof currency === "string" ? currency.toUpperCase() : undefined,
		};
	}

	// 2. YooKassa
	if (body.event === "payment.succeeded") {
		const paymentId = body.object?.id;
		const subscriptionId = body.object?.metadata?.subscriptionId;
		if (!paymentId || !subscriptionId) {
			throw new WebhookVerificationError(
				"Missing payment id or subscriptionId in YooKassa event",
			);
		}

		// Verify either via configured shared secret header or by checking payment status directly via YooKassa API.
		const secretHeader =
			req.headers.get("x-webhook-secret") ||
			req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
			null;
		if (config.yookassaWebhookSecret) {
			if (
				!secretHeader ||
				!safeEqualHexOrUtf8(config.yookassaWebhookSecret, secretHeader)
			) {
				throw new WebhookVerificationError("Invalid YooKassa webhook secret");
			}
		} else if (config.yookassaShopId && config.yookassaSecretKey) {
			const auth = Buffer.from(
				`${config.yookassaShopId}:${config.yookassaSecretKey}`,
			).toString("base64");
			const verifyRes = await fetchImpl(
				`https://api.yookassa.ru/v3/payments/${encodeURIComponent(String(paymentId))}`,
				{ headers: { Authorization: `Basic ${auth}` } },
			);
			if (!verifyRes.ok) {
				throw new WebhookVerificationError(
					`YooKassa API verification failed (${verifyRes.status})`,
				);
			}
			const payment = (await verifyRes.json()) as {
				status?: string;
				metadata?: { subscriptionId?: string };
			};
			if (
				payment.status !== "succeeded" ||
				payment.metadata?.subscriptionId !== String(subscriptionId)
			) {
				throw new WebhookVerificationError(
					"YooKassa payment status or metadata mismatch",
				);
			}
		} else {
			throw new WebhookVerificationError(
				"YooKassa verification credentials are not configured",
			);
		}

		return {
			provider: "yookassa",
			subscriptionId: String(subscriptionId),
			externalPaymentId: String(paymentId),
		};
	}

	// 3. Robokassa
	if (body.shp_subscriptionId) {
		if (!config.robokassaPass2) {
			throw new WebhookVerificationError("ROBOKASSA_PASS2 is not configured");
		}
		if (!verifyRobokassaSignature(body, config.robokassaPass2)) {
			throw new WebhookVerificationError("Invalid Robokassa signature");
		}
		return {
			provider: "robokassa",
			subscriptionId: String(body.shp_subscriptionId),
			externalPaymentId: String(body.InvId || ""),
		};
	}

	// 4. Prodamus
	if (body.sys === "tg_paywall" || (body.subscriptionId && body.out_sum)) {
		if (!config.prodamusSecret) {
			throw new WebhookVerificationError("PRODAMUS_SECRET is not configured");
		}
		if (
			!verifyProdamusSignature(
				rawBody,
				req.headers.get("sign"),
				config.prodamusSecret,
			)
		) {
			throw new WebhookVerificationError("Invalid Prodamus signature");
		}
		return {
			provider: "prodamus",
			subscriptionId: String(body.subscriptionId),
			externalPaymentId: String(body.order_id || body.subscriptionId),
		};
	}

	// 5. Mock / Demo (strict HMAC-SHA256)
	if (body.subscriptionId) {
		if (!config.signingSecret) {
			throw new WebhookVerificationError(
				"PAYMENT_SIGNING_SECRET is not configured",
			);
		}
		if (
			!verifyMockSignature(
				rawBody,
				req.headers.get("x-signature"),
				config.signingSecret,
			)
		) {
			throw new WebhookVerificationError("Invalid webhook signature");
		}
		return {
			provider: "mock",
			subscriptionId: String(body.subscriptionId),
			externalPaymentId: String(body.externalPaymentId || `mock_${Date.now()}`),
		};
	}

	throw new WebhookVerificationError("Unrecognized webhook payload");
}
