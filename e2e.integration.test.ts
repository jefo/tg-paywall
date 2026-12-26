import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import Database from "bun:sqlite";
import { createHmac } from "crypto";
import { resetDI, defineCore } from "@sotajs/core";
import {
	PlanManagementFeature,
	SubscriptionFeature,
	PaymentFeature,
	TelegramFeature,
	LoggingFeature,
	MessagingFeature,
	createPlanCommand,
	subscribeUserCommand,
	confirmPaymentCommand,
	revokeAccessCommand,
	grantManualAccessCommand,
	revokeExpiredSubscriptionsCommand,
	updateTemplateCommand,
	resetTemplateCommand,
	listPlansQuery,
	listActiveSubscriptionsQuery,
	findExpiringSubscriptionsQuery,
	findSubscriptionByUserIdQuery,
	checkAccessQuery,
	getFormattedMessageQuery,
} from "./application";
import { SqlitePlanAdapter } from "./infrastructure/adapters/sqlite-plan.adapter";
import { SqliteSubscriptionAdapter } from "./infrastructure/adapters/sqlite-subscription.adapter";
import { SqliteTemplateAdapter } from "./infrastructure/adapters/sqlite-template.adapter";
import { RealTelegramAdapter } from "./infrastructure/adapters/real-telegram.adapter";
import {
	WebhookVerificationError,
	signMockWebhook,
	verifyAndParsePaymentWebhook,
} from "./infrastructure/webhook-verifier";

/**
 * Full headless integration / E2E test over real SQLite adapters,
 * real webhook signature verification, and mocked external HTTP (Telegram API).
 * No Telegram UI required.
 */
describe("TG Paywall E2E Integration (Real SQLite + Verified Webhooks + Telegram API Contract)", () => {
	let db: Database;
	let subAdapter: SqliteSubscriptionAdapter;
	let origFetch: typeof globalThis.fetch;
	let telegramCalls: Array<{ method: string; body: Record<string, any> }>;

	const WEBHOOK_CONFIG = {
		signingSecret: "e2e_mock_secret",
		stripeWebhookSecret: "whsec_e2e",
		yookassaWebhookSecret: undefined,
		yookassaShopId: undefined,
		yookassaSecretKey: undefined,
		robokassaPass2: undefined,
		prodamusSecret: undefined,
	};

	beforeEach(() => {
		resetDI();
		db = new Database(":memory:");
		subAdapter = new SqliteSubscriptionAdapter(db);
		telegramCalls = [];

		origFetch = globalThis.fetch;
		globalThis.fetch = (async (
			url: string | URL | Request,
			init?: RequestInit,
		) => {
			const urlStr = String(url);
			const method = urlStr.split("/").pop() || urlStr;
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			telegramCalls.push({ method, body });

			if (method === "createChatInviteLink") {
				return new Response(
					JSON.stringify({
						ok: true,
						result: { invite_link: `https://t.me/+e2e_${body.chat_id}` },
					}),
				);
			}
			if (method === "banChatMember" || method === "unbanChatMember") {
				return new Response(JSON.stringify({ ok: true }));
			}
			return new Response(
				JSON.stringify({ ok: false, description: `Unexpected call: ${method}` }),
				{ status: 500 },
			);
		}) as unknown as typeof fetch;

		const core = defineCore({
			plans: PlanManagementFeature,
			subscriptions: SubscriptionFeature,
			payment: PaymentFeature,
			telegram: TelegramFeature,
			logging: LoggingFeature,
			messaging: MessagingFeature,
		});

		core.bind({
			plans: new SqlitePlanAdapter(db),
			subscriptions: subAdapter,
			messaging: new SqliteTemplateAdapter(db),
			payment: {
				async paymentProvider(input) {
					return {
						paymentUrl: `https://pay.example.test/${input.subscriptionId}`,
						externalId: `ext_${input.subscriptionId}`,
					};
				},
			},
			telegram: new RealTelegramAdapter("e2e_bot_token"),
			logging: {
				async logger() {},
			},
		});
	});

	afterEach(() => {
		globalThis.fetch = origFetch;
		db.close();
	});

	it("runs complete lifecycle: plan → order → forged webhook blocked → signed webhook → idempotency → access → expiration kick → re-subscribe", async () => {
		// 1. Admin creates a plan
		const { planId } = await createPlanCommand({
			name: "Club Monthly",
			price: 1500,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100555666777",
			group: "standard",
			accessLevel: "resident",
			trialDays: 0,
			isRecurring: false,
		});

		const plans = await listPlansQuery();
		expect(plans).toHaveLength(1);
		expect(plans[0].id).toBe(planId);

		// 2. User starts a subscription (must persist BEFORE payment webhook arrives)
		const userId = "900123";
		const { subscriptionId, paymentUrl } = await subscribeUserCommand({
			userId,
			planId,
		});
		expect(paymentUrl).toContain(subscriptionId);
		const pending = await subAdapter.findSubscriptionById({ id: subscriptionId });
		expect(pending?.status).toBe("pending");

		// 3. Before payment: user has NO access
		expect(
			await checkAccessQuery({ userId, resourceId: "-100555666777" }),
		).toBe(false);

		// 4. Forged unsigned webhook MUST be rejected (fail-closed)
		const forgedReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ subscriptionId }),
		});
		await expect(
			verifyAndParsePaymentWebhook(forgedReq, WEBHOOK_CONFIG),
		).rejects.toThrow(WebhookVerificationError);

		// 5. Valid signed webhook passes verification and activates subscription
		const payload = JSON.stringify({
			subscriptionId,
			externalPaymentId: "pay_e2e_1",
		});
		const validReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Signature": signMockWebhook(payload, WEBHOOK_CONFIG.signingSecret),
			},
			body: payload,
		});
		const verified = await verifyAndParsePaymentWebhook(validReq, WEBHOOK_CONFIG);
		const confirm1 = await confirmPaymentCommand({
			subscriptionId: verified.subscriptionId,
			externalPaymentId: verified.externalPaymentId,
		});
		expect(confirm1.success).toBe(true);
		expect(confirm1.alreadyActive).toBeUndefined();
		expect(confirm1.inviteLink).toBe("https://t.me/+e2e_-100555666777");
		expect(telegramCalls[0].method).toBe("createChatInviteLink");
		expect(telegramCalls[0].body.creates_join_request).toBe(true);

		// 6. Duplicate webhook retry is safely idempotent (does not create a second invite)
		const confirm2 = await confirmPaymentCommand({
			subscriptionId: verified.subscriptionId,
			externalPaymentId: verified.externalPaymentId,
		});
		expect(confirm2.success).toBe(true);
		expect(confirm2.alreadyActive).toBe(true);
		expect(telegramCalls).toHaveLength(1);

		// 7. User now has active access and shows up in admin subscriber list
		expect(
			await checkAccessQuery({ userId, resourceId: "-100555666777" }),
		).toBe(true);
		expect(await listActiveSubscriptionsQuery()).toHaveLength(1);
		const found = await findSubscriptionByUserIdQuery({ userId });
		expect(found?.subscription?.status).toBe("active");

		// 8. Simulate time passing past expiration
		const activeSub = await subAdapter.findSubscriptionById({ id: subscriptionId });
		await subAdapter.updateSubscription({
			subscription: {
				...activeSub!,
				expiresAt: new Date(Date.now() - 10_000),
			},
		});

		// Access check MUST deny immediately even before the worker ticks
		expect(
			await checkAccessQuery({ userId, resourceId: "-100555666777" }),
		).toBe(false);

		// 9. Expiration worker expires subscription and kicks (ban + unban only_if_banned)
		const revokeStats = await revokeExpiredSubscriptionsCommand();
		expect(revokeStats.processedCount).toBe(1);
		expect(revokeStats.revokedCount).toBe(1);

		expect(telegramCalls[1].method).toBe("banChatMember");
		expect(telegramCalls[1].body.user_id).toBe(900123);
		expect(telegramCalls[2].method).toBe("unbanChatMember");
		expect(telegramCalls[2].body.only_if_banned).toBe(true);
		expect(await listActiveSubscriptionsQuery()).toHaveLength(0);

		// 10. User re-subscribes after expiration and gets access again via Stripe-signed webhook
		const renewal = await subscribeUserCommand({ userId, planId });
		const stripeBody = JSON.stringify({
			type: "checkout.session.completed",
			data: {
				object: {
					id: "cs_renew_1",
					client_reference_id: renewal.subscriptionId,
				},
			},
		});
		const t = String(Math.floor(Date.now() / 1000));
		const v1 = createHmac("sha256", WEBHOOK_CONFIG.stripeWebhookSecret)
			.update(`${t}.${stripeBody}`)
			.digest("hex");
		const stripeReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Stripe-Signature": `t=${t},v1=${v1}`,
			},
			body: stripeBody,
		});
		const verifiedStripe = await verifyAndParsePaymentWebhook(
			stripeReq,
			WEBHOOK_CONFIG,
		);
		await confirmPaymentCommand({
			subscriptionId: verifiedStripe.subscriptionId,
			externalPaymentId: verifiedStripe.externalPaymentId,
		});
		expect(
			await checkAccessQuery({ userId, resourceId: "-100555666777" }),
		).toBe(true);

		// 11. Manual admin revoke works and triggers kick
		const manualRevoke = await revokeAccessCommand({
			userId,
			subscriptionId: renewal.subscriptionId,
		});
		expect(manualRevoke.success).toBe(true);
		expect(
			await checkAccessQuery({ userId, resourceId: "-100555666777" }),
		).toBe(false);
	});

	it("supports custom white-label message templates and resetting back to default", async () => {
		const initial = await getFormattedMessageQuery("payment_confirmed", {
			expiresAt: "2027-01-01",
		});
		expect(initial).toContain("2027-01-01");

		await updateTemplateCommand({
			key: "payment_confirmed",
			content: "Custom welcome until {{expiresAt}}",
		});
		const updated = await getFormattedMessageQuery("payment_confirmed", {
			expiresAt: "2027-02-02",
		});
		expect(updated).toBe("Custom welcome until 2027-02-02");

		const reset = await resetTemplateCommand({ key: "payment_confirmed" });
		expect(reset.success).toBe(true);
		const afterReset = await getFormattedMessageQuery("payment_confirmed", {
			expiresAt: "2027-03-03",
		});
		expect(afterReset).toBe(
			initial.replace("2027-01-01", "2027-03-03"),
		);
	});

	it("I1: rejects payment confirmation when amount or currency does not match order", async () => {
		const { planId } = await createPlanCommand({
			name: "Price Guard Plan",
			price: 1000,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100111222333",
			group: "standard",
			accessLevel: "resident",
			trialDays: 0,
			isRecurring: false,
		});
		const { subscriptionId } = await subscribeUserCommand({
			userId: "buyer_1",
			planId,
		});

		await expect(
			confirmPaymentCommand({
				subscriptionId,
				externalPaymentId: "pay_bad_amt",
				paidAmount: 100,
				paidCurrency: "RUB",
			}),
		).rejects.toThrow("Payment amount mismatch");

		await expect(
			confirmPaymentCommand({
				subscriptionId,
				externalPaymentId: "pay_bad_cur",
				paidAmount: 1000,
				paidCurrency: "USD",
			}),
		).rejects.toThrow("Payment currency mismatch");

		expect(
			await checkAccessQuery({ userId: "buyer_1", resourceId: "-100111222333" }),
		).toBe(false);
	});

	it("I2: self-heals on retry when subscription is active without an AccessGrant", async () => {
		const { planId } = await createPlanCommand({
			name: "Heal Plan",
			price: 500,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100444555666",
			group: "standard",
			accessLevel: "resident",
			trialDays: 0,
			isRecurring: false,
		});
		const { subscriptionId } = await subscribeUserCommand({
			userId: "heal_user",
			planId,
		});

		// Simulate partial failure: subscription marked active, AccessGrant missing.
		const sub = await subAdapter.findSubscriptionById({ id: subscriptionId });
		await subAdapter.updateSubscription({
			subscription: {
				...sub!,
				status: "active",
				expiresAt: new Date(Date.now() + 86_400_000),
			},
		});
		expect(
			await subAdapter.findAccessGrantBySubscriptionId({ subscriptionId }),
		).toBeNull();

		// Retry MUST heal: issue Telegram invite and create AccessGrant.
		const healed = await confirmPaymentCommand({
			subscriptionId,
			externalPaymentId: "pay_retry",
		});
		expect(healed.success).toBe(true);
		expect(healed.alreadyActive).toBeUndefined();
		expect(healed.inviteLink).toBe("https://t.me/+e2e_-100444555666");
		expect(
			await checkAccessQuery({ userId: "heal_user", resourceId: "-100444555666" }),
		).toBe(true);
	});

	it("I4: serializes concurrent confirmPaymentCommand calls into one invite and one AccessGrant", async () => {
		const { planId } = await createPlanCommand({
			name: "Concurrent Plan",
			price: 700,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100777888999",
			group: "standard",
			accessLevel: "resident",
			trialDays: 0,
			isRecurring: false,
		});
		const { subscriptionId } = await subscribeUserCommand({
			userId: "race_user",
			planId,
		});

		const [r1, r2] = await Promise.all([
			confirmPaymentCommand({ subscriptionId, externalPaymentId: "pay_race" }),
			confirmPaymentCommand({ subscriptionId, externalPaymentId: "pay_race" }),
		]);

		expect(r1.success).toBe(true);
		expect(r2.success).toBe(true);
		expect(telegramCalls.filter((c) => c.method === "createChatInviteLink")).toHaveLength(1);
		expect(
			await subAdapter.findAccessGrantsByUserId({ userId: "race_user" }),
		).toHaveLength(1);
	});

	it("P1: grantManualAccessCommand grants new VIP access and extends existing active subscription", async () => {
		const { planId } = await createPlanCommand({
			name: "VIP Plan",
			price: 2000,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100999888777",
			group: "standard",
			accessLevel: "resident",
			trialDays: 0,
			isRecurring: false,
		});

		const first = await grantManualAccessCommand({
			userId: "vip_1",
			planId,
			durationDays: 10,
		});
		expect(first.success).toBe(true);
		expect(first.extended).toBe(false);
		expect(first.inviteLink).toBe("https://t.me/+e2e_-100999888777");
		expect(
			await checkAccessQuery({ userId: "vip_1", resourceId: "-100999888777" }),
		).toBe(true);

		const second = await grantManualAccessCommand({
			userId: "vip_1",
			planId,
			durationDays: 15,
		});
		expect(second.success).toBe(true);
		expect(second.extended).toBe(true);
		expect(second.subscriptionId).toBe(first.subscriptionId);
		const diffDays = Math.round(
			(second.expiresAt.getTime() - first.expiresAt.getTime()) /
				(24 * 60 * 60 * 1000),
		);
		expect(diffDays).toBe(15);
	});

	it("P1: findExpiringSubscriptionsQuery returns only subscriptions expiring within horizon", async () => {
		const { planId } = await createPlanCommand({
			name: "Reminder Plan",
			price: 500,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100123123123",
			group: "standard",
			accessLevel: "resident",
			trialDays: 0,
			isRecurring: false,
		});

		const now = new Date("2026-12-26T12:00:00Z");
		const dayMs = 24 * 60 * 60 * 1000;

		const soon = await grantManualAccessCommand({ userId: "u_soon", planId });
		const soonSub = await subAdapter.findSubscriptionById({
			id: soon.subscriptionId,
		});
		await subAdapter.updateSubscription({
			subscription: { ...soonSub!, expiresAt: new Date(now.getTime() + 2 * dayMs) },
		});

		const far = await grantManualAccessCommand({ userId: "u_far", planId });
		const farSub = await subAdapter.findSubscriptionById({
			id: far.subscriptionId,
		});
		await subAdapter.updateSubscription({
			subscription: { ...farSub!, expiresAt: new Date(now.getTime() + 20 * dayMs) },
		});

		const past = await grantManualAccessCommand({ userId: "u_past", planId });
		const pastSub = await subAdapter.findSubscriptionById({
			id: past.subscriptionId,
		});
		await subAdapter.updateSubscription({
			subscription: { ...pastSub!, expiresAt: new Date(now.getTime() - dayMs) },
		});

		const reminders = await findExpiringSubscriptionsQuery({
			withinDays: 3,
			now,
		});
		expect(reminders).toHaveLength(1);
		expect(reminders[0].userId).toBe("u_soon");
		expect(reminders[0].daysLeft).toBe(2);
		expect(reminders[0].message).toContain("2 day(s)");
	});
});
