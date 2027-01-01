import { z } from "zod";
import { createAggregate } from "@sotajs/core";

export const DeliveryJobKindSchema = z.enum([
	"issue_invite",
	"send_invite_dm",
	"revoke_access",
	"send_notification_dm",
]);

export type DeliveryJobKind = z.infer<typeof DeliveryJobKindSchema>;

export const DeliveryJobStatusSchema = z.enum([
	"pending",
	"processing",
	"retry_wait",
	"done",
	"dead",
	"unknown",
]);

export type DeliveryJobStatus = z.infer<typeof DeliveryJobStatusSchema>;

export const DeliveryErrorClassSchema = z.enum([
	"transient",
	"permanent",
	"uncertain",
]);

export type DeliveryErrorClass = z.infer<typeof DeliveryErrorClassSchema>;

export const DeliveryJobSchema = z.object({
	id: z.string().uuid(),
	idempotencyKey: z.string().min(1),
	kind: DeliveryJobKindSchema,
	membershipId: z.string().uuid(),
	userId: z.string().min(1),
	resourceId: z.string().optional(),
	payloadJson: z.string(),
	resultJson: z.string().optional(),
	status: DeliveryJobStatusSchema,
	attemptCount: z.number().int().nonnegative().default(0),
	maxAttempts: z.number().int().positive().default(5),
	nextAttemptAt: z.date(),
	leaseOwner: z.string().optional(),
	leaseUntil: z.date().optional(),
	fencingToken: z.number().int().nonnegative().default(0),
	externalCallStartedAt: z.date().optional(),
	lastError: z.string().optional(),
	errorClass: DeliveryErrorClassSchema.optional(),
	createdAt: z.date(),
	updatedAt: z.date(),
});

export type DeliveryJobProps = z.infer<typeof DeliveryJobSchema>;

export const DeliveryJobAuditActionSchema = z.enum([
	"created",
	"claimed",
	"external_call_started",
	"done",
	"retry_scheduled",
	"marked_dead",
	"marked_unknown",
	"lease_expired_requeued",
	"lease_expired_unknown",
	"operator_replayed",
	"operator_resolved",
]);

export type DeliveryJobAuditAction = z.infer<
	typeof DeliveryJobAuditActionSchema
>;

export const DeliveryJobAuditEntrySchema = z.object({
	id: z.string().uuid(),
	jobId: z.string().uuid(),
	action: DeliveryJobAuditActionSchema,
	actorId: z.string().min(1),
	reason: z.string().optional(),
	detail: z.string().optional(),
	createdAt: z.date(),
});

export type DeliveryJobAuditEntry = z.infer<typeof DeliveryJobAuditEntrySchema>;

/**
 * Operations whose external side-effect in Telegram Bot API has no
 * platform idempotency key and cannot be safely reconciled automatically
 * if the worker crashes or times out mid-flight.
 */
export function isNonIdempotentExternalEffect(kind: DeliveryJobKind): boolean {
	return kind === "issue_invite";
}

function assertFencingToken(state: DeliveryJobProps, fencingToken: number) {
	if (state.status !== "processing") {
		throw new Error(
			`Cannot mutate delivery job ${state.id}: expected status 'processing', got '${state.status}'`,
		);
	}
	if (state.fencingToken !== fencingToken) {
		throw new Error(
			`Stale fencing token for job ${state.id}: expected ${state.fencingToken}, got ${fencingToken}`,
		);
	}
}

export const DeliveryJob = createAggregate({
	name: "DeliveryJob",
	schema: DeliveryJobSchema,
	invariants: [
		(props) => {
			if (props.maxAttempts <= 0) {
				throw new Error("maxAttempts must be positive");
			}
			if (
				(props.kind === "issue_invite" || props.kind === "revoke_access") &&
				!props.resourceId
			) {
				throw new Error(`DeliveryJob kind '${props.kind}' requires resourceId`);
			}
		},
	],
	actions: {
		claim: (
			state,
			workerId: string,
			leaseDurationMs: number,
			now: Date = new Date(),
		) => {
			if (state.status !== "pending" && state.status !== "retry_wait") {
				throw new Error(
					`Cannot claim delivery job ${state.id} from status '${state.status}'`,
				);
			}
			if (state.nextAttemptAt.getTime() > now.getTime()) {
				throw new Error(
					`Cannot claim delivery job ${state.id} before nextAttemptAt`,
				);
			}
			state.status = "processing";
			state.attemptCount += 1;
			state.fencingToken += 1;
			state.leaseOwner = workerId;
			state.leaseUntil = new Date(now.getTime() + leaseDurationMs);
			state.externalCallStartedAt = undefined;
			state.updatedAt = now;
		},

		markExternalCallStarted: (
			state,
			fencingToken: number,
			now: Date = new Date(),
		) => {
			assertFencingToken(state, fencingToken);
			state.externalCallStartedAt = now;
			state.updatedAt = now;
		},

		markDone: (
			state,
			fencingToken: number,
			resultJson?: string,
			now: Date = new Date(),
		) => {
			assertFencingToken(state, fencingToken);
			state.status = "done";
			state.resultJson = resultJson;
			state.leaseOwner = undefined;
			state.leaseUntil = undefined;
			state.lastError = undefined;
			state.errorClass = undefined;
			state.updatedAt = now;
		},

		scheduleRetry: (
			state,
			fencingToken: number,
			error: string,
			delayMs: number,
			now: Date = new Date(),
		) => {
			assertFencingToken(state, fencingToken);
			state.lastError = error;
			state.errorClass = "transient";
			state.leaseOwner = undefined;
			state.leaseUntil = undefined;
			state.externalCallStartedAt = undefined;
			if (state.attemptCount >= state.maxAttempts) {
				state.status = "dead";
			} else {
				state.status = "retry_wait";
				state.nextAttemptAt = new Date(now.getTime() + Math.max(0, delayMs));
			}
			state.updatedAt = now;
		},

		markDead: (
			state,
			fencingToken: number,
			error: string,
			errorClass: DeliveryErrorClass = "permanent",
			now: Date = new Date(),
		) => {
			assertFencingToken(state, fencingToken);
			state.status = "dead";
			state.lastError = error;
			state.errorClass = errorClass;
			state.leaseOwner = undefined;
			state.leaseUntil = undefined;
			state.updatedAt = now;
		},

		markUnknown: (
			state,
			fencingToken: number,
			error: string,
			now: Date = new Date(),
		) => {
			assertFencingToken(state, fencingToken);
			state.status = "unknown";
			state.lastError = error;
			state.errorClass = "uncertain";
			state.leaseOwner = undefined;
			state.leaseUntil = undefined;
			state.updatedAt = now;
		},

		/**
		 * Recovers a job whose processing lease expired.
		 * Distinguishes crash BEFORE external call (safe to retry) from crash
		 * AFTER a non-idempotent external call started (must become 'unknown').
		 */
		handleExpiredLease: (state, now: Date = new Date()) => {
			if (state.status !== "processing") {
				throw new Error(
					`Cannot expire lease on job ${state.id} in status '${state.status}'`,
				);
			}
			if (!state.leaseUntil || state.leaseUntil.getTime() > now.getTime()) {
				throw new Error(`Lease on job ${state.id} has not expired yet`);
			}

			state.leaseOwner = undefined;
			state.leaseUntil = undefined;

			if (
				state.externalCallStartedAt &&
				isNonIdempotentExternalEffect(state.kind)
			) {
				state.status = "unknown";
				state.errorClass = "uncertain";
				state.lastError =
					"Worker lease expired after non-idempotent external call started";
				state.updatedAt = now;
				return { outcome: "unknown" as const };
			}

			state.externalCallStartedAt = undefined;
			state.errorClass = "transient";
			state.lastError = "Worker lease expired before completion";
			if (state.attemptCount >= state.maxAttempts) {
				state.status = "dead";
			} else {
				state.status = "retry_wait";
				state.nextAttemptAt = now;
			}
			state.updatedAt = now;
			return { outcome: state.status };
		},

		operatorReplay: (
			state,
			options: { forceUnknown?: boolean; now?: Date } = {},
		) => {
			const now = options.now ?? new Date();
			if (state.status === "unknown" && !options.forceUnknown) {
				throw new Error(
					`Job ${state.id} is in 'unknown' state: reconcile externally or pass forceUnknown=true`,
				);
			}
			if (state.status !== "dead" && state.status !== "unknown") {
				throw new Error(
					`Cannot replay job ${state.id} from status '${state.status}'`,
				);
			}
			state.status = "pending";
			state.attemptCount = 0;
			state.nextAttemptAt = now;
			state.leaseOwner = undefined;
			state.leaseUntil = undefined;
			state.externalCallStartedAt = undefined;
			state.lastError = undefined;
			state.errorClass = undefined;
			state.updatedAt = now;
		},

		operatorResolve: (
			state,
			resultJson?: string,
			now: Date = new Date(),
		) => {
			if (state.status !== "unknown" && state.status !== "dead") {
				throw new Error(
					`Cannot resolve job ${state.id} from status '${state.status}'`,
				);
			}
			state.status = "done";
			state.resultJson = resultJson;
			state.leaseOwner = undefined;
			state.leaseUntil = undefined;
			state.lastError = undefined;
			state.errorClass = undefined;
			state.updatedAt = now;
		},
	},
});

export type DeliveryJob = ReturnType<typeof DeliveryJob.create>;

export interface DeliveryFailurePolicyOptions {
	baseBackoffMs: number;
	maxBackoffMs: number;
	jitterFn: () => number;
	dmUncertainPolicy: "at_least_once" | "unknown";
}

export function computeDeliveryBackoffMs(
	attemptCount: number,
	baseBackoffMs: number,
	maxBackoffMs: number,
	jitterFn: () => number,
): number {
	const exp = Math.min(
		maxBackoffMs,
		baseBackoffMs * 2 ** Math.max(0, attemptCount - 1),
	);
	const jitter = Math.floor(exp * 0.25 * jitterFn());
	return exp + jitter;
}

/**
 * Pure domain policy: applies a classified external failure to a claimed DeliveryJob
 * (deciding between unknown, dead, or retry_wait with retry_after / exponential backoff).
 */
export function applyDeliveryFailurePolicy(
	job: DeliveryJob,
	input: {
		fencingToken: number;
		errorClass: DeliveryErrorClass;
		message: string;
		retryAfterSeconds?: number;
		now: Date;
	},
	policy: DeliveryFailurePolicyOptions,
): "retry_wait" | "dead" | "unknown" {
	const { fencingToken, errorClass, message, retryAfterSeconds, now } = input;
	const isDm =
		job.props.kind === "send_invite_dm" ||
		job.props.kind === "send_notification_dm";

	const treatUncertainAsUnknown =
		errorClass === "uncertain" &&
		(isNonIdempotentExternalEffect(job.props.kind) ||
			(isDm && policy.dmUncertainPolicy === "unknown"));

	if (treatUncertainAsUnknown) {
		job.actions.markUnknown(fencingToken, message, now);
	} else if (errorClass === "permanent") {
		job.actions.markDead(fencingToken, message, "permanent", now);
	} else {
		const delayMs =
			retryAfterSeconds !== undefined
				? retryAfterSeconds * 1000
				: computeDeliveryBackoffMs(
						job.props.attemptCount,
						policy.baseBackoffMs,
						policy.maxBackoffMs,
						policy.jitterFn,
					);
		job.actions.scheduleRetry(fencingToken, message, delayMs, now);
	}

	return job.props.status as "retry_wait" | "dead" | "unknown";
}

export function createIssueInviteJob(input: {
	idempotencyKey: string;
	membershipId: string;
	userId: string;
	resourceId: string;
	planName: string;
	validUntil: Date;
	inviteNamePrefix: string;
	now: Date;
}): DeliveryJob {
	return DeliveryJob.create({
		id: crypto.randomUUID(),
		idempotencyKey: input.idempotencyKey,
		kind: "issue_invite",
		membershipId: input.membershipId,
		userId: input.userId,
		resourceId: input.resourceId,
		payloadJson: JSON.stringify({
			resourceId: input.resourceId,
			planName: input.planName,
			validUntil: input.validUntil.toISOString(),
			inviteName: `${input.inviteNamePrefix}-${input.resourceId.slice(-6)}`,
		}),
		status: "pending",
		attemptCount: 0,
		maxAttempts: 5,
		nextAttemptAt: input.now,
		fencingToken: 0,
		createdAt: input.now,
		updatedAt: input.now,
	});
}

export function createFollowUpInviteDmJob(input: {
	sourceJob: DeliveryJobProps;
	inviteLink: string;
	planName?: string;
	validUntil?: string;
	now: Date;
}): DeliveryJob {
	return DeliveryJob.create({
		id: crypto.randomUUID(),
		idempotencyKey: `dm:${input.sourceJob.idempotencyKey}`,
		kind: "send_invite_dm",
		membershipId: input.sourceJob.membershipId,
		userId: input.sourceJob.userId,
		resourceId: input.sourceJob.resourceId,
		payloadJson: JSON.stringify({
			resourceId: input.sourceJob.resourceId,
			inviteLink: input.inviteLink,
			planName: input.planName,
			validUntil: input.validUntil,
		}),
		status: "pending",
		attemptCount: 0,
		maxAttempts: 5,
		nextAttemptAt: input.now,
		fencingToken: 0,
		createdAt: input.now,
		updatedAt: input.now,
	});
}

export function createRevokeAccessJob(input: {
	idempotencyKey: string;
	membershipId: string;
	userId: string;
	resourceId: string;
	reason: string;
	now: Date;
}): DeliveryJob {
	return DeliveryJob.create({
		id: crypto.randomUUID(),
		idempotencyKey: input.idempotencyKey,
		kind: "revoke_access",
		membershipId: input.membershipId,
		userId: input.userId,
		resourceId: input.resourceId,
		payloadJson: JSON.stringify({
			resourceId: input.resourceId,
			reason: input.reason,
		}),
		status: "pending",
		attemptCount: 0,
		maxAttempts: 5,
		nextAttemptAt: input.now,
		fencingToken: 0,
		createdAt: input.now,
		updatedAt: input.now,
	});
}

export function createNotificationDmJob(input: {
	idempotencyKey: string;
	membershipId: string;
	userId: string;
	templateKey: "expiring_soon" | "subscription_expired";
	variables: Record<string, string>;
	now: Date;
}): DeliveryJob {
	return DeliveryJob.create({
		id: crypto.randomUUID(),
		idempotencyKey: input.idempotencyKey,
		kind: "send_notification_dm",
		membershipId: input.membershipId,
		userId: input.userId,
		payloadJson: JSON.stringify({
			templateKey: input.templateKey,
			variables: input.variables,
		}),
		status: "pending",
		attemptCount: 0,
		maxAttempts: 5,
		nextAttemptAt: input.now,
		fencingToken: 0,
		createdAt: input.now,
		updatedAt: input.now,
	});
}
