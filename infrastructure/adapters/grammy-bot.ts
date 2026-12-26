import { Bot, Context, InlineKeyboard, session, SessionFlavor } from "grammy";
import {
	createPlanCommand,
	subscribeUserCommand,
	confirmPaymentCommand,
	revokeAccessCommand,
	grantManualAccessCommand,
	listPlansQuery,
	findSubscriptionByUserIdQuery,
	listActiveSubscriptionsQuery,
	checkAccessQuery,
	getFormattedMessageQuery,
	updateTemplateCommand,
	resetTemplateCommand,
	PlanManagementFeature,
} from "../../application";
import { getConfig } from "../../config";

interface SessionData {
	step:
		| "idle"
		| "awaiting_plan_name"
		| "awaiting_plan_price"
		| "awaiting_plan_duration"
		| "awaiting_plan_channel"
		| "awaiting_template_content"
		| "awaiting_grant_user_id";
	newPlan: Partial<{
		name: string;
		price: number;
		duration: number;
		channelId: string;
	}>;
	editingTemplateKey?: string;
	grantTargetUserId?: string;
}

type MyContext = Context & SessionFlavor<SessionData>;

export function createGrammyBot(token: string, adminId: number) {
	const config = getConfig();
	const appName = config.appName;
	const bot = new Bot<MyContext>(token);

	bot.use(
		session({ initial: (): SessionData => ({ step: "idle", newPlan: {} }) }),
	);

	bot.use(async (ctx, next) => {
		if (ctx.from) {
			console.log(
				`[GrammY] Update from ${ctx.from.username || ctx.from.id}: ${ctx.message?.text || ctx.callbackQuery?.data || "event"}`,
			);
		}
		await next();
	});

	// --- /start (supports deep links ?start=<planId>) ---
	bot.command("start", async (ctx) => {
		const planId = ctx.match;

		if (planId) {
			const { findPlanById } = PlanManagementFeature.use();
			const plan = await findPlanById({ id: planId });

			if (plan) {
				const keyboard = new InlineKeyboard().text(
					`💳 Pay ${plan.price} ${plan.currency}`,
					`pay_${plan.id}`,
				);
				return ctx.reply(
					`<b>${plan.name}</b>\n\n` +
						`⏳ Duration: ${plan.durationDays} days\n` +
						`💰 Price: ${plan.price} ${plan.currency}\n\n` +
						`Click below to subscribe:`,
					{ reply_markup: keyboard, parse_mode: "HTML" },
				);
			}
		}

		const keyboard = new InlineKeyboard();
		if (config.tmaUrl) {
			keyboard.webApp("Open App", config.tmaUrl).row();
		}
		keyboard
			.text("📦 Plans", "list_tariffs")
			.text("📅 My Subscription", "my_sub");

		await ctx.reply(
			`👋 <b>Welcome to ${appName}!</b>\n\n` +
				`Choose a subscription plan to get instant access to the private channel.`,
			{ reply_markup: keyboard, parse_mode: "HTML" },
		);
	});

	// --- List plans ---
	bot.callbackQuery("list_tariffs", async (ctx) => {
		const plans = await listPlansQuery();
		if (plans.length === 0) {
			await ctx.answerCallbackQuery();
			return ctx.editMessageText("No subscription plans are available yet.");
		}

		await ctx.editMessageText("📦 <b>Choose a plan:</b>", {
			parse_mode: "HTML",
		});

		for (const plan of plans) {
			const keyboard = new InlineKeyboard().text(
				`💳 Pay ${plan.price} ${plan.currency}`,
				`pay_${plan.id}`,
			);
			await ctx.reply(
				`<b>${plan.name}</b>\n` +
					`⏳ Duration: ${plan.durationDays} days\n` +
					`💰 Price: ${plan.price} ${plan.currency}`,
				{ reply_markup: keyboard, parse_mode: "HTML" },
			);
		}
		await ctx.answerCallbackQuery();
	});

	// --- Initiate payment ---
	bot.on("callback_query:data", async (ctx, next) => {
		const data = ctx.callbackQuery.data;
		if (!data.startsWith("pay_")) return next();

		const planId = data.replace("pay_", "");
		const userId = String(ctx.from.id);

		try {
			const { paymentUrl } = await subscribeUserCommand({ userId, planId });
			const keyboard = new InlineKeyboard().url(
				"🔗 Proceed to Payment",
				paymentUrl,
			);

			await ctx.reply(
				`✅ <b>Order created!</b>\n\n` +
					`Complete the payment using the button below. Access will be granted automatically right after confirmation.`,
				{ reply_markup: keyboard, parse_mode: "HTML" },
			);
			await ctx.answerCallbackQuery();
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : String(e);
			await ctx.reply(`❌ Error: ${message}`);
			await ctx.answerCallbackQuery();
		}
	});

	// --- Telegram Stars / Native Payments ---
	bot.on("pre_checkout_query", async (ctx) => {
		await ctx.answerPreCheckoutQuery(true);
	});

	bot.on("message:successful_payment", async (ctx) => {
		const payment = ctx.message.successful_payment;
		const subscriptionId = payment.invoice_payload;
		try {
			const result = await confirmPaymentCommand({
				subscriptionId,
				externalPaymentId: payment.telegram_payment_charge_id,
			});
			if (result.success && !result.alreadyActive && result.inviteLink) {
				const message = await getFormattedMessageQuery("payment_confirmed", {
					expiresAt: result.expiresAt?.toLocaleDateString() || "unknown",
				});
				await ctx.reply(message, {
					parse_mode: "HTML",
					reply_markup: new InlineKeyboard().url(
						"➡ Request Channel Access",
						result.inviteLink,
					),
				});
			}
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : String(e);
			console.error(`[GrammY] successful_payment failed: ${message}`);
		}
	});

	// --- Join Requests ---
	bot.on("chat_join_request", async (ctx) => {
		const userId = String(ctx.from.id);
		const resourceId = String(ctx.chat.id);

		try {
			if (await checkAccessQuery({ userId, resourceId })) {
				await ctx.approveChatJoinRequest(ctx.from.id);
				const status = await findSubscriptionByUserIdQuery({ userId });
				const durationDays =
					status?.subscription?.expiresAt
						? Math.max(
								1,
								Math.ceil(
									(status.subscription.expiresAt.getTime() - Date.now()) /
										(1000 * 60 * 60 * 24),
								),
							)
						: 30;
				const message = await getFormattedMessageQuery("join_success", {
					durationDays,
				});
				await bot.api.sendMessage(userId, message, { parse_mode: "HTML" });
			} else {
				await ctx.declineChatJoinRequest(ctx.from.id);
				const message = await getFormattedMessageQuery("join_declined");
				await bot.api.sendMessage(userId, message, { parse_mode: "HTML" });
			}
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : String(e);
			console.error(`[GrammY] Error in chat_join_request: ${message}`);
		}
	});

	// --- My Subscription ---
	bot.callbackQuery("my_sub", async (ctx) => {
		const userId = String(ctx.from.id);
		const status = await findSubscriptionByUserIdQuery({ userId });

		if (
			!status ||
			!status.subscription ||
			status.subscription.status !== "active"
		) {
			await ctx.answerCallbackQuery();
			return ctx.editMessageText(
				"📅 <b>Your Subscription</b>\n\nStatus: ❌ Inactive",
				{
					reply_markup: new InlineKeyboard().text(
						"📦 Choose a Plan",
						"list_tariffs",
					),
					parse_mode: "HTML",
				},
			);
		}

		const sub = status.subscription;
		await ctx.editMessageText(
			`📅 <b>Your Subscription</b>\n\n` +
				`Status: ✅ Active\n` +
				`⏳ Expires: ${sub.expiresAt?.toLocaleDateString()}`,
			{ parse_mode: "HTML" },
		);
		await ctx.answerCallbackQuery();
	});

	// --- Admin Panel ---
	const showAdminMenu = async (ctx: MyContext) => {
		const keyboard = new InlineKeyboard()
			.text("➕ Create Plan", "admin_create_plan")
			.text("🎁 Grant Access", "admin_grant_access")
			.row()
			.text("👥 Subscribers", "admin_list_subscribers")
			.text("📋 Plans", "admin_list_plans")
			.row()
			.text("📝 Templates", "admin_tpl_menu");

		await ctx.reply(`⚙ <b>${appName} — Admin</b>`, {
			reply_markup: keyboard,
			parse_mode: "HTML",
		});
	};

	bot.command("admin", async (ctx) => {
		if (ctx.from?.id !== adminId) return ctx.reply("❌ Access denied.");
		await showAdminMenu(ctx);
	});

	bot.callbackQuery("admin", async (ctx) => {
		if (ctx.from?.id !== adminId) return;
		await ctx.answerCallbackQuery();
		await showAdminMenu(ctx);
	});

	bot.callbackQuery("admin_create_plan", async (ctx) => {
		if (ctx.from?.id !== adminId) return;
		ctx.session.newPlan = {};
		ctx.session.step = "awaiting_plan_name";
		await ctx.reply("Step 1/4: Enter the plan name:");
		await ctx.answerCallbackQuery();
	});

	bot.callbackQuery("admin_grant_access", async (ctx) => {
		if (ctx.from?.id !== adminId) return;
		ctx.session.grantTargetUserId = undefined;
		ctx.session.step = "awaiting_grant_user_id";
		await ctx.reply("Enter the subscriber's numeric Telegram User ID:");
		await ctx.answerCallbackQuery();
	});

	bot.on("callback_query:data", async (ctx, next) => {
		const data = ctx.callbackQuery.data;
		if (!data.startsWith("admin_grant_plan_")) return next();
		if (ctx.from?.id !== adminId) return;

		const planId = data.replace("admin_grant_plan_", "");
		const targetUserId = ctx.session.grantTargetUserId;
		if (!targetUserId) {
			await ctx.reply("Session expired. Start again from /admin.");
			return ctx.answerCallbackQuery();
		}

		try {
			const res = await grantManualAccessCommand({
				userId: targetUserId,
				planId,
			});
			ctx.session.step = "idle";
			ctx.session.grantTargetUserId = undefined;
			const actionLabel = res.extended ? "extended" : "granted";
			await ctx.reply(
				`✅ Access ${actionLabel} for user <code>${targetUserId}</code> until ${res.expiresAt.toLocaleDateString()}.`,
				{ parse_mode: "HTML" },
			);
			if (res.inviteLink) {
				await bot.api.sendMessage(
					targetUserId,
					`🎁 You have been granted access until ${res.expiresAt.toLocaleDateString()}.`,
					{
						reply_markup: new InlineKeyboard().url(
							"➡ Request Channel Access",
							res.inviteLink,
						),
					},
				);
			}
			await ctx.answerCallbackQuery();
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : String(e);
			await ctx.reply(`❌ Error granting access: ${message}`);
			await ctx.answerCallbackQuery();
		}
	});

	bot.callbackQuery("admin_tpl_menu", async (ctx) => {
		if (ctx.from?.id !== adminId) return;
		const keyboard = new InlineKeyboard()
			.text("💳 Payment Confirmed", "edit_tpl_payment_confirmed")
			.row()
			.text("✅ Join Approved", "edit_tpl_join_success")
			.row()
			.text("❌ Join Declined", "edit_tpl_join_declined")
			.row()
			.text("⏰ Expiring Soon", "edit_tpl_expiring_soon")
			.row()
			.text("⌛ Subscription Expired", "edit_tpl_subscription_expired")
			.row()
			.text("⬅ Back", "admin");

		await ctx.editMessageText(
			"📝 <b>Message Templates</b>\n\nSelect a template to edit:",
			{ reply_markup: keyboard, parse_mode: "HTML" },
		);
		await ctx.answerCallbackQuery();
	});

	bot.on("callback_query:data", async (ctx, next) => {
		const data = ctx.callbackQuery.data;
		if (!data.startsWith("edit_tpl_")) return next();
		if (ctx.from?.id !== adminId) return;

		const key = data.replace("edit_tpl_", "");
		ctx.session.editingTemplateKey = key;
		ctx.session.step = "awaiting_template_content";

		const currentText = await getFormattedMessageQuery(
			key as
				| "payment_confirmed"
				| "join_success"
				| "join_declined"
				| "expiring_soon"
				| "subscription_expired",
		);
		const keyboard = new InlineKeyboard()
			.text("🔄 Reset to Default", `reset_tpl_${key}`)
			.text("❌ Cancel", "admin_tpl_menu");

		await ctx.editMessageText(
			`📝 <b>Editing template:</b> <code>${key}</code>\n\n` +
				`<b>Current text:</b>\n---\n${currentText}\n---\n\n` +
				`Send the updated message (keep {{placeholders}} intact).`,
			{ reply_markup: keyboard, parse_mode: "HTML" },
		);
		await ctx.answerCallbackQuery();
	});

	bot.on("callback_query:data", async (ctx, next) => {
		const data = ctx.callbackQuery.data;
		if (!data.startsWith("reset_tpl_")) return next();
		if (ctx.from?.id !== adminId) return;

		const key = data.replace("reset_tpl_", "");
		await resetTemplateCommand({ key });
		ctx.session.step = "idle";
		await ctx.reply(`✅ Template <code>${key}</code> reset to default.`, {
			parse_mode: "HTML",
		});
		await ctx.answerCallbackQuery();
	});

	bot.callbackQuery("admin_list_plans", async (ctx) => {
		if (ctx.from?.id !== adminId) return;
		const plans = await listPlansQuery();
		if (plans.length === 0) {
			await ctx.answerCallbackQuery();
			return ctx.reply("No plans created yet.");
		}

		const botInfo = await bot.api.getMe();
		let message = "📋 <b>Plans:</b>\n\n";
		for (const p of plans) {
			const deepLink = `https://t.me/${botInfo.username}?start=${p.id}`;
			message += `• <b>${p.name}</b>\n💰 ${p.price} ${p.currency} | ⏳ ${p.durationDays}d\n🔗 <code>${deepLink}</code>\n\n`;
		}
		await ctx.reply(message, { parse_mode: "HTML" });
		await ctx.answerCallbackQuery();
	});

	bot.callbackQuery("admin_list_subscribers", async (ctx) => {
		if (ctx.from?.id !== adminId) return;
		const subs = await listActiveSubscriptionsQuery();
		if (subs.length === 0) {
			await ctx.answerCallbackQuery();
			return ctx.reply("No active subscribers yet.");
		}

		await ctx.reply(`👥 <b>Active subscribers (${subs.length}):</b>`, {
			parse_mode: "HTML",
		});
		for (const sub of subs) {
			const keyboard = new InlineKeyboard().text(
				"❌ Revoke Access",
				`admin_revoke_${sub.userId}_${sub.id}`,
			);
			await ctx.reply(
				`👤 User ID: ${sub.userId}\n💳 Plan ID: ${sub.planId}\n⏳ Expires: ${sub.expiresAt?.toLocaleDateString()}`,
				{ reply_markup: keyboard, parse_mode: "HTML" },
			);
		}
		await ctx.answerCallbackQuery();
	});

	bot.on("callback_query:data", async (ctx, next) => {
		const data = ctx.callbackQuery.data;
		if (!data.startsWith("admin_revoke_")) return next();
		if (ctx.from?.id !== adminId) return;
		const [, , userId, subscriptionId] = data.split("_");
		try {
			await revokeAccessCommand({ userId, subscriptionId });
			await ctx.reply(`✅ Access revoked for user ${userId}.`);
			await ctx.answerCallbackQuery();
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : String(e);
			await ctx.reply(`❌ Error revoking access: ${message}`);
			await ctx.answerCallbackQuery();
		}
	});

	bot.on("message:text", async (ctx, next) => {
		if (ctx.from?.id !== adminId || ctx.session.step === "idle") return next();

		if (ctx.session.step === "awaiting_grant_user_id") {
			const targetUserId = ctx.message.text.trim();
			if (!/^\d+$/.test(targetUserId)) {
				return ctx.reply("Please enter a valid numeric Telegram User ID.");
			}
			const plans = await listPlansQuery();
			if (plans.length === 0) {
				ctx.session.step = "idle";
				return ctx.reply("Create a plan first before granting access.");
			}
			ctx.session.grantTargetUserId = targetUserId;
			const keyboard = new InlineKeyboard();
			for (const p of plans) {
				keyboard.text(`${p.name} (${p.durationDays}d)`, `admin_grant_plan_${p.id}`).row();
			}
			await ctx.reply(
				`Select a plan to grant/extend for user <code>${targetUserId}</code>:`,
				{ reply_markup: keyboard, parse_mode: "HTML" },
			);
			return;
		}

		if (ctx.session.step === "awaiting_template_content") {
			const key = ctx.session.editingTemplateKey!;
			await updateTemplateCommand({ key, content: ctx.message.text });
			ctx.session.step = "idle";
			ctx.session.editingTemplateKey = undefined;
			await ctx.reply("✅ <b>Template updated!</b>", { parse_mode: "HTML" });
			return;
		}

		switch (ctx.session.step) {
			case "awaiting_plan_name":
				ctx.session.newPlan.name = ctx.message.text.trim();
				ctx.session.step = "awaiting_plan_price";
				await ctx.reply(
					`Step 2/4: Enter the price in ${config.defaultCurrency}:`,
				);
				break;
			case "awaiting_plan_price": {
				const price = Number.parseFloat(ctx.message.text);
				if (!Number.isFinite(price) || price <= 0) {
					return ctx.reply("Please enter a positive number.");
				}
				ctx.session.newPlan.price = price;
				ctx.session.step = "awaiting_plan_duration";
				await ctx.reply("Step 3/4: Enter the duration in days:");
				break;
			}
			case "awaiting_plan_duration": {
				const duration = Number.parseInt(ctx.message.text, 10);
				if (!Number.isFinite(duration) || duration <= 0) {
					return ctx.reply("Please enter a positive integer.");
				}
				ctx.session.newPlan.duration = duration;
				ctx.session.step = "awaiting_plan_channel";
				await ctx.reply(
					"Step 4/4: Enter the private channel/group ID (e.g. -1001234567890):",
				);
				break;
			}
			case "awaiting_plan_channel": {
				ctx.session.newPlan.channelId = ctx.message.text.trim();
				const result = await createPlanCommand({
					name: ctx.session.newPlan.name!,
					price: ctx.session.newPlan.price!,
					currency: config.defaultCurrency,
					durationDays: ctx.session.newPlan.duration!,
					channelId: ctx.session.newPlan.channelId!,
					group: "standard",
					accessLevel: "resident",
					trialDays: 0,
					isRecurring: false,
				});
				const botInfo = await bot.api.getMe();
				const deepLink = `https://t.me/${botInfo.username}?start=${result.planId}`;
				ctx.session.step = "idle";
				await ctx.reply(
					`✅ <b>Plan "${ctx.session.newPlan.name}" created!</b>\n🔗 Direct link: <code>${deepLink}</code>`,
					{ parse_mode: "HTML" },
				);
				break;
			}
		}
	});

	return bot;
}
