import { FeaturePorts } from "@sotajs/core";
import { toMinorUnits } from "../../domain";
import { PaymentFeature } from "../../application/features/payment.feature";
import type { MoneyDto } from "../../application/paywall.dto";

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
		orderId: string;
		money: MoneyDto;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		const isStars = input.money.currency.toUpperCase() === "XTR";

		const response = await fetch(
			`https://api.telegram.org/bot${this.botToken}/createInvoiceLink`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: this.productName,
					description: `Order ${input.orderId}`,
					payload: input.orderId,
					provider_token: isStars ? "" : this.providerToken,
					currency: input.money.currency.toUpperCase(),
					prices: [{ label: "Access", amount: toMinorUnits(input.money) }],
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
			externalId: input.orderId,
		};
	}
}
