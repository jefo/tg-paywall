import { z } from "zod";
import {
	PaymentOrder,
	PaymentTransaction,
	Membership,
	Plan,
	DeliveryJob,
} from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";
import { LoggingFeature } from "../features/logging.feature";

const ConfirmPaymentInputSchema = z.object({
	orderId: z.string().uuid(),
	provider: z.string().min(1).default("mock"),
	externalPaymentId: z.string().min(1),
	eventId: z.string().min(1).optional(),
	eventType: z.string().min(1).default("payment.succeeded"),
	payloadHash: z.string().min(1).default("direct"),
	paidAmount: z.number().nonnegative().optional(),
	paidCurrency: z.string().length(3).optional(),
});

export type ConfirmPaymentInput = z.input<typeof ConfirmPaymentInputSchema>;

export interface ConfirmPaymentResult {
	success: boolean;
	alreadyPaid: boolean;
	duplicateEvent: boolean;
	userId: string;
	orderId: string;
	transactionId: string;
	membershipId: string;
	validUntil: Date;
	enqueuedJobIds: string[];
}

/**
 * Command: Atomically confirm a verified payment webhook.
 *
 * Executes entirely inside a single DB transaction (NO synchronous Telegram calls):
 *   1. Deduplicate webhook event (provider, eventId)
 *   2. Verify order & payment amount/currency via Money VO
 *   3. Record unique PaymentTransaction (provider, externalPaymentId)
 *   4. Upsert/extend Membership entitlement + MembershipAuditEntry
 *   5. Mark PaymentOrder paid
 *   6. Enqueue per-resource DeliveryJob(issue_invite) in Transactional Outbox
 *
 * Caller immediately acknowledges HTTP 200 OK; OutboxWorker delivers invites/DMs async.
 */
export const confirmPaymentCommand = async (
	rawInput: ConfirmPaymentInput,
): Promise<ConfirmPaymentResult> => {
	const input = ConfirmPaymentInputSchema.parse(rawInput);
	const { logger } = LoggingFeature.use();

	const result = await runInTransaction(async (tx) => {
		const now = await getCurrentTime();

		// 1. Level-1 deduplication: webhook event (provider, eventId)
		if (input.eventId) {
			const recorded = await tx.webhooks.recordIfNew({
				provider: input.provider,
				eventId: input.eventId,
				eventType: input.eventType,
				payloadHash: input.payloadHash,
				receivedAt: now,
			});
			if (!recorded.inserted && recorded.event.processedAt) {
				const existingOrder = await tx.orders.findOrderById(input.orderId);
				const existingMembership = existingOrder?.membershipId
					? await tx.memberships.findMembershipById(existingOrder.membershipId)
					: null;
				return {
					success: true,
					alreadyPaid: true,
					duplicateEvent: true,
					userId: existingOrder?.userId ?? "",
					orderId: input.orderId,
					transactionId:
						recorded.event.paymentTransactionId ??
						existingOrder?.paidTransactionId ??
						"",
					membershipId: existingOrder?.membershipId ?? "",
					validUntil: existingMembership?.validUntil ?? now,
					enqueuedJobIds: [],
				};
			}
		}

		// 2. Load and validate PaymentOrder
		const orderData = await tx.orders.findOrderById(input.orderId);
		if (!orderData) {
			throw new Error("Payment order not found");
		}
		const order = PaymentOrder.create(orderData);
		order.actions.assertPaymentMatches(input.paidAmount, input.paidCurrency);

		const planData = await tx.plans.findPlanById(order.props.planId);
		if (!planData) {
			throw new Error("Plan not found");
		}
		const plan = Plan.create(planData);

		// 3. Level-2 deduplication: financial operation (provider, externalPaymentId)
		const candidateTx = PaymentTransaction.create({
			id: crypto.randomUUID(),
			orderId: order.id,
			provider: input.provider,
			externalPaymentId: input.externalPaymentId,
			money: order.props.money,
			status: "succeeded",
			confirmedAt: now,
			createdAt: now,
			updatedAt: now,
		});
		const txInsert = await tx.transactions.insertOrFindByExternalId(
			candidateTx.props,
		);

		if (!txInsert.inserted && txInsert.transaction.status === "succeeded") {
			if (input.eventId) {
				await tx.webhooks.markProcessed({
					provider: input.provider,
					eventId: input.eventId,
					processedAt: now,
					paymentTransactionId: txInsert.transaction.id,
				});
			}
			const existingMembership = order.props.membershipId
				? await tx.memberships.findMembershipById(order.props.membershipId)
				: await tx.memberships.findMembershipByUserAndPlan(
						order.props.userId,
						plan.id,
					);
			return {
				success: true,
				alreadyPaid: true,
				duplicateEvent: false,
				userId: order.props.userId,
				orderId: order.id,
				transactionId: txInsert.transaction.id,
				membershipId: existingMembership?.id ?? "",
				validUntil: existingMembership?.validUntil ?? now,
				enqueuedJobIds: [],
			};
		}

		let settledTx = txInsert.transaction;
		if (!txInsert.inserted && settledTx.status === "pending") {
			const txAgg = PaymentTransaction.create(settledTx);
			txAgg.actions.markSucceeded(now);
			await tx.transactions.updateTransaction(txAgg.props);
			settledTx = txAgg.props;
		}

		// 4. Serialize concurrent access/revocation decisions per (userId, resourceId)
		const sortedResources = [...plan.props.resources].sort((a, b) =>
			a.id.localeCompare(b.id),
		);
		for (const resource of sortedResources) {
			await tx.lockUserResource(order.props.userId, resource.id);
		}

		// 5. Upsert/extend Membership entitlement + business audit
		const existingMembershipData =
			await tx.memberships.findMembershipByUserAndPlan(
				order.props.userId,
				plan.id,
			);

		let membership: Membership;
		let previousValidUntil: Date | undefined;

		if (existingMembershipData) {
			previousValidUntil = existingMembershipData.validUntil;
			membership = Membership.create(existingMembershipData);
			membership.actions.extend(plan.props.durationDays, {
				resources: plan.props.resources,
				planVersion: plan.props.version,
				now,
			});
			await tx.memberships.updateMembership(membership.props);
		} else {
			membership = Membership.create({
				id: crypto.randomUUID(),
				userId: order.props.userId,
				planId: plan.id,
				planVersion: plan.props.version,
				resources: plan.props.resources.map((r) => ({ ...r })),
				status: "active",
				validUntil: now,
				createdAt: now,
				updatedAt: now,
			});
			membership.actions.extend(plan.props.durationDays, {
				resources: plan.props.resources,
				planVersion: plan.props.version,
				now,
			});
			await tx.memberships.saveMembership(membership.props);
		}

		await tx.memberships.appendAudit({
			id: crypto.randomUUID(),
			membershipId: membership.id,
			userId: order.props.userId,
			source: "payment",
			actorId: `provider:${input.provider}`,
			reason: `Payment confirmed (tx=${settledTx.id}, ext=${input.externalPaymentId})`,
			previousValidUntil,
			newValidUntil: membership.props.validUntil,
			createdAt: now,
		});

		// 6. Mark PaymentOrder paid
		if (order.props.status === "pending") {
			order.actions.markPaid(settledTx.id, membership.id, now);
			await tx.orders.updateOrder(order.props);
		}

		// 7. Enqueue per-resource DeliveryJob(issue_invite) in Transactional Outbox
		const enqueuedJobIds: string[] = [];
		for (const resource of sortedResources) {
			const job = DeliveryJob.create({
				id: crypto.randomUUID(),
				idempotencyKey: `tx:${settledTx.id}:issue_invite:${resource.id}`,
				kind: "issue_invite",
				membershipId: membership.id,
				userId: order.props.userId,
				resourceId: resource.id,
				payloadJson: JSON.stringify({
					resourceId: resource.id,
					planName: plan.props.name,
					validUntil: membership.props.validUntil.toISOString(),
					inviteName: `tgp-${settledTx.id.slice(0, 8)}-${resource.id.slice(-6)}`,
				}),
				status: "pending",
				attemptCount: 0,
				maxAttempts: 5,
				nextAttemptAt: now,
				fencingToken: 0,
				createdAt: now,
				updatedAt: now,
			});
			const enqueued = await tx.deliveryJobs.enqueueIfNew(job.props);
			if (enqueued.inserted) {
				enqueuedJobIds.push(enqueued.job.id);
				await tx.deliveryJobs.appendAudit({
					id: crypto.randomUUID(),
					jobId: enqueued.job.id,
					action: "created",
					actorId: `provider:${input.provider}`,
					reason: `Enqueued for transaction ${settledTx.id}`,
					createdAt: now,
				});
			}
		}

		// 8. Mark webhook event processed
		if (input.eventId) {
			await tx.webhooks.markProcessed({
				provider: input.provider,
				eventId: input.eventId,
				processedAt: now,
				paymentTransactionId: settledTx.id,
			});
		}

		return {
			success: true,
			alreadyPaid: false,
			duplicateEvent: false,
			userId: order.props.userId,
			orderId: order.id,
			transactionId: settledTx.id,
			membershipId: membership.id,
			validUntil: membership.props.validUntil,
			enqueuedJobIds,
		};
	});

	await logger({
		level: "info",
		message: result.alreadyPaid
			? `Duplicate payment confirmation ignored for order ${result.orderId}`
			: `Order ${result.orderId} confirmed (tx=${result.transactionId}). Enqueued ${result.enqueuedJobIds.length} delivery job(s).`,
		context: {
			userId: result.userId,
			membershipId: result.membershipId,
			transactionId: result.transactionId,
			enqueuedJobIds: result.enqueuedJobIds,
		},
	});

	return result;
};
