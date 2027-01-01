import {
	DeliveryJob,
	hasEffectiveAccessTo,
	applyDeliveryFailurePolicy,
	createFollowUpInviteDmJob,
	type DeliveryErrorClass,
} from "../../domain";
import type { DeliveryJobDto } from "../paywall.dto";
import {
	TransactionFeature,
	runInTransaction,
} from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { MembershipFeature } from "../features/membership.feature";
import { DeliveryOutboxFeature } from "../features/delivery-outbox.feature";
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
	jitterFn?: () => number;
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

function extractErrorDetails(err: unknown): {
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
	return {
		message: err instanceof Error ? err.message : String(err),
		errorClass: "transient",
	};
}

/**
 * Pure orchestration worker: coordinates SotaJS ports (Transaction, DeliveryOutbox,
 * Membership, Telegram) while delegating all FSM transitions, failure policies,
 * backoff calculations, and job construction to domain/.
 */
export const processOutboxBatchCommand = async (
	options: OutboxWorkerOptions = {},
): Promise<OutboxWorkerStepResult> => {
	const workerId =
		options.workerId ?? `worker-${crypto.randomUUID().slice(0, 8)}`;
	const batchSize = options.batchSize ?? 20;
	const leaseDurationMs = options.leaseDurationMs ?? 30_000;
	const failurePolicy = {
		baseBackoffMs: options.baseBackoffMs ?? 1_000,
		maxBackoffMs: options.maxBackoffMs ?? 60_000,
		jitterFn: options.jitterFn ?? Math.random,
		dmUncertainPolicy: options.dmUncertainPolicy ?? ("at_least_once" as const),
	};

	const { lockUserResource } = TransactionFeature.use();
	const { findMembershipsByUserId } = MembershipFeature.use();
	const {
		findExpiredDeliveryLeases,
		findDeliveryJobById,
		saveDeliveryJob,
		claimDeliveryJobBatch,
		updateDeliveryJobWithFencing,
		enqueueDeliveryJobIfNew,
		appendDeliveryJobAudit,
	} = DeliveryOutboxFeature.use();
	const { grantTelegramAccess, revokeTelegramAccess, sendDirectMessage } =
		TelegramFeature.use();
	const { logger } = LoggingFeature.use();

	// 1. Recover expired leases
	const recoveredLeases: Array<{ jobId: string; outcome: string }> = [];
	const expiredJobs = await findExpiredDeliveryLeases({
		now: await getCurrentTime(),
	});

	for (const stale of expiredJobs) {
		const outcome = await runInTransaction(async () => {
			const now = await getCurrentTime();
			const fresh = await findDeliveryJobById({ id: stale.id });
			if (!fresh || fresh.status !== "processing") return null;
			if (!fresh.leaseUntil || fresh.leaseUntil.getTime() > now.getTime()) {
				return null;
			}
			const agg = DeliveryJob.create(fresh);
			agg.actions.handleExpiredLease(now);
			await saveDeliveryJob({ job: agg.props });
			await appendDeliveryJobAudit({
				entry: {
					id: crypto.randomUUID(),
					jobId: agg.id,
					action:
						agg.props.status === "unknown"
							? "lease_expired_unknown"
							: "lease_expired_requeued",
					actorId: workerId,
					reason: agg.props.lastError,
					createdAt: now,
				},
			});
			return agg.props.status;
		});
		if (outcome) {
			recoveredLeases.push({ jobId: stale.id, outcome });
		}
	}

	// 2. Claim batch atomically
	const claimedJobs: DeliveryJobDto[] = await runInTransaction(async () => {
		const now = await getCurrentTime();
		const claimed = await claimDeliveryJobBatch({
			workerId,
			limit: batchSize,
			leaseDurationMs,
			now,
		});
		for (const job of claimed) {
			await appendDeliveryJobAudit({
				entry: {
					id: crypto.randomUUID(),
					jobId: job.id,
					action: "claimed",
					actorId: workerId,
					detail: `attempt=${job.attemptCount}, fencingToken=${job.fencingToken}`,
					createdAt: now,
				},
			});
		}
		return claimed;
	});

	const processed: OutboxWorkerStepResult["processed"] = [];

	// 3. Execute each claimed job with fencing & per-job isolation
	for (const claimed of claimedJobs) {
		const fencingToken = claimed.fencingToken;

		const markExternalStarted = async (): Promise<boolean> => {
			return runInTransaction(async () => {
				const now = await getCurrentTime();
				const fresh = await findDeliveryJobById({ id: claimed.id });
				if (!fresh || fresh.fencingToken !== fencingToken) return false;
				const agg = DeliveryJob.create(fresh);
				agg.actions.markExternalCallStarted(fencingToken, now);
				const ok = await updateDeliveryJobWithFencing({
					job: agg.props,
					expectedFencingToken: fencingToken,
				});
				if (ok) {
					await appendDeliveryJobAudit({
						entry: {
							id: crypto.randomUUID(),
							jobId: agg.id,
							action: "external_call_started",
							actorId: workerId,
							detail: `fencingToken=${fencingToken}`,
							createdAt: now,
						},
					});
				}
				return ok;
			});
		};

		const handleFailure = async (err: unknown) => {
			const details = extractErrorDetails(err);
			const outcome = await runInTransaction(async () => {
				const now = await getCurrentTime();
				const fresh = await findDeliveryJobById({ id: claimed.id });
				if (!fresh || fresh.fencingToken !== fencingToken) {
					return "fenced_out" as const;
				}
				const agg = DeliveryJob.create(fresh);
				const nextStatus = applyDeliveryFailurePolicy(
					agg,
					{
						fencingToken,
						errorClass: details.errorClass,
						message: details.message,
						retryAfterSeconds: details.retryAfterSeconds,
						now,
					},
					failurePolicy,
				);

				const ok = await updateDeliveryJobWithFencing({
					job: agg.props,
					expectedFencingToken: fencingToken,
				});
				if (!ok) return "fenced_out" as const;

				const auditAction =
					nextStatus === "unknown"
						? "marked_unknown"
						: nextStatus === "dead"
							? "marked_dead"
							: "retry_scheduled";
				await appendDeliveryJobAudit({
					entry: {
						id: crypto.randomUUID(),
						jobId: agg.id,
						action: auditAction,
						actorId: workerId,
						reason: details.message,
						detail: `class=${details.errorClass}, nextAttemptAt=${agg.props.nextAttemptAt.toISOString()}`,
						createdAt: now,
					},
				});

				return nextStatus;
			});

			await logger({
				level: "warn",
				message: `DeliveryJob ${claimed.id} (${claimed.kind}) -> ${outcome}: ${details.message}`,
			});

			processed.push({
				jobId: claimed.id,
				kind: claimed.kind,
				outcome,
				error: details.message,
			});
		};

		try {
			const payload = JSON.parse(claimed.payloadJson) as Record<string, any>;

			if (claimed.kind === "issue_invite") {
				if (!(await markExternalStarted())) {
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

				const saved = await runInTransaction(async () => {
					const now = await getCurrentTime();
					const fresh = await findDeliveryJobById({ id: claimed.id });
					if (!fresh || fresh.fencingToken !== fencingToken) return false;

					const agg = DeliveryJob.create(fresh);
					agg.actions.markDone(
						fencingToken,
						JSON.stringify({ inviteLink }),
						now,
					);
					const ok = await updateDeliveryJobWithFencing({
						job: agg.props,
						expectedFencingToken: fencingToken,
					});
					if (!ok) return false;

					await appendDeliveryJobAudit({
						entry: {
							id: crypto.randomUUID(),
							jobId: agg.id,
							action: "done",
							actorId: workerId,
							detail: `inviteLink issued for ${claimed.resourceId}`,
							createdAt: now,
						},
					});

					const dmJob = createFollowUpInviteDmJob({
						sourceJob: claimed,
						inviteLink,
						planName: payload.planName,
						validUntil: payload.validUntil,
						now,
					});
					const enqueued = await enqueueDeliveryJobIfNew({ job: dmJob.props });
					if (enqueued.inserted) {
						await appendDeliveryJobAudit({
							entry: {
								id: crypto.randomUUID(),
								jobId: enqueued.job.id,
								action: "created",
								actorId: workerId,
								reason: `Chained from issue_invite ${claimed.id}`,
								createdAt: now,
							},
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
				if (!(await markExternalStarted())) {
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

				const saved = await runInTransaction(async () => {
					const now = await getCurrentTime();
					const fresh = await findDeliveryJobById({ id: claimed.id });
					if (!fresh || fresh.fencingToken !== fencingToken) return false;
					const agg = DeliveryJob.create(fresh);
					agg.actions.markDone(fencingToken, JSON.stringify(dmResult), now);
					const ok = await updateDeliveryJobWithFencing({
						job: agg.props,
						expectedFencingToken: fencingToken,
					});
					if (ok) {
						await appendDeliveryJobAudit({
							entry: {
								id: crypto.randomUUID(),
								jobId: agg.id,
								action: "done",
								actorId: workerId,
								detail: "DM sent",
								createdAt: now,
							},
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
				const stillHasAccess = await runInTransaction(async () => {
					const now = await getCurrentTime();
					await lockUserResource({
						userId: claimed.userId,
						resourceId: claimed.resourceId!,
					});
					const allMemberships = await findMembershipsByUserId({
						userId: claimed.userId,
					});
					return hasEffectiveAccessTo(
						allMemberships,
						claimed.userId,
						claimed.resourceId!,
						now,
					);
				});

				if (stillHasAccess) {
					const saved = await runInTransaction(async () => {
						const now = await getCurrentTime();
						const fresh = await findDeliveryJobById({ id: claimed.id });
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
						const ok = await updateDeliveryJobWithFencing({
							job: agg.props,
							expectedFencingToken: fencingToken,
						});
						if (ok) {
							await appendDeliveryJobAudit({
								entry: {
									id: crypto.randomUUID(),
									jobId: agg.id,
									action: "done",
									actorId: workerId,
									reason: "Skipped kick: user still holds effective access",
									createdAt: now,
								},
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

				if (!(await markExternalStarted())) {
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

				const saved = await runInTransaction(async () => {
					const now = await getCurrentTime();
					const fresh = await findDeliveryJobById({ id: claimed.id });
					if (!fresh || fresh.fencingToken !== fencingToken) return false;
					const agg = DeliveryJob.create(fresh);
					agg.actions.markDone(
						fencingToken,
						JSON.stringify({ revoked: true }),
						now,
					);
					const ok = await updateDeliveryJobWithFencing({
						job: agg.props,
						expectedFencingToken: fencingToken,
					});
					if (ok) {
						await appendDeliveryJobAudit({
							entry: {
								id: crypto.randomUUID(),
								jobId: agg.id,
								action: "done",
								actorId: workerId,
								detail: `Revoked ${claimed.userId} from ${claimed.resourceId}`,
								createdAt: now,
							},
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
				if (!(await markExternalStarted())) {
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

				const saved = await runInTransaction(async () => {
					const now = await getCurrentTime();
					const fresh = await findDeliveryJobById({ id: claimed.id });
					if (!fresh || fresh.fencingToken !== fencingToken) return false;
					const agg = DeliveryJob.create(fresh);
					agg.actions.markDone(fencingToken, JSON.stringify(dmResult), now);
					const ok = await updateDeliveryJobWithFencing({
						job: agg.props,
						expectedFencingToken: fencingToken,
					});
					if (ok) {
						await appendDeliveryJobAudit({
							entry: {
								id: crypto.randomUUID(),
								jobId: agg.id,
								action: "done",
								actorId: workerId,
								detail: `Notification ${payload.templateKey} sent`,
								createdAt: now,
							},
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
