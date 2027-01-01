import {
	membershipIsExpiringWithin,
	computeExpiringReminderBucket,
	createNotificationDmJob,
} from "../../domain";
import { runInTransaction } from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { MembershipFeature } from "../features/membership.feature";
import { DeliveryOutboxFeature } from "../features/delivery-outbox.feature";

export const enqueueExpiringRemindersCommand = async (input?: {
	withinDays?: number;
	now?: Date;
}) => {
	const withinDays = input?.withinDays ?? 3;
	const { listAllMemberships } = MembershipFeature.use();
	const { recordNotificationIfNew, enqueueDeliveryJobIfNew } =
		DeliveryOutboxFeature.use();
	const now = input?.now ?? (await getCurrentTime());

	return runInTransaction(async () => {
		const all = await listAllMemberships();
		const expiring = all.filter((m) =>
			membershipIsExpiringWithin(m, withinDays, now),
		);

		const enqueuedJobIds: string[] = [];
		for (const m of expiring) {
			const { daysLeft, bucket } = computeExpiringReminderBucket(m, now);
			const isNew = await recordNotificationIfNew({
				membershipId: m.id,
				kind: "expiring_soon",
				bucket,
				sentAt: now,
			});
			if (!isNew) continue;

			const job = createNotificationDmJob({
				idempotencyKey: `notify:${m.id}:expiring_soon:${bucket}`,
				membershipId: m.id,
				userId: m.userId,
				templateKey: "expiring_soon",
				variables: {
					daysLeft: String(daysLeft),
					expiresAt: m.validUntil.toISOString().slice(0, 10),
				},
				now,
			});
			const enqueued = await enqueueDeliveryJobIfNew({ job: job.props });
			if (enqueued.inserted) {
				enqueuedJobIds.push(enqueued.job.id);
			}
		}

		return {
			checkedCount: expiring.length,
			enqueuedJobIds,
		};
	});
};
