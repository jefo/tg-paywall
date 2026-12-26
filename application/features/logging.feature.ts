import { defineFeature, port } from '@sotajs/core';

export const LoggingFeature = defineFeature({
	logger: port<
		(input: {
			level: "info" | "warn" | "error";
			message: string;
			context?: Record<string, any>;
		}) => void
	>(),
});
