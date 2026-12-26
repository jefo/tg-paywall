import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import Database from "bun:sqlite";
import { createHmac } from "crypto";
import { resetDI, defineCore } from "@sotajs/core";
import {
	PlanManagementFeature,
	BillingFeature,
	MembershipFeature,
	PaymentFeature,
	TelegramFeature,
	LoggingFeature,
	MessagingFeature,
	createPlanCommand,
	createOrderCommand,
	confirmPaymentCommand,
	grantManualAccessCommand,
	revokeMembershipCommand,
	revokeExpiredMembershipsCommand,
	updateTemplateCommand,
	resetTemplateCommand,
	listPlansQuery,
	listActiveMembershipsQuery,
	findExpiringMembershipsQuery,
	findActiveMembershipByUserIdQuery,
	checkAccessQuery,
	getFormattedMessageQuery,
} from "./application";
import { SqlitePlanAdapter } from "./infrastructure/adapters/sqlite-plan.adapter";
import { SqliteOrderAdapter } from "./infrastructure/adapters/sqlite-order.adapter";
import { SqliteMembershipAdapter } from "./infrastructure/adapters/sqlite-membership.adapter";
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
 */
describe("TG Paywall E2E Integration (Clean Domain + Real SQLite + Webhooks)", () => {
	let db: Database;
	let orderAdapter: SqliteOrderAdapter;
	let membershipAdapter: SqliteMembershipAdapter;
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
		orderAdapter = new SqliteOrderAdapter(db);
		membershipAdapter = new SqliteMembershipAdapter(db);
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
			billing: BillingFeature,
			memberships: MembershipFeature,
			payment: PaymentFeature,
			telegram: TelegramFeature,
			logging: LoggingFeature,
			messaging: MessagingFeature,
		});

		core.bind({
			plans: new SqlitePlanAdapter(db),
			billing: orderAdapter,
			memberships: membershipAdapter,
			messaging: new SqliteTemplateAdapter(db),
			payment: {
				async paymentProvider(input) {
					return {
						paymentUrl: `https://pay.example.test/${input.orderId}`,
						externalId: `ext_${input.orderId}`,
					};
				},
			},
			telegram: new RealTelegramAdapter("e2e_bot_token"),
			logging: { async logger() {} },
		});
	});

	afterEach(() => {
		globalThis.fetch = origFetch;
		db.close();
	});

	it("runs full multi-channel bundle lifecycle: order → signed webhook → idempotency → expire kick → continuous renewal → manual revoke", async () => {
		// 1. Admin creates a bundle plan (channel + chat)
		const { planId } = await createPlanCommand({
			name: "Club VIP Bundle",
			price: 1500,
			currency: "RUB",
			durationDays: 30,
			resources: [
				{ id: "-100555", type: "telegram_channel" },
				{ id: "-100666", type: "telegram_chat" },
			],
		});
		expect(await listPlansQuery()).toHaveLength(1);

		// 2. User creates pending order (persisted BEFORE webhook)
		const userId = "900123";
		const { orderId, paymentUrl } = await createOrderCommand({ userId, planId });
		expect(paymentUrl).toContain(orderId);
		expect((await orderAdapter.findOrderById({ id: orderId }))?.status).toBe(
			"pending",
		);
		expect(await checkAccessQuery({ userId, resourceId: "-100555" })).toBe(false);

		// 3. Forged unsigned webhook rejected
		const forgedReq = new Request("http://localhost/webhook/payment", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ orderId }),
		});
		await expect(
			verifyAndParsePaymentWebhook(forgedReq, WEBHOOK_CONFIG),
		).rejects.toThrow(WebhookVerificationError);

		// 4. Valid signed webhook confirms order and issues invites for BOTH resources
		const payload = JSON.stringify({ orderId, externalPaymentId: "pay_1" });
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
			orderId: verified.orderId,
			externalPaymentId: verified.externalPaymentId,
		});
		expect(confirm1.success).toBe(true);
		expect(confirm1.alreadyPaid).toBeUndefined();
		expect(confirm1.inviteLinks).toHaveLength(2);
		expect(await checkAccessQuery({ userId, resourceId: "-100555" })).toBe(true);
		expect(await checkAccessQuery({ userId, resourceId: "-100666" })).toBe(true);

		// 5. Duplicate webhook is idempotent (no extra Telegram calls)
		const confirm2 = await confirmPaymentCommand({
			orderId: verified.orderId,
			externalPaymentId: verified.externalPaymentId,
		});
		expect(confirm2.alreadyPaid).toBe(true);
		expect(telegramCalls).toHaveLength(2);

		// 6. Simulate expiration past validUntil
		const active = await findActiveMembershipByUserIdQuery({ userId });
		expect(active?.membership.id).toBe(confirm1.membershipId);
		await membershipAdapter.updateMembership({
			membership: {
				...active!.membership,
				validUntil: new Date(Date.now() - 10_000),
			},
		});
		expect(await checkAccessQuery({ userId, resourceId: "-100555" })).toBe(false);

		// 7. Expiration worker kicks from BOTH channel and chat (ban + unban each)
		const stats = await revokeExpiredMembershipsCommand();
		expect(stats.processedCount).toBe(1);
		expect(stats.revokedCount).toBe(1);
		expect(telegramCalls.filter((c) => c.method === "banChatMember")).toHaveLength(2);
		expect(
			telegramCalls.filter(
				(c) => c.method === "unbanChatMember" && c.body.only_if_banned === true,
			),
		).toHaveLength(2);
		expect(await listActiveMembershipsQuery()).toHaveLength(0);

		// 8. Renewal via Stripe creates a NEW PaymentOrder but extends the SAME Membership!
		const renewalOrder = await createOrderCommand({ userId, planId });
		const stripeBody = JSON.stringify({
			type: "checkout.session.completed",
			data: {
				object: {
					id: "cs_renew",
					client_reference_id: renewalOrder.orderId,
					amount_total: 150000,
					currency: "rub",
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
		const renewed = await confirmPaymentCommand({
			orderId: verifiedStripe.orderId,
			externalPaymentId: verifiedStripe.externalPaymentId,
			paidAmount: verifiedStripe.paidAmount,
			paidCurrency: verifiedStripe.paidCurrency,
		});
		expect(renewed.membershipId).toBe(confirm1.membershipId);
		expect(await orderAdapter.findOrdersByUserId({ userId })).toHaveLength(2);
		expect(await checkAccessQuery({ userId, resourceId: "-100555" })).toBe(true);

		// 9. Manual revoke removes access
		await revokeMembershipCommand({
			membershipId: renewed.membershipId,
			reason: "refund",
		});
		expect(await checkAccessQuery({ userId, resourceId: "-100555" })).toBe(false);
	});

	it("I1: rejects payment confirmation on amount or currency mismatch", async () => {
		const { planId } = await createPlanCommand({
			name: "Price Guard",
			price: 1000,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100111",
		});
		const { orderId } = await createOrderCommand({ userId: "buyer_1", planId });

		await expect(
			confirmPaymentCommand({
				orderId,
				externalPaymentId: "pay_bad_amt",
				paidAmount: 100,
				paidCurrency: "RUB",
			}),
		).rejects.toThrow("Payment mismatch");

		await expect(
			confirmPaymentCommand({
				orderId,
				externalPaymentId: "pay_bad_cur",
				paidAmount: 1000,
				paidCurrency: "USD",
			}),
		).rejects.toThrow("Payment mismatch");
	});

	it("I2: self-heals when order was marked paid before invite was issued", async () => {
		const { planId } = await createPlanCommand({
			name: "Heal Plan",
			price: 500,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100444",
		});
		const { orderId } = await createOrderCommand({ userId: "heal_u", planId });

		const order = await orderAdapter.findOrderById({ id: orderId });
		await orderAdapter.updateOrder({
			order: { ...order!, status: "paid", externalPaymentId: "ext_partial" },
		});

		const healed = await confirmPaymentCommand({
			orderId,
			externalPaymentId: "ext_partial",
		});
		expect(healed.success).toBe(true);
		expect(healed.alreadyPaid).toBeUndefined();
		expect(healed.inviteLinks).toHaveLength(1);
		expect(await checkAccessQuery({ userId: "heal_u", resourceId: "-100444" })).toBe(
			true,
		);
	});

	it("I4: serializes concurrent confirmPaymentCommand calls into one invite", async () => {
		const { planId } = await createPlanCommand({
			name: "Race Plan",
			price: 700,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100777",
		});
		const { orderId } = await createOrderCommand({ userId: "race_u", planId });

		const [r1, r2] = await Promise.all([
			confirmPaymentCommand({ orderId, externalPaymentId: "ext_race" }),
			confirmPaymentCommand({ orderId, externalPaymentId: "ext_race" }),
		]);
		expect(r1.success).toBe(true);
		expect(r2.success).toBe(true);
		expect(
			telegramCalls.filter((c) => c.method === "createChatInviteLink"),
		).toHaveLength(1);
	});

	it("P1: grantManualAccessCommand grants VIP access with ZERO PaymentOrder and extends cleanly", async () => {
		const { planId } = await createPlanCommand({
			name: "VIP Free",
			price: 0,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100999",
		});

		const first = await grantManualAccessCommand({
			userId: "vip_1",
			planId,
			durationDays: 10,
		});
		expect(first.extended).toBe(false);
		expect(first.inviteLinks).toHaveLength(1);
		expect(await orderAdapter.findOrdersByUserId({ userId: "vip_1" })).toHaveLength(
			0,
		);

		const second = await grantManualAccessCommand({
			userId: "vip_1",
			planId,
			durationDays: 15,
		});
		expect(second.extended).toBe(true);
		expect(second.membershipId).toBe(first.membershipId);
	});

	it("P1: findExpiringMembershipsQuery returns only memberships expiring within horizon", async () => {
		const { planId } = await createPlanCommand({
			name: "Remind Plan",
			price: 500,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100123",
		});

		const now = new Date("2026-12-26T12:00:00Z");
		const dayMs = 24 * 60 * 60 * 1000;

		const soon = await grantManualAccessCommand({ userId: "u_soon", planId });
		const soonM = await membershipAdapter.findMembershipById({
			id: soon.membershipId,
		});
		await membershipAdapter.updateMembership({
			membership: { ...soonM!, validUntil: new Date(now.getTime() + 2 * dayMs) },
		});

		const far = await grantManualAccessCommand({ userId: "u_far", planId });
		const farM = await membershipAdapter.findMembershipById({
			id: far.membershipId,
		});
		await membershipAdapter.updateMembership({
			membership: { ...farM!, validUntil: new Date(now.getTime() + 20 * dayMs) },
		});

		const reminders = await findExpiringMembershipsQuery({
			withinDays: 3,
			now,
		});
		expect(reminders).toHaveLength(1);
		expect(reminders[0].userId).toBe("u_soon");
		expect(reminders[0].daysLeft).toBe(2);
	});

	it("supports custom templates and resetting back to default", async () => {
		const initial = await getFormattedMessageQuery("payment_confirmed", {
			expiresAt: "2027-01-01",
		});
		await updateTemplateCommand({
			key: "payment_confirmed",
			content: "Custom until {{expiresAt}}",
		});
		expect(
			await getFormattedMessageQuery("payment_confirmed", {
				expiresAt: "2027-02-02",
			}),
		).toBe("Custom until 2027-02-02");
		expect((await resetTemplateCommand({ key: "payment_confirmed" })).success).toBe(
			true,
		);
		expect(
			await getFormattedMessageQuery("payment_confirmed", {
				expiresAt: "2027-03-03",
			}),
		).toBe(initial.replace("2027-01-01", "2027-03-03"));
	});

	it("Negative paths: rejects duplicate plan names, unknown plan/order/membership IDs, double revoke, and invalid template keys", async () => {
		const { planId } = await createPlanCommand({
			name: "Unique Plan",
			price: 100,
			currency: "RUB",
			durationDays: 30,
			channelId: "-1001",
		});

		await expect(
			createPlanCommand({
				name: "Unique Plan",
				price: 200,
				currency: "RUB",
				durationDays: 30,
				channelId: "-1002",
			}),
		).rejects.toThrow('Plan with name "Unique Plan" already exists');

		await expect(
			createOrderCommand({ userId: "u1", planId: crypto.randomUUID() }),
		).rejects.toThrow("Plan not found");

		await expect(
			confirmPaymentCommand({
				orderId: crypto.randomUUID(),
				externalPaymentId: "ext_missing",
			}),
		).rejects.toThrow("Payment order not found");

		await expect(
			revokeMembershipCommand({ membershipId: crypto.randomUUID() }),
		).rejects.toThrow("Membership not found");

		const granted = await grantManualAccessCommand({ userId: "3001", planId });
		await revokeMembershipCommand({ membershipId: granted.membershipId });
		await expect(
			revokeMembershipCommand({ membershipId: granted.membershipId }),
		).rejects.toThrow("Membership is already revoked");

		await expect(
			updateTemplateCommand({ key: "nonexistent" as any, content: "x" }),
		).rejects.toThrow();
		expect(
			(await resetTemplateCommand({ key: "nonexistent" })).success,
		).toBe(false);
	});

	it("Failure isolation: Telegram outage during confirmPayment keeps order pending and retry succeeds; outage on one expired user does not block revoking another", async () => {
		const { planId } = await createPlanCommand({
			name: "Resilient Plan",
			price: 300,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100888",
		});

		// 1. Telegram fails on first confirmPayment attempt
		const { orderId } = await createOrderCommand({ userId: "1001", planId });
		const prevFetch = globalThis.fetch;
		let failCreateInvite = true;
		globalThis.fetch = (async (
			url: string | URL | Request,
			init?: RequestInit,
		) => {
			if (String(url).endsWith("/createChatInviteLink") && failCreateInvite) {
				return new Response(
					JSON.stringify({ ok: false, description: "Telegram 503" }),
				);
			}
			return prevFetch(url, init);
		}) as unknown as typeof fetch;

		await expect(
			confirmPaymentCommand({ orderId, externalPaymentId: "ext_retry_1" }),
		).rejects.toThrow("Telegram 503");

		// Order must remain pending (not prematurely marked paid)
		expect((await orderAdapter.findOrderById({ id: orderId }))?.status).toBe(
			"pending",
		);

		// Telegram recovers -> retry succeeds cleanly
		failCreateInvite = false;
		const recovered = await confirmPaymentCommand({
			orderId,
			externalPaymentId: "ext_retry_1",
		});
		expect(recovered.success).toBe(true);
		expect((await orderAdapter.findOrderById({ id: orderId }))?.status).toBe(
			"paid",
		);

		// 2. Two expired users: Telegram fails on user 2001, must still revoke user 2002
		const m1 = await grantManualAccessCommand({ userId: "2001", planId });
		const m2 = await grantManualAccessCommand({ userId: "2002", planId });
		const past = new Date(Date.now() - 60_000);
		for (const id of [m1.membershipId, m2.membershipId]) {
			const row = await membershipAdapter.findMembershipById({ id });
			await membershipAdapter.updateMembership({
				membership: { ...row!, validUntil: past },
			});
		}

		globalThis.fetch = (async (
			url: string | URL | Request,
			init?: RequestInit,
		) => {
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			if (String(url).endsWith("/banChatMember") && body.user_id === 2001) {
				return new Response(
					JSON.stringify({ ok: false, description: "Bot kicked from chat" }),
				);
			}
			return prevFetch(url, init);
		}) as unknown as typeof fetch;

		const stats = await revokeExpiredMembershipsCommand();
		expect(stats.processedCount).toBe(2);
		expect(stats.revokedCount).toBe(1);
		expect(
			stats.details.find((d) => d.userId === "2001")?.revoked,
		).toBe(false);
		expect(
			stats.details.find((d) => d.userId === "2002")?.revoked,
		).toBe(true);
		// Failed user stays active for next retry; succeeded user is expired
		expect(
			(await membershipAdapter.findMembershipById({ id: m1.membershipId }))
				?.status,
		).toBe("active");
		expect(
			(await membershipAdapter.findMembershipById({ id: m2.membershipId }))
				?.status,
		).toBe("expired");
	});
});
