import { describe, it, expect } from "bun:test";
import {
	ManualClock,
	MoneySchema,
	toMinorUnits,
	moneyEquals,
	Plan,
	PaymentOrder,
	PaymentTransaction,
	Membership,
	membershipHasAccessTo,
	hasEffectiveAccessTo,
	membershipDaysRemaining,
	membershipIsExpiringWithin,
	DeliveryJob,
} from "./domain";

describe("Domain Layer (M1.1 Contracts)", () => {
	it("Money converts zero-decimal (XTR) and two-decimal (RUB/USD) currencies accurately", () => {
		const stars = MoneySchema.parse({ amount: 250, currency: "xtr" });
		expect(stars.currency).toBe("XTR");
		expect(toMinorUnits(stars)).toBe(250);

		const rub = MoneySchema.parse({ amount: 990.5, currency: "rub" });
		expect(toMinorUnits(rub)).toBe(99050);

		expect(moneyEquals(rub, { amount: 990.5, currency: "RUB" })).toBe(true);
		expect(moneyEquals(rub, { amount: 990.5, currency: "USD" })).toBe(false);
	});

	it("Plan supports multi-resource bundles, deduplicates resources, and bumps version", () => {
		const clock = new ManualClock("2026-06-01T10:00:00.000Z");
		const plan = Plan.create({
			id: crypto.randomUUID(),
			name: "VIP Bundle",
			price: { amount: 2500, currency: "RUB" },
			durationDays: 30,
			resources: [{ id: "-1001", type: "telegram_channel" }],
			version: 1,
			createdAt: clock.now(),
			updatedAt: clock.now(),
		});

		plan.actions.addResource({ id: "-1002", type: "telegram_chat" }, clock.now());
		plan.actions.addResource({ id: "-1002", type: "telegram_chat" }, clock.now());
		expect(plan.props.resources).toHaveLength(2);
		expect(plan.props.version).toBe(2);
	});

	it("PaymentOrder and PaymentTransaction separate intent from provider attempts (failed attempt A -> succeeded attempt B)", () => {
		const clock = new ManualClock("2026-06-01T10:00:00.000Z");
		const order = PaymentOrder.create({
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			money: { amount: 990, currency: "RUB" },
			status: "pending",
			createdAt: clock.now(),
			updatedAt: clock.now(),
		});

		expect(() => order.actions.assertPaymentMatches(500, "RUB")).toThrow();
		expect(() => order.actions.assertPaymentMatches(990, "USD")).toThrow();
		expect(() => order.actions.assertPaymentMatches(990, "RUB")).not.toThrow();

		// Attempt 1 with Provider A fails — order remains pending
		const txA = PaymentTransaction.create({
			id: crypto.randomUUID(),
			orderId: order.id,
			provider: "yookassa",
			externalPaymentId: "yk_attempt_1",
			money: order.props.money,
			status: "pending",
			createdAt: clock.now(),
			updatedAt: clock.now(),
		});
		txA.actions.markFailed("insufficient_funds", clock.advanceSeconds(10));
		expect(txA.props.status).toBe("failed");
		expect(order.props.status).toBe("pending");

		// Attempt 2 with Provider B succeeds — same order transitions to paid
		const txB = PaymentTransaction.create({
			id: crypto.randomUUID(),
			orderId: order.id,
			provider: "stripe",
			externalPaymentId: "cs_attempt_2",
			money: order.props.money,
			status: "pending",
			createdAt: clock.advanceSeconds(20),
			updatedAt: clock.now(),
		});
		txB.actions.markSucceeded(clock.advanceSeconds(5));
		expect(txB.props.status).toBe("succeeded");
		expect(txB.props.confirmedAt).toEqual(clock.now());

		const membershipId = crypto.randomUUID();
		order.actions.markPaid(txB.id, membershipId, clock.now());
		expect(order.props.status).toBe("paid");
		expect(order.props.paidTransactionId).toBe(txB.id);
		expect(() => order.actions.markPaid(txB.id, membershipId, clock.now())).toThrow();

		order.actions.refund(clock.advanceSeconds(60));
		expect(order.props.status).toBe("refunded");
	});

	it("Membership computes access, daysRemaining, expiring horizon, and extends cleanly", () => {
		const clock = new ManualClock("2026-12-01T00:00:00.000Z");
		const dayMs = 24 * 60 * 60 * 1000;
		const t0 = clock.now();
		const membership = Membership.create({
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			planVersion: 1,
			resources: [
				{ id: "-1001", type: "telegram_channel" },
				{ id: "-1002", type: "telegram_chat" },
			],
			status: "active",
			validUntil: new Date(t0.getTime() + 10 * dayMs),
			createdAt: t0,
			updatedAt: t0,
		});

		expect(membershipHasAccessTo(membership.props, "-1001", t0)).toBe(true);
		expect(membershipHasAccessTo(membership.props, "-1002", t0)).toBe(true);
		expect(membershipHasAccessTo(membership.props, "-9999", t0)).toBe(false);
		expect(membershipDaysRemaining(membership.props, t0)).toBe(10);
		expect(membershipIsExpiringWithin(membership.props, 3, t0)).toBe(false);

		const t8 = clock.advanceDays(8);
		expect(membershipIsExpiringWithin(membership.props, 3, t8)).toBe(true);
		expect(membershipDaysRemaining(membership.props, t8)).toBe(2);

		membership.actions.extend(30, { now: t8 });
		expect(membershipDaysRemaining(membership.props, t8)).toBe(32);

		const tPast = clock.advanceDays(52);
		membership.actions.expire(tPast);
		expect(membershipHasAccessTo(membership.props, "-1001", tPast)).toBe(false);

		membership.actions.extend(15, { now: tPast });
		expect(membership.props.status).toBe("active");
		expect(membershipDaysRemaining(membership.props, tPast)).toBe(15);
	});

	it("Effective access invariant: expiring Membership A does NOT revoke access while Membership B still covers resource X", () => {
		const clock = new ManualClock("2026-06-01T00:00:00.000Z");
		const dayMs = 24 * 60 * 60 * 1000;
		const t0 = clock.now();

		const membershipA = Membership.create({
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			planVersion: 1,
			resources: [{ id: "-100X", type: "telegram_channel" }],
			status: "active",
			validUntil: new Date(t0.getTime() + 10 * dayMs),
			createdAt: t0,
			updatedAt: t0,
		});

		const membershipB = Membership.create({
			id: crypto.randomUUID(),
			userId: "u1",
			planId: crypto.randomUUID(),
			planVersion: 1,
			resources: [
				{ id: "-100X", type: "telegram_channel" },
				{ id: "-100Y", type: "telegram_chat" },
			],
			status: "active",
			validUntil: new Date(t0.getTime() + 30 * dayMs),
			createdAt: t0,
			updatedAt: t0,
		});

		// Day 15: A expires, B is still valid
		const t15 = clock.advanceDays(15);
		membershipA.actions.expire(t15);

		expect(membershipHasAccessTo(membershipA.props, "-100X", t15)).toBe(false);
		expect(
			hasEffectiveAccessTo([membershipA.props, membershipB.props], "u1", "-100X", t15),
		).toBe(true);

		// Day 35: B also expires -> effective access becomes false
		const t35 = clock.advanceDays(20);
		membershipB.actions.expire(t35);
		expect(
			hasEffectiveAccessTo([membershipA.props, membershipB.props], "u1", "-100X", t35),
		).toBe(false);
	});

	it("DeliveryJob enforces fencing token and transitions crashed non-idempotent issue_invite to unknown", () => {
		const clock = new ManualClock("2026-06-01T10:00:00.000Z");
		const job = DeliveryJob.create({
			id: crypto.randomUUID(),
			idempotencyKey: "tx:1:issue_invite:-1001",
			kind: "issue_invite",
			membershipId: crypto.randomUUID(),
			userId: "u1",
			resourceId: "-1001",
			payloadJson: JSON.stringify({ resourceId: "-1001" }),
			status: "pending",
			attemptCount: 0,
			maxAttempts: 5,
			nextAttemptAt: clock.now(),
			fencingToken: 0,
			createdAt: clock.now(),
			updatedAt: clock.now(),
		});

		// Worker-1 claims job (fencingToken = 1)
		job.actions.claim("worker-1", 30_000, clock.now());
		expect(job.props.fencingToken).toBe(1);
		expect(job.props.status).toBe("processing");

		// External call starts, then worker-1 crashes before writing result
		job.actions.markExternalCallStarted(1, clock.advanceSeconds(1));

		// Lease expires after 30s
		clock.advanceSeconds(35);
		job.actions.handleExpiredLease(clock.now());
		expect(job.props.status).toBe("unknown");

		// Stale worker-1 wakes up and tries to markDone -> rejected
		expect(() => job.actions.markDone(1, "{}", clock.now())).toThrow();

		// Blind operator replay of unknown job without forceUnknown -> rejected
		expect(() => job.actions.operatorReplay({ now: clock.now() })).toThrow();

		// Explicit forced replay or operator resolve succeeds
		job.actions.operatorReplay({ forceUnknown: true, now: clock.now() });
		expect(job.props.status).toBe("pending");
		expect(job.props.attemptCount).toBe(0);
	});

	it("DeliveryJob requeues lease expiry BEFORE external call started (safe retry)", () => {
		const clock = new ManualClock("2026-06-01T10:00:00.000Z");
		const job = DeliveryJob.create({
			id: crypto.randomUUID(),
			idempotencyKey: "tx:2:issue_invite:-1001",
			kind: "issue_invite",
			membershipId: crypto.randomUUID(),
			userId: "u1",
			resourceId: "-1001",
			payloadJson: JSON.stringify({ resourceId: "-1001" }),
			status: "pending",
			attemptCount: 0,
			maxAttempts: 5,
			nextAttemptAt: clock.now(),
			fencingToken: 0,
			createdAt: clock.now(),
			updatedAt: clock.now(),
		});

		job.actions.claim("worker-1", 30_000, clock.now());
		// Crash BEFORE markExternalCallStarted
		clock.advanceSeconds(35);
		job.actions.handleExpiredLease(clock.now());
		expect(job.props.status).toBe("retry_wait");
	});
});
