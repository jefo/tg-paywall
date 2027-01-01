import { z } from "zod";
import { PaymentTransaction } from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";

const RecordFailedPaymentAttemptInputSchema = z.object({
	orderId: z.string().uuid(),
	provider: z.string().min(1),
	externalPaymentId: z.string().min(1),
	reason: z.string().min(1),
});

export type RecordFailedPaymentAttemptInput = z.infer<
	typeof RecordFailedPaymentAttemptInputSchema
>;

/**
 * Records a failed payment attempt for a pending PaymentOrder without
 * terminating the order itself, allowing the user to retry with another provider.
 */
export const recordFailedPaymentAttemptCommand = async (
	rawInput: RecordFailedPaymentAttemptInput,
) => {
	const input = RecordFailedPaymentAttemptInputSchema.parse(rawInput);
	return runInTransaction(async (tx) => {
		const now = await getCurrentTime();
		const order = await tx.orders.findOrderById(input.orderId);
		if (!order) {
			throw new Error("Payment order not found");
		}
		if (order.status !== "pending") {
			throw new Error(
				`Cannot record failed attempt on order in state: ${order.status}`,
			);
		}

		const attempt = PaymentTransaction.create({
			id: crypto.randomUUID(),
			orderId: order.id,
			provider: input.provider,
			externalPaymentId: input.externalPaymentId,
			money: order.money,
			status: "pending",
			createdAt: now,
			updatedAt: now,
		});
		attempt.actions.markFailed(input.reason, now);

		const saved = await tx.transactions.insertOrFindByExternalId(attempt.props);
		return {
			transactionId: saved.transaction.id,
			orderStatus: order.status,
		};
	});
};
