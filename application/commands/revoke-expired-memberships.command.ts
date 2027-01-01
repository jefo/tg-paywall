import { Membership, DeliveryJob, hasEffectiveAccessTo } from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";
import { LoggingFeature } from "../features/logging.feature";

/**
 * Command: Expire overdue memberships inside a transaction and enqueue
 * revoke_access DeliveryJobs ONLY for resources where the user no longer
 * holds effective access via any other active membership.
 */
export const revokeExpiredMembershipsCommand = async (explicitNow?: Date) => {
	const { logger } = LoggingFeature.use();

	const now = explicitNow ?? (await getCurrentTime());

	const expiredList = await runInTransaction(async (tx) =>
		tx.memberships.findExpiredMemberships(now),
	);

	const details: Array<{
		membershipId: string;
		userId: string;
		expired: boolean;
		enqueuedRevokeJobIds: string[];
		retainedResourceIds: string[];
		error?: string;
	}> = [];
	let expiredCount = 0;

	for (const candidate of expiredList) {
		try {
			const outcome = await runInTransaction(async (tx) => {
				const fresh = await tx.memberships.findMembershipById(candidate.id);
				if (!fresh || fresh.status !== "active" || fresh.validUntil >= now) {
					return null;
				}

				const sortedResources = [...fresh.resources].sort((a, b) =>
					a.id.localeCompare(b.id),
				);
				for (const resource of sortedResources) {
					await tx.lockUserResource(fresh.userId, resource.id);
				}

				const membership = Membership.create(fresh);
				const previousValidUntil = membership.props.validUntil;
				membership.actions.expire(now);
				await tx.memberships.updateMembership(membership.props);

				const auditId = crypto.randomUUID();
				await tx.memberships.appendAudit({
					id: auditId,
					membershipId: membership.id,
					userId: membership.props.userId,
					source: "expiration",
					actorId: "system:expiration-worker",
					reason: `Membership expired at ${previousValidUntil.toISOString()}`,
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
						idempotencyKey: `expire:${membership.id}:${previousValidUntil.toISOString()}:${resource.id}`,
						kind: "revoke_access",
						membershipId: membership.id,
						userId: membership.props.userId,
						resourceId: resource.id,
						payloadJson: JSON.stringify({
							resourceId: resource.id,
							reason: "expired",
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
							actorId: "system:expiration-worker",
							reason: "Membership expired",
							createdAt: now,
						});
					}
				}

				const notifBucket = previousValidUntil.toISOString();
				const shouldNotify = await tx.notifications.recordIfNew({
					membershipId: membership.id,
					kind: "subscription_expired",
					bucket: notifBucket,
					sentAt: now,
				});

				if (shouldNotify) {
					const dmJob = DeliveryJob.create({
						id: crypto.randomUUID(),
						idempotencyKey: `notify:${membership.id}:subscription_expired:${notifBucket}`,
						kind: "send_notification_dm",
						membershipId: membership.id,
						userId: membership.props.userId,
						payloadJson: JSON.stringify({
							templateKey: "subscription_expired",
							variables: {},
						}),
						status: "pending",
						attemptCount: 0,
						maxAttempts: 5,
						nextAttemptAt: now,
						fencingToken: 0,
						createdAt: now,
						updatedAt: now,
					});
					await tx.deliveryJobs.enqueueIfNew(dmJob.props);
				}

				return {
					enqueuedRevokeJobIds,
					retainedResourceIds,
				};
			});

			if (!outcome) continue;

			expiredCount += 1;
			details.push({
				membershipId: candidate.id,
				userId: candidate.userId,
				expired: true,
				enqueuedRevokeJobIds: outcome.enqueuedRevokeJobIds,
				retainedResourceIds: outcome.retainedResourceIds,
			});
		} catch (e: unknown) {
			const error = e instanceof Error ? e.message : String(e);
			await logger({
				level: "error",
				message: `Failed to expire membership ${candidate.id}: ${error}`,
				context: { userId: candidate.userId },
			});
			details.push({
				membershipId: candidate.id,
				userId: candidate.userId,
				expired: false,
				enqueuedRevokeJobIds: [],
				retainedResourceIds: [],
				error,
			});
		}
	}

	return {
		processedCount: expiredList.length,
		expiredCount,
		revokedCount: expiredCount,
		details,
	};
};
