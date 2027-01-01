import { z } from "zod";
import { PaymentOrder } from "../../domain";
import { runInTransaction } from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { BillingFeature } from "../features/billing.feature";
import { PaymentFeature } from "../features/payment.feature";
import { LoggingFeature } from "../features/logging.feature";

const CreateOrderInputSchema = z.object({
	userId: z.string().min(1),
	planId: z.string().uuid(),
});

type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;

export const createOrderCommand = async (input: CreateOrderInput) => {
	const { userId, planId } = CreateOrderInputSchema.parse(input);
	const { findPlanById } = PlanManagementFeature.use();
	const { saveOrder } = BillingFeature.use();
	const { paymentProvider } = PaymentFeature.use();
	const { logger } = LoggingFeature.use();

	const { order, planName } = await runInTransaction(async () => {
		const plan = await findPlanById({ id: planId });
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

		await saveOrder({ order: created.props });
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
