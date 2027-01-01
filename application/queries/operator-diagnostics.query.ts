import { runInTransaction } from "../features/unit-of-work.feature";
import type { DeliveryJobStatusDto } from "../paywall.dto";

/**
 * Operator Query: List problematic outbox DeliveryJobs (default: dead, unknown, retry_wait).
 */
export const listProblematicDeliveryJobsQuery = async (input?: {
	statuses?: DeliveryJobStatusDto[];
	limit?: number;
}) => {
	const statuses: DeliveryJobStatusDto[] = input?.statuses ?? [
		"dead",
		"unknown",
		"retry_wait",
	];

	return runInTransaction(async (tx) => {
		const jobs = await tx.deliveryJobs.listJobs({
			status: statuses,
			limit: input?.limit ?? 100,
		});
		const withAudit = await Promise.all(
			jobs.map(async (job) => ({
				job,
				audit: await tx.deliveryJobs.listAuditByJobId(job.id),
			})),
		);
		return withAudit;
	});
};

/**
 * Operator Query: Full diagnostic snapshot for a single user across all three
 * independent layers: PaymentOrders/Transactions, Memberships (+ business audit),
 * and DeliveryJobs (+ operational audit).
 */
export const inspectUserAccessQuery = async (input: { userId: string }) => {
	return runInTransaction(async (tx) => {
		const orders = await tx.orders.findOrdersByUserId(input.userId);
		const transactions = (
			await Promise.all(
				orders.map((o) => tx.transactions.findTransactionsByOrderId(o.id)),
			)
		).flat();

		const memberships = await tx.memberships.findMembershipsByUserId(
			input.userId,
		);
		const membershipAudit = (
			await Promise.all(
				memberships.map((m) => tx.memberships.listAuditByMembershipId(m.id)),
			)
		).flat();

		const deliveryJobs = await tx.deliveryJobs.listJobs({
			userId: input.userId,
		});
		const deliveryAudit = (
			await Promise.all(
				deliveryJobs.map((j) => tx.deliveryJobs.listAuditByJobId(j.id)),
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
	});
};
