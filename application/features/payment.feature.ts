import { defineFeature, port } from "@sotajs/core";
import type { MoneyDto } from "../paywall.dto";

export const PaymentFeature = defineFeature({
	paymentProvider: port<
		(input: {
			orderId: string;
			money: MoneyDto;
		}) => { paymentUrl: string; externalId: string }
	>(),
});
