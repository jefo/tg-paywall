import { createHash, randomInt } from "crypto";
import { FeaturePorts } from "@sotajs/core";
import { PaymentFeature } from "../../application/features/payment.feature";

export interface RobokassaAdapterOptions {
	productName?: string;
	isTest?: boolean;
}

export class RobokassaPaymentAdapter
	implements FeaturePorts<typeof PaymentFeature>
{
	private login: string;
	private pass1: string;
	private isTest: boolean;
	private productName: string;

	constructor(
		login: string,
		pass1: string,
		options: RobokassaAdapterOptions = {},
	) {
		this.login = login;
		this.pass1 = pass1;
		this.isTest = options.isTest ?? true;
		this.productName = options.productName || "Subscription Access";
	}

	async paymentProvider(input: {
		subscriptionId: string;
		amount: number;
		currency: string;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		// Combine seconds with random suffix to stay within 32-bit positive int while avoiding same-second collisions.
		const invId = (Math.floor(Date.now() / 1000) % 1_000_000) * 1000 + randomInt(0, 999);
		const outSum = input.amount.toFixed(2);

		// Robokassa signature: Login:OutSum:InvId:Pass1:shp_subscriptionId=...
		const signatureValue = createHash("md5")
			.update(
				`${this.login}:${outSum}:${invId}:${this.pass1}:shp_subscriptionId=${input.subscriptionId}`,
			)
			.digest("hex");

		const params = new URLSearchParams({
			MerchantLogin: this.login,
			OutSum: outSum,
			InvId: String(invId),
			Description: `${this.productName}: ${input.subscriptionId}`,
			SignatureValue: signatureValue,
			IsTest: this.isTest ? "1" : "0",
			shp_subscriptionId: input.subscriptionId,
		});

		const baseUrl = "https://auth.robokassa.ru/Merchant/Index.aspx";

		return {
			paymentUrl: `${baseUrl}?${params.toString()}`,
			externalId: String(invId),
		};
	}
}
