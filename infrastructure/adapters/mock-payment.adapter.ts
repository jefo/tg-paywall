import { FeaturePorts } from "@sotajs/core";
import { PaymentFeature } from "../../application/features/payment.feature";
import type { MoneyDto } from "../../application/paywall.dto";

export class MockPaymentAdapter
	implements FeaturePorts<typeof PaymentFeature>
{
	async paymentProvider(input: {
		orderId: string;
		money: MoneyDto;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		console.log(`[MOCK PAYMENT] Creating payment for order ${input.orderId}`);
		console.log(
			`[MOCK PAYMENT] Amount: ${input.money.amount} ${input.money.currency}`,
		);

		const host = process.env.PAYMENT_HOST || "lvh.me";
		const port = process.env.PAYMENT_PORT || 3000;
		return {
			paymentUrl: `http://${host}:${port}/pay/${input.orderId}?amount=${input.money.amount}&currency=${input.money.currency}`,
			externalId: `mock_${Date.now()}_${Math.random().toString(36).substring(7)}`,
		};
	}
}
