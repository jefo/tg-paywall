/**
 * TG Paywall: Main Entry Point
 *
 * - If BOT_TOKEN is set: starts the real grammY bot, verified payment webhook server,
 *   and periodic expired-subscription revocation worker.
 * - Otherwise: runs a local console simulation.
 */

import "./paywall.composition";
import { InlineKeyboard } from "grammy";
import { getConfig } from "./config";
import { TelegramPaywallBot } from "./infrastructure/adapters/telegram-bot";
import { createGrammyBot } from "./infrastructure/adapters/grammy-bot";
import {
	WebhookVerificationError,
	verifyAndParsePaymentWebhook,
} from "./infrastructure/webhook-verifier";
import type { FeaturePorts } from "@sotajs/core";
import { TelegramFeature } from "./application/features/telegram.feature";
import { core } from "./paywall.composition";
import {
	confirmPaymentCommand,
	getFormattedMessageQuery,
	revokeExpiredSubscriptionsCommand,
	findExpiringSubscriptionsQuery,
} from "./application";

async function run() {
	const config = getConfig();

	if (config.botToken) {
		console.log(`🚀 Starting ${config.appName} (grammY)...`);
		const bot = createGrammyBot(config.botToken, config.adminId);

		// Payment webhook + health HTTP server
		const server = Bun.serve({
			port: config.webhookPort,
			async fetch(req) {
				const url = new URL(req.url);

				if (url.pathname === "/health" && req.method === "GET") {
					return Response.json({ ok: true, app: config.appName });
				}

				if (url.pathname === "/webhook/payment" && req.method === "POST") {
					try {
						const verified = await verifyAndParsePaymentWebhook(req, config);
						const result = await confirmPaymentCommand({
							subscriptionId: verified.subscriptionId,
							externalPaymentId: verified.externalPaymentId,
							paidAmount: verified.paidAmount,
							paidCurrency: verified.paidCurrency,
						});

						if (result.success && !result.alreadyActive && result.inviteLink) {
							const message = await getFormattedMessageQuery(
								"payment_confirmed",
								{
									expiresAt:
										result.expiresAt?.toLocaleDateString() || "unknown",
								},
							);
							await bot.api.sendMessage(result.userId, message, {
								parse_mode: "HTML",
								reply_markup: new InlineKeyboard().url(
									"➡ Request Channel Access",
									result.inviteLink,
								),
							});
						}

						return Response.json({
							ok: true,
							alreadyActive: Boolean(result.alreadyActive),
						});
					} catch (e: unknown) {
						const status = e instanceof WebhookVerificationError ? 401 : 400;
						const message = e instanceof Error ? e.message : String(e);
						console.error(`[WEBHOOK] Rejected (${status}): ${message}`);
						return Response.json({ ok: false, error: message }, { status });
					}
				}

				return new Response("Not Found", { status: 404 });
			},
		});

		console.log(`📡 Webhook server listening on port ${server.port}`);

		// Background expiration & reminder worker
		const remindedKeys = new Set<string>();
		const runExpirationCheck = async () => {
			try {
				const stats = await revokeExpiredSubscriptionsCommand();
				if (stats.processedCount > 0) {
					console.log(
						`[EXPIRATION] Processed ${stats.processedCount}, revoked ${stats.revokedCount}`,
					);
					for (const detail of stats.details) {
						try {
							const expiredMsg = await getFormattedMessageQuery(
								"subscription_expired",
							);
							await bot.api.sendMessage(detail.userId, expiredMsg, {
								parse_mode: "HTML",
							});
						} catch (dmErr: unknown) {
							const dmMsg =
								dmErr instanceof Error ? dmErr.message : String(dmErr);
							console.warn(
								`[EXPIRATION] Could not notify ${detail.userId}: ${dmMsg}`,
							);
						}
					}
				}

				const reminders = await findExpiringSubscriptionsQuery({
					withinDays: 3,
				});
				for (const reminder of reminders) {
					const key = `${reminder.subscriptionId}:${reminder.daysLeft}`;
					if (remindedKeys.has(key)) continue;
					try {
						await bot.api.sendMessage(reminder.userId, reminder.message, {
							parse_mode: "HTML",
						});
						remindedKeys.add(key);
					} catch (dmErr: unknown) {
						const dmMsg =
							dmErr instanceof Error ? dmErr.message : String(dmErr);
						console.warn(
							`[REMINDER] Could not notify ${reminder.userId}: ${dmMsg}`,
						);
					}
				}
			} catch (e: unknown) {
				const message = e instanceof Error ? e.message : String(e);
				console.error(`[EXPIRATION] Error: ${message}`);
			}
		};
		const expirationTimer = setInterval(
			runExpirationCheck,
			config.expirationIntervalMs,
		);
		console.log(
			`⏰ Expiration worker scheduled every ${Math.round(config.expirationIntervalMs / 1000)}s`,
		);

		bot.start({
			onStart: (info) => console.log(`✅ Bot @${info.username} is running!`),
		});

		const shutdown = () => {
			clearInterval(expirationTimer);
			server.stop();
			bot.stop();
		};
		process.once("SIGINT", shutdown);
		process.once("SIGTERM", shutdown);
	} else {
		console.log("⚠️  BOT_TOKEN not set. Running local simulation...\n");
		await runSimulation();
	}
}

async function runSimulation() {
	// Use a safe in-process Telegram stub during local simulation so no external API calls are made.
	core.bind({
		telegram: {
			async grantTelegramAccess(input: { userId: string; resourceId: string }) {
				return {
					inviteLink: `https://t.me/+sim_${input.resourceId.replace(/\W/g, "")}_${input.userId}`,
				};
			},
			async revokeTelegramAccess(input: { userId: string; resourceId: string }) {
				console.log(`[SIM] Revoked access for ${input.userId} from ${input.resourceId}`);
			},
		} satisfies FeaturePorts<typeof TelegramFeature>,
	});

	console.log("╔════════════════════════════════════════════╗");
	console.log("║      🚀 TG PAYWALL BOT SIMULATION          ║");
	console.log("╚════════════════════════════════════════════╝");

	const expertId = "expert_user_1";
	const bot = new TelegramPaywallBot(expertId);
	const subscriberId = "ordinary_joe_77";

	await bot.handleAdminCreatePlan(expertId, {
		name: "🥇 Premium",
		price: 990,
		duration: 30,
		channelId: "@example_channel",
	});

	console.log(await bot.handleStart(subscriberId));
	console.log(await bot.handleListTariffs());

	const paymentMsg = await bot.handlePay(subscriberId, 0);
	console.log(paymentMsg);

	const subIdMatch = paymentMsg.match(/pay\/([0-9a-f-]{36})/i);
	const subscriptionId = subIdMatch ? subIdMatch[1] : "";

	if (subscriptionId) {
		const webhookResponse = await bot.simulatePaymentWebhook(subscriptionId);
		console.log(`\n📱 Notification to User [${subscriberId}]:`);
		console.log(webhookResponse.message);
	}

	console.log(await bot.handleMySubscription(subscriberId));
	console.log("\n✅ Simulation completed. Set BOT_TOKEN to run a real bot.");
}

if (import.meta.main) {
	run().catch(console.error);
}
