import { z } from "zod";
import { Membership, Plan, DeliveryJob } from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";
import { LoggingFeature } from "../features/logging.feature";

const GrantManualAccessInputSchema = z.object({
	userId: z.string().min(1),
	planId: z.string().uuid(),
	durationDays: z.number().int().positive().optional(),
	actorId: z.string().min(1).default("admin"),
	reason: z.string().min(1).default("manual_grant"),
	reissueInvites: z.boolean().default(false),
});

export type GrantManualAccessInput = z.input<typeof GrantManualAccessInputSchema>;

/**
 * Command: Grant free/VIP access or extend an existing membership directly,
 * without creating any fake PaymentOrder or PaymentTransaction.
 * Records full manual audit metadata (source=manual, actorId, reason, dates)
 * and enqueues invite delivery through the same Transactional Outbox.
 */
export const grantManualAccessCommand = async (
	rawInput: GrantManualAccessInput,
) => {
	const input = GrantManualAccessInputSchema.parse(rawInput);
	const { logger } = LoggingFeature.use();

	const result = await runInTransaction(async (tx) => {
		const now = await getCurrentTime();
		const planData = await tx.plans.findPlanById(input.planId);
		if (!planData) throw new Error("Plan not found");
		const plan = Plan.create(planData);
		const days = input.durationDays ?? plan.props.durationDays;

		const sortedResources = [...plan.props.resources].sort((a, b) =>
			a.id.localeCompare(b.id),
		);
		for (const resource of sortedResources) {
			await tx.lockUserResource(input.userId, resource.id);
		}

		const existingData = await tx.memberships.findMembershipByUserAndPlan(
			input.userId,
			input.planId,
		);

		let membership: Membership;
		let wasActive = false;
		let previousValidUntil: Date | undefined;

		if (existingData) {
			wasActive = existingData.status === "active";
			previousValidUntil = existingData.validUntil;
			membership = Membership.create(existingData);
			membership.actions.extend(days, {
				resources: plan.props.resources,
				planVersion: plan.props.version,
				now,
			});
			await tx.memberships.updateMembership(membership.props);
		} else {
			membership = Membership.create({
				id: crypto.randomUUID(),
				userId: input.userId,
				planId: plan.id,
				planVersion: plan.props.version,
				resources: plan.props.resources.map((r) => ({ ...r })),
				status: "active",
				validUntil: now,
				createdAt: now,
				updatedAt: now,
			});
			membership.actions.extend(days, {
				resources: plan.props.resources,
				planVersion: plan.props.version,
				now,
			});
			await tx.memberships.saveMembership(membership.props);
		}

		const auditId = crypto.randomUUID();
		await tx.memberships.appendAudit({
			id: auditId,
			membershipId: membership.id,
			userId: input.userId,
			source: "manual",
			actorId: input.actorId,
			reason: input.reason,
			previousValidUntil,
			newValidUntil: membership.props.validUntil,
			createdAt: now,
		});

		const enqueuedJobIds: string[] = [];
		if (!wasActive || input.reissueInvites) {
			for (const resource of sortedResources) {
				const job = DeliveryJob.create({
					id: crypto.randomUUID(),
					idempotencyKey: `manual:${auditId}:issue_invite:${resource.id}`,
					kind: "issue_invite",
					membershipId: membership.id,
					userId: input.userId,
					resourceId: resource.id,
					payloadJson: JSON.stringify({
						resourceId: resource.id,
						planName: plan.props.name,
						validUntil: membership.props.validUntil.toISOString(),
						inviteName: `tgp-vip-${auditId.slice(0, 8)}-${resource.id.slice(-6)}`,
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
						actorId: input.actorId,
						reason: `Manual grant (${input.reason})`,
						createdAt: now,
					});
				}
			}
		}

		return {
			success: true,
			extended: wasActive,
			membershipId: membership.id,
			validUntil: membership.props.validUntil,
			auditEntryId: auditId,
			enqueuedJobIds,
		};
	});

	await logger({
		level: "info",
		message: `Manual access granted/extended for user ${input.userId} by ${input.actorId} (${input.reason})`,
		context: {
			membershipId: result.membershipId,
			validUntil: result.validUntil.toISOString(),
			enqueuedJobIds: result.enqueuedJobIds,
		},
	});

	return result;
};
