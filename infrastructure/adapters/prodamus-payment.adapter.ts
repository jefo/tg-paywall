import { createHmac } from "crypto";
import { FeaturePorts } from "@sotajs/core";
import { PaymentFeature } from "../../application/features/payment.feature";

export interface ProdamusAdapterOptions {
	productName?: string;
}

export class ProdamusPaymentAdapter
	implements FeaturePorts<typeof PaymentFeature>
{
	private shopId: string;
	private secret: string;
	private productName: string;

	constructor(
		shopId: string,
		secret: string,
		options: ProdamusAdapterOptions = {},
	) {
		this.shopId = shopId;
		this.secret = secret;
		this.productName = options.productName || "Subscription Access";
	}

	async paymentProvider(input: {
		subscriptionId: string;
		amount: number;
		currency: string;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		const price = input.amount.toFixed(2);
		const fields: Record<string, string> = {
			do: "pay",
			order_id: input.subscriptionId,
			out_sum: price,
			"products[0][name]": this.productName,
			"products[0][price]": price,
			"products[0][quantity]": "1",
			"products[0][sku]": "sub_access",
			sys: "tg_paywall",
			subscriptionId: input.subscriptionId,
		};

		// Deterministic sorted signature per Prodamus HMAC-SHA256 convention.
		const canonical = Object.keys(fields)
			.sort()
			.map((k) => `${k}=${fields[k]}`)
			.join("&");
		const signature = createHmac("sha256", this.secret)
			.update(canonical)
			.digest("hex");

		const query = new URLSearchParams({ ...fields, signature });

		return {
			paymentUrl: `https://${this.shopId}.payform.ru/?${query.toString()}`,
			externalId: input.subscriptionId,
		};
	}
}
