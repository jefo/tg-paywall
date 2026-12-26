import { z } from "zod";
import { SubscriptionFeature } from "../features/subscription.feature";

const CheckAccessInputSchema = z.object({
	userId: z.string(),
	resourceId: z.string(),
});

type CheckAccessInput = z.infer<typeof CheckAccessInputSchema>;

/**
 * Query: Check whether a user has active, non-expired access to a resource.
 */
export const checkAccessQuery = async (
	input: CheckAccessInput,
): Promise<boolean> => {
	const { userId, resourceId } = CheckAccessInputSchema.parse(input);
	const { findAccessGrantsByUserId, findSubscriptionById } =
		SubscriptionFeature.use();

	const grants = await findAccessGrantsByUserId({ userId });
	const activeGrants = grants.filter(
		(grant) => grant.resourceId === resourceId && grant.status === "active",
	);
	if (activeGrants.length === 0) return false;

	const now = Date.now();
	for (const grant of activeGrants) {
		const sub = await findSubscriptionById({ id: grant.subscriptionId });
		if (
			sub &&
			sub.status === "active" &&
			(!sub.expiresAt || sub.expiresAt.getTime() > now)
		) {
			return true;
		}
	}

	return false;
};
