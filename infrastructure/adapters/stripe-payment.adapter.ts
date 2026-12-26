import { FeaturePorts } from "@sotajs/core";
import { toMinorUnits } from "../../domain";
import { PaymentFeature } from "../../application/features/payment.feature";
import type { MoneyDto } from "../../application/paywall.dto";

export interface StripeAdapterOptions {
	productName?: string;
	successUrl?: string;
}

export class StripePaymentAdapter
	implements FeaturePorts<typeof PaymentFeature>
{
	private secretKey: string;
	private productName: string;
	private successUrl: string;

	constructor(secretKey: string, options: StripeAdapterOptions = {}) {
		this.secretKey = secretKey;
		this.productName = options.productName || "Subscription Access";
		this.successUrl = options.successUrl || "https://t.me/";
	}

	async paymentProvider(input: {
		orderId: string;
		money: MoneyDto;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		const response = await fetch(
			"https://api.stripe.com/v1/checkout/sessions",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${this.secretKey}`,
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body: new URLSearchParams({
					mode: "payment",
					"line_items[0][price_data][currency]":
						input.money.currency.toLowerCase(),
					"line_items[0][price_data][product_data][name]": this.productName,
					"line_items[0][price_data][unit_amount]": String(
						toMinorUnits(input.money),
					),
					"line_items[0][quantity]": "1",
					success_url: this.successUrl,
					client_reference_id: input.orderId,
					"metadata[orderId]": input.orderId,
				}),
			},
		);

		const data = (await response.json()) as {
			id?: string;
			url?: string;
			error?: { message?: string };
		};

		if (!response.ok || !data.url || !data.id) {
			throw new Error(
				`Stripe Error: ${data.error?.message || "Unknown error"}`,
			);
		}

		return { paymentUrl: data.url, externalId: data.id };
	}
}
