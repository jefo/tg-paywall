import { z } from "zod";

export const ProcessedWebhookEventSchema = z.object({
	provider: z.string().min(1),
	eventId: z.string().min(1),
	eventType: z.string().min(1),
	payloadHash: z.string().min(1),
	receivedAt: z.date(),
	processedAt: z.date().optional(),
	paymentTransactionId: z.string().uuid().optional(),
});

export type ProcessedWebhookEvent = z.infer<typeof ProcessedWebhookEventSchema>;
