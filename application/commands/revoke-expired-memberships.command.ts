import { Membership } from "../../domain";
import { MembershipFeature } from "../features/membership.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

/**
 * Command: Expire overdue memberships and kick users from all covered resources.
 * Isolates per-membership Telegram failures so one broken chat/user never blocks revoking others.
 */
export const revokeExpiredMembershipsCommand = async (now: Date = new Date()) => {
	const { findExpiredMemberships, updateMembership } = MembershipFeature.use();
	const { revokeTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const expiredList = await findExpiredMemberships({ now });
	const details: Array<{
		membershipId: string;
		userId: string;
		revoked: boolean;
		error?: string;
	}> = [];
	let revokedCount = 0;

	for (const data of expiredList) {
		const membership = Membership.create(data);
		try {
			for (const resource of membership.props.resources) {
				await revokeTelegramAccess({
					userId: membership.props.userId,
					resourceId: resource.id,
				});
			}

			membership.actions.expire(now);
			await updateMembership({ membership: membership.props });

			await logger({
				level: "info",
				message: `Expired membership ${membership.id} for user ${membership.props.userId}`,
			});

			revokedCount += 1;
			details.push({
				membershipId: membership.id,
				userId: membership.props.userId,
				revoked: true,
			});
		} catch (e: unknown) {
			const error = e instanceof Error ? e.message : String(e);
			await logger({
				level: "error",
				message: `Failed to revoke expired membership ${membership.id}: ${error}`,
				context: { userId: membership.props.userId },
			});
			details.push({
				membershipId: membership.id,
				userId: membership.props.userId,
				revoked: false,
				error,
			});
		}
	}

	return {
		processedCount: expiredList.length,
		revokedCount,
		details,
	};
};
