import { z } from "zod";
import { Membership, Plan } from "../../domain";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { MembershipFeature } from "../features/membership.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";

const GrantManualAccessInputSchema = z.object({
	userId: z.string().min(1),
	planId: z.string().uuid(),
	durationDays: z.number().int().positive().optional(),
});

type GrantManualAccessInput = z.infer<typeof GrantManualAccessInputSchema>;

/**
 * Command: Grant free/VIP access or extend an existing membership directly,
 * without creating any fake PaymentOrder.
 */
export const grantManualAccessCommand = async (
	input: GrantManualAccessInput,
) => {
	const { userId, planId, durationDays } =
		GrantManualAccessInputSchema.parse(input);

	const { findPlanById } = PlanManagementFeature.use();
	const {
		findMembershipByUserAndPlan,
		saveMembership,
		updateMembership,
	} = MembershipFeature.use();
	const { grantTelegramAccess } = TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	const planData = await findPlanById({ id: planId });
	if (!planData) throw new Error("Plan not found");
	const plan = Plan.create(planData);
	const days = durationDays ?? plan.props.durationDays;

	const existingData = await findMembershipByUserAndPlan({ userId, planId });

	if (existingData) {
		const membership = Membership.create(existingData);
		const wasActive = membership.props.status === "active";
		membership.actions.extend(days, plan.props.resources);

		const inviteLinks: Array<{ resourceId: string; inviteLink: string }> = [];
		if (!wasActive || !membership.props.inviteIssued) {
			for (const resource of membership.props.resources) {
				const { inviteLink } = await grantTelegramAccess({
					userId,
					resourceId: resource.id,
				});
				inviteLinks.push({ resourceId: resource.id, inviteLink });
			}
			membership.actions.markInviteIssued();
		}

		await updateMembership({ membership: membership.props });

		await logger({
			level: "info",
			message: `Extended membership ${membership.id} for user ${userId} by ${days} days.`,
			context: { userId, planId, validUntil: membership.props.validUntil.toISOString() },
		});

		return {
			success: true,
			extended: wasActive,
			membershipId: membership.id,
			validUntil: membership.props.validUntil,
			inviteLinks,
		};
	}

	const inviteLinks: Array<{ resourceId: string; inviteLink: string }> = [];
	for (const resource of plan.props.resources) {
		const { inviteLink } = await grantTelegramAccess({
			userId,
			resourceId: resource.id,
		});
		inviteLinks.push({ resourceId: resource.id, inviteLink });
	}

	const now = new Date();
	const membership = Membership.create({
		id: crypto.randomUUID(),
		userId,
		planId: plan.id,
		resources: plan.props.resources,
		status: "active",
		validUntil: now,
		inviteIssued: false,
		createdAt: now,
		updatedAt: now,
	});
	membership.actions.extend(days, plan.props.resources, now);
	membership.actions.markInviteIssued(now);
	await saveMembership({ membership: membership.props });

	await logger({
		level: "info",
		message: `Manually granted membership ${membership.id} to user ${userId} for ${days} days.`,
		context: { userId, planId, resources: plan.props.resources.map((r) => r.id) },
	});

	return {
		success: true,
		extended: false,
		membershipId: membership.id,
		validUntil: membership.props.validUntil,
		inviteLinks,
	};
};
