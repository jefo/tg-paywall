import { defineFeature, port } from '@sotajs/core';
import type { MessageTemplateDto } from "../paywall.dto";

export const MessagingFeature = defineFeature({
	getTemplate: port<
		(input: { key: string }) => MessageTemplateDto | null
	>(),
	saveTemplate: port<(input: { key: string; content: string }) => void>(),
	deleteTemplate: port<(input: { key: string }) => void>(),
});
