import { z } from "zod";
import { PaymentOrder, PaymentTransaction } from "../../domain";
import { runInTransaction } from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { BillingFeature } from "../features/billing.feature";

const RecordFailedPaymentAttemptInputSchema = z.object({
	orderId: z.string().uuid(),
	provider: z.string().min(1),
	externalPaymentId: z.string().min(1),
	reason: z.string().min(1),
});

export type RecordFailedPaymentAttemptInput = z.infer<
	typeof RecordFailedPaymentAttemptInputSchema
>;

export const recordFailedPaymentAttemptCommand = async (
	rawInput: RecordFailedPaymentAttemptInput,
) => {
	const input = RecordFailedPaymentAttemptInputSchema.parse(rawInput);
	const { findOrderById, insertOrFindTransactionByExternalId } =
		BillingFeature.use();

	return runInTransaction(async () => {
		const now = await getCurrentTime();
		const orderData = await findOrderById({ id: input.orderId });
		if (!orderData) {
			throw new Error("Payment order not found");
		}
		const order = PaymentOrder.create(orderData);
		order.actions.assertCanAcceptAttempt();

		const attempt = PaymentTransaction.create({
			id: crypto.randomUUID(),
			orderId: order.id,
			provider: input.provider,
			externalPaymentId: input.externalPaymentId,
			money: order.props.money,
			status: "pending",
			createdAt: now,
			updatedAt: now,
		});
		attempt.actions.markFailed(input.reason, now);

		const saved = await insertOrFindTransactionByExternalId({
			transaction: attempt.props,
		});
		return {
			transactionId: saved.transaction.id,
			orderStatus: order.props.status,
		};
	});
};
