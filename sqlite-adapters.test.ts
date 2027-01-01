import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import Database from "bun:sqlite";
import {
	SqlitePlanAdapter,
	SqliteOrderAdapter,
	SqliteMembershipAdapter,
	SqliteTemplateAdapter,
} from "./infrastructure";

describe("Legacy SQLite Adapter Contracts", () => {
	let db: Database;

	beforeEach(() => {
		db = new Database(":memory:");
	});

	afterEach(() => {
		db.close();
	});

	it("SqlitePlanAdapter persists multi-resource plans with version", async () => {
		const adapter = new SqlitePlanAdapter(db);
		const now = new Date();
		const plan = {
			id: crypto.randomUUID(),
			name: "Pro Bundle",
			price: { amount: 1500, currency: "RUB" },
			durationDays: 30,
			resources: [
				{ id: "-100111", type: "telegram_channel" as const },
				{ id: "-100222", type: "telegram_chat" as const },
			],
			version: 1,
			createdAt: now,
			updatedAt: now,
		};

		await adapter.savePlan({ plan });
		const found = await adapter.findPlanById({ id: plan.id });
		expect(found).not.toBeNull();
		expect(found?.resources).toHaveLength(2);
		expect(found?.price).toEqual({ amount: 1500, currency: "RUB" });
		expect(found?.version).toBe(1);
	});

	it("SqliteOrderAdapter saves, updates, and queries payment orders", async () => {
		const adapter = new SqliteOrderAdapter(db);
		const now = new Date();
		const order = {
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			money: { amount: 990, currency: "RUB" },
			status: "pending" as const,
			createdAt: now,
			updatedAt: now,
		};

		await adapter.saveOrder({ order });
		const txId = crypto.randomUUID();
		await adapter.updateOrder({
			order: { ...order, status: "paid", paidTransactionId: txId },
		});

		const found = await adapter.findOrderById({ id: order.id });
		expect(found?.status).toBe("paid");
		expect(found?.paidTransactionId).toBe(txId);
	});

	it("SqliteMembershipAdapter persists memberships and finds expired ones", async () => {
		const adapter = new SqliteMembershipAdapter(db);
		const past = new Date(Date.now() - 60_000);
		const membership = {
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			planVersion: 1,
			resources: [{ id: "-100111", type: "telegram_channel" as const }],
			status: "active" as const,
			validUntil: past,
			createdAt: past,
			updatedAt: past,
		};

		await adapter.saveMembership({ membership });
		const expired = await adapter.findExpiredMemberships({ now: new Date() });
		expect(expired).toHaveLength(1);
		expect(expired[0].id).toBe(membership.id);
	});

	it("SqliteTemplateAdapter saves, fetches, and deletes templates", async () => {
		const adapter = new SqliteTemplateAdapter(db);
		await adapter.saveTemplate({ key: "welcome", content: "Hello!" });
		const found = await adapter.getTemplate({ key: "welcome" });
		expect(found?.content).toBe("Hello!");

		await adapter.deleteTemplate({ key: "welcome" });
		expect(await adapter.getTemplate({ key: "welcome" })).toBeNull();
	});
});
