import { FeaturePorts } from "@sotajs/core";
import { PaymentFeature } from "../../application/features/payment.feature";

export interface TelegramNativeAdapterOptions {
	productName?: string;
}

export class TelegramNativePaymentAdapter
	implements FeaturePorts<typeof PaymentFeature>
{
	private botToken: string;
	private providerToken: string;
	private productName: string;

	constructor(
		botToken: string,
		providerToken = "",
		options: TelegramNativeAdapterOptions = {},
	) {
		this.botToken = botToken;
		this.providerToken = providerToken;
		this.productName = options.productName || "Subscription Access";
	}

	async paymentProvider(input: {
		subscriptionId: string;
		amount: number;
		currency: string;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		const isStars = input.currency.toUpperCase() === "XTR";
		// Telegram Stars (XTR) has no minor units (1 Star = 1), fiat currencies use minor units (* 100).
		const unitAmount = isStars
			? Math.round(input.amount)
			: Math.round(input.amount * 100);

		const response = await fetch(
			`https://api.telegram.org/bot${this.botToken}/createInvoiceLink`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: this.productName,
					description: `Subscription ${input.subscriptionId}`,
					payload: input.subscriptionId,
					provider_token: isStars ? "" : this.providerToken,
					currency: input.currency.toUpperCase(),
					prices: [{ label: "Access", amount: unitAmount }],
				}),
			},
		);

		const data = (await response.json()) as {
			ok: boolean;
			description?: string;
			result?: string;
		};

		if (!data.ok || !data.result) {
			throw new Error(
				`Telegram Invoice Error: ${data.description || "Unknown error"}`,
			);
		}

		return {
			paymentUrl: data.result,
			externalId: input.subscriptionId,
		};
	}
}
