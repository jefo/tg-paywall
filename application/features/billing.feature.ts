import { defineFeature, port } from "@sotajs/core";
import type {
	PaymentOrderDto,
	PaymentTransactionDto,
	ProcessedWebhookEventDto,
} from "../paywall.dto";

export const BillingFeature = defineFeature({
	saveOrder: port<(input: { order: PaymentOrderDto }) => void>(),
	updateOrder: port<(input: { order: PaymentOrderDto }) => void>(),
	findOrderById: port<(input: { id: string }) => PaymentOrderDto | null>(),
	findOrdersByUserId: port<(input: { userId: string }) => PaymentOrderDto[]>(),

	insertOrFindTransactionByExternalId: port<
		(input: {
			transaction: PaymentTransactionDto;
		}) => { inserted: boolean; transaction: PaymentTransactionDto }
	>(),
	updateTransaction: port<
		(input: { transaction: PaymentTransactionDto }) => void
	>(),
	findTransactionById: port<
		(input: { id: string }) => PaymentTransactionDto | null
	>(),
	findTransactionByExternalId: port<
		(input: {
			provider: string;
			externalPaymentId: string;
		}) => PaymentTransactionDto | null
	>(),
	findTransactionsByOrderId: port<
		(input: { orderId: string }) => PaymentTransactionDto[]
	>(),

	recordWebhookEventIfNew: port<
		(input: {
			event: ProcessedWebhookEventDto;
		}) => { inserted: boolean; event: ProcessedWebhookEventDto }
	>(),
	markWebhookEventProcessed: port<
		(input: {
			provider: string;
			eventId: string;
			processedAt: Date;
			paymentTransactionId?: string;
		}) => void
	>(),
	findWebhookEvent: port<
		(input: {
			provider: string;
			eventId: string;
		}) => ProcessedWebhookEventDto | null
	>(),
});
