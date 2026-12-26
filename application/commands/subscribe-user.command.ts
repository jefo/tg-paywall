import { z } from "zod";
import { Subscription } from "../../domain/subscription.aggregate";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { SubscriptionFeature } from "../features/subscription.feature";
import { PaymentFeature } from "../features/payment.feature";
import { LoggingFeature } from "../features/logging.feature";

const SubscribeUserInputSchema = z.object({
	userId: z.string(),
	planId: z.string().uuid(),
});

type SubscribeUserInput = z.infer<typeof SubscribeUserInputSchema>;

export const subscribeUserCommand = async (input: SubscribeUserInput) => {
	const { userId, planId } = SubscribeUserInputSchema.parse(input);

	const { findPlanById } = PlanManagementFeature.use();
	const { saveSubscription } = SubscriptionFeature.use();
	const { paymentProvider } = PaymentFeature.use();
	const { logger } = LoggingFeature.use();

	const plan = await findPlanById({ id: planId });
	if (!plan) throw new Error("Plan not found");

	const subscription = Subscription.create({
		id: crypto.randomUUID(),
		userId,
		planId: plan.id,
		status: "pending",
		price: plan.price,
		currency: plan.currency,
		createdAt: new Date(),
		updatedAt: new Date(),
	});

	// Save pending subscription BEFORE calling the external payment provider
	// so webhooks can never arrive for a non-existent record.
	await saveSubscription({ subscription: subscription.props });

	const { paymentUrl } = await paymentProvider({
		subscriptionId: subscription.id,
		amount: plan.price,
		currency: plan.currency,
	});

	await logger({
		level: "info",
		message: `User ${userId} started subscription for plan ${plan.name}`,
		context: { subscriptionId: subscription.id },
	});

	return {
		subscriptionId: subscription.id,
		paymentUrl,
	};
};
