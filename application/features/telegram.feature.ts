import { defineFeature, port } from "@sotajs/core";

export interface TelegramInlineButton {
	text: string;
	url: string;
}

export const TelegramFeature = defineFeature({
	grantTelegramAccess: port<
		(input: {
			userId: string;
			resourceId: string;
			inviteName?: string;
		}) => { inviteLink: string }
	>(),
	revokeTelegramAccess: port<
		(input: { userId: string; resourceId: string }) => void
	>(),
	sendDirectMessage: port<
		(input: {
			userId: string;
			html: string;
			buttons?: TelegramInlineButton[];
		}) => { messageId?: number }
	>(),
});
