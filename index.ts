/**
 * TG Paywall: Main Entry Point
 *
 * - If BOT_TOKEN is set: starts the grammY bot, fail-closed payment webhook server
 *   (fast 200 OK after atomic DB commit), Transactional Outbox delivery worker,
 *   and periodic expiration + pre-expiration reminder scheduler.
 * - Otherwise: runs a local console simulation.
 */

import "./paywall.composition";
import type { FeaturePorts } from "@sotajs/core";
import { getConfig } from "./config";
import { TelegramPaywallBot } from "./infrastructure/adapters/telegram-bot";
import { createGrammyBot } from "./infrastructure/adapters/grammy-bot";
import {
	WebhookVerificationError,
	verifyAndParsePaymentWebhook,
} from "./infrastructure/webhook-verifier";
import { TelegramFeature } from "./application/features/telegram.feature";
import { core } from "./paywall.composition";
import {
	confirmPaymentCommand,
	processOutboxBatchCommand,
	revokeExpiredMembershipsCommand,
	enqueueExpiringRemindersCommand,
} from "./application";

async function run() {
	const config = getConfig();

	if (config.botToken) {
		console.log(`🚀 Starting ${config.appName} (grammY)...`);
		const bot = createGrammyBot(config.botToken, config.adminId);
		const workerId = `worker-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;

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
							orderId: verified.orderId,
							provider: verified.provider,
							externalPaymentId: verified.externalPaymentId,
							eventId: verified.eventId,
							eventType: verified.eventType,
							payloadHash: verified.payloadHash,
							paidAmount: verified.paidAmount,
							paidCurrency: verified.paidCurrency,
						});

						// Acknowledge immediately after atomic DB commit; Outbox worker handles Telegram delivery asynchronously.
						return Response.json({
							ok: true,
							alreadyPaid: result.alreadyPaid,
							duplicateEvent: result.duplicateEvent,
							enqueuedJobs: result.enqueuedJobIds.length,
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

		// Background Transactional Outbox delivery worker
		let outboxRunning = false;
		const runOutboxTick = async () => {
			if (outboxRunning) return;
			outboxRunning = true;
			try {
				await processOutboxBatchCommand({ workerId });
			} catch (e: unknown) {
				const msg = e instanceof Error ? e.message : String(e);
				console.error(`[OUTBOX] Worker error: ${msg}`);
			} finally {
				outboxRunning = false;
			}
		};
		const outboxTimer = setInterval(runOutboxTick, config.outboxPollIntervalMs);
		console.log(
			`📦 Outbox worker (${workerId}) polling every ${config.outboxPollIntervalMs}ms`,
		);

		// Background expiration & persistent reminder scheduler
		const runExpirationCheck = async () => {
			try {
				const stats = await revokeExpiredMembershipsCommand();
				if (stats.processedCount > 0) {
					console.log(
						`[EXPIRATION] Processed ${stats.processedCount}, expired ${stats.expiredCount}`,
					);
				}
				const rem = await enqueueExpiringRemindersCommand({ withinDays: 3 });
				if (rem.enqueuedJobIds.length > 0) {
					console.log(
						`[REMINDER] Enqueued ${rem.enqueuedJobIds.length} expiring-soon DM(s)`,
					);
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
			`⏰ Expiration scheduler running every ${Math.round(config.expirationIntervalMs / 1000)}s`,
		);

		bot.start({
			onStart: (info) => console.log(`✅ Bot @${info.username} is running!`),
		});

		const shutdown = () => {
			clearInterval(outboxTimer);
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
	core.bind({
		telegram: {
			async grantTelegramAccess(input: { userId: string; resourceId: string }) {
				return {
					inviteLink: `https://t.me/+sim_${input.resourceId.replace(/\W/g, "")}_${input.userId}`,
				};
			},
			async revokeTelegramAccess(input: { userId: string; resourceId: string }) {
				console.log(
					`[SIM] Revoked access for ${input.userId} from ${input.resourceId}`,
				);
			},
			async sendDirectMessage(input: { userId: string; html: string }) {
				console.log(`[SIM DM -> ${input.userId}]: ${input.html}`);
				return { messageId: 1 };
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

	const orderIdMatch = paymentMsg.match(/pay\/([0-9a-f-]{36})/i);
	const orderId = orderIdMatch ? orderIdMatch[1] : "";

	if (orderId) {
		const webhookResponse = await bot.simulatePaymentWebhook(orderId);
		console.log(`\n📱 Notification to User [${subscriberId}]:`);
		console.log(webhookResponse.message);
	}

	console.log(await bot.handleMySubscription(subscriberId));
	console.log("\n✅ Simulation completed. Set BOT_TOKEN to run a real bot.");
}

if (import.meta.main) {
	run().catch(console.error);
}
