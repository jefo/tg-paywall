import { FeaturePorts } from "@sotajs/core";
import { TelegramFeature } from "../../application/features/telegram.feature";

export class RealTelegramAdapter
	implements FeaturePorts<typeof TelegramFeature>
{
	private botToken: string;

	constructor(botToken: string) {
		this.botToken = botToken;
	}

	async grantTelegramAccess(input: {
		userId: string;
		resourceId: string;
	}): Promise<{ inviteLink: string }> {
		const response = await fetch(
			`https://api.telegram.org/bot${this.botToken}/createChatInviteLink`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chat_id: input.resourceId,
					creates_join_request: true,
				}),
			},
		);

		const data = (await response.json()) as {
			ok: boolean;
			description?: string;
			result?: { invite_link: string };
		};

		if (!data.ok || !data.result?.invite_link) {
			throw new Error(
				`Telegram createChatInviteLink failed: ${data.description || "Unknown error"}`,
			);
		}

		return { inviteLink: data.result.invite_link };
	}

	/**
	 * Removes a user from a channel without permanently banning them
	 * so they can re-subscribe and re-join later.
	 */
	async revokeTelegramAccess(input: {
		userId: string;
		resourceId: string;
	}): Promise<void> {
		const userId = Number.parseInt(input.userId, 10);
		if (!Number.isFinite(userId)) {
			throw new Error(`Invalid Telegram userId: ${input.userId}`);
		}

		const banResponse = await fetch(
			`https://api.telegram.org/bot${this.botToken}/banChatMember`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chat_id: input.resourceId,
					user_id: userId,
				}),
			},
		);
		const banData = (await banResponse.json()) as {
			ok: boolean;
			description?: string;
		};
		if (!banData.ok) {
			throw new Error(
				`Telegram banChatMember failed: ${banData.description || "Unknown error"}`,
			);
		}

		// Immediately unban so the expired user is only kicked and can rejoin after renewing.
		const unbanResponse = await fetch(
			`https://api.telegram.org/bot${this.botToken}/unbanChatMember`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chat_id: input.resourceId,
					user_id: userId,
					only_if_banned: true,
				}),
			},
		);
		const unbanData = (await unbanResponse.json()) as {
			ok: boolean;
			description?: string;
		};
		if (!unbanData.ok) {
			throw new Error(
				`Telegram unbanChatMember failed: ${unbanData.description || "Unknown error"}`,
			);
		}
	}
}
