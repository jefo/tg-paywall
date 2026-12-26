import { z } from "zod";
import { membershipHasAccessTo } from "../../domain";
import { MembershipFeature } from "../features/membership.feature";

const CheckAccessInputSchema = z.object({
	userId: z.string().min(1),
	resourceId: z.string().min(1),
	now: z.date().optional(),
});

type CheckAccessInput = z.input<typeof CheckAccessInputSchema>;

/**
 * Query: Check whether a user currently has valid access to a resource.
 */
export const checkAccessQuery = async (
	input: CheckAccessInput,
): Promise<boolean> => {
	const { userId, resourceId, now } = CheckAccessInputSchema.parse(input);
	const { findMembershipsByUserId } = MembershipFeature.use();

	const memberships = await findMembershipsByUserId({ userId });
	const checkTime = now ?? new Date();

	return memberships.some((data) =>
		membershipHasAccessTo(data, resourceId, checkTime),
	);
};
