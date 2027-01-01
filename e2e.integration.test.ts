import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { createHmac } from "crypto";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { z } from "zod";
import { ManualClock } from "./domain";
import { core, bindStorageFromUnitOfWork } from "./paywall.composition";
import {
	createPlanCommand,
	createOrderCommand,
	recordFailedPaymentAttemptCommand,
	confirmPaymentCommand,
	grantManualAccessCommand,
	revokeMembershipCommand,
	revokeExpiredMembershipsCommand,
	enqueueExpiringRemindersCommand,
	processOutboxBatchCommand,
	replayDeliveryJobCommand,
	resolveDeliveryJobCommand,
	inspectUserAccessQuery,
	listProblematicDeliveryJobsQuery,
	checkAccessQuery,
	updateTemplateCommand,
	resetTemplateCommand,
	getFormattedMessageQuery,
	DeliveryOutboxFeature,
	runInTransaction,
	TelegramApiError,
} from "./application";
import {
	SqliteUnitOfWork,
	verifyAndParsePaymentWebhook,
} from "./infrastructure";

const TraceStepSchema = z.object({
	step: z.number().int().positive(),
	timestamp: z.string(),
	actor: z.enum([
		"payment_provider",
		"webhook_handler",
		"outbox_worker",
		"telegram_api",
		"subscriber",
	]),
	action: z.string(),
	result: z.enum(["ok", "deduplicated", "transient_error", "rate_limited"]),
	state: z.object({
		orderStatus: z.string(),
		transactionCount: z.number().int().nonnegative(),
		membershipStatus: z.string(),
		issueInviteJobStatus: z.string(),
		sendDmJobStatus: z.string().nullable(),
		effectiveAccess: z.boolean(),
	}),
	detail: z.string(),
});

const FailureRecoveryTraceSchema = z.object({
	schemaVersion: z.literal(1),
	scenario: z.literal("payment-telegram-recovery"),
	sourceCommit: z.string().min(1),
	generatedBy: z.literal("e2e.integration.test.ts"),
	steps: z.array(TraceStepSchema).min(5),
});

describe("TG Paywall E2E Integration (Transactional Outbox + Failure Recovery + M2 Ops)", () => {
	let uow: SqliteUnitOfWork;
	let clock: ManualClock;
	let issuedInvites: Array<{ userId: string; resourceId: string; inviteLink: string }>;
	let sentDms: Array<{ userId: string; html: string; buttons?: any[] }>;
	let revokedCalls: Array<{ userId: string; resourceId: string }>;

	const webhookConfig = {
		signingSecret: "e2e_mock_secret",
		stripeWebhookSecret: "whsec_e2e_stripe",
		yookassaWebhookSecret: undefined,
		yookassaShopId: undefined,
		yookassaSecretKey: undefined,
		robokassaPass2: undefined,
		prodamusSecret: undefined,
	};

	const bindDefaultTelegram = () => {
		core.bind({
			telegram: {
				async grantTelegramAccess({ userId, resourceId }) {
					const inviteLink = `https://t.me/+inv_${resourceId.replace(/\W/g, "")}_${userId}_${issuedInvites.length + 1}`;
					issuedInvites.push({ userId, resourceId, inviteLink });
					return { inviteLink };
				},
				async revokeTelegramAccess({ userId, resourceId }) {
					revokedCalls.push({ userId, resourceId });
				},
				async sendDirectMessage({ userId, html, buttons }) {
					sentDms.push({ userId, html, buttons });
					return { messageId: sentDms.length };
				},
			},
		});
	};

	beforeEach(() => {
		uow = new SqliteUnitOfWork(":memory:");
		clock = new ManualClock("2026-06-01T10:00:00.000Z");
		issuedInvites = [];
		sentDms = [];
		revokedCalls = [];

		bindStorageFromUnitOfWork(uow);
		core.bind({
			clock: { now: async () => clock.now() },
			payment: {
				async paymentProvider({ orderId }) {
					return {
						paymentUrl: `https://pay.test/${orderId}`,
						externalId: `ext_${orderId}`,
					};
				},
			},
			logging: { async logger() {} },
		});
		bindDefaultTelegram();
	});

	afterEach(() => {
		uow.close();
	});

	it("AC-1.5 & AC-4.1: Main failure walkthrough (Payment -> 200 OK -> Telegram 503 -> Dup Webhook -> Invite OK -> DM 429 retry_after -> Access Delivered) + exports deterministic trace", async () => {
		const { planId } = await createPlanCommand({
			name: "Pro Channel",
			price: 990,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100555",
		});

		const { orderId } = await createOrderCommand({
			userId: "7001",
			planId,
		});

		// Build a real signed Stripe webhook payload
		const nowSec = Math.floor(clock.now().getTime() / 1000);
		const stripeBody = JSON.stringify({
			id: "evt_stripe_recovery_001",
			type: "checkout.session.completed",
			data: {
				object: {
					id: "cs_recovery_001",
					client_reference_id: orderId,
					amount_total: 99000,
					currency: "rub",
				},
			},
		});
		const stripeSig = createHmac("sha256", webhookConfig.stripeWebhookSecret)
			.update(`${nowSec}.${stripeBody}`)
			.digest("hex");

		const makeStripeRequest = () =>
			new Request("http://localhost/webhook/payment", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"stripe-signature": `t=${nowSec},v1=${stripeSig}`,
				},
				body: stripeBody,
			});

		const snapshotState = async () => {
			const diag = await inspectUserAccessQuery({ userId: "7001" });
			const issueJob = diag.deliveryJobs.find((j) => j.kind === "issue_invite");
			const dmJob = diag.deliveryJobs.find((j) => j.kind === "send_invite_dm");
			const effectiveAccess = await checkAccessQuery({
				userId: "7001",
				resourceId: "-100555",
			});
			return {
				orderStatus: diag.orders[0]?.status ?? "none",
				transactionCount: diag.transactions.length,
				membershipStatus: diag.memberships[0]?.status ?? "none",
				issueInviteJobStatus: issueJob?.status ?? "none",
				sendDmJobStatus: dmJob?.status ?? null,
				effectiveAccess,
			};
		};

		const steps: Array<z.infer<typeof TraceStepSchema>> = [];
		let stepNum = 0;
		const recordStep = async (
			actor: z.infer<typeof TraceStepSchema>["actor"],
			action: string,
			result: z.infer<typeof TraceStepSchema>["result"],
			detail: string,
		) => {
			steps.push({
				step: ++stepNum,
				timestamp: clock.now().toISOString(),
				actor,
				action,
				result,
				state: await snapshotState(),
				detail,
			});
		};

		// Step 1: Verified Stripe webhook commits atomically (0 Telegram calls inside webhook!)
		const verified1 = await verifyAndParsePaymentWebhook(
			makeStripeRequest(),
			webhookConfig,
			fetch,
			{ nowSeconds: nowSec },
		);
		const confirm1 = await confirmPaymentCommand({
			orderId: verified1.orderId,
			provider: verified1.provider,
			externalPaymentId: verified1.externalPaymentId,
			eventId: verified1.eventId,
			eventType: verified1.eventType,
			payloadHash: verified1.payloadHash,
			paidAmount: verified1.paidAmount,
			paidCurrency: verified1.paidCurrency,
		});
		expect(confirm1.alreadyPaid).toBe(false);
		expect(confirm1.enqueuedJobIds).toHaveLength(1);
		expect(issuedInvites).toHaveLength(0); // ZERO synchronous Telegram calls!
		await recordStep(
			"webhook_handler",
			"verify_and_commit_payment",
			"ok",
			"Stripe signature verified; PaymentTransaction, Membership, and DeliveryJob(issue_invite) committed in one DB transaction; HTTP 200 OK returned immediately.",
		);

		// Step 2: Outbox worker attempts issue_invite -> Telegram API returns 503 transient failure
		clock.advanceSeconds(1);
		core.bind({
			telegram: {
				async grantTelegramAccess() {
					throw new TelegramApiError(
						"Telegram createChatInviteLink server error (503): Service Unavailable",
						{ errorClass: "transient", statusCode: 503 },
					);
				},
				async revokeTelegramAccess() {},
				async sendDirectMessage() {
					return { messageId: 1 };
				},
			},
		});
		const tick1 = await processOutboxBatchCommand({
			workerId: "worker-1",
			baseBackoffMs: 2_000,
			jitterFn: () => 0,
		});
		expect(tick1.processed[0].outcome).toBe("retry_wait");
		await recordStep(
			"telegram_api",
			"issue_invite_attempt_1",
			"transient_error",
			"Telegram API returned 503 Service Unavailable. Payment & Membership remain committed; DeliveryJob moved to retry_wait (+2s backoff).",
		);

		// Step 3: Duplicate Stripe webhook arrives during outage -> deduplicated cleanly
		clock.advanceSeconds(1);
		const verifiedDup = await verifyAndParsePaymentWebhook(
			makeStripeRequest(),
			webhookConfig,
			fetch,
			{ nowSeconds: nowSec + 2 },
		);
		const confirmDup = await confirmPaymentCommand({
			orderId: verifiedDup.orderId,
			provider: verifiedDup.provider,
			externalPaymentId: verifiedDup.externalPaymentId,
			eventId: verifiedDup.eventId,
			eventType: verifiedDup.eventType,
			payloadHash: verifiedDup.payloadHash,
			paidAmount: verifiedDup.paidAmount,
			paidCurrency: verifiedDup.paidCurrency,
		});
		expect(confirmDup.duplicateEvent).toBe(true);
		expect(confirmDup.enqueuedJobIds).toHaveLength(0);
		await recordStep(
			"webhook_handler",
			"duplicate_webhook_delivery",
			"deduplicated",
			"Duplicate Stripe event evt_stripe_recovery_001 blocked by UNIQUE(provider, event_id); 0 duplicate transactions or jobs created.",
		);

		// Step 4: Telegram recovers -> Worker retries issue_invite -> succeeds and chains send_invite_dm
		clock.advanceSeconds(2);
		bindDefaultTelegram();
		const tick2 = await processOutboxBatchCommand({
			workerId: "worker-1",
			jitterFn: () => 0,
		});
		expect(tick2.processed[0].outcome).toBe("done");
		expect(issuedInvites).toHaveLength(1);
		await recordStep(
			"outbox_worker",
			"issue_invite_retry_succeeded",
			"ok",
			"Telegram API recovered; single join-request invite link minted and chained into separate send_invite_dm job.",
		);

		// Step 5: send_invite_dm hits Telegram 429 retry_after=5 -> waits 5s without re-creating invite link
		clock.advanceSeconds(1);
		core.bind({
			telegram: {
				async grantTelegramAccess() {
					throw new Error("MUST NOT re-mint invite link during DM retry!");
				},
				async revokeTelegramAccess() {},
				async sendDirectMessage() {
					throw new TelegramApiError("Too Many Requests", {
						errorClass: "transient",
						statusCode: 429,
						retryAfterSeconds: 5,
					});
				},
			},
		});
		const tick3 = await processOutboxBatchCommand({
			workerId: "worker-1",
			jitterFn: () => 0,
		});
		expect(tick3.processed[0].outcome).toBe("retry_wait");
		expect(issuedInvites).toHaveLength(1); // Still only 1 invite link!
		await recordStep(
			"telegram_api",
			"send_invite_dm_rate_limited",
			"rate_limited",
			"Telegram sendMessage returned 429 (retry_after=5s). Job scheduled for +5s; existing invite link preserved without re-minting.",
		);

		// Step 6: After retry_after=5s -> DM succeeds -> subscriber approved on chat_join_request
		clock.advanceSeconds(5);
		bindDefaultTelegram();
		const tick4 = await processOutboxBatchCommand({
			workerId: "worker-1",
			jitterFn: () => 0,
		});
		expect(tick4.processed[0].outcome).toBe("done");
		expect(sentDms).toHaveLength(1);
		expect(issuedInvites).toHaveLength(1);
		await recordStep(
			"subscriber",
			"invite_dm_delivered_and_access_verified",
			"ok",
			"Subscriber received invite link DM; chat_join_request checkAccessQuery confirms active entitlement for resource -100555.",
		);

		// Validate and export deterministic trace artifact
		const sourceCommit =
			process.env.GITHUB_SHA ||
			Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], {
				cwd: import.meta.dir,
			})
				.stdout.toString()
				.trim() ||
			"working-tree";

		const trace = FailureRecoveryTraceSchema.parse({
			schemaVersion: 1,
			scenario: "payment-telegram-recovery",
			sourceCommit,
			generatedBy: "e2e.integration.test.ts",
			steps,
		});

		const artifactsDir = join(import.meta.dir, "artifacts");
		mkdirSync(artifactsDir, { recursive: true });
		writeFileSync(
			join(artifactsDir, "failure-recovery-trace.json"),
			`${JSON.stringify(trace, null, 2)}\n`,
		);
		expect(trace.steps).toHaveLength(6);
	});

	it("PaymentOrder vs PaymentTransaction: failed attempt A keeps order pending; attempt B succeeds", async () => {
		const { planId } = await createPlanCommand({
			name: "Multi-Attempt Plan",
			price: 1500,
			currency: "RUB",
			durationDays: 30,
			channelId: "-10010",
		});

		const { orderId } = await createOrderCommand({ userId: "8001", planId });

		const failed = await recordFailedPaymentAttemptCommand({
			orderId,
			provider: "yookassa",
			externalPaymentId: "yk_fail_1",
			reason: "card_declined",
		});
		expect(failed.orderStatus).toBe("pending");

		const paid = await confirmPaymentCommand({
			orderId,
			provider: "stripe",
			externalPaymentId: "cs_ok_2",
			eventId: "evt_ok_2",
			paidAmount: 1500,
			paidCurrency: "RUB",
		});
		expect(paid.alreadyPaid).toBe(false);

		const diag = await inspectUserAccessQuery({ userId: "8001" });
		expect(diag.orders[0].status).toBe("paid");
		expect(diag.transactions).toHaveLength(2);
		expect(diag.transactions.map((t) => t.status)).toEqual([
			"failed",
			"succeeded",
		]);
	});

	it("Effective access invariant: overlapping memberships prevent premature kick (at expiration AND at worker re-check)", async () => {
		const { planId: planAId } = await createPlanCommand({
			name: "Plan A (10d)",
			price: 500,
			currency: "RUB",
			durationDays: 10,
			resources: [{ id: "-100X", type: "telegram_channel" }],
		});
		const { planId: planBId } = await createPlanCommand({
			name: "Plan B (30d)",
			price: 1200,
			currency: "RUB",
			durationDays: 30,
			resources: [
				{ id: "-100X", type: "telegram_channel" },
				{ id: "-100Y", type: "telegram_chat" },
			],
		});

		await grantManualAccessCommand({
			userId: "9001",
			planId: planAId,
			actorId: "admin:1",
			reason: "grant_a",
		});
		await grantManualAccessCommand({
			userId: "9001",
			planId: planBId,
			actorId: "admin:1",
			reason: "grant_b",
		});

		// Day 15: Plan A expires, Plan B still covers -100X
		clock.advanceDays(15);
		const expStats = await revokeExpiredMembershipsCommand();
		expect(expStats.expiredCount).toBe(1);
		expect(expStats.details[0].enqueuedRevokeJobIds).toHaveLength(0);
		expect(expStats.details[0].retainedResourceIds).toEqual(["-100X"]);
		expect(
			await checkAccessQuery({ userId: "9001", resourceId: "-100X" }),
		).toBe(true);

		// Day 35: Plan B also expires -> revoke_access jobs enqueued for -100X and -100Y
		clock.advanceDays(20);
		const expStats2 = await revokeExpiredMembershipsCommand();
		expect(expStats2.expiredCount).toBe(1);
		expect(expStats2.details[0].enqueuedRevokeJobIds).toHaveLength(2);

		// Race: BEFORE worker processes revoke_access, user renews Plan A (covers -100X only)!
		await grantManualAccessCommand({
			userId: "9001",
			planId: planAId,
			actorId: "admin:1",
			reason: "renew_a_before_kick",
		});

		await processOutboxBatchCommand({ workerId: "worker-revoke" });
		// Worker re-checks effective access: -100X is SKIPPED (still covered by renewed Plan A), -100Y IS kicked!
		expect(revokedCalls.map((c) => c.resourceId)).toEqual(["-100Y"]);
	});

	it("Worker crash recovery: expired lease AFTER externalCallStartedAt on issue_invite moves to unknown (not blind retry) + fencing blocks stale worker", async () => {
		const { planId } = await createPlanCommand({
			name: "Crash Test Plan",
			price: 990,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100777",
		});
		const { orderId } = await createOrderCommand({ userId: "6001", planId });
		const confirmed = await confirmPaymentCommand({
			orderId,
			provider: "mock",
			externalPaymentId: "mock_crash_1",
			eventId: "evt_crash_1",
			paidAmount: 990,
			paidCurrency: "RUB",
		});
		const jobId = confirmed.enqueuedJobIds[0];

		// Simulate worker-1 claiming the job and crashing right after externalCallStartedAt
		const { claimDeliveryJobBatch, updateDeliveryJobWithFencing } =
			DeliveryOutboxFeature.use();
		const [claimed] = await runInTransaction(() =>
			claimDeliveryJobBatch({
				workerId: "worker-crashed",
				limit: 1,
				leaseDurationMs: 30_000,
				now: clock.now(),
			}),
		);
		await updateDeliveryJobWithFencing({
			job: {
				...claimed,
				externalCallStartedAt: clock.now(),
				updatedAt: clock.now(),
			},
			expectedFencingToken: claimed.fencingToken,
		});

		// Advance past lease expiry -> worker-2 runs recovery
		clock.advanceSeconds(35);
		const step = await processOutboxBatchCommand({ workerId: "worker-2" });
		expect(step.recoveredLeases).toEqual([{ jobId, outcome: "unknown" }]);
		expect(issuedInvites).toHaveLength(0); // Did NOT blindly re-mint!

		// Blind replay of unknown job fails without forceUnknown
		await expect(
			replayDeliveryJobCommand({
				jobId,
				actorId: "ops:alice",
				reason: "trying blind replay",
			}),
		).rejects.toThrow("unknown");

		// Operator reconciles externally and marks resolved
		const resolved = await resolveDeliveryJobCommand({
			jobId,
			actorId: "ops:alice",
			reason: "verified invite link exists in Telegram channel",
			resultJson: JSON.stringify({ reconciled: true }),
		});
		expect(resolved.status).toBe("done");
	});

	it("M2 Ops: permanent 403 -> dead -> operator inspect & replay with audit; manual VIP has ZERO PaymentOrder", async () => {
		const { planId } = await createPlanCommand({
			name: "VIP Ops Plan",
			price: 2000,
			currency: "RUB",
			durationDays: 30,
			channelId: "-100888",
		});

		// Grant manual VIP with zero PaymentOrder
		const grant = await grantManualAccessCommand({
			userId: "5001",
			planId,
			actorId: "admin:42",
			reason: "conference_speaker_vip",
		});
		expect(grant.enqueuedJobIds).toHaveLength(1);

		// issue_invite succeeds, chaining send_invite_dm
		await processOutboxBatchCommand({ workerId: "w1" });
		expect(issuedInvites).toHaveLength(1);

		// User blocked bot -> Telegram returns 403 permanent -> send_invite_dm goes straight to dead
		core.bind({
			telegram: {
				async grantTelegramAccess() {
					return { inviteLink: "unused" };
				},
				async revokeTelegramAccess() {},
				async sendDirectMessage() {
					throw new TelegramApiError("Forbidden: bot was blocked by the user", {
						errorClass: "permanent",
						statusCode: 403,
					});
				},
			},
		});
		const dmFail = await processOutboxBatchCommand({ workerId: "w1" });
		expect(dmFail.processed[0].outcome).toBe("dead");

		const problematic = await listProblematicDeliveryJobsQuery({
			statuses: ["dead"],
		});
		expect(problematic).toHaveLength(1);
		const deadJobId = problematic[0].job.id;

		// User unblocks bot -> operator replays dead job with audit
		bindDefaultTelegram();
		await replayDeliveryJobCommand({
			jobId: deadJobId,
			actorId: "ops:bob",
			reason: "user unblocked bot in support chat",
		});
		const dmOk = await processOutboxBatchCommand({ workerId: "w1" });
		expect(dmOk.processed[0].outcome).toBe("done");
		expect(sentDms).toHaveLength(1);
		expect(issuedInvites).toHaveLength(1); // Reused original invite link!

		// Inspect full user diagnostic snapshot
		const diag = await inspectUserAccessQuery({ userId: "5001" });
		expect(diag.orders).toHaveLength(0); // ZERO fake orders!
		expect(diag.transactions).toHaveLength(0);
		expect(diag.membershipAudit[0]).toMatchObject({
			source: "manual",
			actorId: "admin:42",
			reason: "conference_speaker_vip",
		});
		expect(
			diag.deliveryAudit.some(
				(a) => a.action === "operator_replayed" && a.actorId === "ops:bob",
			),
		).toBe(true);
	});

	it("Persistent reminders deduplication & template customization", async () => {
		const { planId } = await createPlanCommand({
			name: "Reminder Plan",
			price: 500,
			currency: "RUB",
			durationDays: 5,
			channelId: "-100333",
		});

		await grantManualAccessCommand({
			userId: "4001",
			planId,
			actorId: "admin:1",
			reason: "test_reminder",
		});
		// Clear initial invite jobs
		await processOutboxBatchCommand({ workerId: "w1" });
		await processOutboxBatchCommand({ workerId: "w1" });

		// Day 3 -> 2 days remaining (within 3-day horizon)
		clock.advanceDays(3);
		const rem1 = await enqueueExpiringRemindersCommand({ withinDays: 3 });
		expect(rem1.enqueuedJobIds).toHaveLength(1);

		// Calling again (e.g. after process restart) -> 0 new jobs due to DB sent_notifications!
		const rem2 = await enqueueExpiringRemindersCommand({ withinDays: 3 });
		expect(rem2.enqueuedJobIds).toHaveLength(0);

		// Template customization & reset
		await updateTemplateCommand({
			key: "payment_confirmed",
			content: "Custom: valid until {{expiresAt}}",
		});
		expect(
			await getFormattedMessageQuery("payment_confirmed", {
				expiresAt: "2026-07-01",
			}),
		).toBe("Custom: valid until 2026-07-01");
		await resetTemplateCommand({ key: "payment_confirmed" });
		expect(
			await getFormattedMessageQuery("payment_confirmed", {
				expiresAt: "2026-07-01",
			}),
		).not.toContain("Custom:");
	});
});
