import { membershipIsValidAt } from "../../domain";
import { MembershipFeature } from "../features/membership.feature";
import type { MembershipDto } from "../paywall.dto";

/**
 * Query: List all currently valid memberships (for admin panel).
 */
export const listActiveMembershipsQuery = async (
	now: Date = new Date(),
): Promise<MembershipDto[]> => {
	const { listAllMemberships } = MembershipFeature.use();
	const all = await listAllMemberships();

	return all.filter((data) => membershipIsValidAt(data, now));
};
