import { z } from "zod";
import { MessagingFeature } from "../features/messaging.feature";
import { DEFAULT_TEMPLATES, type TemplateKey } from "../queries/get-formatted-message.query";

const VALID_KEYS = Object.keys(DEFAULT_TEMPLATES) as [TemplateKey, ...TemplateKey[]];

const UpdateTemplateInputSchema = z.object({
	key: z.enum(VALID_KEYS),
	content: z.string().min(1),
});

type UpdateTemplateInput = z.infer<typeof UpdateTemplateInputSchema>;

export const updateTemplateCommand = async (input: UpdateTemplateInput) => {
	const { key, content } = UpdateTemplateInputSchema.parse(input);
	const { saveTemplate } = MessagingFeature.use();

	await saveTemplate({ key, content });
	return { success: true };
};
