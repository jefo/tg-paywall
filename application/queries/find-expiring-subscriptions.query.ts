import { z } from "zod";
import { SubscriptionFeature } from "../features/subscription.feature";
import { getFormattedMessageQuery } from "./get-formatted-message.query";

const FindExpiringInputSchema = z.object({
	withinDays: z.number().positive().default(3),
	now: z.date().optional(),
});

export interface ExpiringSubscriptionReminder {
	subscriptionId: string;
	userId: string;
	planId: string;
	expiresAt: Date;
	daysLeft: number;
	message: string;
}

/**
 * Query: Find active subscriptions expiring within the next `withinDays`
 * (excluding already-expired ones) and format their reminder message.
 */
export const findExpiringSubscriptionsQuery = async (
	rawInput: z.input<typeof FindExpiringInputSchema> = {},
): Promise<ExpiringSubscriptionReminder[]> => {
	const { withinDays, now: nowInput } = FindExpiringInputSchema.parse(rawInput);
	const now = nowInput ?? new Date();
	const horizonMs = now.getTime() + withinDays * 24 * 60 * 60 * 1000;

	const { listAllSubscriptions } = SubscriptionFeature.use();
	const allSubs = await listAllSubscriptions();

	const expiring = allSubs.filter((sub) => {
		if (sub.status !== "active" || !sub.expiresAt) return false;
		const expMs = sub.expiresAt.getTime();
		return expMs > now.getTime() && expMs <= horizonMs;
	});

	const reminders: ExpiringSubscriptionReminder[] = [];
	for (const sub of expiring) {
		const daysLeft = Math.max(
			1,
			Math.ceil((sub.expiresAt!.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)),
		);
		const message = await getFormattedMessageQuery("expiring_soon", {
			daysLeft,
			expiresAt: sub.expiresAt!.toLocaleDateString(),
		});
		reminders.push({
			subscriptionId: sub.id,
			userId: sub.userId,
			planId: sub.planId,
			expiresAt: sub.expiresAt!,
			daysLeft,
			message,
		});
	}

	return reminders;
};
