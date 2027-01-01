import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { ManualClock, DeliveryJob, PaymentTransaction } from "./domain";
import {
	SqliteUnitOfWork,
	PostgresUnitOfWork,
	type StorageFeatureBindings,
} from "./infrastructure";
import { core, bindStorageFromUnitOfWork } from "./paywall.composition";
import {
	PlanManagementFeature,
	BillingFeature,
	MembershipFeature,
	DeliveryOutboxFeature,
	runInTransaction,
	createPlanCommand,
	createOrderCommand,
	confirmPaymentCommand,
} from "./application";

/**
 * Unified Storage Contract Suite (AC-3.1, AC-3.2, AC-3.4).
 *
 * Tests pure @sotajs/core Feature ports against both SqliteUnitOfWork
 * and PostgresUnitOfWork without modifying a single line of domain/ or application/.
 */
function runStorageContractSuite(
	adapterName: string,
	createStorage: () => Promise<{
		storage: { toFeatureBindings(): StorageFeatureBindings };
		cleanup: () => Promise<void>;
	}>,
) {
	describe(`Storage Contract: ${adapterName}`, () => {
		let cleanup: () => Promise<void>;
		let clock: ManualClock;

		beforeEach(async () => {
			clock = new ManualClock("2026-06-01T10:00:00.000Z");
			const created = await createStorage();
			cleanup = created.cleanup;
			bindStorageFromUnitOfWork(created.storage);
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

			const { savePlan } = PlanManagementFeature.use();
			const {
				saveOrder,
				recordWebhookEventIfNew,
				insertOrFindTransactionByExternalId,
			} = BillingFeature.use();
			const { saveMembership, appendMembershipAudit, listMembershipAudit } =
				MembershipFeature.use();
			const { recordNotificationIfNew } = DeliveryOutboxFeature.use();

			await runInTransaction(async () => {
				await savePlan({
					plan: {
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
					},
				});

				await saveOrder({
					order: {
						id: orderId,
						userId: "u1",
						planId,
						money: { amount: 1500, currency: "RUB" },
						status: "pending",
						createdAt: now,
						updatedAt: now,
					},
				});

				const ev1 = await recordWebhookEventIfNew({
					event: {
						provider: "stripe",
						eventId: "evt_1",
						eventType: "checkout.session.completed",
						payloadHash: "abc123",
						receivedAt: now,
					},
				});
				const ev2 = await recordWebhookEventIfNew({
					event: {
						provider: "stripe",
						eventId: "evt_1",
						eventType: "checkout.session.completed",
						payloadHash: "abc123",
						receivedAt: now,
					},
				});
				expect(ev1.inserted).toBe(true);
				expect(ev2.inserted).toBe(false);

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
				const ins1 = await insertOrFindTransactionByExternalId({
					transaction: t1.props,
				});
				const ins2 = await insertOrFindTransactionByExternalId({
					transaction: tDup.props,
				});
				expect(ins1.inserted).toBe(true);
				expect(ins2.inserted).toBe(false);
				expect(ins2.transaction.id).toBe(txId1);

				await saveMembership({
					membership: {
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
					},
				});

				await appendMembershipAudit({
					entry: {
						id: crypto.randomUUID(),
						membershipId,
						userId: "u1",
						source: "payment",
						actorId: "provider:stripe",
						reason: "Initial purchase",
						newValidUntil: new Date(now.getTime() + 30 * 86_400_000),
						createdAt: now,
					},
				});

				expect(
					await recordNotificationIfNew({
						membershipId,
						kind: "expiring_soon",
						bucket: "2026-07-01:d3",
						sentAt: now,
					}),
				).toBe(true);
				expect(
					await recordNotificationIfNew({
						membershipId,
						kind: "expiring_soon",
						bucket: "2026-07-01:d3",
						sentAt: now,
					}),
				).toBe(false);
			});

			const audit = await listMembershipAudit({ membershipId });
			expect(audit).toHaveLength(1);
			expect(audit[0].source).toBe("payment");
		});

		it("rolls back atomically on error (no partial transaction, membership, or outbox job left behind)", async () => {
			const now = clock.now();
			const orderId = crypto.randomUUID();
			const membershipId = crypto.randomUUID();

			const {
				insertOrFindTransactionByExternalId,
				findTransactionByExternalId,
			} = BillingFeature.use();
			const { saveMembership, findMembershipById } = MembershipFeature.use();
			const { enqueueDeliveryJobIfNew, findDeliveryJobByIdempotencyKey } =
				DeliveryOutboxFeature.use();

			await expect(
				runInTransaction(async () => {
					await insertOrFindTransactionByExternalId({
						transaction: {
							id: crypto.randomUUID(),
							orderId,
							provider: "stripe",
							externalPaymentId: "cs_rollback_1",
							money: { amount: 990, currency: "RUB" },
							status: "succeeded",
							confirmedAt: now,
							createdAt: now,
							updatedAt: now,
						},
					});
					await saveMembership({
						membership: {
							id: membershipId,
							userId: "u_rb",
							planId: crypto.randomUUID(),
							planVersion: 1,
							resources: [{ id: "-1001", type: "telegram_channel" }],
							status: "active",
							validUntil: now,
							createdAt: now,
							updatedAt: now,
						},
					});
					await enqueueDeliveryJobIfNew({
						job: {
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
						},
					});
					throw new Error("Simulated mid-transaction crash");
				}),
			).rejects.toThrow("Simulated mid-transaction crash");

			expect(
				await findTransactionByExternalId({
					provider: "stripe",
					externalPaymentId: "cs_rollback_1",
				}),
			).toBeNull();
			expect(await findMembershipById({ id: membershipId })).toBeNull();
			expect(
				await findDeliveryJobByIdempotencyKey({ key: "rollback-test-key" }),
			).toBeNull();
		});

		it("claims DeliveryJobs atomically, enforces fencingToken, and detects expired leases", async () => {
			const now = clock.now();
			const jobId = crypto.randomUUID();
			const {
				enqueueDeliveryJobIfNew,
				claimDeliveryJobBatch,
				updateDeliveryJobWithFencing,
				findExpiredDeliveryLeases,
			} = DeliveryOutboxFeature.use();

			await runInTransaction(async () => {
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
				const first = await enqueueDeliveryJobIfNew({ job: job.props });
				const second = await enqueueDeliveryJobIfNew({ job: job.props });
				expect(first.inserted).toBe(true);
				expect(second.inserted).toBe(false);
			});

			const [batchA, batchB] = await Promise.all([
				runInTransaction(() =>
					claimDeliveryJobBatch({
						workerId: "worker-A",
						limit: 10,
						leaseDurationMs: 30_000,
						now,
					}),
				),
				runInTransaction(() =>
					claimDeliveryJobBatch({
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

			const staleUpdated = await updateDeliveryJobWithFencing({
				job: { ...claimed, status: "done", updatedAt: now },
				expectedFencingToken: 0,
			});
			expect(staleUpdated).toBe(false);

			const expired = await findExpiredDeliveryLeases({
				now: clock.advanceSeconds(35),
			});
			expect(expired).toHaveLength(1);
			expect(expired[0].id).toBe(jobId);
		});

		it("AC-3.4 concurrency: parallel identical webhooks & parallel renewals preserve invariants", async () => {
			const { findTransactionsByOrderId } = BillingFeature.use();
			const { findMembershipByUserAndPlan } = MembershipFeature.use();
			const { listDeliveryJobs } = DeliveryOutboxFeature.use();

			const { planId } = await createPlanCommand({
				name: "Concurrent Plan",
				price: 1000,
				currency: "RUB",
				durationDays: 30,
				channelId: "-100900",
			});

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
			expect(await findTransactionsByOrderId({ orderId: order1 })).toHaveLength(
				1,
			);
			expect(await listDeliveryJobs({ userId: "u_conc" })).toHaveLength(1);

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

			const membership = await findMembershipByUserAndPlan({
				userId: "u_conc",
				planId,
			});
			const expectedDaysMs = 90 * 24 * 60 * 60 * 1000;
			expect(membership!.validUntil.getTime() - clock.now().getTime()).toBe(
				expectedDaysMs,
			);
		});
	});
}

runStorageContractSuite("SqliteUnitOfWork", async () => {
	const storage = new SqliteUnitOfWork(":memory:");
	return {
		storage,
		cleanup: async () => storage.close(),
	};
});

const testPgUrl = process.env.TEST_DATABASE_URL;
if (testPgUrl) {
	runStorageContractSuite("PostgresUnitOfWork", async () => {
		const storage = new PostgresUnitOfWork(testPgUrl);
		await storage.ensureInitialized();
		await storage.truncateAll();
		return {
			storage,
			cleanup: async () => storage.close(),
		};
	});
}
