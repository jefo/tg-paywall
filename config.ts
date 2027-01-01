/**
 * Centralized runtime configuration for TG Paywall.
 * All white-label strings, storage settings, secrets, and defaults live here.
 */

export interface AppConfig {
	appName: string;
	botToken?: string;
	adminId: number;
	webhookPort: number;
	returnUrl: string;
	databaseType: "sqlite" | "postgres";
	databaseUrl?: string;
	sqlitePath: string;
	paymentProvider:
		| "mock"
		| "telegram_stars"
		| "yookassa"
		| "stripe"
		| "robokassa"
		| "prodamus";
	defaultCurrency: string;
	expirationIntervalMs: number;
	outboxPollIntervalMs: number;
	signingSecret?: string;
	yookassaShopId?: string;
	yookassaSecretKey?: string;
	yookassaWebhookSecret?: string;
	stripeSecretKey?: string;
	stripeWebhookSecret?: string;
	robokassaLogin?: string;
	robokassaPass1?: string;
	robokassaPass2?: string;
	robokassaIsTest: boolean;
	prodamusShopId?: string;
	prodamusSecret?: string;
}

export function getConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
	const providerRaw = (env.PAYMENT_PROVIDER || "mock").toLowerCase();
	const validProviders = [
		"mock",
		"telegram_stars",
		"yookassa",
		"stripe",
		"robokassa",
		"prodamus",
	] as const;
	const paymentProvider = (validProviders as readonly string[]).includes(
		providerRaw,
	)
		? (providerRaw as AppConfig["paymentProvider"])
		: "mock";

	const dbTypeRaw = (env.DATABASE_TYPE || "sqlite").toLowerCase();
	const databaseType: "sqlite" | "postgres" =
		dbTypeRaw === "postgres" || dbTypeRaw === "postgresql"
			? "postgres"
			: "sqlite";

	return {
		appName: env.APP_NAME || "TG Paywall",
		botToken: env.BOT_TOKEN || undefined,
		adminId: Number.parseInt(env.ADMIN_ID || "0", 10) || 0,
		webhookPort: Number.parseInt(env.BOT_WEBHOOK_PORT || "4000", 10) || 4000,
		returnUrl: env.PAYMENT_RETURN_URL || "https://t.me/",
		databaseType,
		databaseUrl: env.DATABASE_URL || undefined,
		sqlitePath:
			env.SQLITE_PATH ||
			env.DATABASE_URL?.replace(/^file:/, "") ||
			"./paywall.sqlite",
		paymentProvider,
		defaultCurrency: (env.DEFAULT_CURRENCY || "RUB").toUpperCase(),
		expirationIntervalMs:
			Number.parseInt(env.EXPIRATION_INTERVAL_MS || "3600000", 10) || 3600000,
		outboxPollIntervalMs:
			Number.parseInt(env.OUTBOX_POLL_INTERVAL_MS || "2000", 10) || 2000,
		signingSecret: env.PAYMENT_SIGNING_SECRET || undefined,
		yookassaShopId: env.YOOKASSA_SHOP_ID || undefined,
		yookassaSecretKey: env.YOOKASSA_SECRET_KEY || undefined,
		yookassaWebhookSecret: env.YOOKASSA_WEBHOOK_SECRET || undefined,
		stripeSecretKey: env.STRIPE_SECRET_KEY || undefined,
		stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || undefined,
		robokassaLogin: env.ROBOKASSA_LOGIN || undefined,
		robokassaPass1: env.ROBOKASSA_PASS1 || undefined,
		robokassaPass2: env.ROBOKASSA_PASS2 || undefined,
		robokassaIsTest: env.ROBOKASSA_TEST !== "false",
		prodamusShopId: env.PRODAMUS_SHOP_ID || undefined,
		prodamusSecret: env.PRODAMUS_SECRET || undefined,
	};
}
