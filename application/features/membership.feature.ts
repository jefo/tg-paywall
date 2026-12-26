import { defineFeature, port } from "@sotajs/core";
import type { MembershipDto } from "../paywall.dto";

export const MembershipFeature = defineFeature({
	saveMembership: port<(input: { membership: MembershipDto }) => void>(),
	updateMembership: port<(input: { membership: MembershipDto }) => void>(),
	findMembershipById: port<(input: { id: string }) => MembershipDto | null>(),
	findMembershipByUserAndPlan: port<
		(input: { userId: string; planId: string }) => MembershipDto | null
	>(),
	findMembershipsByUserId: port<
		(input: { userId: string }) => MembershipDto[]
	>(),
	listAllMemberships: port<() => MembershipDto[]>(),
	findExpiredMemberships: port<(input: { now: Date }) => MembershipDto[]>(),
});
