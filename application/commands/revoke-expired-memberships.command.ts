import {
	Membership,
	partitionResourcesForRevocation,
	createRevokeAccessJob,
	createNotificationDmJob,
} from "../../domain";
import {
	TransactionFeature,
	runInTransaction,
} from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { MembershipFeature } from "../features/membership.feature";
import { DeliveryOutboxFeature } from "../features/delivery-outbox.feature";
import { LoggingFeature } from "../features/logging.feature";

export const revokeExpiredMembershipsCommand = async (explicitNow?: Date) => {
	const { lockUserResource } = TransactionFeature.use();
	const {
		findExpiredMemberships,
		findMembershipById,
		updateMembership,
		findMembershipsByUserId,
		appendMembershipAudit,
	} = MembershipFeature.use();
	const {
		enqueueDeliveryJobIfNew,
		appendDeliveryJobAudit,
		recordNotificationIfNew,
	} = DeliveryOutboxFeature.use();
	const { logger } = LoggingFeature.use();

	const now = explicitNow ?? (await getCurrentTime());
	const expiredList = await findExpiredMemberships({ now });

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
			const outcome = await runInTransaction(async () => {
				const fresh = await findMembershipById({ id: candidate.id });
				if (!fresh || fresh.status !== "active" || fresh.validUntil >= now) {
					return null;
				}

				const sortedResources = [...fresh.resources].sort((a, b) =>
					a.id.localeCompare(b.id),
				);
				for (const resource of sortedResources) {
					await lockUserResource({
						userId: fresh.userId,
						resourceId: resource.id,
					});
				}

				const membership = Membership.create(fresh);
				const previousValidUntil = membership.props.validUntil;
				membership.actions.expire(now);
				await updateMembership({ membership: membership.props });

				await appendMembershipAudit({
					entry: {
						id: crypto.randomUUID(),
						membershipId: membership.id,
						userId: membership.props.userId,
						source: "expiration",
						actorId: "system:expiration-worker",
						reason: `Membership expired at ${previousValidUntil.toISOString()}`,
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
						idempotencyKey: `expire:${membership.id}:${previousValidUntil.toISOString()}:${resource.id}`,
						membershipId: membership.id,
						userId: membership.props.userId,
						resourceId: resource.id,
						reason: "expired",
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
								actorId: "system:expiration-worker",
								reason: "Membership expired",
								createdAt: now,
							},
						});
					}
				}

				const notifBucket = previousValidUntil.toISOString();
				const shouldNotify = await recordNotificationIfNew({
					membershipId: membership.id,
					kind: "subscription_expired",
					bucket: notifBucket,
					sentAt: now,
				});

				if (shouldNotify) {
					const dmJob = createNotificationDmJob({
						idempotencyKey: `notify:${membership.id}:subscription_expired:${notifBucket}`,
						membershipId: membership.id,
						userId: membership.props.userId,
						templateKey: "subscription_expired",
						variables: {},
						now,
					});
					await enqueueDeliveryJobIfNew({ job: dmJob.props });
				}

				return {
					enqueuedRevokeJobIds,
					retainedResourceIds: retained.map((r) => r.id),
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
