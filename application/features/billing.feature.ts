import { defineFeature, port } from "@sotajs/core";
import type { PaymentOrderDto } from "../paywall.dto";

export const BillingFeature = defineFeature({
	saveOrder: port<(input: { order: PaymentOrderDto }) => void>(),
	updateOrder: port<(input: { order: PaymentOrderDto }) => void>(),
	findOrderById: port<(input: { id: string }) => PaymentOrderDto | null>(),
	findOrdersByUserId: port<(input: { userId: string }) => PaymentOrderDto[]>(),
});
