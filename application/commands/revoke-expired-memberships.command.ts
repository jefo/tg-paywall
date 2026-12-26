import { Membership } from "../../domain";
import { MembershipFeature } from "../features/membership.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

/**
 * Command: Expire overdue memberships and kick users from all covered resources.
 */
export const revokeExpiredMembershipsCommand = async (now: Date = new Date()) => {
	const { findExpiredMemberships, updateMembership } = MembershipFeature.use();
	const { revokeTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const expiredList = await findExpiredMemberships({ now });
	const details: Array<{ membershipId: string; userId: string; revoked: boolean }> =
		[];

	for (const data of expiredList) {
		const membership = Membership.create(data);
		membership.actions.expire(now);
		await updateMembership({ membership: membership.props });

		for (const resource of membership.props.resources) {
			await revokeTelegramAccess({
				userId: membership.props.userId,
				resourceId: resource.id,
			});
		}

		await logger({
			level: "info",
			message: `Expired membership ${membership.id} for user ${membership.props.userId}`,
		});

		details.push({
			membershipId: membership.id,
			userId: membership.props.userId,
			revoked: true,
		});
	}

	return {
		processedCount: expiredList.length,
		revokedCount: details.length,
		details,
	};
};
