import { SubscriptionFeature } from "../features/subscription.feature";
import type { SubscriptionDto } from "../paywall.dto";

/**
 * Query: Получить список всех активных подписок (для админки).
 */
export const listActiveSubscriptionsQuery = async (): Promise<
	SubscriptionDto[]
> => {
	const { listAllSubscriptions } = SubscriptionFeature.use();
	const all = await listAllSubscriptions();

	return all.filter((s) => s.status === "active");
};
