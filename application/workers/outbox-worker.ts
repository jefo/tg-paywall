import {
	DeliveryJob,
	hasEffectiveAccessTo,
	isNonIdempotentExternalEffect,
	type DeliveryErrorClass,
} from "../../domain";
import type { DeliveryJobDto } from "../paywall.dto";
import { runInTransaction } from "../features/unit-of-work.feature";
import { getCurrentTime } from "../features/clock.feature";
import { TelegramFeature } from "../features/telegram.feature";
import { LoggingFeature } from "../features/logging.feature";
import { getFormattedMessageQuery } from "../queries/get-formatted-message.query";
import { TelegramApiError } from "../errors/telegram-api.error";

export interface OutboxWorkerOptions {
	workerId?: string;
	batchSize?: number;
	leaseDurationMs?: number;
	baseBackoffMs?: number;
	maxBackoffMs?: number;
	/** Deterministic jitter hook in [0, 1); defaults to Math.random */
	jitterFn?: () => number;
	/** Policy for uncertain DM delivery outcomes */
	dmUncertainPolicy?: "at_least_once" | "unknown";
}

export interface OutboxWorkerStepResult {
	recoveredLeases: Array<{ jobId: string; outcome: string }>;
	claimedCount: number;
	processed: Array<{
		jobId: string;
		kind: string;
		outcome: "done" | "retry_wait" | "dead" | "unknown" | "fenced_out";
		error?: string;
	}>;
}

function computeBackoffMs(
	attemptCount: number,
	baseBackoffMs: number,
	maxBackoffMs: number,
	jitterFn: () => number,
): number {
	const exp = Math.min(maxBackoffMs, baseBackoffMs * 2 ** Math.max(0, attemptCount - 1));
	const jitter = Math.floor(exp * 0.25 * jitterFn());
	return exp + jitter;
}

function classifyError(err: unknown): {
	message: string;
	errorClass: DeliveryErrorClass;
	retryAfterSeconds?: number;
} {
	if (err instanceof TelegramApiError) {
		return {
			message: err.message,
			errorClass: err.errorClass,
			retryAfterSeconds: err.retryAfterSeconds,
		};
	}
	const message = err instanceof Error ? err.message : String(err);
	return {
		message,
		errorClass: "transient",
	};
}

/**
 * Processes expired leases and claims + executes a batch of outbox DeliveryJobs.
 *
 * Semantics:
 * - At-least-once delivery with per-job fencing tokens and lease expiry recovery.
 * - Distinguishes lease expiry BEFORE vs AFTER a non-idempotent external call
 *   (issue_invite transitions to 'unknown' instead of blindly creating duplicate links).
 * - Separates invite creation (issue_invite) from DM delivery (send_invite_dm) so
 *   DM retries reuse the already-created inviteLink.
 * - Re-checks effective access across all active memberships before revoke_access.
 */
export const processOutboxBatchCommand = async (
	options: OutboxWorkerOptions = {},
): Promise<OutboxWorkerStepResult> => {
	const workerId = options.workerId ?? `worker-${crypto.randomUUID().slice(0, 8)}`;
	const batchSize = options.batchSize ?? 20;
	const leaseDurationMs = options.leaseDurationMs ?? 30_000;
	const baseBackoffMs = options.baseBackoffMs ?? 1_000;
	const maxBackoffMs = options.maxBackoffMs ?? 60_000;
	const jitterFn = options.jitterFn ?? Math.random;
	const dmUncertainPolicy = options.dmUncertainPolicy ?? "at_least_once";

	const { grantTelegramAccess, revokeTelegramAccess, sendDirectMessage } =
		TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	// 1. Recover expired leases
	const recoveredLeases: Array<{ jobId: string; outcome: string }> = [];
	const expiredJobs = await runInTransaction(async (tx) =>
		tx.deliveryJobs.findExpiredLeases(await getCurrentTime()),
	);

	for (const stale of expiredJobs) {
		const outcome = await runInTransaction(async (tx) => {
			const now = await getCurrentTime();
			const fresh = await tx.deliveryJobs.findJobById(stale.id);
			if (!fresh || fresh.status !== "processing") return null;
			if (!fresh.leaseUntil || fresh.leaseUntil.getTime() > now.getTime()) {
				return null;
			}
			const agg = DeliveryJob.create(fresh);
			agg.actions.handleExpiredLease(now);
			await tx.deliveryJobs.saveJob(agg.props);
			await tx.deliveryJobs.appendAudit({
				id: crypto.randomUUID(),
				jobId: agg.id,
				action:
					agg.props.status === "unknown"
						? "lease_expired_unknown"
						: "lease_expired_requeued",
				actorId: workerId,
				reason: agg.props.lastError,
				createdAt: now,
			});
			return agg.props.status;
		});
		if (outcome) {
			recoveredLeases.push({ jobId: stale.id, outcome });
		}
	}

	// 2. Claim a batch atomically
	const claimedJobs: DeliveryJobDto[] = await runInTransaction(async (tx) => {
		const now = await getCurrentTime();
		const claimed = await tx.deliveryJobs.claimBatch({
			workerId,
			limit: batchSize,
			leaseDurationMs,
			now,
		});
		for (const job of claimed) {
			await tx.deliveryJobs.appendAudit({
				id: crypto.randomUUID(),
				jobId: job.id,
				action: "claimed",
				actorId: workerId,
				detail: `attempt=${job.attemptCount}, fencingToken=${job.fencingToken}`,
				createdAt: now,
			});
		}
		return claimed;
	});

	const processed: OutboxWorkerStepResult["processed"] = [];

	// 3. Execute each claimed job with strict per-job isolation and fencing
	for (const claimed of claimedJobs) {
		const fencingToken = claimed.fencingToken;

		const markExternalStarted = async (): Promise<boolean> => {
			return runInTransaction(async (tx) => {
				const now = await getCurrentTime();
				const fresh = await tx.deliveryJobs.findJobById(claimed.id);
				if (!fresh || fresh.fencingToken !== fencingToken) return false;
				const agg = DeliveryJob.create(fresh);
				agg.actions.markExternalCallStarted(fencingToken, now);
				const ok = await tx.deliveryJobs.updateWithFencing(
					agg.props,
					fencingToken,
				);
				if (ok) {
					await tx.deliveryJobs.appendAudit({
						id: crypto.randomUUID(),
						jobId: agg.id,
						action: "external_call_started",
						actorId: workerId,
						detail: `fencingToken=${fencingToken}`,
						createdAt: now,
					});
				}
				return ok;
			});
		};

		const handleFailure = async (err: unknown) => {
			const classified = classifyError(err);
			const outcome = await runInTransaction(async (tx) => {
				const now = await getCurrentTime();
				const fresh = await tx.deliveryJobs.findJobById(claimed.id);
				if (!fresh || fresh.fencingToken !== fencingToken) {
					return "fenced_out" as const;
				}
				const agg = DeliveryJob.create(fresh);

				const treatUncertainAsUnknown =
					classified.errorClass === "uncertain" &&
					(isNonIdempotentExternalEffect(agg.props.kind) ||
						((agg.props.kind === "send_invite_dm" ||
							agg.props.kind === "send_notification_dm") &&
							dmUncertainPolicy === "unknown"));

				if (treatUncertainAsUnknown) {
					agg.actions.markUnknown(fencingToken, classified.message, now);
				} else if (classified.errorClass === "permanent") {
					agg.actions.markDead(
						fencingToken,
						classified.message,
						"permanent",
						now,
					);
				} else {
					const delayMs =
						classified.retryAfterSeconds !== undefined
							? classified.retryAfterSeconds * 1000
							: computeBackoffMs(
									agg.props.attemptCount,
									baseBackoffMs,
									maxBackoffMs,
									jitterFn,
								);
					agg.actions.scheduleRetry(
						fencingToken,
						classified.message,
						delayMs,
						now,
					);
				}

				const ok = await tx.deliveryJobs.updateWithFencing(
					agg.props,
					fencingToken,
				);
				if (!ok) return "fenced_out" as const;

				const auditAction =
					agg.props.status === "unknown"
						? "marked_unknown"
						: agg.props.status === "dead"
							? "marked_dead"
							: "retry_scheduled";
				await tx.deliveryJobs.appendAudit({
					id: crypto.randomUUID(),
					jobId: agg.id,
					action: auditAction,
					actorId: workerId,
					reason: classified.message,
					detail: `class=${classified.errorClass}, nextAttemptAt=${agg.props.nextAttemptAt.toISOString()}`,
					createdAt: now,
				});

				return agg.props.status as "retry_wait" | "dead" | "unknown";
			});

			await logger({
				level: "warn",
				message: `DeliveryJob ${claimed.id} (${claimed.kind}) -> ${outcome}: ${classified.message}`,
			});

			processed.push({
				jobId: claimed.id,
				kind: claimed.kind,
				outcome,
				error: classified.message,
			});
		};

		try {
			const payload = JSON.parse(claimed.payloadJson) as Record<string, any>;

			if (claimed.kind === "issue_invite") {
				const started = await markExternalStarted();
				if (!started) {
					processed.push({
						jobId: claimed.id,
						kind: claimed.kind,
						outcome: "fenced_out",
					});
					continue;
				}

				const { inviteLink } = await grantTelegramAccess({
					userId: claimed.userId,
					resourceId: claimed.resourceId!,
					inviteName: payload.inviteName,
				});

				const saved = await runInTransaction(async (tx) => {
					const now = await getCurrentTime();
					const fresh = await tx.deliveryJobs.findJobById(claimed.id);
					if (!fresh || fresh.fencingToken !== fencingToken) return false;

					const agg = DeliveryJob.create(fresh);
					agg.actions.markDone(
						fencingToken,
						JSON.stringify({ inviteLink }),
						now,
					);
					const ok = await tx.deliveryJobs.updateWithFencing(
						agg.props,
						fencingToken,
					);
					if (!ok) return false;

					await tx.deliveryJobs.appendAudit({
						id: crypto.randomUUID(),
						jobId: agg.id,
						action: "done",
						actorId: workerId,
						detail: `inviteLink issued for ${claimed.resourceId}`,
						createdAt: now,
					});

					// Chain DM delivery as a separate idempotent job so DM retries NEVER mint a second invite link.
					const dmJob = DeliveryJob.create({
						id: crypto.randomUUID(),
						idempotencyKey: `dm:${claimed.idempotencyKey}`,
						kind: "send_invite_dm",
						membershipId: claimed.membershipId,
						userId: claimed.userId,
						resourceId: claimed.resourceId,
						payloadJson: JSON.stringify({
							resourceId: claimed.resourceId,
							inviteLink,
							planName: payload.planName,
							validUntil: payload.validUntil,
						}),
						status: "pending",
						attemptCount: 0,
						maxAttempts: 5,
						nextAttemptAt: now,
						fencingToken: 0,
						createdAt: now,
						updatedAt: now,
					});
					const enqueued = await tx.deliveryJobs.enqueueIfNew(dmJob.props);
					if (enqueued.inserted) {
						await tx.deliveryJobs.appendAudit({
							id: crypto.randomUUID(),
							jobId: enqueued.job.id,
							action: "created",
							actorId: workerId,
							reason: `Chained from issue_invite ${claimed.id}`,
							createdAt: now,
						});
					}
					return true;
				});

				processed.push({
					jobId: claimed.id,
					kind: claimed.kind,
					outcome: saved ? "done" : "fenced_out",
				});
				continue;
			}

			if (claimed.kind === "send_invite_dm") {
				const started = await markExternalStarted();
				if (!started) {
					processed.push({
						jobId: claimed.id,
						kind: claimed.kind,
						outcome: "fenced_out",
					});
					continue;
				}

				const expiresAt = payload.validUntil
					? new Date(payload.validUntil).toISOString().slice(0, 10)
					: "";
				const html = await getFormattedMessageQuery("payment_confirmed", {
					expiresAt,
				});
				const dmResult = await sendDirectMessage({
					userId: claimed.userId,
					html,
					buttons: [
						{
							text: "➡ Request Channel Access",
							url: String(payload.inviteLink),
						},
					],
				});

				const saved = await runInTransaction(async (tx) => {
					const now = await getCurrentTime();
					const fresh = await tx.deliveryJobs.findJobById(claimed.id);
					if (!fresh || fresh.fencingToken !== fencingToken) return false;
					const agg = DeliveryJob.create(fresh);
					agg.actions.markDone(fencingToken, JSON.stringify(dmResult), now);
					const ok = await tx.deliveryJobs.updateWithFencing(
						agg.props,
						fencingToken,
					);
					if (ok) {
						await tx.deliveryJobs.appendAudit({
							id: crypto.randomUUID(),
							jobId: agg.id,
							action: "done",
							actorId: workerId,
							detail: `DM sent`,
							createdAt: now,
						});
					}
					return ok;
				});

				processed.push({
					jobId: claimed.id,
					kind: claimed.kind,
					outcome: saved ? "done" : "fenced_out",
				});
				continue;
			}

			if (claimed.kind === "revoke_access") {
				// Re-check effective access under lock BEFORE performing destructive Telegram kick!
				const stillHasAccess = await runInTransaction(async (tx) => {
					const now = await getCurrentTime();
					await tx.lockUserResource(claimed.userId, claimed.resourceId!);
					const allMemberships = await tx.memberships.findMembershipsByUserId(
						claimed.userId,
					);
					return hasEffectiveAccessTo(
						allMemberships,
						claimed.userId,
						claimed.resourceId!,
						now,
					);
				});

				if (stillHasAccess) {
					const saved = await runInTransaction(async (tx) => {
						const now = await getCurrentTime();
						const fresh = await tx.deliveryJobs.findJobById(claimed.id);
						if (!fresh || fresh.fencingToken !== fencingToken) return false;
						const agg = DeliveryJob.create(fresh);
						agg.actions.markDone(
							fencingToken,
							JSON.stringify({
								skipped: true,
								reason: "effective_access_active",
							}),
							now,
						);
						const ok = await tx.deliveryJobs.updateWithFencing(
							agg.props,
							fencingToken,
						);
						if (ok) {
							await tx.deliveryJobs.appendAudit({
								id: crypto.randomUUID(),
								jobId: agg.id,
								action: "done",
								actorId: workerId,
								reason: "Skipped kick: user still holds effective access",
								createdAt: now,
							});
						}
						return ok;
					});

					processed.push({
						jobId: claimed.id,
						kind: claimed.kind,
						outcome: saved ? "done" : "fenced_out",
					});
					continue;
				}

				const started = await markExternalStarted();
				if (!started) {
					processed.push({
						jobId: claimed.id,
						kind: claimed.kind,
						outcome: "fenced_out",
					});
					continue;
				}

				await revokeTelegramAccess({
					userId: claimed.userId,
					resourceId: claimed.resourceId!,
				});

				const saved = await runInTransaction(async (tx) => {
					const now = await getCurrentTime();
					const fresh = await tx.deliveryJobs.findJobById(claimed.id);
					if (!fresh || fresh.fencingToken !== fencingToken) return false;
					const agg = DeliveryJob.create(fresh);
					agg.actions.markDone(
						fencingToken,
						JSON.stringify({ revoked: true }),
						now,
					);
					const ok = await tx.deliveryJobs.updateWithFencing(
						agg.props,
						fencingToken,
					);
					if (ok) {
						await tx.deliveryJobs.appendAudit({
							id: crypto.randomUUID(),
							jobId: agg.id,
							action: "done",
							actorId: workerId,
							detail: `Revoked ${claimed.userId} from ${claimed.resourceId}`,
							createdAt: now,
						});
					}
					return ok;
				});

				processed.push({
					jobId: claimed.id,
					kind: claimed.kind,
					outcome: saved ? "done" : "fenced_out",
				});
				continue;
			}

			if (claimed.kind === "send_notification_dm") {
				const started = await markExternalStarted();
				if (!started) {
					processed.push({
						jobId: claimed.id,
						kind: claimed.kind,
						outcome: "fenced_out",
					});
					continue;
				}

				const html = await getFormattedMessageQuery(
					payload.templateKey as
						| "subscription_expired"
						| "expiring_soon"
						| "payment_confirmed"
						| "join_success"
						| "join_declined",
					(payload.variables as Record<string, string>) ?? {},
				);
				const dmResult = await sendDirectMessage({
					userId: claimed.userId,
					html,
				});

				const saved = await runInTransaction(async (tx) => {
					const now = await getCurrentTime();
					const fresh = await tx.deliveryJobs.findJobById(claimed.id);
					if (!fresh || fresh.fencingToken !== fencingToken) return false;
					const agg = DeliveryJob.create(fresh);
					agg.actions.markDone(fencingToken, JSON.stringify(dmResult), now);
					const ok = await tx.deliveryJobs.updateWithFencing(
						agg.props,
						fencingToken,
					);
					if (ok) {
						await tx.deliveryJobs.appendAudit({
							id: crypto.randomUUID(),
							jobId: agg.id,
							action: "done",
							actorId: workerId,
							detail: `Notification ${payload.templateKey} sent`,
							createdAt: now,
						});
					}
					return ok;
				});

				processed.push({
					jobId: claimed.id,
					kind: claimed.kind,
					outcome: saved ? "done" : "fenced_out",
				});
			}
		} catch (err) {
			await handleFailure(err);
		}
	}

	return {
		recoveredLeases,
		claimedCount: claimedJobs.length,
		processed,
	};
};
