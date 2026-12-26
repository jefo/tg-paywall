import { describe, it, expect } from "bun:test";
import {
	MoneySchema,
	toMinorUnits,
	moneyEquals,
	Plan,
	PaymentOrder,
	Membership,
	membershipHasAccessTo,
	membershipDaysRemaining,
	membershipIsExpiringWithin,
} from "./domain";

describe("Domain Layer", () => {
	it("Money converts zero-decimal (XTR) and two-decimal (RUB/USD) currencies accurately", () => {
		const stars = MoneySchema.parse({ amount: 250, currency: "xtr" });
		expect(stars.currency).toBe("XTR");
		expect(toMinorUnits(stars)).toBe(250);

		const rub = MoneySchema.parse({ amount: 990.5, currency: "rub" });
		expect(toMinorUnits(rub)).toBe(99050);

		expect(moneyEquals(rub, { amount: 990.5, currency: "RUB" })).toBe(true);
		expect(moneyEquals(rub, { amount: 990.5, currency: "USD" })).toBe(false);
	});

	it("Plan supports multi-resource bundles and deduplicates resources", () => {
		const now = new Date();
		const plan = Plan.create({
			id: crypto.randomUUID(),
			name: "VIP Bundle",
			price: { amount: 2500, currency: "RUB" },
			durationDays: 30,
			resources: [{ id: "-1001", type: "telegram_channel" }],
			createdAt: now,
			updatedAt: now,
		});

		plan.actions.addResource({ id: "-1002", type: "telegram_chat" });
		plan.actions.addResource({ id: "-1002", type: "telegram_chat" });
		expect(plan.props.resources).toHaveLength(2);
	});

	it("PaymentOrder enforces FSM transitions and payment matching", () => {
		const now = new Date();
		const order = PaymentOrder.create({
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			money: { amount: 1000, currency: "RUB" },
			status: "pending",
			createdAt: now,
			updatedAt: now,
		});

		expect(() => order.actions.assertPaymentMatches(500, "RUB")).toThrow();
		expect(() => order.actions.assertPaymentMatches(1000, "USD")).toThrow();
		expect(() => order.actions.assertPaymentMatches(1000, "RUB")).not.toThrow();

		const membershipId = crypto.randomUUID();
		order.actions.markPaid("ext_1", membershipId, now);
		expect(order.props.status).toBe("paid");
		expect(() => order.actions.markPaid("ext_2", membershipId, now)).toThrow();

		order.actions.refund(now);
		expect(order.props.status).toBe("refunded");
	});

	it("Membership computes access, daysRemaining, expiring horizon, and extends cleanly", () => {
		const t0 = new Date("2026-12-01T00:00:00Z");
		const dayMs = 24 * 60 * 60 * 1000;
		const membership = Membership.create({
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			resources: [
				{ id: "-1001", type: "telegram_channel" },
				{ id: "-1002", type: "telegram_chat" },
			],
			status: "active",
			validUntil: new Date(t0.getTime() + 10 * dayMs),
			inviteIssued: true,
			createdAt: t0,
			updatedAt: t0,
		});

		expect(membershipHasAccessTo(membership.props, "-1001", t0)).toBe(true);
		expect(membershipHasAccessTo(membership.props, "-1002", t0)).toBe(true);
		expect(membershipHasAccessTo(membership.props, "-9999", t0)).toBe(false);
		expect(membershipDaysRemaining(membership.props, t0)).toBe(10);
		expect(membershipIsExpiringWithin(membership.props, 3, t0)).toBe(false);

		const t8 = new Date(t0.getTime() + 8 * dayMs);
		expect(membershipIsExpiringWithin(membership.props, 3, t8)).toBe(true);
		expect(membershipDaysRemaining(membership.props, t8)).toBe(2);

		// Extend while active adds on top of current validUntil
		membership.actions.extend(30, undefined, t8);
		expect(membershipDaysRemaining(membership.props, t8)).toBe(32);

		// Expire and reactivate via extend starts fresh from now
		const tPast = new Date(t0.getTime() + 60 * dayMs);
		membership.actions.expire(tPast);
		expect(membershipHasAccessTo(membership.props, "-1001", tPast)).toBe(false);

		membership.actions.extend(15, undefined, tPast);
		expect(membership.props.status).toBe("active");
		expect(membershipDaysRemaining(membership.props, tPast)).toBe(15);
	});
});
