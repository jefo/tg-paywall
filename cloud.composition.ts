/**
 * TG Paywall: Cloud Composition Root
 *
 * Uses Yandex Managed PostgreSQL only.
 * No SQLite dependencies for cloud deployment.
 */

import { defineCore } from '@sotajs/core';
import {
	PlanManagementFeature,
	SubscriptionFeature,
	PaymentFeature,
	TelegramFeature,
	LoggingFeature,
	MessagingFeature,
	DeploymentFeature,
} from "./application";
import {
	YandexPostgresPlanAdapter,
	YandexPostgresSubscriptionAdapter,
	YandexPostgresTemplateAdapter,
	MockPaymentAdapter,
	RealTelegramAdapter,
	ConsoleLoggerAdapter,
} from "./infrastructure";

export const core = defineCore({
	plans: PlanManagementFeature,
	subscriptions: SubscriptionFeature,
	payment: PaymentFeature,
	telegram: TelegramFeature,
	logging: LoggingFeature,
	messaging: MessagingFeature,
	deployment: DeploymentFeature,
});

/**
 * Validate database configuration
 */
if (!process.env.DATABASE_URL) {
	console.warn("⚠️  DATABASE_URL not set. Running in stateless mode.");
}

const paymentProvider = process.env.PAYMENT_PROVIDER || "mock";
console.log(`[DI] Payment Provider: ${paymentProvider}`);

// Bind adapters to features in one declarative call.
core.bind({
	plans: YandexPostgresPlanAdapter,
	subscriptions: YandexPostgresSubscriptionAdapter,
	messaging: YandexPostgresTemplateAdapter,
	payment: new MockPaymentAdapter(),
	telegram: new RealTelegramAdapter(process.env.BOT_TOKEN || "demo_token"),
	logging: ConsoleLoggerAdapter,
});

console.log("[CORE] Cloud features bound successfully");
