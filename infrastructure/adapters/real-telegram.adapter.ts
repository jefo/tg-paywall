import { FeaturePorts } from "@sotajs/core";
import {
	TelegramFeature,
	type TelegramInlineButton,
} from "../../application/features/telegram.feature";
import {
	TelegramApiError,
	classifyTelegramApiResponse,
} from "../../application/errors/telegram-api.error";

export class RealTelegramAdapter
	implements FeaturePorts<typeof TelegramFeature>
{
	private botToken: string;

	constructor(botToken: string) {
		this.botToken = botToken;
	}

	private async callBotApi<T>(
		method: string,
		body: Record<string, unknown>,
		mutatingUncertainOnNetworkAbort = false,
	): Promise<T> {
		let response: Response;
		try {
			response = await fetch(
				`https://api.telegram.org/bot${this.botToken}/${method}`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				},
			);
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err);
			throw new TelegramApiError(`Telegram ${method} network error: ${msg}`, {
				errorClass: mutatingUncertainOnNetworkAbort ? "uncertain" : "transient",
				description: msg,
			});
		}

		let data: {
			ok?: boolean;
			description?: string;
			parameters?: { retry_after?: number };
			result?: T;
		};
		try {
			data = (await response.json()) as typeof data;
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err);
			throw new TelegramApiError(
				`Telegram ${method} unreadable response: ${msg}`,
				{
					errorClass: mutatingUncertainOnNetworkAbort
						? "uncertain"
						: "transient",
					statusCode: response.status,
					description: msg,
				},
			);
		}

		if (!data.ok) {
			throw classifyTelegramApiResponse({
				method,
				statusCode: response.status,
				description: data.description,
				retryAfterSeconds: data.parameters?.retry_after,
			});
		}

		return data.result as T;
	}

	async grantTelegramAccess(input: {
		userId: string;
		resourceId: string;
		inviteName?: string;
	}): Promise<{ inviteLink: string }> {
		const payload: Record<string, unknown> = {
			chat_id: input.resourceId,
			creates_join_request: true,
		};
		if (input.inviteName) {
			// Bot API invite link name limit is 32 characters (label only, not an idempotency key).
			payload.name = input.inviteName.slice(0, 32);
		}
		const result = await this.callBotApi<{ invite_link?: string }>(
			"createChatInviteLink",
			payload,
			true,
		);
		if (!result?.invite_link) {
			throw new TelegramApiError(
				"Telegram createChatInviteLink returned no invite_link",
				{ errorClass: "uncertain" },
			);
		}
		return { inviteLink: result.invite_link };
	}

	/**
	 * Removes a user from a channel without permanently banning them
	 * so they can re-subscribe and re-join later.
	 * Uses unbanChatMember(only_if_banned: true) so non-banned members are never
	 * accidentally kicked if called out-of-order.
	 */
	async revokeTelegramAccess(input: {
		userId: string;
		resourceId: string;
	}): Promise<void> {
		const userId = Number.parseInt(input.userId, 10);
		if (!Number.isFinite(userId)) {
			throw new TelegramApiError(`Invalid Telegram userId: ${input.userId}`, {
				errorClass: "permanent",
			});
		}

		await this.callBotApi("banChatMember", {
			chat_id: input.resourceId,
			user_id: userId,
		});

		await this.callBotApi("unbanChatMember", {
			chat_id: input.resourceId,
			user_id: userId,
			only_if_banned: true,
		});
	}

	async sendDirectMessage(input: {
		userId: string;
		html: string;
		buttons?: TelegramInlineButton[];
	}): Promise<{ messageId?: number }> {
		const payload: Record<string, unknown> = {
			chat_id: input.userId,
			text: input.html,
			parse_mode: "HTML",
		};
		if (input.buttons && input.buttons.length > 0) {
			payload.reply_markup = {
				inline_keyboard: input.buttons.map((b) => [
					{ text: b.text, url: b.url },
				]),
			};
		}
		const result = await this.callBotApi<{ message_id?: number }>(
			"sendMessage",
			payload,
		);
		return { messageId: result?.message_id };
	}
}
