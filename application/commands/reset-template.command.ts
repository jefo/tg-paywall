import { z } from "zod";
import { MessagingFeature } from "../features/messaging.feature";
import { DEFAULT_TEMPLATES } from "../queries/get-formatted-message.query";

/**
 * Command: Reset a message template back to its default content.
 */

const ResetTemplateInputSchema = z.object({
	key: z.string(),
});

type ResetTemplateInput = z.infer<typeof ResetTemplateInputSchema>;

type ResetTemplateResult =
	| { success: true; message: string }
	| { success: false; error: string };

export const resetTemplateCommand = async (
	input: ResetTemplateInput,
): Promise<ResetTemplateResult> => {
	const command = ResetTemplateInputSchema.parse(input);
	const { deleteTemplate } = MessagingFeature.use();

	if (!(command.key in DEFAULT_TEMPLATES)) {
		return {
			success: false,
			error: `Template "${command.key}" not found`,
		};
	}

	try {
		await deleteTemplate({ key: command.key });
		return {
			success: true,
			message: `Template "${command.key}" reset to default`,
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			success: false,
			error: message,
		};
	}
};

export type { ResetTemplateInput, ResetTemplateResult };
