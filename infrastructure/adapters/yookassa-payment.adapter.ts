import { FeaturePorts } from "@sotajs/core";
import { PaymentFeature } from "../../application/features/payment.feature";
import type { MoneyDto } from "../../application/paywall.dto";

export interface YookassaAdapterOptions {
	productName?: string;
	returnUrl?: string;
}

export class YookassaPaymentAdapter
	implements FeaturePorts<typeof PaymentFeature>
{
	private shopId: string;
	private secretKey: string;
	private productName: string;
	private returnUrl: string;

	constructor(
		shopId: string,
		secretKey: string,
		options: YookassaAdapterOptions = {},
	) {
		this.shopId = shopId;
		this.secretKey = secretKey;
		this.productName = options.productName || "Subscription Access";
		this.returnUrl = options.returnUrl || "https://t.me/";
	}

	private get authHeader() {
		return `Basic ${Buffer.from(`${this.shopId}:${this.secretKey}`).toString("base64")}`;
	}

	async paymentProvider(input: {
		orderId: string;
		money: MoneyDto;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		const response = await fetch("https://api.yookassa.ru/v3/payments", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: this.authHeader,
				"Idempotence-Key": input.orderId,
			},
			body: JSON.stringify({
				amount: {
					value: input.money.amount.toFixed(2),
					currency: input.money.currency,
				},
				confirmation: {
					type: "redirect",
					return_url: this.returnUrl,
				},
				capture: true,
				description: `${this.productName} (${input.orderId})`,
				metadata: {
					orderId: input.orderId,
				},
			}),
		});

		const data = (await response.json()) as {
			id?: string;
			description?: string;
			confirmation?: { confirmation_url?: string };
		};

		if (!response.ok || !data.id || !data.confirmation?.confirmation_url) {
			throw new Error(`YooKassa Error: ${data.description || "Unknown error"}`);
		}

		return {
			paymentUrl: data.confirmation.confirmation_url,
			externalId: data.id,
		};
	}
}
