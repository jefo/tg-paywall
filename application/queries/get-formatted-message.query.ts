import { MessagingFeature } from "../features/messaging.feature";

export const DEFAULT_TEMPLATES = {
	payment_confirmed:
		"🎉 <b>Payment confirmed!</b>\n\nThank you for subscribing. Click the button below to request access to the private channel — your request will be approved automatically.\n\nActive until: {{expiresAt}}",

	join_success:
		"✅ <b>Welcome aboard!</b>\n\nYour join request has been approved. Your access is active for {{durationDays}} days.",

	join_declined:
		"❌ <b>Access denied.</b>\n\nWe could not find an active subscription for your account. Open the bot menu to choose a plan.",

	expiring_soon:
		"⏰ <b>Your subscription expires in {{daysLeft}} day(s).</b>\n\nExpiration date: {{expiresAt}}. Renew anytime from the bot menu to keep access without interruption.",

	subscription_expired:
		"⌛ <b>Your subscription has expired.</b>\n\nYour access to the private channel has been removed. You can renew anytime from the bot menu and rejoin right away.",
};

export type TemplateKey = keyof typeof DEFAULT_TEMPLATES;

/**
 * Query: Get a formatted message by template key.
 */
export const getFormattedMessageQuery = async (
	key: TemplateKey,
	data: Record<string, string | number> = {},
): Promise<string> => {
	const { getTemplate } = MessagingFeature.use();

	const customTemplate = await getTemplate({ key });
	let content = customTemplate?.content || DEFAULT_TEMPLATES[key];

	for (const [k, v] of Object.entries(data)) {
		content = content.replace(new RegExp(`{{${k}}}`, "g"), String(v));
	}

	return content;
};
