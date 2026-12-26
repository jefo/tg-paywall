import { z } from "zod";
import { MessagingFeature } from "../features/messaging.feature";

const UpdateTemplateInputSchema = z.object({
	key: z.string(),
	content: z.string().min(1),
});

type UpdateTemplateInput = z.infer<typeof UpdateTemplateInputSchema>;

export const updateTemplateCommand = async (input: UpdateTemplateInput) => {
	const { key, content } = UpdateTemplateInputSchema.parse(input);
	const { saveTemplate } = MessagingFeature.use();

	await saveTemplate({ key, content });
	return { success: true };
};
