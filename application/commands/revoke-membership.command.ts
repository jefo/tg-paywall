import { z } from "zod";
import {
	Membership,
	partitionResourcesForRevocation,
	createRevokeAccessJob,
} from "../../domain";
import {
	TransactionFeature,
	runInTransaction,
} from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { MembershipFeature } from "../features/membership.feature";
import { DeliveryOutboxFeature } from "../features/delivery-outbox.feature";
import { LoggingFeature } from "../features/logging.feature";

const RevokeMembershipInputSchema = z.object({
	membershipId: z.string().uuid(),
	reason: z.string().min(1).default("manual"),
	actorId: z.string().min(1).default("admin"),
});

export type RevokeMembershipInput = z.input<typeof RevokeMembershipInputSchema>;

export const revokeMembershipCommand = async (
	rawInput: RevokeMembershipInput,
) => {
	const input = RevokeMembershipInputSchema.parse(rawInput);
	const { lockUserResource } = TransactionFeature.use();
	const {
		findMembershipById,
		updateMembership,
		findMembershipsByUserId,
		appendMembershipAudit,
	} = MembershipFeature.use();
	const { enqueueDeliveryJobIfNew, appendDeliveryJobAudit } =
		DeliveryOutboxFeature.use();
	const { logger } = LoggingFeature.use();

	const result = await runInTransaction(async () => {
		const now = await getCurrentTime();
		const data = await findMembershipById({ id: input.membershipId });
		if (!data) throw new Error("Membership not found");

		const sortedResources = [...data.resources].sort((a, b) =>
			a.id.localeCompare(b.id),
		);
		for (const resource of sortedResources) {
			await lockUserResource({ userId: data.userId, resourceId: resource.id });
		}

		const membership = Membership.create(data);
		const previousValidUntil = membership.props.validUntil;
		membership.actions.revoke(input.reason, now);
		await updateMembership({ membership: membership.props });

		const auditId = crypto.randomUUID();
		await appendMembershipAudit({
			entry: {
				id: auditId,
				membershipId: membership.id,
				userId: membership.props.userId,
				source: "revoke",
				actorId: input.actorId,
				reason: input.reason,
				previousValidUntil,
				newValidUntil: membership.props.validUntil,
				createdAt: now,
			},
		});

		const allUserMemberships = await findMembershipsByUserId({
			userId: membership.props.userId,
		});
		const { toRevoke, retained } = partitionResourcesForRevocation({
			allUserMemberships,
			userId: membership.props.userId,
			targetResources: sortedResources,
			now,
		});

		const enqueuedRevokeJobIds: string[] = [];
		for (const resource of toRevoke) {
			const job = createRevokeAccessJob({
				idempotencyKey: `revoke:${auditId}:${resource.id}`,
				membershipId: membership.id,
				userId: membership.props.userId,
				resourceId: resource.id,
				reason: input.reason,
				now,
			});
			const enqueued = await enqueueDeliveryJobIfNew({ job: job.props });
			if (enqueued.inserted) {
				enqueuedRevokeJobIds.push(enqueued.job.id);
				await appendDeliveryJobAudit({
					entry: {
						id: crypto.randomUUID(),
						jobId: enqueued.job.id,
						action: "created",
						actorId: input.actorId,
						reason: `Revoked membership (${input.reason})`,
						createdAt: now,
					},
				});
			}
		}

		return {
			success: true,
			userId: membership.props.userId,
			membershipId: membership.id,
			enqueuedRevokeJobIds,
			retainedResourceIds: retained.map((r) => r.id),
		};
	});

	await logger({
		level: "info",
		message: `Revoked membership ${result.membershipId} for user ${result.userId} (${input.reason}). Revoke jobs: ${result.enqueuedRevokeJobIds.length}, retained: ${result.retainedResourceIds.length}`,
	});

	return result;
};
