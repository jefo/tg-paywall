import { z } from "zod";
import { Membership, DeliveryJob, hasEffectiveAccessTo } from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";
import { LoggingFeature } from "../features/logging.feature";

const RevokeMembershipInputSchema = z.object({
	membershipId: z.string().uuid(),
	reason: z.string().min(1).default("manual"),
	actorId: z.string().min(1).default("admin"),
});

export type RevokeMembershipInput = z.input<typeof RevokeMembershipInputSchema>;

/**
 * Command: Revoke a membership and enqueue Telegram revocation ONLY for
 * resources where the user has NO other active overlapping membership.
 */
export const revokeMembershipCommand = async (
	rawInput: RevokeMembershipInput,
) => {
	const input = RevokeMembershipInputSchema.parse(rawInput);
	const { logger } = LoggingFeature.use();

	const result = await runInTransaction(async (tx) => {
		const now = await getCurrentTime();
		const data = await tx.memberships.findMembershipById(input.membershipId);
		if (!data) {
			throw new Error("Membership not found");
		}

		const sortedResources = [...data.resources].sort((a, b) =>
			a.id.localeCompare(b.id),
		);
		for (const resource of sortedResources) {
			await tx.lockUserResource(data.userId, resource.id);
		}

		const membership = Membership.create(data);
		const previousValidUntil = membership.props.validUntil;
		membership.actions.revoke(input.reason, now);
		await tx.memberships.updateMembership(membership.props);

		const auditId = crypto.randomUUID();
		await tx.memberships.appendAudit({
			id: auditId,
			membershipId: membership.id,
			userId: membership.props.userId,
			source: "revoke",
			actorId: input.actorId,
			reason: input.reason,
			previousValidUntil,
			newValidUntil: membership.props.validUntil,
			createdAt: now,
		});

		const allUserMemberships = await tx.memberships.findMembershipsByUserId(
			membership.props.userId,
		);

		const enqueuedRevokeJobIds: string[] = [];
		const retainedResourceIds: string[] = [];

		for (const resource of sortedResources) {
			if (
				hasEffectiveAccessTo(
					allUserMemberships,
					membership.props.userId,
					resource.id,
					now,
				)
			) {
				retainedResourceIds.push(resource.id);
				continue;
			}

			const job = DeliveryJob.create({
				id: crypto.randomUUID(),
				idempotencyKey: `revoke:${auditId}:${resource.id}`,
				kind: "revoke_access",
				membershipId: membership.id,
				userId: membership.props.userId,
				resourceId: resource.id,
				payloadJson: JSON.stringify({
					resourceId: resource.id,
					reason: input.reason,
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
				enqueuedRevokeJobIds.push(enqueued.job.id);
				await tx.deliveryJobs.appendAudit({
					id: crypto.randomUUID(),
					jobId: enqueued.job.id,
					action: "created",
					actorId: input.actorId,
					reason: `Revoked membership (${input.reason})`,
					createdAt: now,
				});
			}
		}

		return {
			success: true,
			userId: membership.props.userId,
			membershipId: membership.id,
			enqueuedRevokeJobIds,
			retainedResourceIds,
		};
	});

	await logger({
		level: "info",
		message: `Revoked membership ${result.membershipId} for user ${result.userId} (${input.reason}). Revoke jobs: ${result.enqueuedRevokeJobIds.length}, retained: ${result.retainedResourceIds.length}`,
	});

	return result;
};
