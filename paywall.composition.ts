/**
 * TG Paywall: Composition Root
 *
 * Uses Yandex Managed PostgreSQL for cloud deployment.
 * For local development, set DATABASE_TYPE=sqlite and DATABASE_URL=file:./paywall.sqlite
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
	SqlitePlanAdapter,
	SqliteSubscriptionAdapter,
	SqliteTemplateAdapter,
	MockPaymentAdapter,
	YookassaPaymentAdapter,
	RobokassaPaymentAdapter,
	ProdamusPaymentAdapter,
	StripePaymentAdapter,
	RealTelegramAdapter,
	ConsoleLoggerAdapter,
} from "./infrastructure";

// Если включена симуляция сети - перехватываем fetch
if (process.env.MOCK_NETWORK === "true") {
	// setupNetworkInterceptor();
}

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
const databaseType = process.env.DATABASE_TYPE || "postgres";
console.log(`[COMPOSITION] Detected DATABASE_TYPE: ${databaseType}`);
const databaseUrl = process.env.DATABASE_URL;

if (databaseType === "postgres" && !databaseUrl) {
	console.warn("⚠️  DATABASE_URL not set. Running in stateless mode.");
}

/**
 * Payment adapter selection: no wrapper class needed, just return an instance.
 */
function createPaymentAdapter() {
	const provider = process.env.PAYMENT_PROVIDER || "mock";

	if (provider === "yookassa") {
		console.log("[DI] Binding YookassaPaymentAdapter");
		return new YookassaPaymentAdapter(
			process.env.YOOKASSA_SHOP_ID || "test_123",
			process.env.YOOKASSA_SECRET_KEY || "test_key",
		);
	}

	if (provider === "robokassa") {
		console.log("[DI] Binding RobokassaPaymentAdapter");
		return new RobokassaPaymentAdapter(
			process.env.ROBOKASSA_LOGIN || "test_login",
			process.env.ROBOKASSA_PASS1 || "test_pass1",
		);
	}

	if (provider === "prodamus") {
		console.log("[DI] Binding ProdamusPaymentAdapter");
		return new ProdamusPaymentAdapter(
			process.env.PRODAMUS_SHOP_ID || "demo",
			process.env.PRODAMUS_SECRET || "secret",
		);
	}

	if (provider === "stripe") {
		console.log("[DI] Binding StripePaymentAdapter");
		return new StripePaymentAdapter(
			process.env.STRIPE_SECRET_KEY || "sk_test_123",
		);
	}

	console.log("[DI] Binding MockPaymentAdapter");
	return new MockPaymentAdapter();
}

/**
 * Deployment adapter stub for local dev.
 */
class StubDeploymentAdapter {
	async deploy(input: { name: string }): Promise<{
		success: true;
		url: string;
		functionId: string;
	}> {
		console.log("[STUB] Deploy called for:", input.name);
		return {
			success: true,
			url: "https://stub.cloud.yandex.net/test",
			functionId: "test-id",
		};
	}
}

// Bind adapters to features in one declarative call.
core.bind({
	plans:
		databaseType === "sqlite" ? SqlitePlanAdapter : YandexPostgresPlanAdapter,
	subscriptions:
		databaseType === "sqlite"
			? SqliteSubscriptionAdapter
			: YandexPostgresSubscriptionAdapter,
	messaging:
		databaseType === "sqlite"
			? SqliteTemplateAdapter
			: YandexPostgresTemplateAdapter,
	payment: createPaymentAdapter(),
	telegram: new RealTelegramAdapter(process.env.BOT_TOKEN || "demo_token"),
	logging: ConsoleLoggerAdapter,
	deployment: StubDeploymentAdapter,
});

core.validate();

console.log("[CORE] Features bound successfully");
console.log(
	`   Database: ${databaseType}${databaseUrl ? ` (${databaseUrl.split("@").pop()})` : " (local file)"}`,
);
console.log(`   Payment Provider: ${process.env.PAYMENT_PROVIDER || "mock"}`);
