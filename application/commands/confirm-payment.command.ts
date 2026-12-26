import { z } from "zod";
import { Subscription, AccessGrant, Plan } from "../../domain";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { SubscriptionFeature } from "../features/subscription.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

const ConfirmPaymentInputSchema = z.object({
	subscriptionId: z.string().uuid(),
	externalPaymentId: z.string(),
});

type ConfirmPaymentInput = z.infer<typeof ConfirmPaymentInputSchema>;

export const confirmPaymentCommand = async (input: ConfirmPaymentInput) => {
	const { subscriptionId } = ConfirmPaymentInputSchema.parse(input);

	const { findSubscriptionById, updateSubscription, saveAccessGrant } =
		SubscriptionFeature.use();
	const { findPlanById } = PlanManagementFeature.use();
	const { grantTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const subData = await findSubscriptionById({ id: subscriptionId });
	if (!subData) throw new Error("Subscription not found");

	const subscription = Subscription.create(subData);

	// Idempotency: payment providers routinely retry webhooks.
	if (subscription.props.status === "active") {
		await logger({
			level: "info",
			message: `Subscription ${subscription.id} is already active (duplicate webhook ignored).`,
			context: { userId: subscription.props.userId },
		});
		return {
			success: true,
			alreadyActive: true,
			userId: subscription.props.userId,
			inviteLink: undefined,
			expiresAt: subscription.props.expiresAt,
		};
	}

	const planData = await findPlanById({ id: subscription.props.planId });
	if (!planData) throw new Error("Plan not found");

	const plan = Plan.create(planData);

	subscription.actions.activate(plan.props.durationDays);
	await updateSubscription({ subscription: subscription.props });

	const { inviteLink } = await grantTelegramAccess({
		userId: subscription.props.userId,
		resourceId: plan.props.channelId,
	});

	const accessGrant = AccessGrant.create({
		id: crypto.randomUUID(),
		userId: subscription.props.userId,
		resourceId: plan.props.channelId,
		resourceType: "telegram_channel",
		status: "active",
		subscriptionId: subscription.id,
		createdAt: new Date(),
		updatedAt: new Date(),
	});

	await saveAccessGrant({ accessGrant: accessGrant.props });

	await logger({
		level: "info",
		message: `Subscription ${subscription.id} activated. Access granted.`,
		context: {
			userId: subscription.props.userId,
			inviteLink,
			channelId: plan.props.channelId,
		},
	});

	return {
		success: true,
		userId: subscription.props.userId,
		inviteLink,
		expiresAt: subscription.props.expiresAt,
	};
};
