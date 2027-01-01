import { formatMoney } from "../../domain";
import {
	createPlanCommand,
	createOrderCommand,
	confirmPaymentCommand,
	processOutboxBatchCommand,
	listPlansQuery,
	findActiveMembershipByUserIdQuery,
} from "../../application";

/**
 * Console simulation driver (runs when BOT_TOKEN is not set).
 */
export class TelegramPaywallBot {
	private expertId: string;

	constructor(expertId: string) {
		this.expertId = expertId;
	}

	async handleStart(userId: string) {
		console.log(`\n🤖 Bot [User: ${userId}]: /start`);
		return `👋 Welcome! Choose an action:\n📦 Plans — browse and subscribe\n📅 My Subscription — status & renewal`;
	}

	async handleListTariffs() {
		console.log(`\n🤖 Bot: /tariffs`);
		const plans = await listPlansQuery();

		if (plans.length === 0) {
			return "No plans available yet.";
		}

		let message = "📦 Available plans:\n\n";
		plans.forEach((plan, index) => {
			message += `${index + 1}. ${plan.name}\n`;
			message += `   ⏳ ${plan.durationDays}d | 💰 ${formatMoney(plan.price)}\n`;
			message += `   📢 Resources: ${plan.resources.map((r) => r.id).join(", ")}\n\n`;
		});

		return message;
	}

	async handlePay(userId: string, planIndex: number) {
		const plans = await listPlansQuery();
		const plan = plans[planIndex];
		if (!plan) return "❌ Plan not found.";

		console.log(`\n🤖 Bot [User: ${userId}]: Pay -> ${plan.name}`);

		const { paymentUrl } = await createOrderCommand({
			userId,
			planId: plan.id,
		});

		return `🔗 Payment link:\n${paymentUrl}\n\n(Access is activated automatically after payment)`;
	}

	async handleMySubscription(userId: string) {
		console.log(`\n🤖 Bot [User: ${userId}]: /mysub`);
		const active = await findActiveMembershipByUserIdQuery({ userId });

		if (!active) {
			return `📅 Your Subscription\n\nStatus: ❌ Inactive`;
		}

		return `📅 Your Subscription\n\nStatus: ✅ Active\n🔑 Resources: ${active.membership.resources.map((r) => r.id).join(", ")}\n⏳ Expires: ${active.membership.validUntil.toLocaleDateString()}\n⏰ Days left: ${active.daysRemaining}`;
	}

	async handleAdminCreatePlan(
		adminId: string,
		data: { name: string; price: number; duration: number; channelId: string },
	) {
		if (adminId !== this.expertId) return "❌ Access denied.";

		console.log(`\n🤖 Bot [Admin: ${adminId}]: Create plan ${data.name}`);

		await createPlanCommand({
			name: data.name,
			price: data.price,
			currency: "RUB",
			durationDays: data.duration,
			channelId: data.channelId,
		});

		return `✅ Plan "${data.name}" created!`;
	}

	async simulatePaymentWebhook(orderId: string) {
		console.log(`\n🌐 Webhook: Payment received for ${orderId}`);

		const extId = `ext_${Math.random().toString(36).substring(7)}`;
		const result = await confirmPaymentCommand({
			orderId,
			provider: "mock",
			externalPaymentId: extId,
			eventId: `sim:${extId}`,
		});

		// Process issue_invite -> send_invite_dm outbox jobs
		await processOutboxBatchCommand({ workerId: "sim-worker" });
		await processOutboxBatchCommand({ workerId: "sim-worker" });

		return {
			userId: result.userId,
			message: `✅ Payment confirmed!\n\n🎉 Membership active until: ${result.validUntil.toLocaleDateString()}\n📦 Outbox jobs enqueued: ${result.enqueuedJobIds.length}`,
		};
	}
}
