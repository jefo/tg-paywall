import { BillingFeature } from "../features/billing.feature";
import { MembershipFeature } from "../features/membership.feature";
import { DeliveryOutboxFeature } from "../features/delivery-outbox.feature";
import type { DeliveryJobStatusDto } from "../paywall.dto";

export const listProblematicDeliveryJobsQuery = async (input?: {
	statuses?: DeliveryJobStatusDto[];
	limit?: number;
}) => {
	const { listDeliveryJobs, listDeliveryJobAudit } =
		DeliveryOutboxFeature.use();
	const statuses: DeliveryJobStatusDto[] = input?.statuses ?? [
		"dead",
		"unknown",
		"retry_wait",
	];

	const jobs = await listDeliveryJobs({
		status: statuses,
		limit: input?.limit ?? 100,
	});
	return Promise.all(
		jobs.map(async (job) => ({
			job,
			audit: await listDeliveryJobAudit({ jobId: job.id }),
		})),
	);
};

export const inspectUserAccessQuery = async (input: { userId: string }) => {
	const { findOrdersByUserId, findTransactionsByOrderId } =
		BillingFeature.use();
	const { findMembershipsByUserId, listMembershipAudit } =
		MembershipFeature.use();
	const { listDeliveryJobs, listDeliveryJobAudit } =
		DeliveryOutboxFeature.use();

	const orders = await findOrdersByUserId({ userId: input.userId });
	const transactions = (
		await Promise.all(
			orders.map((o) => findTransactionsByOrderId({ orderId: o.id })),
		)
	).flat();

	const memberships = await findMembershipsByUserId({ userId: input.userId });
	const membershipAudit = (
		await Promise.all(
			memberships.map((m) => listMembershipAudit({ membershipId: m.id })),
		)
	).flat();

	const deliveryJobs = await listDeliveryJobs({ userId: input.userId });
	const deliveryAudit = (
		await Promise.all(
			deliveryJobs.map((j) => listDeliveryJobAudit({ jobId: j.id })),
		)
	).flat();

	return {
		userId: input.userId,
		orders,
		transactions,
		memberships,
		membershipAudit,
		deliveryJobs,
		deliveryAudit,
	};
};
