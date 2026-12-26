import { Subscription, AccessGrant } from "../../domain";
import { SubscriptionFeature } from "../features/subscription.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

export const revokeExpiredSubscriptionsCommand = async () => {
	const {
		findExpiredSubscriptions,
		updateSubscription,
		findAccessGrantBySubscriptionId,
		updateAccessGrant,
	} = SubscriptionFeature.use();
	const { revokeTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const expiredSubsData = await findExpiredSubscriptions({ now: new Date() });

	const results = [];

	for (const subData of expiredSubsData) {
		const subscription = Subscription.create(subData);

		subscription.actions.expire();
		await updateSubscription({ subscription: subscription.props });

		const accessData = await findAccessGrantBySubscriptionId({
			subscriptionId: subscription.id,
		});

		if (accessData) {
			const accessGrant = AccessGrant.create(accessData);
			accessGrant.actions.revoke();
			await updateAccessGrant({ accessGrant: accessGrant.props });

			await revokeTelegramAccess({
				userId: accessGrant.props.userId,
				resourceId: accessGrant.props.resourceId,
			});

			await logger({
				level: "info",
				message: `Revoked access for user ${accessGrant.props.userId} due to expired subscription ${subscription.id}`,
			});

			results.push({
				subscriptionId: subscription.id,
				userId: accessGrant.props.userId,
				revoked: true,
			});
		}
	}

	return {
		processedCount: expiredSubsData.length,
		revokedCount: results.length,
		details: results,
	};
};
