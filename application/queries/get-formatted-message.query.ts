import { MessagingFeature } from "../features/messaging.feature";

export const DEFAULT_TEMPLATES = {
	payment_confirmed:
		"🎉 <b>Payment confirmed!</b>\n\nThank you for subscribing. Click the button below to request access to the private channel — your request will be approved automatically.\n\nActive until: {{expiresAt}}",

	join_success:
		"✅ <b>Welcome aboard!</b>\n\nYour join request has been approved. Your access is active for {{durationDays}} days.",

	join_declined:
		"❌ <b>Access denied.</b>\n\nWe could not find an active subscription for your account. Open the bot menu to choose a plan.",
};

export type TemplateKey = keyof typeof DEFAULT_TEMPLATES;

/**
 * Query: Получить отформатированное сообщение по ключу шаблона.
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
