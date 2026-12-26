import { z } from "zod";
import { AccessGrant } from "../../domain";
import { SubscriptionFeature } from "../features/subscription.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

const RevokeAccessInputSchema = z.object({
	userId: z.string(),
	subscriptionId: z.string().uuid(),
});

type RevokeAccessInput = z.infer<typeof RevokeAccessInputSchema>;

/**
 * Command: отозвать доступ вручную.
 */
export const revokeAccessCommand = async (input: RevokeAccessInput) => {
	const { userId, subscriptionId } = RevokeAccessInputSchema.parse(input);

	const { findAccessGrantBySubscriptionId, updateAccessGrant } =
		SubscriptionFeature.use();
	const { revokeTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const accessData = await findAccessGrantBySubscriptionId({ subscriptionId });
	if (!accessData) {
		throw new Error("Access grant not found for this subscription");
	}

	const accessGrant = AccessGrant.create(accessData);
	accessGrant.actions.revoke();

	await updateAccessGrant({ accessGrant: accessGrant.props });

	await revokeTelegramAccess({
		userId: accessGrant.props.userId,
		resourceId: accessGrant.props.resourceId,
	});

	await logger({
		level: "info",
		message: `Manual access revocation for user ${userId}, sub ${subscriptionId}`,
	});

	return { success: true };
};
