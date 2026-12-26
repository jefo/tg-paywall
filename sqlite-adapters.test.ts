import { describe, it, expect } from "bun:test";
import Database from "bun:sqlite";
import { SqlitePlanAdapter } from "./infrastructure/adapters/sqlite-plan.adapter";
import { SqliteSubscriptionAdapter } from "./infrastructure/adapters/sqlite-subscription.adapter";
import { SqliteTemplateAdapter } from "./infrastructure/adapters/sqlite-template.adapter";

describe("SQLite Adapter Contracts", () => {
	it("SqlitePlanAdapter saves, finds, and lists plans", async () => {
		const db = new Database(":memory:");
		const adapter = new SqlitePlanAdapter(db);
		const now = new Date();
		const plan = {
			id: crypto.randomUUID(),
			name: "Pro Plan",
			group: "standard",
			accessLevel: "resident" as const,
			price: 990,
			currency: "RUB",
			durationDays: 30,
			trialDays: 0,
			isRecurring: false,
			channelId: "-1001234567890",
			createdAt: now,
			updatedAt: now,
		};

		await adapter.savePlan({ plan });
		expect((await adapter.findPlanById({ id: plan.id }))?.name).toBe("Pro Plan");
		expect((await adapter.findPlanByName({ name: "Pro Plan" }))?.id).toBe(
			plan.id,
		);
		expect(await adapter.listPlans()).toHaveLength(1);
		db.close();
	});

	it("SqliteSubscriptionAdapter persists subscriptions, expired queries, and access grants", async () => {
		const db = new Database(":memory:");
		const adapter = new SqliteSubscriptionAdapter(db);
		const now = new Date();
		const past = new Date(now.getTime() - 60_000);
		const subId = crypto.randomUUID();
		const planId = crypto.randomUUID();

		await adapter.saveSubscription({
			subscription: {
				id: subId,
				userId: "u1",
				planId,
				status: "active",
				expiresAt: past,
				price: 500,
				currency: "RUB",
				createdAt: now,
				updatedAt: now,
			},
		});

		const found = await adapter.findSubscriptionById({ id: subId });
		expect(found?.status).toBe("active");

		const expired = await adapter.findExpiredSubscriptions({ now });
		expect(expired).toHaveLength(1);
		expect(expired[0].id).toBe(subId);

		const grantId = crypto.randomUUID();
		await adapter.saveAccessGrant({
			accessGrant: {
				id: grantId,
				userId: "u1",
				resourceId: "-1001",
				resourceType: "telegram_channel",
				status: "active",
				subscriptionId: subId,
				createdAt: now,
				updatedAt: now,
			},
		});

		expect(
			(await adapter.findAccessGrantBySubscriptionId({ subscriptionId: subId }))
				?.id,
		).toBe(grantId);
		expect(await adapter.findAccessGrantsByUserId({ userId: "u1" })).toHaveLength(
			1,
		);
		db.close();
	});

	it("SqliteTemplateAdapter saves, fetches, and deletes templates", async () => {
		const db = new Database(":memory:");
		const adapter = new SqliteTemplateAdapter(db);

		expect(await adapter.getTemplate({ key: "payment_confirmed" })).toBeNull();
		await adapter.saveTemplate({
			key: "payment_confirmed",
			content: "Custom text",
		});
		expect((await adapter.getTemplate({ key: "payment_confirmed" }))?.content).toBe(
			"Custom text",
		);
		await adapter.deleteTemplate({ key: "payment_confirmed" });
		expect(await adapter.getTemplate({ key: "payment_confirmed" })).toBeNull();
		db.close();
	});
});
