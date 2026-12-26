import { defineFeature, port } from '@sotajs/core';

export const PaymentFeature = defineFeature({
	paymentProvider: port<
		(input: {
			subscriptionId: string;
			amount: number;
			currency: string;
		}) => { paymentUrl: string; externalId: string }
	>(),
});
