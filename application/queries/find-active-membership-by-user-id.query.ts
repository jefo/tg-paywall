import { z } from "zod";
import { membershipDaysRemaining, membershipIsValidAt } from "../../domain";
import { MembershipFeature } from "../features/membership.feature";
import type { MembershipDto } from "../paywall.dto";

const FindMembershipInputSchema = z.object({
	userId: z.string().min(1),
	now: z.date().optional(),
});

type FindMembershipInput = z.input<typeof FindMembershipInputSchema>;

/**
 * Query: Find the user's latest currently valid membership.
 */
export const findActiveMembershipByUserIdQuery = async (
	input: FindMembershipInput,
): Promise<{ membership: MembershipDto; daysRemaining: number } | null> => {
	const { userId, now } = FindMembershipInputSchema.parse(input);
	const checkTime = now ?? new Date();

	const { findMembershipsByUserId } = MembershipFeature.use();
	const memberships = await findMembershipsByUserId({ userId });

	const valid = memberships
		.filter((data) => membershipIsValidAt(data, checkTime))
		.sort((a, b) => b.validUntil.getTime() - a.validUntil.getTime());

	if (valid.length === 0) return null;

	const latest = valid[0];
	return {
		membership: latest,
		daysRemaining: membershipDaysRemaining(latest, checkTime),
	};
};
