/**
 * TG Paywall: Composition Root
 *
 * Uses SQLite by default for zero-config single-node deployments.
 */

import { defineCore } from "@sotajs/core";
import {
	PlanManagementFeature,
	BillingFeature,
	MembershipFeature,
	PaymentFeature,
	TelegramFeature,
	LoggingFeature,
	MessagingFeature,
} from "./application";
import {
	SqlitePlanAdapter,
	SqliteOrderAdapter,
	SqliteMembershipAdapter,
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
	billing: BillingFeature,
	memberships: MembershipFeature,
	payment: PaymentFeature,
	telegram: TelegramFeature,
	logging: LoggingFeature,
	messaging: MessagingFeature,
});

function createPaymentAdapter() {
	switch (config.paymentProvider) {
		case "telegram_stars":
			if (!config.botToken) {
				throw new Error(
					"BOT_TOKEN is required for PAYMENT_PROVIDER=telegram_stars",
				);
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

core.bind({
	plans: new SqlitePlanAdapter(config.sqlitePath),
	billing: new SqliteOrderAdapter(config.sqlitePath),
	memberships: new SqliteMembershipAdapter(config.sqlitePath),
	messaging: new SqliteTemplateAdapter(config.sqlitePath),
	payment: createPaymentAdapter(),
	telegram: new RealTelegramAdapter(config.botToken || "demo_token"),
	logging: ConsoleLoggerAdapter,
});

core.validate();

console.log(`[CORE] ${config.appName} initialized`);
console.log(`   Database: sqlite (${config.sqlitePath})`);
console.log(`   Payment Provider: ${config.paymentProvider}`);
