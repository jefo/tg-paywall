import { z } from "zod";
import {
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
import { MembershipFeature } from "../features/membership.feature";
import { DeliveryOutboxFeature } from "../features/delivery-outbox.feature";
import { LoggingFeature } from "../features/logging.feature";

const GrantManualAccessInputSchema = z.object({
	userId: z.string().min(1),
	planId: z.string().uuid(),
	durationDays: z.number().int().positive().optional(),
	actorId: z.string().min(1).default("admin"),
	reason: z.string().min(1).default("manual_grant"),
	reissueInvites: z.boolean().default(false),
});

export type GrantManualAccessInput = z.input<
	typeof GrantManualAccessInputSchema
>;

export const grantManualAccessCommand = async (
	rawInput: GrantManualAccessInput,
) => {
	const input = GrantManualAccessInputSchema.parse(rawInput);
	const { lockUserResource } = TransactionFeature.use();
	const { findPlanById } = PlanManagementFeature.use();
	const {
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
		const planData = await findPlanById({ id: input.planId });
		if (!planData) throw new Error("Plan not found");
		const plan = Plan.create(planData);
		const days = input.durationDays ?? plan.props.durationDays;

		const sortedResources = [...plan.props.resources].sort((a, b) =>
			a.id.localeCompare(b.id),
		);
		for (const resource of sortedResources) {
			await lockUserResource({ userId: input.userId, resourceId: resource.id });
		}

		const existingData = await findMembershipByUserAndPlan({
			userId: input.userId,
			planId: input.planId,
		});
		const provisioned = provisionMembershipForPlan({
			existing: existingData,
			userId: input.userId,
			planId: plan.id,
			planVersion: plan.props.version,
			resources: plan.props.resources,
			durationDays: days,
			now,
		});

		if (provisioned.isNew) {
			await saveMembership({ membership: provisioned.membership.props });
		} else {
			await updateMembership({ membership: provisioned.membership.props });
		}

		const auditId = crypto.randomUUID();
		await appendMembershipAudit({
			entry: {
				id: auditId,
				membershipId: provisioned.membership.id,
				userId: input.userId,
				source: "manual",
				actorId: input.actorId,
				reason: input.reason,
				previousValidUntil: provisioned.previousValidUntil,
				newValidUntil: provisioned.membership.props.validUntil,
				createdAt: now,
			},
		});

		const enqueuedJobIds: string[] = [];
		if (!provisioned.wasActive || input.reissueInvites) {
			for (const resource of sortedResources) {
				const job = createIssueInviteJob({
					idempotencyKey: `manual:${auditId}:issue_invite:${resource.id}`,
					membershipId: provisioned.membership.id,
					userId: input.userId,
					resourceId: resource.id,
					planName: plan.props.name,
					validUntil: provisioned.membership.props.validUntil,
					inviteNamePrefix: `tgp-vip-${auditId.slice(0, 8)}`,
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
							actorId: input.actorId,
							reason: `Manual grant (${input.reason})`,
							createdAt: now,
						},
					});
				}
			}
		}

		return {
			success: true,
			extended: provisioned.wasActive,
			membershipId: provisioned.membership.id,
			validUntil: provisioned.membership.props.validUntil,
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
