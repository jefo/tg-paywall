import { z } from "zod";
import {
	membershipDaysRemaining,
	membershipIsExpiringWithin,
} from "../../domain";
import { MembershipFeature } from "../features/membership.feature";
import { getFormattedMessageQuery } from "./get-formatted-message.query";

const FindExpiringInputSchema = z.object({
	withinDays: z.number().positive().default(3),
	now: z.date().optional(),
});

export interface ExpiringMembershipReminder {
	membershipId: string;
	userId: string;
	planId: string;
	validUntil: Date;
	daysLeft: number;
	message: string;
}

/**
 * Query: Find active memberships expiring within `withinDays` and format reminder copy.
 */
export const findExpiringMembershipsQuery = async (
	rawInput: z.input<typeof FindExpiringInputSchema> = {},
): Promise<ExpiringMembershipReminder[]> => {
	const { withinDays, now: nowInput } = FindExpiringInputSchema.parse(rawInput);
	const now = nowInput ?? new Date();

	const { listAllMemberships } = MembershipFeature.use();
	const all = await listAllMemberships();

	const reminders: ExpiringMembershipReminder[] = [];
	for (const data of all) {
		if (!membershipIsExpiringWithin(data, withinDays, now)) continue;

		const daysLeft = membershipDaysRemaining(data, now);
		const message = await getFormattedMessageQuery("expiring_soon", {
			daysLeft,
			expiresAt: data.validUntil.toLocaleDateString(),
		});
		reminders.push({
			membershipId: data.id,
			userId: data.userId,
			planId: data.planId,
			validUntil: data.validUntil,
			daysLeft,
			message,
		});
	}

	return reminders;
};
