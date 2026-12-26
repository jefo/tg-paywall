/**
 * DTO слоя приложения. Порты объявлены в `application/features/*.feature.ts`.
 */

export type PlanDto = {
	id: string;
	name: string;
	group: string;
	accessLevel: "resident" | "legend";
	price: number;
	currency: string;
	durationDays: number;
	trialDays: number;
	isRecurring: boolean;
	channelId: string;
	createdAt: Date;
	updatedAt: Date;
};

export type SubscriptionDto = {
	id: string;
	userId: string;
	planId: string;
	status: "pending" | "active" | "expired" | "cancelled";
	expiresAt?: Date;
	price: number;
	currency: string;
	createdAt: Date;
	updatedAt: Date;
};

export type AccessGrantDto = {
	id: string;
	userId: string;
	resourceId: string;
	resourceType: "telegram_channel" | "telegram_chat";
	status: "active" | "revoked";
	subscriptionId: string;
	createdAt: Date;
	updatedAt: Date;
};

export type MessageTemplateDto = {
	key: string;
	content: string;
};
