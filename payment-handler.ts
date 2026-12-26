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
 */
export const handler = async (req: Request) => {
	if (req.method !== "POST") {
		return new Response("Method Not Allowed", { status: 405 });
	}

	try {
		const config = getConfig();
		const verified = await verifyAndParsePaymentWebhook(req, config);

		const result = await confirmPaymentCommand({
			subscriptionId: verified.subscriptionId,
			externalPaymentId: verified.externalPaymentId,
			paidAmount: verified.paidAmount,
			paidCurrency: verified.paidCurrency,
		});

		return Response.json({
			ok: true,
			alreadyActive: Boolean(result.alreadyActive),
		});
	} catch (e: unknown) {
		const status = e instanceof WebhookVerificationError ? 401 : 400;
		const message = e instanceof Error ? e.message : String(e);
		console.error(`[PAYMENT-HANDLER] Rejected (${status}): ${message}`);
		return Response.json({ ok: false, error: message }, { status });
	}
};
