import { z } from "zod";
import { SubscriptionFeature } from "../features/subscription.feature";

const CheckAccessInputSchema = z.object({
	userId: z.string(),
	resourceId: z.string(),
});

type CheckAccessInput = z.infer<typeof CheckAccessInputSchema>;

/**
 * Query: Проверить, есть ли у пользователя активный доступ к ресурсу.
 */
export const checkAccessQuery = async (
	input: CheckAccessInput,
): Promise<boolean> => {
	const { userId, resourceId } = CheckAccessInputSchema.parse(input);
	const { findAccessGrantsByUserId } = SubscriptionFeature.use();

	const grants = await findAccessGrantsByUserId({ userId });

	return grants.some(
		(grant) => grant.resourceId === resourceId && grant.status === "active",
	);
};
