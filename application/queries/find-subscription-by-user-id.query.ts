import { z } from "zod";
import { SubscriptionFeature } from "../features/subscription.feature";
import type { SubscriptionDto, AccessGrantDto } from "../paywall.dto";

const FindSubscriptionByUserIdInputSchema = z.object({
	userId: z.string(),
});

type FindSubscriptionByUserIdInput = z.infer<
	typeof FindSubscriptionByUserIdInputSchema
>;

/**
 * Query: Найти последнюю активную подписку пользователя.
 */
export const findSubscriptionByUserIdQuery = async (
	input: FindSubscriptionByUserIdInput,
): Promise<{
	subscription: SubscriptionDto | null;
	accessGrant: AccessGrantDto | null;
} | null> => {
	const { userId } = FindSubscriptionByUserIdInputSchema.parse(input);

	const { findSubscriptionsByUserId, findAccessGrantBySubscriptionId } =
		SubscriptionFeature.use();

	const subscriptions = await findSubscriptionsByUserId({ userId });

	if (subscriptions.length === 0) return null;

	const activeSubs = subscriptions
		.filter((s) => s.status === "active")
		.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

	if (activeSubs.length === 0) return null;

	const latestActive = activeSubs[0];
	const accessGrant = await findAccessGrantBySubscriptionId({
		subscriptionId: latestActive.id,
	});

	return {
		subscription: latestActive,
		accessGrant,
	};
};
