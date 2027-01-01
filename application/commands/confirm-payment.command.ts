import { z } from "zod";
import {
	PaymentOrder,
	PaymentTransaction,
	Plan,
	provisionMembershipForPlan,
	createIssueInviteJob,
} from "../../domain";
import {
	TransactionFeature,
	runInTransaction,
} from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { BillingFeature } from "../features/billing.feature";
import { MembershipFeature } from "../features/membership.feature";
import { DeliveryOutboxFeature } from "../features/delivery-outbox.feature";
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
 * Orchestration command: atomically confirms a verified payment webhook
 * using pure SotaJS Feature ports and domain aggregates/factories.
 */
export const confirmPaymentCommand = async (
	rawInput: ConfirmPaymentInput,
): Promise<ConfirmPaymentResult> => {
	const input = ConfirmPaymentInputSchema.parse(rawInput);
	const { lockUserResource } = TransactionFeature.use();
	const { findPlanById } = PlanManagementFeature.use();
	const {
		findOrderById,
		updateOrder,
		insertOrFindTransactionByExternalId,
		updateTransaction,
		recordWebhookEventIfNew,
		markWebhookEventProcessed,
	} = BillingFeature.use();
	const {
		findMembershipById,
		findMembershipByUserAndPlan,
		saveMembership,
		updateMembership,
		appendMembershipAudit,
	} = MembershipFeature.use();
	const { enqueueDeliveryJobIfNew, appendDeliveryJobAudit } =
		DeliveryOutboxFeature.use();
	const { logger } = LoggingFeature.use();

	const result = await runInTransaction(async () => {
		const now = await getCurrentTime();

		if (input.eventId) {
			const recorded = await recordWebhookEventIfNew({
				event: {
					provider: input.provider,
					eventId: input.eventId,
					eventType: input.eventType,
					payloadHash: input.payloadHash,
					receivedAt: now,
				},
			});
			if (!recorded.inserted && recorded.event.processedAt) {
				const existingOrder = await findOrderById({ id: input.orderId });
				const existingMembership = existingOrder?.membershipId
					? await findMembershipById({ id: existingOrder.membershipId })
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

		const orderData = await findOrderById({ id: input.orderId });
		if (!orderData) throw new Error("Payment order not found");
		const order = PaymentOrder.create(orderData);
		order.actions.assertPaymentMatches(input.paidAmount, input.paidCurrency);

		const planData = await findPlanById({ id: order.props.planId });
		if (!planData) throw new Error("Plan not found");
		const plan = Plan.create(planData);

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
		const txInsert = await insertOrFindTransactionByExternalId({
			transaction: candidateTx.props,
		});

		if (!txInsert.inserted && txInsert.transaction.status === "succeeded") {
			if (input.eventId) {
				await markWebhookEventProcessed({
					provider: input.provider,
					eventId: input.eventId,
					processedAt: now,
					paymentTransactionId: txInsert.transaction.id,
				});
			}
			const existingMembership = order.props.membershipId
				? await findMembershipById({ id: order.props.membershipId })
				: await findMembershipByUserAndPlan({
						userId: order.props.userId,
						planId: plan.id,
					});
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
			await updateTransaction({ transaction: txAgg.props });
			settledTx = txAgg.props;
		}

		const sortedResources = [...plan.props.resources].sort((a, b) =>
			a.id.localeCompare(b.id),
		);
		for (const resource of sortedResources) {
			await lockUserResource({
				userId: order.props.userId,
				resourceId: resource.id,
			});
		}

		const existingMembershipData = await findMembershipByUserAndPlan({
			userId: order.props.userId,
			planId: plan.id,
		});
		const provisioned = provisionMembershipForPlan({
			existing: existingMembershipData,
			userId: order.props.userId,
			planId: plan.id,
			planVersion: plan.props.version,
			resources: plan.props.resources,
			durationDays: plan.props.durationDays,
			now,
		});

		if (provisioned.isNew) {
			await saveMembership({ membership: provisioned.membership.props });
		} else {
			await updateMembership({ membership: provisioned.membership.props });
		}

		await appendMembershipAudit({
			entry: {
				id: crypto.randomUUID(),
				membershipId: provisioned.membership.id,
				userId: order.props.userId,
				source: "payment",
				actorId: `provider:${input.provider}`,
				reason: `Payment confirmed (tx=${settledTx.id}, ext=${input.externalPaymentId})`,
				previousValidUntil: provisioned.previousValidUntil,
				newValidUntil: provisioned.membership.props.validUntil,
				createdAt: now,
			},
		});

		if (order.props.status === "pending") {
			order.actions.markPaid(settledTx.id, provisioned.membership.id, now);
			await updateOrder({ order: order.props });
		}

		const enqueuedJobIds: string[] = [];
		for (const resource of sortedResources) {
			const job = createIssueInviteJob({
				idempotencyKey: `tx:${settledTx.id}:issue_invite:${resource.id}`,
				membershipId: provisioned.membership.id,
				userId: order.props.userId,
				resourceId: resource.id,
				planName: plan.props.name,
				validUntil: provisioned.membership.props.validUntil,
				inviteNamePrefix: `tgp-${settledTx.id.slice(0, 8)}`,
				now,
			});
			const enqueued = await enqueueDeliveryJobIfNew({ job: job.props });
			if (enqueued.inserted) {
				enqueuedJobIds.push(enqueued.job.id);
				await appendDeliveryJobAudit({
					entry: {
						id: crypto.randomUUID(),
						jobId: enqueued.job.id,
						action: "created",
						actorId: `provider:${input.provider}`,
						reason: `Enqueued for transaction ${settledTx.id}`,
						createdAt: now,
					},
				});
			}
		}

		if (input.eventId) {
			await markWebhookEventProcessed({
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
			membershipId: provisioned.membership.id,
			validUntil: provisioned.membership.props.validUntil,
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
