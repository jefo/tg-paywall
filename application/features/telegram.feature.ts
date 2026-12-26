import { defineFeature, port } from '@sotajs/core';

export const TelegramFeature = defineFeature({
	grantTelegramAccess: port<
		(input: { userId: string; resourceId: string }) => { inviteLink: string }
	>(),
	revokeTelegramAccess: port<
		(input: { userId: string; resourceId: string }) => void
	>(),
});
