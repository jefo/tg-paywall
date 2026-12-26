import { createHash, randomInt } from "crypto";
import { FeaturePorts } from "@sotajs/core";
import { PaymentFeature } from "../../application/features/payment.feature";
import type { MoneyDto } from "../../application/paywall.dto";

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
		orderId: string;
		money: MoneyDto;
	}): Promise<{ paymentUrl: string; externalId: string }> {
		const invId =
			(Math.floor(Date.now() / 1000) % 1_000_000) * 1000 + randomInt(0, 999);
		const outSum = input.money.amount.toFixed(2);

		const signatureValue = createHash("md5")
			.update(
				`${this.login}:${outSum}:${invId}:${this.pass1}:shp_orderId=${input.orderId}`,
			)
			.digest("hex");

		const params = new URLSearchParams({
			MerchantLogin: this.login,
			OutSum: outSum,
			InvId: String(invId),
			Description: `${this.productName}: ${input.orderId}`,
			SignatureValue: signatureValue,
			IsTest: this.isTest ? "1" : "0",
			shp_orderId: input.orderId,
		});

		return {
			paymentUrl: `https://auth.robokassa.ru/Merchant/Index.aspx?${params.toString()}`,
			externalId: String(invId),
		};
	}
}
