import { z } from "zod";
import { hasEffectiveAccessTo } from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";

const CheckAccessInputSchema = z.object({
	userId: z.string().min(1),
	resourceId: z.string().min(1),
	now: z.date().optional(),
});

type CheckAccessInput = z.input<typeof CheckAccessInputSchema>;

/**
 * Query: Check whether a user currently holds effective access to a resource
 * across all active memberships.
 */
export const checkAccessQuery = async (
	input: CheckAccessInput,
): Promise<boolean> => {
	const { userId, resourceId, now } = CheckAccessInputSchema.parse(input);
	const checkTime = now ?? (await getCurrentTime());

	const memberships = await runInTransaction(async (tx) =>
		tx.memberships.findMembershipsByUserId(userId),
	);

	return hasEffectiveAccessTo(memberships, userId, resourceId, checkTime);
};
