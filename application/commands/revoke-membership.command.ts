import { z } from "zod";
import { Membership } from "../../domain";
import { MembershipFeature } from "../features/membership.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

const RevokeMembershipInputSchema = z.object({
	membershipId: z.string().uuid(),
	reason: z.string().min(1).default("manual"),
});

type RevokeMembershipInput = z.input<typeof RevokeMembershipInputSchema>;

/**
 * Command: Revoke a membership and kick the user from every covered resource.
 */
export const revokeMembershipCommand = async (input: RevokeMembershipInput) => {
	const { membershipId, reason } = RevokeMembershipInputSchema.parse(input);

	const { findMembershipById, updateMembership } = MembershipFeature.use();
	const { revokeTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const data = await findMembershipById({ id: membershipId });
	if (!data) {
		throw new Error("Membership not found");
	}

	const membership = Membership.create(data);
	membership.actions.revoke(reason);
	await updateMembership({ membership: membership.props });

	for (const resource of membership.props.resources) {
		await revokeTelegramAccess({
			userId: membership.props.userId,
			resourceId: resource.id,
		});
	}

	await logger({
		level: "info",
		message: `Revoked membership ${membership.id} for user ${membership.props.userId} (${reason})`,
	});

	return {
		success: true,
		userId: membership.props.userId,
		membershipId: membership.id,
	};
};
