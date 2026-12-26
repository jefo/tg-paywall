import { z } from "zod";
import { Subscription, AccessGrant, Plan } from "../../domain";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { SubscriptionFeature } from "../features/subscription.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

const GrantManualAccessInputSchema = z.object({
	userId: z.string().min(1),
	planId: z.string().uuid(),
	durationDays: z.number().int().positive().optional(),
});

type GrantManualAccessInput = z.infer<typeof GrantManualAccessInputSchema>;

/**
 * Command: Manually grant free/VIP access or extend an existing active subscription.
 */
export const grantManualAccessCommand = async (
	input: GrantManualAccessInput,
) => {
	const { userId, planId, durationDays } =
		GrantManualAccessInputSchema.parse(input);

	const { findPlanById } = PlanManagementFeature.use();
	const {
		findSubscriptionsByUserId,
		saveSubscription,
		updateSubscription,
		findAccessGrantBySubscriptionId,
		saveAccessGrant,
	} = SubscriptionFeature.use();
	const { grantTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const planData = await findPlanById({ id: planId });
	if (!planData) throw new Error("Plan not found");
	const plan = Plan.create(planData);
	const days = durationDays ?? plan.props.durationDays;

	const existingSubs = await findSubscriptionsByUserId({ userId });
	const activeForPlan = existingSubs.find(
		(s) => s.planId === plan.id && s.status === "active",
	);

	if (activeForPlan) {
		const baseTime =
			activeForPlan.expiresAt && activeForPlan.expiresAt.getTime() > Date.now()
				? activeForPlan.expiresAt.getTime()
				: Date.now();
		const newExpiresAt = new Date(baseTime + days * 24 * 60 * 60 * 1000);
		const updatedSub = {
			...activeForPlan,
			expiresAt: newExpiresAt,
			updatedAt: new Date(),
		};
		await updateSubscription({ subscription: updatedSub });

		const existingGrant = await findAccessGrantBySubscriptionId({
			subscriptionId: activeForPlan.id,
		});
		let inviteLink: string | undefined;
		if (!existingGrant) {
			const res = await grantTelegramAccess({
				userId,
				resourceId: plan.props.channelId,
			});
			inviteLink = res.inviteLink;
			const grant = AccessGrant.create({
				id: crypto.randomUUID(),
				userId,
				resourceId: plan.props.channelId,
				resourceType: "telegram_channel",
				status: "active",
				subscriptionId: activeForPlan.id,
				createdAt: new Date(),
				updatedAt: new Date(),
			});
			await saveAccessGrant({ accessGrant: grant.props });
		}

		await logger({
			level: "info",
			message: `Extended subscription ${activeForPlan.id} for user ${userId} by ${days} days.`,
			context: { userId, planId, expiresAt: newExpiresAt.toISOString() },
		});

		return {
			success: true,
			extended: true,
			subscriptionId: activeForPlan.id,
			expiresAt: newExpiresAt,
			inviteLink,
		};
	}

	const { inviteLink } = await grantTelegramAccess({
		userId,
		resourceId: plan.props.channelId,
	});

	const subscription = Subscription.create({
		id: crypto.randomUUID(),
		userId,
		planId: plan.id,
		status: "pending",
		price: Math.max(0.01, plan.props.price),
		currency: plan.props.currency,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	subscription.actions.activate(days);
	await saveSubscription({ subscription: subscription.props });

	const accessGrant = AccessGrant.create({
		id: crypto.randomUUID(),
		userId,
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
		message: `Manually granted access to user ${userId} for ${days} days.`,
		context: {
			userId,
			planId,
			subscriptionId: subscription.id,
			channelId: plan.props.channelId,
		},
	});

	return {
		success: true,
		extended: false,
		subscriptionId: subscription.id,
		expiresAt: subscription.props.expiresAt!,
		inviteLink,
	};
};
