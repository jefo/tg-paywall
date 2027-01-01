import { z } from "zod";
import { createAggregate, type IDomainEvent } from "@sotajs/core";
import { MoneySchema } from "./money.value-object";

export class PaymentTransactionSucceededEvent implements IDomainEvent {
	constructor(
		public readonly aggregateId: string,
		public readonly orderId: string,
		public readonly provider: string,
		public readonly externalPaymentId: string,
		public readonly timestamp: Date = new Date(),
	) {}
}

/**
 * PaymentTransaction represents a concrete payment attempt at a specific
 * payment provider. Uniqueness of (provider, externalPaymentId) is enforced
 * at the persistence boundary so one external settlement can never produce
 * two confirmed financial operations.
 */
export const PaymentTransactionSchema = z.object({
	id: z.string().uuid(),
	orderId: z.string().uuid(),
	provider: z.string().min(1),
	externalPaymentId: z.string().min(1),
	money: MoneySchema,
	status: z.enum(["pending", "succeeded", "failed", "cancelled", "refunded"]),
	failureReason: z.string().optional(),
	confirmedAt: z.date().optional(),
	createdAt: z.date(),
	updatedAt: z.date(),
});

export type PaymentTransactionProps = z.infer<typeof PaymentTransactionSchema>;

export const PaymentTransaction = createAggregate({
	name: "PaymentTransaction",
	schema: PaymentTransactionSchema,
	invariants: [
		(props) => {
			if (props.status === "succeeded" && !props.confirmedAt) {
				throw new Error("Succeeded transaction must record confirmedAt");
			}
		},
	],
	actions: {
		markSucceeded: (state, now: Date = new Date()) => {
			if (state.status !== "pending") {
				throw new Error(
					`Cannot mark transaction succeeded from state: ${state.status}`,
				);
			}
			state.status = "succeeded";
			state.confirmedAt = now;
			state.failureReason = undefined;
			state.updatedAt = now;

			return {
				event: new PaymentTransactionSucceededEvent(
					state.id,
					state.orderId,
					state.provider,
					state.externalPaymentId,
					now,
				),
			};
		},

		markFailed: (state, reason: string, now: Date = new Date()) => {
			if (state.status !== "pending") {
				throw new Error(
					`Cannot mark transaction failed from state: ${state.status}`,
				);
			}
			state.status = "failed";
			state.failureReason = reason;
			state.updatedAt = now;
		},

		cancel: (state, now: Date = new Date()) => {
			if (state.status !== "pending") {
				throw new Error(
					`Cannot cancel transaction from state: ${state.status}`,
				);
			}
			state.status = "cancelled";
			state.updatedAt = now;
		},

		refund: (state, now: Date = new Date()) => {
			if (state.status !== "succeeded") {
				throw new Error(
					`Cannot refund transaction from state: ${state.status}`,
				);
			}
			state.status = "refunded";
			state.updatedAt = now;
		},
	},
	computed: {
		isSucceeded: (props: PaymentTransactionProps) =>
			props.status === "succeeded",
	},
});

export type PaymentTransaction = ReturnType<typeof PaymentTransaction.create>;
