import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { ManualClock, DeliveryJob, PaymentTransaction } from "./domain";
import type { PaywallTransactionPort } from "./application/ports/storage.port";
import { SqliteUnitOfWork, PostgresUnitOfWork } from "./infrastructure";
import { core, bindStorageFromUnitOfWork } from "./paywall.composition";
import {
	createPlanCommand,
	createOrderCommand,
	confirmPaymentCommand,
} from "./application";

/**
 * Unified Storage Contract Suite (AC-3.1, AC-3.2, AC-3.4).
 *
 * Runs the EXACT SAME behavioral contract against both SqliteUnitOfWork
 * and PostgresUnitOfWork without modifying a single line of domain/ or application/.
 */
function runStorageContractSuite(
	adapterName: string,
	createUow: () => Promise<{ uow: PaywallTransactionPort; cleanup: () => Promise<void> }>,
) {
	describe(`Storage Contract: ${adapterName}`, () => {
		let uow: PaywallTransactionPort;
		let cleanup: () => Promise<void>;
		let clock: ManualClock;

		beforeEach(async () => {
			clock = new ManualClock("2026-06-01T10:00:00.000Z");
			const created = await createUow();
			uow = created.uow;
			cleanup = created.cleanup;
		});

		afterEach(async () => {
			await cleanup();
		});

		it("persists plans, orders, unique transactions, webhook events, memberships, audit, and notifications", async () => {
			const now = clock.now();
			const planId = crypto.randomUUID();
			const orderId = crypto.randomUUID();
			const txId1 = crypto.randomUUID();
			const txId2 = crypto.randomUUID();
			const membershipId = crypto.randomUUID();

			await uow.runInTransaction(async (tx) => {
				await tx.plans.savePlan({
					id: planId,
					name: "Pro Bundle",
					price: { amount: 1500, currency: "RUB" },
					durationDays: 30,
					resources: [
						{ id: "-1001", type: "telegram_channel" },
						{ id: "-1002", type: "telegram_chat" },
					],
					version: 1,
					createdAt: now,
					updatedAt: now,
				});

				await tx.orders.saveOrder({
					id: orderId,
					userId: "u1",
					planId,
					money: { amount: 1500, currency: "RUB" },
					status: "pending",
					createdAt: now,
					updatedAt: now,
				});

				// Level-1 dedup: webhook event
				const ev1 = await tx.webhooks.recordIfNew({
					provider: "stripe",
					eventId: "evt_1",
					eventType: "checkout.session.completed",
					payloadHash: "abc123",
					receivedAt: now,
				});
				const ev2 = await tx.webhooks.recordIfNew({
					provider: "stripe",
					eventId: "evt_1",
					eventType: "checkout.session.completed",
					payloadHash: "abc123",
					receivedAt: now,
				});
				expect(ev1.inserted).toBe(true);
				expect(ev2.inserted).toBe(false);

				// Level-2 dedup: UNIQUE(provider, externalPaymentId)
				const t1 = PaymentTransaction.create({
					id: txId1,
					orderId,
					provider: "stripe",
					externalPaymentId: "cs_ext_1",
					money: { amount: 1500, currency: "RUB" },
					status: "succeeded",
					confirmedAt: now,
					createdAt: now,
					updatedAt: now,
				});
				const tDup = PaymentTransaction.create({
					id: txId2,
					orderId,
					provider: "stripe",
					externalPaymentId: "cs_ext_1",
					money: { amount: 1500, currency: "RUB" },
					status: "succeeded",
					confirmedAt: now,
					createdAt: now,
					updatedAt: now,
				});
				const ins1 = await tx.transactions.insertOrFindByExternalId(t1.props);
				const ins2 = await tx.transactions.insertOrFindByExternalId(tDup.props);
				expect(ins1.inserted).toBe(true);
				expect(ins2.inserted).toBe(false);
				expect(ins2.transaction.id).toBe(txId1);

				await tx.memberships.saveMembership({
					id: membershipId,
					userId: "u1",
					planId,
					planVersion: 1,
					resources: [
						{ id: "-1001", type: "telegram_channel" },
						{ id: "-1002", type: "telegram_chat" },
					],
					status: "active",
					validUntil: new Date(now.getTime() + 30 * 86_400_000),
					createdAt: now,
					updatedAt: now,
				});

				await tx.memberships.appendAudit({
					id: crypto.randomUUID(),
					membershipId,
					userId: "u1",
					source: "payment",
					actorId: "provider:stripe",
					reason: "Initial purchase",
					newValidUntil: new Date(now.getTime() + 30 * 86_400_000),
					createdAt: now,
				});

				expect(
					await tx.notifications.recordIfNew({
						membershipId,
						kind: "expiring_soon",
						bucket: "2026-07-01:d3",
						sentAt: now,
					}),
				).toBe(true);
				expect(
					await tx.notifications.recordIfNew({
						membershipId,
						kind: "expiring_soon",
						bucket: "2026-07-01:d3",
						sentAt: now,
					}),
				).toBe(false);
			});

			const audit = await uow.runInTransaction((tx) =>
				tx.memberships.listAuditByMembershipId(membershipId),
			);
			expect(audit).toHaveLength(1);
			expect(audit[0].source).toBe("payment");
		});

		it("rolls back atomically on error (no partial transaction, membership, or outbox job left behind)", async () => {
			const now = clock.now();
			const orderId = crypto.randomUUID();
			const membershipId = crypto.randomUUID();

			await expect(
				uow.runInTransaction(async (tx) => {
					await tx.transactions.insertOrFindByExternalId({
						id: crypto.randomUUID(),
						orderId,
						provider: "stripe",
						externalPaymentId: "cs_rollback_1",
						money: { amount: 990, currency: "RUB" },
						status: "succeeded",
						confirmedAt: now,
						createdAt: now,
						updatedAt: now,
					});
					await tx.memberships.saveMembership({
						id: membershipId,
						userId: "u_rb",
						planId: crypto.randomUUID(),
						planVersion: 1,
						resources: [{ id: "-1001", type: "telegram_channel" }],
						status: "active",
						validUntil: now,
						createdAt: now,
						updatedAt: now,
					});
					await tx.deliveryJobs.enqueueIfNew({
						id: crypto.randomUUID(),
						idempotencyKey: "rollback-test-key",
						kind: "issue_invite",
						membershipId,
						userId: "u_rb",
						resourceId: "-1001",
						payloadJson: "{}",
						status: "pending",
						attemptCount: 0,
						maxAttempts: 5,
						nextAttemptAt: now,
						fencingToken: 0,
						createdAt: now,
						updatedAt: now,
					});
					throw new Error("Simulated mid-transaction crash");
				}),
			).rejects.toThrow("Simulated mid-transaction crash");

			const checks = await uow.runInTransaction(async (tx) => ({
				tx: await tx.transactions.findTransactionByExternalId(
					"stripe",
					"cs_rollback_1",
				),
				membership: await tx.memberships.findMembershipById(membershipId),
				job: await tx.deliveryJobs.findJobByIdempotencyKey("rollback-test-key"),
			}));
			expect(checks.tx).toBeNull();
			expect(checks.membership).toBeNull();
			expect(checks.job).toBeNull();
		});

		it("claims DeliveryJobs atomically, enforces fencingToken, and detects expired leases", async () => {
			const now = clock.now();
			const jobId = crypto.randomUUID();

			await uow.runInTransaction(async (tx) => {
				const job = DeliveryJob.create({
					id: jobId,
					idempotencyKey: "contract:job:1",
					kind: "issue_invite",
					membershipId: crypto.randomUUID(),
					userId: "u1",
					resourceId: "-1001",
					payloadJson: JSON.stringify({ resourceId: "-1001" }),
					status: "pending",
					attemptCount: 0,
					maxAttempts: 5,
					nextAttemptAt: now,
					fencingToken: 0,
					createdAt: now,
					updatedAt: now,
				});
				const first = await tx.deliveryJobs.enqueueIfNew(job.props);
				const second = await tx.deliveryJobs.enqueueIfNew(job.props);
				expect(first.inserted).toBe(true);
				expect(second.inserted).toBe(false);
			});

			// Concurrent claim by two workers -> only one gets the job
			const [batchA, batchB] = await Promise.all([
				uow.runInTransaction((tx) =>
					tx.deliveryJobs.claimBatch({
						workerId: "worker-A",
						limit: 10,
						leaseDurationMs: 30_000,
						now,
					}),
				),
				uow.runInTransaction((tx) =>
					tx.deliveryJobs.claimBatch({
						workerId: "worker-B",
						limit: 10,
						leaseDurationMs: 30_000,
						now,
					}),
				),
			]);
			expect(batchA.length + batchB.length).toBe(1);
			const claimed = batchA[0] ?? batchB[0];
			expect(claimed.fencingToken).toBe(1);
			expect(claimed.attemptCount).toBe(1);

			// Stale fencing token write is rejected
			const staleUpdated = await uow.runInTransaction((tx) =>
				tx.deliveryJobs.updateWithFencing(
					{ ...claimed, status: "done", updatedAt: now },
					0, // wrong token!
				),
			);
			expect(staleUpdated).toBe(false);

			// Expired lease detection after 35s
			const expired = await uow.runInTransaction((tx) =>
				tx.deliveryJobs.findExpiredLeases(clock.advanceSeconds(35)),
			);
			expect(expired).toHaveLength(1);
			expect(expired[0].id).toBe(jobId);
		});

		it("AC-3.4 concurrency: parallel identical webhooks & parallel renewals preserve invariants", async () => {
			bindStorageFromUnitOfWork(uow);
			core.bind({
				clock: { now: async () => clock.now() },
				payment: {
					paymentProvider: async ({ orderId }) => ({
						paymentUrl: `https://pay.test/${orderId}`,
						externalId: `ext_${orderId}`,
					}),
				},
				logging: { logger: async () => {} },
			});

			const { planId } = await createPlanCommand({
				name: "Concurrent Plan",
				price: 1000,
				currency: "RUB",
				durationDays: 30,
				channelId: "-100900",
			});

			// 1. Two parallel identical webhooks -> 1 PaymentTransaction, 1 DeliveryJob
			const { orderId: order1 } = await createOrderCommand({
				userId: "u_conc",
				planId,
			});
			const [r1, r2] = await Promise.all([
				confirmPaymentCommand({
					orderId: order1,
					provider: "stripe",
					externalPaymentId: "cs_parallel_1",
					eventId: "evt_parallel_1",
					paidAmount: 1000,
					paidCurrency: "RUB",
				}),
				confirmPaymentCommand({
					orderId: order1,
					provider: "stripe",
					externalPaymentId: "cs_parallel_1",
					eventId: "evt_parallel_1",
					paidAmount: 1000,
					paidCurrency: "RUB",
				}),
			]);
			expect([r1.alreadyPaid, r2.alreadyPaid].sort()).toEqual([false, true]);

			const afterDup = await uow.runInTransaction(async (tx) => ({
				txs: await tx.transactions.findTransactionsByOrderId(order1),
				jobs: await tx.deliveryJobs.listJobs({ userId: "u_conc" }),
			}));
			expect(afterDup.txs).toHaveLength(1);
			expect(afterDup.jobs).toHaveLength(1);

			// 2. Two parallel renewals on separate paid orders -> zero lost days (30 + 30 + 30 = 90 days)
			const { orderId: order2 } = await createOrderCommand({
				userId: "u_conc",
				planId,
			});
			const { orderId: order3 } = await createOrderCommand({
				userId: "u_conc",
				planId,
			});
			await Promise.all([
				confirmPaymentCommand({
					orderId: order2,
					provider: "stripe",
					externalPaymentId: "cs_parallel_2",
					eventId: "evt_parallel_2",
					paidAmount: 1000,
					paidCurrency: "RUB",
				}),
				confirmPaymentCommand({
					orderId: order3,
					provider: "stripe",
					externalPaymentId: "cs_parallel_3",
					eventId: "evt_parallel_3",
					paidAmount: 1000,
					paidCurrency: "RUB",
				}),
			]);

			const membership = await uow.runInTransaction((tx) =>
				tx.memberships.findMembershipByUserAndPlan("u_conc", planId),
			);
			const expectedDaysMs = 90 * 24 * 60 * 60 * 1000;
			expect(membership!.validUntil.getTime() - clock.now().getTime()).toBe(
				expectedDaysMs,
			);
		});
	});
}

// Always execute against SQLite
runStorageContractSuite("SqliteUnitOfWork", async () => {
	const uow = new SqliteUnitOfWork(":memory:");
	return {
		uow,
		cleanup: async () => uow.close(),
	};
});

// Execute against real PostgreSQL when TEST_DATABASE_URL is configured (CI / Docker)
const testPgUrl = process.env.TEST_DATABASE_URL;
if (testPgUrl) {
	runStorageContractSuite("PostgresUnitOfWork", async () => {
		const uow = new PostgresUnitOfWork(testPgUrl);
		await uow.ensureInitialized();
		await uow.truncateAll();
		return {
			uow,
			cleanup: async () => uow.close(),
		};
	});
}
