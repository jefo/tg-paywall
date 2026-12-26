import { createHmac } from "crypto";
import { FeaturePorts } from "@sotajs/core";
import { PaymentFeature } from "../../application/features/payment.feature";
import type { MoneyDto } from "../../application/paywall.dto";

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
		orderId: string;
		money: MoneyDto;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		const price = input.money.amount.toFixed(2);
		const fields: Record<string, string> = {
			do: "pay",
			order_id: input.orderId,
			out_sum: price,
			"products[0][name]": this.productName,
			"products[0][price]": price,
			"products[0][quantity]": "1",
			"products[0][sku]": "sub_access",
			sys: "tg_paywall",
		};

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
			externalId: input.orderId,
		};
	}
}
