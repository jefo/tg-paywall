import "./paywall.composition";
import { getConfig } from "./config";
import { confirmPaymentCommand } from "./application";
import {
	WebhookVerificationError,
	verifyAndParsePaymentWebhook,
} from "./infrastructure/webhook-verifier";

/**
 * Serverless Entry Point for Payment Webhooks (Stripe, YooKassa, Robokassa, Prodamus).
 * Rejects any payload with a missing or invalid signature (HTTP 401).
 * Commits payment + entitlement + outbox jobs atomically and returns 200 OK immediately.
 */
export const handler = async (req: Request) => {
	if (req.method !== "POST") {
		return new Response("Method Not Allowed", { status: 405 });
	}

	try {
		const config = getConfig();
		const verified = await verifyAndParsePaymentWebhook(req, config);

		const result = await confirmPaymentCommand({
			orderId: verified.orderId,
			provider: verified.provider,
			externalPaymentId: verified.externalPaymentId,
			eventId: verified.eventId,
			eventType: verified.eventType,
			payloadHash: verified.payloadHash,
			paidAmount: verified.paidAmount,
			paidCurrency: verified.paidCurrency,
		});

		return Response.json({
			ok: true,
			alreadyPaid: result.alreadyPaid,
			duplicateEvent: result.duplicateEvent,
			enqueuedJobs: result.enqueuedJobIds.length,
		});
	} catch (e: unknown) {
		const status = e instanceof WebhookVerificationError ? 401 : 400;
		const message = e instanceof Error ? e.message : String(e);
		console.error(`[PAYMENT-HANDLER] Rejected (${status}): ${message}`);
		return Response.json({ ok: false, error: message }, { status });
	}
};
