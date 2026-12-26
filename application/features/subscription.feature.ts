import { defineFeature, port } from '@sotajs/core';
import type { SubscriptionDto, AccessGrantDto } from "../paywall.dto";

export const SubscriptionFeature = defineFeature({
	saveSubscription: port<(input: { subscription: SubscriptionDto }) => void>(),
	updateSubscription: port<
		(input: { subscription: SubscriptionDto }) => void
	>(),
	findSubscriptionById: port<
		(input: { id: string }) => SubscriptionDto | null
	>(),
	findSubscriptionsByUserId: port<
		(input: { userId: string }) => SubscriptionDto[]
	>(),
	listAllSubscriptions: port<() => SubscriptionDto[]>(),
	findExpiredSubscriptions: port<
		(input: { now: Date }) => SubscriptionDto[]
	>(),
	saveAccessGrant: port<(input: { accessGrant: AccessGrantDto }) => void>(),
	updateAccessGrant: port<(input: { accessGrant: AccessGrantDto }) => void>(),
	findAccessGrantBySubscriptionId: port<
		(input: { subscriptionId: string }) => AccessGrantDto | null
	>(),
	findAccessGrantsByUserId: port<
		(input: { userId: string }) => AccessGrantDto[]
	>(),
});
