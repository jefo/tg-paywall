/**
 * TG Paywall: Composition Root
 *
 * Uses SQLite by default for zero-config single-node deployments,
 * and supports PostgreSQL (DATABASE_TYPE=postgres + DATABASE_URL)
 * for multi-instance and managed cloud deployments.
 */

import { defineCore } from "@sotajs/core";
import { SystemClock } from "./domain";
import {
	PlanManagementFeature,
	BillingFeature,
	MembershipFeature,
	PaymentFeature,
	TelegramFeature,
	LoggingFeature,
	MessagingFeature,
	UnitOfWorkFeature,
	ClockFeature,
	type PaywallTransactionPort,
} from "./application";
import {
	SqliteUnitOfWork,
	PostgresUnitOfWork,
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
	uow: UnitOfWorkFeature,
	clock: ClockFeature,
	plans: PlanManagementFeature,
	billing: BillingFeature,
	memberships: MembershipFeature,
	payment: PaymentFeature,
	telegram: TelegramFeature,
	logging: LoggingFeature,
	messaging: MessagingFeature,
});

export function bindStorageFromUnitOfWork(uow: PaywallTransactionPort) {
	core.bind({
		uow: {
			runInTransaction: async (op) => uow.runInTransaction(op),
		},
		plans: {
			savePlan: ({ plan }) => uow.runInTransaction((tx) => tx.plans.savePlan(plan)),
			findPlanById: ({ id }) =>
				uow.runInTransaction((tx) => tx.plans.findPlanById(id)),
			findPlanByName: ({ name }) =>
				uow.runInTransaction((tx) => tx.plans.findPlanByName(name)),
			listPlans: () => uow.runInTransaction((tx) => tx.plans.listPlans()),
		},
		billing: {
			saveOrder: ({ order }) =>
				uow.runInTransaction((tx) => tx.orders.saveOrder(order)),
			updateOrder: ({ order }) =>
				uow.runInTransaction((tx) => tx.orders.updateOrder(order)),
			findOrderById: ({ id }) =>
				uow.runInTransaction((tx) => tx.orders.findOrderById(id)),
			findOrdersByUserId: ({ userId }) =>
				uow.runInTransaction((tx) => tx.orders.findOrdersByUserId(userId)),
		},
		memberships: {
			saveMembership: ({ membership }) =>
				uow.runInTransaction((tx) => tx.memberships.saveMembership(membership)),
			updateMembership: ({ membership }) =>
				uow.runInTransaction((tx) => tx.memberships.updateMembership(membership)),
			findMembershipById: ({ id }) =>
				uow.runInTransaction((tx) => tx.memberships.findMembershipById(id)),
			findMembershipByUserAndPlan: ({ userId, planId }) =>
				uow.runInTransaction((tx) =>
					tx.memberships.findMembershipByUserAndPlan(userId, planId),
				),
			findMembershipsByUserId: ({ userId }) =>
				uow.runInTransaction((tx) =>
					tx.memberships.findMembershipsByUserId(userId),
				),
			listAllMemberships: () =>
				uow.runInTransaction((tx) => tx.memberships.listAllMemberships()),
			findExpiredMemberships: ({ now }) =>
				uow.runInTransaction((tx) => tx.memberships.findExpiredMemberships(now)),
		},
		messaging: {
			getTemplate: ({ key }) =>
				uow.runInTransaction((tx) => tx.templates.getTemplate(key)),
			saveTemplate: ({ key, content }) =>
				uow.runInTransaction((tx) =>
					tx.templates.saveTemplate({ key, content, updatedAt: new Date() }),
				),
			deleteTemplate: ({ key }) =>
				uow.runInTransaction((tx) => tx.templates.deleteTemplate(key)),
		},
	});
}

function createUnitOfWork(): PaywallTransactionPort {
	if (config.databaseType === "postgres") {
		if (!config.databaseUrl) {
			throw new Error(
				"DATABASE_URL is required when DATABASE_TYPE=postgres",
			);
		}
		return new PostgresUnitOfWork(config.databaseUrl);
	}
	return new SqliteUnitOfWork(config.sqlitePath);
}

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

export const defaultUnitOfWork = createUnitOfWork();
const systemClock = new SystemClock();

bindStorageFromUnitOfWork(defaultUnitOfWork);
core.bind({
	clock: { now: async () => systemClock.now() },
	payment: createPaymentAdapter(),
	telegram: new RealTelegramAdapter(config.botToken || "demo_token"),
	logging: ConsoleLoggerAdapter,
});

core.validate();

console.log(`[CORE] ${config.appName} initialized`);
console.log(
	`   Database: ${config.databaseType} (${config.databaseType === "postgres" ? "DATABASE_URL" : config.sqlitePath})`,
);
console.log(`   Payment Provider: ${config.paymentProvider}`);
