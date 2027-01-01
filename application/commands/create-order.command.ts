import { z } from "zod";
import { PaymentOrder } from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";
import { PaymentFeature } from "../features/payment.feature";
import { LoggingFeature } from "../features/logging.feature";

const CreateOrderInputSchema = z.object({
	userId: z.string().min(1),
	planId: z.string().uuid(),
});

type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;

/**
 * Command: Create a pending PaymentOrder and obtain a provider payment URL.
 * Persists the order BEFORE calling the external payment provider.
 */
export const createOrderCommand = async (input: CreateOrderInput) => {
	const { userId, planId } = CreateOrderInputSchema.parse(input);
	const { paymentProvider } = PaymentFeature.use();
	const { logger } = LoggingFeature.use();

	const { order, planName } = await runInTransaction(async (tx) => {
		const plan = await tx.plans.findPlanById(planId);
		if (!plan) throw new Error("Plan not found");

		const now = await getCurrentTime();
		const created = PaymentOrder.create({
			id: crypto.randomUUID(),
			userId,
			planId: plan.id,
			money: plan.price,
			status: "pending",
			createdAt: now,
			updatedAt: now,
		});

		await tx.orders.saveOrder(created.props);
		return { order: created, planName: plan.name };
	});

	const { paymentUrl } = await paymentProvider({
		orderId: order.id,
		money: order.props.money,
	});

	await logger({
		level: "info",
		message: `User ${userId} created order for plan ${planName}`,
		context: { orderId: order.id },
	});

	return {
		orderId: order.id,
		paymentUrl,
	};
};
