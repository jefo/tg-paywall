import { describe, it, expect } from "bun:test";
import Database from "bun:sqlite";
import { SqlitePlanAdapter } from "./infrastructure/adapters/sqlite-plan.adapter";
import { SqliteOrderAdapter } from "./infrastructure/adapters/sqlite-order.adapter";
import { SqliteMembershipAdapter } from "./infrastructure/adapters/sqlite-membership.adapter";
import { SqliteTemplateAdapter } from "./infrastructure/adapters/sqlite-template.adapter";

describe("SQLite Adapter Contracts", () => {
	it("SqlitePlanAdapter persists multi-resource plans", async () => {
		const db = new Database(":memory:");
		const adapter = new SqlitePlanAdapter(db);
		const now = new Date();
		const plan = {
			id: crypto.randomUUID(),
			name: "Pro Bundle",
			price: { amount: 990, currency: "RUB" },
			durationDays: 30,
			resources: [
				{ id: "-1001", type: "telegram_channel" as const },
				{ id: "-1002", type: "telegram_chat" as const },
			],
			createdAt: now,
			updatedAt: now,
		};

		await adapter.savePlan({ plan });
		const byId = await adapter.findPlanById({ id: plan.id });
		expect(byId?.name).toBe("Pro Bundle");
		expect(byId?.resources).toHaveLength(2);
		expect((await adapter.findPlanByName({ name: "Pro Bundle" }))?.id).toBe(
			plan.id,
		);
		expect(await adapter.listPlans()).toHaveLength(1);
		db.close();
	});

	it("SqliteOrderAdapter saves, updates, and queries payment orders", async () => {
		const db = new Database(":memory:");
		const adapter = new SqliteOrderAdapter(db);
		const now = new Date();
		const order = {
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			money: { amount: 500, currency: "RUB" },
			status: "pending" as const,
			createdAt: now,
			updatedAt: now,
		};

		await adapter.saveOrder({ order });
		expect((await adapter.findOrderById({ id: order.id }))?.status).toBe(
			"pending",
		);
		await adapter.updateOrder({
			order: { ...order, status: "paid", externalPaymentId: "ext_1" },
		});
		expect((await adapter.findOrderById({ id: order.id }))?.status).toBe("paid");
		expect(await adapter.findOrdersByUserId({ userId: "u1" })).toHaveLength(1);
		db.close();
	});

	it("SqliteMembershipAdapter persists memberships and finds expired ones", async () => {
		const db = new Database(":memory:");
		const adapter = new SqliteMembershipAdapter(db);
		const now = new Date();
		const past = new Date(now.getTime() - 60_000);
		const planId = crypto.randomUUID();
		const membership = {
			id: crypto.randomUUID(),
			userId: "u1",
			planId,
			resources: [{ id: "-1001", type: "telegram_channel" as const }],
			status: "active" as const,
			validUntil: past,
			inviteIssued: true,
			createdAt: now,
			updatedAt: now,
		};

		await adapter.saveMembership({ membership });
		expect(
			(await adapter.findMembershipByUserAndPlan({ userId: "u1", planId }))?.id,
		).toBe(membership.id);
		const expired = await adapter.findExpiredMemberships({ now });
		expect(expired).toHaveLength(1);
		expect(expired[0].id).toBe(membership.id);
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
		expect(
			(await adapter.getTemplate({ key: "payment_confirmed" }))?.content,
		).toBe("Custom text");
		await adapter.deleteTemplate({ key: "payment_confirmed" });
		expect(await adapter.getTemplate({ key: "payment_confirmed" })).toBeNull();
		db.close();
	});
});
