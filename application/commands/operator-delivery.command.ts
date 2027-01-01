import { z } from "zod";
import { DeliveryJob } from "../../domain";
import { runInTransaction } from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { DeliveryOutboxFeature } from "../features/delivery-outbox.feature";
import { LoggingFeature } from "../features/logging.feature";

const ReplayDeliveryJobInputSchema = z.object({
	jobId: z.string().uuid(),
	actorId: z.string().min(1),
	reason: z.string().min(1),
	forceUnknown: z.boolean().default(false),
});

export type ReplayDeliveryJobInput = z.input<
	typeof ReplayDeliveryJobInputSchema
>;

export const replayDeliveryJobCommand = async (
	rawInput: ReplayDeliveryJobInput,
) => {
	const input = ReplayDeliveryJobInputSchema.parse(rawInput);
	const { findDeliveryJobById, saveDeliveryJob, appendDeliveryJobAudit } =
		DeliveryOutboxFeature.use();
	const { logger } = LoggingFeature.use();

	const updated = await runInTransaction(async () => {
		const now = await getCurrentTime();
		const jobData = await findDeliveryJobById({ id: input.jobId });
		if (!jobData) throw new Error(`DeliveryJob ${input.jobId} not found`);

		const job = DeliveryJob.create(jobData);
		job.actions.operatorReplay({
			forceUnknown: input.forceUnknown,
			now,
		});
		await saveDeliveryJob({ job: job.props });

		await appendDeliveryJobAudit({
			entry: {
				id: crypto.randomUUID(),
				jobId: job.id,
				action: "operator_replayed",
				actorId: input.actorId,
				reason: input.reason,
				detail: input.forceUnknown ? "forceUnknown=true" : undefined,
				createdAt: now,
			},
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

export const resolveDeliveryJobCommand = async (
	rawInput: ResolveDeliveryJobInput,
) => {
	const input = ResolveDeliveryJobInputSchema.parse(rawInput);
	const { findDeliveryJobById, saveDeliveryJob, appendDeliveryJobAudit } =
		DeliveryOutboxFeature.use();

	return runInTransaction(async () => {
		const now = await getCurrentTime();
		const jobData = await findDeliveryJobById({ id: input.jobId });
		if (!jobData) throw new Error(`DeliveryJob ${input.jobId} not found`);

		const job = DeliveryJob.create(jobData);
		job.actions.operatorResolve(input.resultJson, now);
		await saveDeliveryJob({ job: job.props });

		await appendDeliveryJobAudit({
			entry: {
				id: crypto.randomUUID(),
				jobId: job.id,
				action: "operator_resolved",
				actorId: input.actorId,
				reason: input.reason,
				detail: input.resultJson,
				createdAt: now,
			},
		});

		return job.props;
	});
};
