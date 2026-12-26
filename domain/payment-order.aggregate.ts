import { z } from "zod";
import { createAggregate, type IDomainEvent } from "@sotajs/core";
import { MoneySchema, moneyEquals, type Money } from "./money.value-object";

export class PaymentOrderPaidEvent implements IDomainEvent {
	constructor(
		public readonly aggregateId: string,
		public readonly userId: string,
		public readonly planId: string,
		public readonly externalPaymentId: string,
		public readonly timestamp: Date = new Date(),
	) {}
}

export class PaymentOrderRefundedEvent implements IDomainEvent {
	constructor(
		public readonly aggregateId: string,
		public readonly userId: string,
		public readonly timestamp: Date = new Date(),
	) {}
}

export const PaymentOrderSchema = z.object({
	id: z.string().uuid(),
	userId: z.string().min(1),
	planId: z.string().uuid(),
	money: MoneySchema,
	status: z.enum(["pending", "paid", "failed", "refunded"]),
	provider: z.string().optional(),
	externalPaymentId: z.string().optional(),
	membershipId: z.string().uuid().optional(),
	createdAt: z.date(),
	updatedAt: z.date(),
});

export type PaymentOrderProps = z.infer<typeof PaymentOrderSchema>;

export const PaymentOrder = createAggregate({
	name: "PaymentOrder",
	schema: PaymentOrderSchema,
	invariants: [
		(props) => {
			if (props.status === "paid" && !props.externalPaymentId) {
				throw new Error("Paid order must record externalPaymentId");
			}
		},
	],
	actions: {
		assertPaymentMatches: (
			state,
			paidAmount?: number,
			paidCurrency?: string,
		) => {
			if (paidAmount !== undefined && paidCurrency !== undefined) {
				const incoming: Money = MoneySchema.parse({
					amount: paidAmount,
					currency: paidCurrency,
				});
				if (!moneyEquals(state.money, incoming)) {
					throw new Error(
						`Payment mismatch: expected ${state.money.amount} ${state.money.currency}, got ${incoming.amount} ${incoming.currency}`,
					);
				}
				return;
			}
			if (
				paidAmount !== undefined &&
				Math.abs(paidAmount - state.money.amount) > 0.01
			) {
				throw new Error(
					`Payment amount mismatch: expected ${state.money.amount}, got ${paidAmount}`,
				);
			}
			if (
				paidCurrency !== undefined &&
				paidCurrency.toUpperCase() !== state.money.currency.toUpperCase()
			) {
				throw new Error(
					`Payment currency mismatch: expected ${state.money.currency}, got ${paidCurrency}`,
				);
			}
		},

		markPaid: (
			state,
			externalPaymentId: string,
			membershipId: string,
			now: Date = new Date(),
		) => {
			if (state.status !== "pending") {
				throw new Error(
					`Cannot mark order as paid from state: ${state.status}`,
				);
			}
			state.status = "paid";
			state.externalPaymentId = externalPaymentId;
			state.membershipId = membershipId;
			state.updatedAt = now;

			return {
				event: new PaymentOrderPaidEvent(
					state.id,
					state.userId,
					state.planId,
					externalPaymentId,
					now,
				),
			};
		},

		markFailed: (state, now: Date = new Date()) => {
			if (state.status !== "pending") {
				throw new Error(
					`Cannot mark order as failed from state: ${state.status}`,
				);
			}
			state.status = "failed";
			state.updatedAt = now;
		},

		refund: (state, now: Date = new Date()) => {
			if (state.status !== "paid") {
				throw new Error(`Cannot refund order from state: ${state.status}`);
			}
			state.status = "refunded";
			state.updatedAt = now;

			return {
				event: new PaymentOrderRefundedEvent(state.id, state.userId, now),
			};
		},
	},
	computed: {
		isPending: (props: PaymentOrderProps) => props.status === "pending",
		isPaid: (props: PaymentOrderProps) => props.status === "paid",
	},
});

export type PaymentOrder = ReturnType<typeof PaymentOrder.create>;
