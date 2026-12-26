import { z } from "zod";
import { Subscription, AccessGrant, Plan } from "../../domain";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { SubscriptionFeature } from "../features/subscription.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

const ConfirmPaymentInputSchema = z.object({
	subscriptionId: z.string().uuid(),
	externalPaymentId: z.string(),
	paidAmount: z.number().positive().optional(),
	paidCurrency: z.string().length(3).optional(),
});

type ConfirmPaymentInput = z.infer<typeof ConfirmPaymentInputSchema>;

// Serialize concurrent webhook deliveries for the same subscriptionId inside one process.
const inFlightConfirmations = new Map<
	string,
	Promise<{
		success: boolean;
		alreadyActive?: boolean;
		userId: string;
		inviteLink?: string;
		expiresAt?: Date;
	}>
>();

async function runConfirmPayment(input: ConfirmPaymentInput) {
	const { subscriptionId, paidAmount, paidCurrency } = input;

	const {
		findSubscriptionById,
		updateSubscription,
		findAccessGrantBySubscriptionId,
		saveAccessGrant,
	} = SubscriptionFeature.use();
	const { findPlanById } = PlanManagementFeature.use();
	const { grantTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const subData = await findSubscriptionById({ id: subscriptionId });
	if (!subData) throw new Error("Subscription not found");

	const subscription = Subscription.create(subData);

	// I1: If webhook provides amount/currency, verify they match the order.
	if (paidAmount !== undefined && Math.abs(paidAmount - subscription.props.price) > 0.01) {
		throw new Error(
			`Payment amount mismatch: expected ${subscription.props.price}, got ${paidAmount}`,
		);
	}
	if (
		paidCurrency !== undefined &&
		paidCurrency.toUpperCase() !== subscription.props.currency.toUpperCase()
	) {
		throw new Error(
			`Payment currency mismatch: expected ${subscription.props.currency}, got ${paidCurrency}`,
		);
	}

	const planData = await findPlanById({ id: subscription.props.planId });
	if (!planData) throw new Error("Plan not found");
	const plan = Plan.create(planData);

	const existingGrant = await findAccessGrantBySubscriptionId({
		subscriptionId: subscription.id,
	});

	// I2: Only treat as already complete if BOTH subscription is active AND an AccessGrant exists.
	// If a previous attempt activated the subscription but Telegram failed before saving AccessGrant,
	// fall through and self-heal by issuing the invite and saving the grant.
	if (subscription.props.status === "active" && existingGrant) {
		await logger({
			level: "info",
			message: `Subscription ${subscription.id} is already active with grant (duplicate webhook ignored).`,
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

	// Step 1: Ensure Telegram invite link is issued BEFORE marking subscription complete,
	// or recover cleanly if subscription was already active without a grant.
	const { inviteLink } = await grantTelegramAccess({
		userId: subscription.props.userId,
		resourceId: plan.props.channelId,
	});

	if (subscription.props.status !== "active") {
		subscription.actions.activate(plan.props.durationDays);
		await updateSubscription({ subscription: subscription.props });
	}

	if (!existingGrant) {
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
	}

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
}

export const confirmPaymentCommand = async (rawInput: ConfirmPaymentInput) => {
	const input = ConfirmPaymentInputSchema.parse(rawInput);

	const existing = inFlightConfirmations.get(input.subscriptionId);
	if (existing) {
		return existing;
	}

	const promise = runConfirmPayment(input).finally(() => {
		inFlightConfirmations.delete(input.subscriptionId);
	});
	inFlightConfirmations.set(input.subscriptionId, promise);
	return promise;
};
