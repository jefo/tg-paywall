import { z } from "zod";
import { hasEffectiveAccessTo } from "../../domain";
import { getCurrentTime } from "../features/clock.feature";
import { MembershipFeature } from "../features/membership.feature";

const CheckAccessInputSchema = z.object({
	userId: z.string().min(1),
	resourceId: z.string().min(1),
	now: z.date().optional(),
});

type CheckAccessInput = z.input<typeof CheckAccessInputSchema>;

export const checkAccessQuery = async (
	input: CheckAccessInput,
): Promise<boolean> => {
	const { userId, resourceId, now } = CheckAccessInputSchema.parse(input);
	const { findMembershipsByUserId } = MembershipFeature.use();
	const checkTime = now ?? (await getCurrentTime());
	const memberships = await findMembershipsByUserId({ userId });
	return hasEffectiveAccessTo(memberships, userId, resourceId, checkTime);
};
