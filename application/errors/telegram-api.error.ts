import type { DeliveryErrorClass } from "../../domain";

export class TelegramApiError extends Error {
	public readonly errorClass: DeliveryErrorClass;
	public readonly statusCode?: number;
	public readonly retryAfterSeconds?: number;
	public readonly description?: string;

	constructor(
		message: string,
		options: {
			errorClass: DeliveryErrorClass;
			statusCode?: number;
			retryAfterSeconds?: number;
			description?: string;
		},
	) {
		super(message);
		this.name = "TelegramApiError";
		this.errorClass = options.errorClass;
		this.statusCode = options.statusCode;
		this.retryAfterSeconds = options.retryAfterSeconds;
		this.description = options.description;
	}
}

const PERMANENT_DESCRIPTIONS = [
	"bot was blocked by the user",
	"user is deactivated",
	"bot can't initiate conversation with a user",
	"chat not found",
	"user not found",
	"user_id_invalid",
	"bot is not a member",
	"not enough rights",
	"have no rights",
	"participant_id_invalid",
	"can't remove chat owner",
];

/**
 * Classifies a Telegram Bot API failure based on HTTP status, Bot API description,
 * and ResponseParameters.retry_after rather than relying solely on HTTP status codes.
 */
export function classifyTelegramApiResponse(input: {
	method: string;
	statusCode: number;
	description?: string;
	retryAfterSeconds?: number;
}): TelegramApiError {
	const desc = input.description ?? "Unknown Telegram API error";
	const descLower = desc.toLowerCase();

	if (input.statusCode === 429 || input.retryAfterSeconds !== undefined) {
		return new TelegramApiError(
			`Telegram ${input.method} rate limited (429): ${desc}`,
			{
				errorClass: "transient",
				statusCode: input.statusCode,
				retryAfterSeconds: input.retryAfterSeconds ?? 5,
				description: desc,
			},
		);
	}

	if (input.statusCode >= 500) {
		return new TelegramApiError(
			`Telegram ${input.method} server error (${input.statusCode}): ${desc}`,
			{
				errorClass: "transient",
				statusCode: input.statusCode,
				description: desc,
			},
		);
	}

	if (
		(input.statusCode === 400 || input.statusCode === 403) &&
		PERMANENT_DESCRIPTIONS.some((pattern) => descLower.includes(pattern))
	) {
		return new TelegramApiError(
			`Telegram ${input.method} permanent failure (${input.statusCode}): ${desc}`,
			{
				errorClass: "permanent",
				statusCode: input.statusCode,
				description: desc,
			},
		);
	}

	if (input.statusCode === 401) {
		return new TelegramApiError(
			`Telegram ${input.method} unauthorized (401): ${desc}`,
			{
				errorClass: "permanent",
				statusCode: 401,
				description: desc,
			},
		);
	}

	return new TelegramApiError(
		`Telegram ${input.method} transient failure (${input.statusCode}): ${desc}`,
		{
			errorClass: "transient",
			statusCode: input.statusCode,
			description: desc,
		},
	);
}
