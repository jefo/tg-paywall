/**
 * TG Paywall: Composition Root
 *
 * Defaults to local SQLite for zero-config startup.
 * Set DATABASE_TYPE=postgres and DATABASE_URL=... for production PostgreSQL.
 */

import { defineCore } from "@sotajs/core";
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
	TelegramNativePaymentAdapter,
	YookassaPaymentAdapter,
	RobokassaPaymentAdapter,
	ProdamusPaymentAdapter,
	StripePaymentAdapter,
	RealTelegramAdapter,
	ConsoleLoggerAdapter,
} from "./infrastructure";
import { getConfig } from "./config";

const config = getConfig();

export const core = defineCore({
	plans: PlanManagementFeature,
	subscriptions: SubscriptionFeature,
	payment: PaymentFeature,
	telegram: TelegramFeature,
	logging: LoggingFeature,
	messaging: MessagingFeature,
	deployment: DeploymentFeature,
});

function createPaymentAdapter() {
	switch (config.paymentProvider) {
		case "telegram_stars":
			if (!config.botToken) {
				throw new Error("BOT_TOKEN is required for PAYMENT_PROVIDER=telegram_stars");
			}
			return new TelegramNativePaymentAdapter(config.botToken, "", {
				productName: config.appName,
			});

		case "yookassa":
			if (!config.yookassaShopId || !config.yookassaSecretKey) {
				throw new Error(
					"YOOKASSA_SHOP_ID and YOOKASSA_SECRET_KEY are required for PAYMENT_PROVIDER=yookassa",
				);
			}
			return new YookassaPaymentAdapter(
				config.yookassaShopId,
				config.yookassaSecretKey,
				{ productName: config.appName, returnUrl: config.returnUrl },
			);

		case "robokassa":
			if (!config.robokassaLogin || !config.robokassaPass1) {
				throw new Error(
					"ROBOKASSA_LOGIN and ROBOKASSA_PASS1 are required for PAYMENT_PROVIDER=robokassa",
				);
			}
			return new RobokassaPaymentAdapter(
				config.robokassaLogin,
				config.robokassaPass1,
				{ productName: config.appName, isTest: config.robokassaIsTest },
			);

		case "prodamus":
			if (!config.prodamusShopId || !config.prodamusSecret) {
				throw new Error(
					"PRODAMUS_SHOP_ID and PRODAMUS_SECRET are required for PAYMENT_PROVIDER=prodamus",
				);
			}
			return new ProdamusPaymentAdapter(
				config.prodamusShopId,
				config.prodamusSecret,
				{ productName: config.appName },
			);

		case "stripe":
			if (!config.stripeSecretKey) {
				throw new Error(
					"STRIPE_SECRET_KEY is required for PAYMENT_PROVIDER=stripe",
				);
			}
			return new StripePaymentAdapter(config.stripeSecretKey, {
				productName: config.appName,
				successUrl: config.returnUrl,
			});

		default:
			return new MockPaymentAdapter();
	}
}

class StubDeploymentAdapter {
	async deploy(input: { name: string }): Promise<{
		success: true;
		url: string;
		functionId: string;
	}> {
		console.log("[STUB] Deploy called for:", input.name);
		return {
			success: true,
			url: "https://stub.local/test",
			functionId: "test-id",
		};
	}
}

const useSqlite = config.databaseType === "sqlite";

core.bind({
	plans: useSqlite
		? new SqlitePlanAdapter(config.sqlitePath)
		: YandexPostgresPlanAdapter,
	subscriptions: useSqlite
		? new SqliteSubscriptionAdapter(config.sqlitePath)
		: YandexPostgresSubscriptionAdapter,
	messaging: useSqlite
		? new SqliteTemplateAdapter(config.sqlitePath)
		: YandexPostgresTemplateAdapter,
	payment: createPaymentAdapter(),
	telegram: new RealTelegramAdapter(config.botToken || "demo_token"),
	logging: ConsoleLoggerAdapter,
	deployment: StubDeploymentAdapter,
});

core.validate();

console.log(`[CORE] ${config.appName} initialized`);
console.log(
	`   Database: ${config.databaseType} (${useSqlite ? config.sqlitePath : config.databaseUrl?.split("@").pop() || "missing DATABASE_URL"})`,
);
console.log(`   Payment Provider: ${config.paymentProvider}`);
