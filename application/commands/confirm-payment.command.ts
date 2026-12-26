import { z } from "zod";
import { PaymentOrder, Membership, Plan } from "../../domain";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { BillingFeature } from "../features/billing.feature";
import { MembershipFeature } from "../features/membership.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

const ConfirmPaymentInputSchema = z.object({
	orderId: z.string().uuid(),
	externalPaymentId: z.string(),
	paidAmount: z.number().nonnegative().optional(),
	paidCurrency: z.string().length(3).optional(),
});

type ConfirmPaymentInput = z.infer<typeof ConfirmPaymentInputSchema>;

export interface ConfirmPaymentResult {
	success: boolean;
	alreadyPaid?: boolean;
	userId: string;
	membershipId: string;
	inviteLinks: Array<{ resourceId: string; inviteLink: string }>;
	validUntil: Date;
}

// I4: Serialize concurrent webhook deliveries for the same orderId in-process.
const inFlightConfirmations = new Map<string, Promise<ConfirmPaymentResult>>();

async function runConfirmPayment(
	input: ConfirmPaymentInput,
): Promise<ConfirmPaymentResult> {
	const { orderId, externalPaymentId, paidAmount, paidCurrency } = input;

	const { findOrderById, updateOrder } = BillingFeature.use();
	const { findPlanById } = PlanManagementFeature.use();
	const {
		findMembershipByUserAndPlan,
		saveMembership,
		updateMembership,
	} = MembershipFeature.use();
	const { grantTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const orderData = await findOrderById({ id: orderId });
	if (!orderData) throw new Error("Payment order not found");
	const order = PaymentOrder.create(orderData);

	// I1: Domain verifies paid amount & currency against the order.
	order.actions.assertPaymentMatches(paidAmount, paidCurrency);

	const planData = await findPlanById({ id: order.props.planId });
	if (!planData) throw new Error("Plan not found");
	const plan = Plan.create(planData);

	const existingMembershipData = await findMembershipByUserAndPlan({
		userId: order.props.userId,
		planId: plan.id,
	});

	// I2: Already complete only if order is paid AND membership has inviteIssued.
	if (
		order.props.status === "paid" &&
		existingMembershipData &&
		existingMembershipData.inviteIssued
	) {
		await logger({
			level: "info",
			message: `Order ${order.id} already paid and provisioned (duplicate webhook ignored).`,
			context: { userId: order.props.userId },
		});
		return {
			success: true,
			alreadyPaid: true,
			userId: order.props.userId,
			membershipId: existingMembershipData.id,
			inviteLinks: [],
			validUntil: existingMembershipData.validUntil,
		};
	}

	// Issue invite links for every resource in the plan (multi-channel bundles supported).
	const inviteLinks: Array<{ resourceId: string; inviteLink: string }> = [];
	for (const resource of plan.props.resources) {
		const { inviteLink } = await grantTelegramAccess({
			userId: order.props.userId,
			resourceId: resource.id,
		});
		inviteLinks.push({ resourceId: resource.id, inviteLink });
	}

	let membership: Membership;
	if (existingMembershipData) {
		membership = Membership.create(existingMembershipData);
		if (order.props.status !== "paid") {
			membership.actions.extend(plan.props.durationDays, plan.props.resources);
		}
		membership.actions.markInviteIssued();
		await updateMembership({ membership: membership.props });
	} else {
		const now = new Date();
		membership = Membership.create({
			id: crypto.randomUUID(),
			userId: order.props.userId,
			planId: plan.id,
			resources: plan.props.resources,
			status: "active",
			validUntil: now,
			inviteIssued: false,
			createdAt: now,
			updatedAt: now,
		});
		membership.actions.extend(
			plan.props.durationDays,
			plan.props.resources,
			now,
		);
		membership.actions.markInviteIssued(now);
		await saveMembership({ membership: membership.props });
	}

	if (order.props.status === "pending") {
		order.actions.markPaid(externalPaymentId, membership.id);
		await updateOrder({ order: order.props });
	}

	await logger({
		level: "info",
		message: `Order ${order.id} confirmed. Membership ${membership.id} active.`,
		context: {
			userId: order.props.userId,
			membershipId: membership.id,
			resources: plan.props.resources.map((r) => r.id),
		},
	});

	return {
		success: true,
		userId: order.props.userId,
		membershipId: membership.id,
		inviteLinks,
		validUntil: membership.props.validUntil,
	};
}

export const confirmPaymentCommand = async (rawInput: ConfirmPaymentInput) => {
	const input = ConfirmPaymentInputSchema.parse(rawInput);

	const existing = inFlightConfirmations.get(input.orderId);
	if (existing) {
		return existing;
	}

	const promise = runConfirmPayment(input).finally(() => {
		inFlightConfirmations.delete(input.orderId);
	});
	inFlightConfirmations.set(input.orderId, promise);
	return promise;
};
