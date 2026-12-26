import { z } from "zod";
import { PaymentOrder } from "../../domain";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { BillingFeature } from "../features/billing.feature";
import { PaymentFeature } from "../features/payment.feature";
import { LoggingFeature } from "../features/logging.feature";

const CreateOrderInputSchema = z.object({
	userId: z.string().min(1),
	planId: z.string().uuid(),
});

type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;

/**
 * Command: Create a pending PaymentOrder and obtain a provider payment URL.
 * Persists the order BEFORE calling the external payment provider (I2).
 */
export const createOrderCommand = async (input: CreateOrderInput) => {
	const { userId, planId } = CreateOrderInputSchema.parse(input);

	const { findPlanById } = PlanManagementFeature.use();
	const { saveOrder } = BillingFeature.use();
	const { paymentProvider } = PaymentFeature.use();
	const { logger } = LoggingFeature.use();

	const plan = await findPlanById({ id: planId });
	if (!plan) throw new Error("Plan not found");

	const order = PaymentOrder.create({
		id: crypto.randomUUID(),
		userId,
		planId: plan.id,
		money: plan.price,
		status: "pending",
		createdAt: new Date(),
		updatedAt: new Date(),
	});

	await saveOrder({ order: order.props });

	const { paymentUrl } = await paymentProvider({
		orderId: order.id,
		money: order.props.money,
	});

	await logger({
		level: "info",
		message: `User ${userId} created order for plan ${plan.name}`,
		context: { orderId: order.id },
	});

	return {
		orderId: order.id,
		paymentUrl,
	};
};
