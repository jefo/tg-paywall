import {
	DeliveryJob,
	membershipIsExpiringWithin,
	membershipDaysRemaining,
} from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";

/**
 * Command: Finds active memberships expiring within `withinDays` and enqueues
 * deduplicated `send_notification_dm` outbox jobs using persistent `sent_notifications`
 * (survives process restarts without duplicate DMs).
 */
export const enqueueExpiringRemindersCommand = async (input?: {
	withinDays?: number;
	now?: Date;
}) => {
	const withinDays = input?.withinDays ?? 3;
	const now = input?.now ?? (await getCurrentTime());

	return runInTransaction(async (tx) => {
		const all = await tx.memberships.listAllMemberships();
		const expiring = all.filter((m) =>
			membershipIsExpiringWithin(m, withinDays, now),
		);

		const enqueuedJobIds: string[] = [];
		for (const m of expiring) {
			const daysLeft = membershipDaysRemaining(m, now);
			const bucket = `${m.validUntil.toISOString().slice(0, 10)}:d${daysLeft}`;
			const isNew = await tx.notifications.recordIfNew({
				membershipId: m.id,
				kind: "expiring_soon",
				bucket,
				sentAt: now,
			});
			if (!isNew) continue;

			const job = DeliveryJob.create({
				id: crypto.randomUUID(),
				idempotencyKey: `notify:${m.id}:expiring_soon:${bucket}`,
				kind: "send_notification_dm",
				membershipId: m.id,
				userId: m.userId,
				payloadJson: JSON.stringify({
					templateKey: "expiring_soon",
					variables: {
						daysLeft: String(daysLeft),
						expiresAt: m.validUntil.toISOString().slice(0, 10),
					},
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
			}
		}

		return {
			checkedCount: expiring.length,
			enqueuedJobIds,
		};
	});
};
