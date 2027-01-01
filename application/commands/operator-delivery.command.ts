import { z } from "zod";
import { DeliveryJob } from "../../domain";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";
import { LoggingFeature } from "../features/logging.feature";

const ReplayDeliveryJobInputSchema = z.object({
	jobId: z.string().uuid(),
	actorId: z.string().min(1),
	reason: z.string().min(1),
	forceUnknown: z.boolean().default(false),
});

export type ReplayDeliveryJobInput = z.input<typeof ReplayDeliveryJobInputSchema>;

/**
 * Operator Command: Replay a dead (or explicitly reconciled unknown) DeliveryJob
 * without re-running payment confirmation.
 * Records actorId and reason in the operational delivery_job_audit_log (not MembershipAuditEntry).
 */
export const replayDeliveryJobCommand = async (
	rawInput: ReplayDeliveryJobInput,
) => {
	const input = ReplayDeliveryJobInputSchema.parse(rawInput);
	const { logger } = LoggingFeature.use();

	const updated = await runInTransaction(async (tx) => {
		const now = await getCurrentTime();
		const jobData = await tx.deliveryJobs.findJobById(input.jobId);
		if (!jobData) {
			throw new Error(`DeliveryJob ${input.jobId} not found`);
		}

		const job = DeliveryJob.create(jobData);
		job.actions.operatorReplay({
			forceUnknown: input.forceUnknown,
			now,
		});
		await tx.deliveryJobs.saveJob(job.props);

		await tx.deliveryJobs.appendAudit({
			id: crypto.randomUUID(),
			jobId: job.id,
			action: "operator_replayed",
			actorId: input.actorId,
			reason: input.reason,
			detail: input.forceUnknown ? "forceUnknown=true" : undefined,
			createdAt: now,
		});

		return job.props;
	});

	await logger({
		level: "info",
		message: `Operator ${input.actorId} replayed DeliveryJob ${updated.id}: ${input.reason}`,
	});

	return updated;
};

const ResolveDeliveryJobInputSchema = z.object({
	jobId: z.string().uuid(),
	actorId: z.string().min(1),
	reason: z.string().min(1),
	resultJson: z.string().optional(),
});

export type ResolveDeliveryJobInput = z.input<
	typeof ResolveDeliveryJobInputSchema
>;

/**
 * Operator Command: Resolve an 'unknown' or 'dead' job after external reconciliation
 * (e.g. operator confirmed in Telegram that the invite was already delivered or user was already removed).
 */
export const resolveDeliveryJobCommand = async (
	rawInput: ResolveDeliveryJobInput,
) => {
	const input = ResolveDeliveryJobInputSchema.parse(rawInput);
	return runInTransaction(async (tx) => {
		const now = await getCurrentTime();
		const jobData = await tx.deliveryJobs.findJobById(input.jobId);
		if (!jobData) {
			throw new Error(`DeliveryJob ${input.jobId} not found`);
		}

		const job = DeliveryJob.create(jobData);
		job.actions.operatorResolve(input.resultJson, now);
		await tx.deliveryJobs.saveJob(job.props);

		await tx.deliveryJobs.appendAudit({
			id: crypto.randomUUID(),
			jobId: job.id,
			action: "operator_resolved",
			actorId: input.actorId,
			reason: input.reason,
			detail: input.resultJson,
			createdAt: now,
		});

		return job.props;
	});
};
