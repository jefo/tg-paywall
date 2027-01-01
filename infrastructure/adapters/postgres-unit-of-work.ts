import { AsyncLocalStorage } from "async_hooks";
import { Pool, type PoolClient } from "pg";
import type { StorageFeatureBindings } from "./sqlite-unit-of-work";
import type {
	PlanDto,
	PaymentOrderDto,
	PaymentTransactionDto,
	ProcessedWebhookEventDto,
	MembershipDto,
	MembershipAuditEntryDto,
	DeliveryJobDto,
	DeliveryJobAuditEntryDto,
	ResourceRefDto,
} from "../../application/paywall.dto";

/**
 * PostgreSQL storage adapter implementing all SotaJS storage features.
 * Uses AsyncLocalStorage<PoolClient> so every Feature.use() call inside
 * runInTransaction() shares one BEGIN/COMMIT/ROLLBACK connection.
 *
 * - lockUserResource uses pg_advisory_xact_lock.
 * - claimDeliveryJobBatch uses SELECT ... FOR UPDATE SKIP LOCKED.
 */
export class PostgresUnitOfWork {
	public readonly pool: Pool;
	private initialized: Promise<void>;
	private readonly txClientStorage = new AsyncLocalStorage<PoolClient>();

	constructor(connectionStringOrPool: string | Pool) {
		if (typeof connectionStringOrPool === "string") {
			this.pool = new Pool({
				connectionString: connectionStringOrPool,
				max: 15,
			});
		} else {
			this.pool = connectionStringOrPool;
		}
		this.initialized = this.initSchema();
	}

	async ensureInitialized(): Promise<void> {
		await this.initialized;
	}

	private async initSchema(): Promise<void> {
		const client = await this.pool.connect();
		try {
			await client.query(`
				CREATE TABLE IF NOT EXISTS plans (
					id TEXT PRIMARY KEY,
					name TEXT NOT NULL UNIQUE,
					price_amount DOUBLE PRECISION NOT NULL,
					price_currency TEXT NOT NULL,
					duration_days INTEGER NOT NULL,
					resources_json TEXT NOT NULL,
					version INTEGER NOT NULL DEFAULT 1,
					created_at TIMESTAMPTZ NOT NULL,
					updated_at TIMESTAMPTZ NOT NULL
				);

				CREATE TABLE IF NOT EXISTS payment_orders (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL,
					plan_id TEXT NOT NULL,
					amount DOUBLE PRECISION NOT NULL,
					currency TEXT NOT NULL,
					status TEXT NOT NULL,
					paid_transaction_id TEXT,
					membership_id TEXT,
					created_at TIMESTAMPTZ NOT NULL,
					updated_at TIMESTAMPTZ NOT NULL
				);

				CREATE TABLE IF NOT EXISTS payment_transactions (
					id TEXT PRIMARY KEY,
					order_id TEXT NOT NULL,
					provider TEXT NOT NULL,
					external_payment_id TEXT NOT NULL,
					amount DOUBLE PRECISION NOT NULL,
					currency TEXT NOT NULL,
					status TEXT NOT NULL,
					failure_reason TEXT,
					confirmed_at TIMESTAMPTZ,
					created_at TIMESTAMPTZ NOT NULL,
					updated_at TIMESTAMPTZ NOT NULL,
					UNIQUE(provider, external_payment_id)
				);

				CREATE TABLE IF NOT EXISTS processed_webhook_events (
					provider TEXT NOT NULL,
					event_id TEXT NOT NULL,
					event_type TEXT NOT NULL,
					payload_hash TEXT NOT NULL,
					received_at TIMESTAMPTZ NOT NULL,
					processed_at TIMESTAMPTZ,
					payment_transaction_id TEXT,
					PRIMARY KEY (provider, event_id)
				);

				CREATE TABLE IF NOT EXISTS memberships (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL,
					plan_id TEXT NOT NULL,
					plan_version INTEGER NOT NULL DEFAULT 1,
					resources_json TEXT NOT NULL,
					status TEXT NOT NULL,
					valid_until TIMESTAMPTZ NOT NULL,
					revoke_reason TEXT,
					created_at TIMESTAMPTZ NOT NULL,
					updated_at TIMESTAMPTZ NOT NULL,
					UNIQUE(user_id, plan_id)
				);

				CREATE TABLE IF NOT EXISTS membership_audit_log (
					id TEXT PRIMARY KEY,
					membership_id TEXT NOT NULL,
					user_id TEXT NOT NULL,
					source TEXT NOT NULL,
					actor_id TEXT NOT NULL,
					reason TEXT NOT NULL,
					previous_valid_until TIMESTAMPTZ,
					new_valid_until TIMESTAMPTZ,
					created_at TIMESTAMPTZ NOT NULL
				);

				CREATE TABLE IF NOT EXISTS delivery_jobs (
					id TEXT PRIMARY KEY,
					idempotency_key TEXT NOT NULL UNIQUE,
					kind TEXT NOT NULL,
					membership_id TEXT NOT NULL,
					user_id TEXT NOT NULL,
					resource_id TEXT,
					payload_json TEXT NOT NULL,
					result_json TEXT,
					status TEXT NOT NULL,
					attempt_count INTEGER NOT NULL DEFAULT 0,
					max_attempts INTEGER NOT NULL DEFAULT 5,
					next_attempt_at TIMESTAMPTZ NOT NULL,
					lease_owner TEXT,
					lease_until TIMESTAMPTZ,
					fencing_token INTEGER NOT NULL DEFAULT 0,
					external_call_started_at TIMESTAMPTZ,
					last_error TEXT,
					error_class TEXT,
					created_at TIMESTAMPTZ NOT NULL,
					updated_at TIMESTAMPTZ NOT NULL
				);

				CREATE INDEX IF NOT EXISTS idx_delivery_jobs_claim
					ON delivery_jobs (status, next_attempt_at, created_at);

				CREATE TABLE IF NOT EXISTS delivery_job_audit_log (
					id TEXT PRIMARY KEY,
					job_id TEXT NOT NULL,
					action TEXT NOT NULL,
					actor_id TEXT NOT NULL,
					reason TEXT,
					detail TEXT,
					created_at TIMESTAMPTZ NOT NULL
				);

				CREATE TABLE IF NOT EXISTS sent_notifications (
					membership_id TEXT NOT NULL,
					kind TEXT NOT NULL,
					bucket TEXT NOT NULL,
					sent_at TIMESTAMPTZ NOT NULL,
					PRIMARY KEY (membership_id, kind, bucket)
				);

				CREATE TABLE IF NOT EXISTS message_templates (
					key TEXT PRIMARY KEY,
					content TEXT NOT NULL,
					updated_at TIMESTAMPTZ NOT NULL
				);
			`);
		} finally {
			client.release();
		}
	}

	private async query<R = any>(text: string, values?: any[]) {
		await this.ensureInitialized();
		const txClient = this.txClientStorage.getStore();
		if (txClient) {
			return txClient.query<R>(text, values);
		}
		return this.pool.query<R>(text, values);
	}

	async runInTransaction<T>(operation: () => Promise<T>): Promise<T> {
		if (this.txClientStorage.getStore()) {
			return operation();
		}
		await this.ensureInitialized();
		const client = await this.pool.connect();
		try {
			await client.query("BEGIN");
			const result = await this.txClientStorage.run(client, operation);
			await client.query("COMMIT");
			return result;
		} catch (err) {
			try {
				await client.query("ROLLBACK");
			} catch {
				// ignore rollback error
			}
			throw err;
		} finally {
			client.release();
		}
	}

	async truncateAll(): Promise<void> {
		await this.ensureInitialized();
		await this.pool.query(`
			TRUNCATE TABLE
				delivery_job_audit_log,
				delivery_jobs,
				sent_notifications,
				membership_audit_log,
				memberships,
				processed_webhook_events,
				payment_transactions,
				payment_orders,
				plans,
				message_templates
		`);
	}

	async close(): Promise<void> {
		await this.pool.end();
	}

	toFeatureBindings(): StorageFeatureBindings {
		const mapPlan = (row: any): PlanDto => ({
			id: row.id,
			name: row.name,
			price: { amount: Number(row.price_amount), currency: row.price_currency },
			durationDays: Number(row.duration_days),
			resources: JSON.parse(row.resources_json) as ResourceRefDto[],
			version: Number(row.version ?? 1),
			createdAt: new Date(row.created_at),
			updatedAt: new Date(row.updated_at),
		});

		const mapOrder = (row: any): PaymentOrderDto => ({
			id: row.id,
			userId: row.user_id,
			planId: row.plan_id,
			money: { amount: Number(row.amount), currency: row.currency },
			status: row.status,
			paidTransactionId: row.paid_transaction_id || undefined,
			membershipId: row.membership_id || undefined,
			createdAt: new Date(row.created_at),
			updatedAt: new Date(row.updated_at),
		});

		const mapTransaction = (row: any): PaymentTransactionDto => ({
			id: row.id,
			orderId: row.order_id,
			provider: row.provider,
			externalPaymentId: row.external_payment_id,
			money: { amount: Number(row.amount), currency: row.currency },
			status: row.status,
			failureReason: row.failure_reason || undefined,
			confirmedAt: row.confirmed_at ? new Date(row.confirmed_at) : undefined,
			createdAt: new Date(row.created_at),
			updatedAt: new Date(row.updated_at),
		});

		const mapWebhook = (row: any): ProcessedWebhookEventDto => ({
			provider: row.provider,
			eventId: row.event_id,
			eventType: row.event_type,
			payloadHash: row.payload_hash,
			receivedAt: new Date(row.received_at),
			processedAt: row.processed_at ? new Date(row.processed_at) : undefined,
			paymentTransactionId: row.payment_transaction_id || undefined,
		});

		const mapMembership = (row: any): MembershipDto => ({
			id: row.id,
			userId: row.user_id,
			planId: row.plan_id,
			planVersion: Number(row.plan_version ?? 1),
			resources: JSON.parse(row.resources_json) as ResourceRefDto[],
			status: row.status,
			validUntil: new Date(row.valid_until),
			revokeReason: row.revoke_reason || undefined,
			createdAt: new Date(row.created_at),
			updatedAt: new Date(row.updated_at),
		});

		const mapMembershipAudit = (row: any): MembershipAuditEntryDto => ({
			id: row.id,
			membershipId: row.membership_id,
			userId: row.user_id,
			source: row.source,
			actorId: row.actor_id,
			reason: row.reason,
			previousValidUntil: row.previous_valid_until
				? new Date(row.previous_valid_until)
				: undefined,
			newValidUntil: row.new_valid_until
				? new Date(row.new_valid_until)
				: undefined,
			createdAt: new Date(row.created_at),
		});

		const mapJob = (row: any): DeliveryJobDto => ({
			id: row.id,
			idempotencyKey: row.idempotency_key,
			kind: row.kind,
			membershipId: row.membership_id,
			userId: row.user_id,
			resourceId: row.resource_id || undefined,
			payloadJson: row.payload_json,
			resultJson: row.result_json || undefined,
			status: row.status,
			attemptCount: Number(row.attempt_count),
			maxAttempts: Number(row.max_attempts),
			nextAttemptAt: new Date(row.next_attempt_at),
			leaseOwner: row.lease_owner || undefined,
			leaseUntil: row.lease_until ? new Date(row.lease_until) : undefined,
			fencingToken: Number(row.fencing_token),
			externalCallStartedAt: row.external_call_started_at
				? new Date(row.external_call_started_at)
				: undefined,
			lastError: row.last_error || undefined,
			errorClass: row.error_class || undefined,
			createdAt: new Date(row.created_at),
			updatedAt: new Date(row.updated_at),
		});

		const mapJobAudit = (row: any): DeliveryJobAuditEntryDto => ({
			id: row.id,
			jobId: row.job_id,
			action: row.action,
			actorId: row.actor_id,
			reason: row.reason || undefined,
			detail: row.detail || undefined,
			createdAt: new Date(row.created_at),
		});

		const findTransactionByExternalId = async ({
			provider,
			externalPaymentId,
		}: {
			provider: string;
			externalPaymentId: string;
		}) => {
			const res = await this.query(
				"SELECT * FROM payment_transactions WHERE provider = $1 AND external_payment_id = $2",
				[provider, externalPaymentId],
			);
			return res.rows[0] ? mapTransaction(res.rows[0]) : null;
		};

		const findWebhookEvent = async ({
			provider,
			eventId,
		}: {
			provider: string;
			eventId: string;
		}) => {
			const res = await this.query(
				"SELECT * FROM processed_webhook_events WHERE provider = $1 AND event_id = $2",
				[provider, eventId],
			);
			return res.rows[0] ? mapWebhook(res.rows[0]) : null;
		};

		const findDeliveryJobByIdempotencyKey = async ({ key }: { key: string }) => {
			const res = await this.query(
				"SELECT * FROM delivery_jobs WHERE idempotency_key = $1",
				[key],
			);
			return res.rows[0] ? mapJob(res.rows[0]) : null;
		};

		const saveOrder = async ({ order }: { order: PaymentOrderDto }) => {
			await this.query(
				`
				INSERT INTO payment_orders (id, user_id, plan_id, amount, currency, status, paid_transaction_id, membership_id, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
				ON CONFLICT (id) DO UPDATE SET
					status = EXCLUDED.status,
					paid_transaction_id = EXCLUDED.paid_transaction_id,
					membership_id = EXCLUDED.membership_id,
					updated_at = EXCLUDED.updated_at
			`,
				[
					order.id,
					order.userId,
					order.planId,
					order.money.amount,
					order.money.currency,
					order.status,
					order.paidTransactionId ?? null,
					order.membershipId ?? null,
					order.createdAt.toISOString(),
					order.updatedAt.toISOString(),
				],
			);
		};

		const saveMembership = async ({
			membership,
		}: {
			membership: MembershipDto;
		}) => {
			await this.query(
				`
				INSERT INTO memberships (id, user_id, plan_id, plan_version, resources_json, status, valid_until, revoke_reason, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
				ON CONFLICT (id) DO UPDATE SET
					plan_version = EXCLUDED.plan_version,
					resources_json = EXCLUDED.resources_json,
					status = EXCLUDED.status,
					valid_until = EXCLUDED.valid_until,
					revoke_reason = EXCLUDED.revoke_reason,
					updated_at = EXCLUDED.updated_at
			`,
				[
					membership.id,
					membership.userId,
					membership.planId,
					membership.planVersion,
					JSON.stringify(membership.resources),
					membership.status,
					membership.validUntil.toISOString(),
					membership.revokeReason ?? null,
					membership.createdAt.toISOString(),
					membership.updatedAt.toISOString(),
				],
			);
		};

		return {
			transaction: {
				runInTransaction: (operation) => this.runInTransaction(operation),
				lockUserResource: async ({ userId, resourceId }) => {
					await this.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
						`${userId}:${resourceId}`,
					]);
				},
			},
			plans: {
				savePlan: async ({ plan }) => {
					await this.query(
						`
						INSERT INTO plans (id, name, price_amount, price_currency, duration_days, resources_json, version, created_at, updated_at)
						VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
						ON CONFLICT (id) DO UPDATE SET
							name = EXCLUDED.name,
							price_amount = EXCLUDED.price_amount,
							price_currency = EXCLUDED.price_currency,
							duration_days = EXCLUDED.duration_days,
							resources_json = EXCLUDED.resources_json,
							version = EXCLUDED.version,
							updated_at = EXCLUDED.updated_at
					`,
						[
							plan.id,
							plan.name,
							plan.price.amount,
							plan.price.currency,
							plan.durationDays,
							JSON.stringify(plan.resources),
							plan.version,
							plan.createdAt.toISOString(),
							plan.updatedAt.toISOString(),
						],
					);
				},
				findPlanById: async ({ id }) => {
					const res = await this.query("SELECT * FROM plans WHERE id = $1", [
						id,
					]);
					return res.rows[0] ? mapPlan(res.rows[0]) : null;
				},
				findPlanByName: async ({ name }) => {
					const res = await this.query("SELECT * FROM plans WHERE name = $1", [
						name,
					]);
					return res.rows[0] ? mapPlan(res.rows[0]) : null;
				},
				listPlans: async () => {
					const res = await this.query(
						"SELECT * FROM plans ORDER BY created_at DESC",
					);
					return res.rows.map(mapPlan);
				},
			},
			billing: {
				saveOrder,
				updateOrder: saveOrder,
				findOrderById: async ({ id }) => {
					const res = await this.query(
						"SELECT * FROM payment_orders WHERE id = $1",
						[id],
					);
					return res.rows[0] ? mapOrder(res.rows[0]) : null;
				},
				findOrdersByUserId: async ({ userId }) => {
					const res = await this.query(
						"SELECT * FROM payment_orders WHERE user_id = $1 ORDER BY created_at DESC",
						[userId],
					);
					return res.rows.map(mapOrder);
				},
				insertOrFindTransactionByExternalId: async ({ transaction }) => {
					const res = await this.query(
						`
						INSERT INTO payment_transactions
						(id, order_id, provider, external_payment_id, amount, currency, status, failure_reason, confirmed_at, created_at, updated_at)
						VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
						ON CONFLICT (provider, external_payment_id) DO NOTHING
						RETURNING *
					`,
						[
							transaction.id,
							transaction.orderId,
							transaction.provider,
							transaction.externalPaymentId,
							transaction.money.amount,
							transaction.money.currency,
							transaction.status,
							transaction.failureReason ?? null,
							transaction.confirmedAt
								? transaction.confirmedAt.toISOString()
								: null,
							transaction.createdAt.toISOString(),
							transaction.updatedAt.toISOString(),
						],
					);
					if (res.rows[0]) {
						return { inserted: true, transaction: mapTransaction(res.rows[0]) };
					}
					const existing = await findTransactionByExternalId({
						provider: transaction.provider,
						externalPaymentId: transaction.externalPaymentId,
					});
					if (!existing) {
						throw new Error(
							`Transaction conflict without existing row for ${transaction.provider}:${transaction.externalPaymentId}`,
						);
					}
					return { inserted: false, transaction: existing };
				},
				updateTransaction: async ({ transaction }) => {
					await this.query(
						`
						UPDATE payment_transactions
						SET status = $1, failure_reason = $2, confirmed_at = $3, updated_at = $4
						WHERE id = $5
					`,
						[
							transaction.status,
							transaction.failureReason ?? null,
							transaction.confirmedAt
								? transaction.confirmedAt.toISOString()
								: null,
							transaction.updatedAt.toISOString(),
							transaction.id,
						],
					);
				},
				findTransactionById: async ({ id }) => {
					const res = await this.query(
						"SELECT * FROM payment_transactions WHERE id = $1",
						[id],
					);
					return res.rows[0] ? mapTransaction(res.rows[0]) : null;
				},
				findTransactionByExternalId,
				findTransactionsByOrderId: async ({ orderId }) => {
					const res = await this.query(
						"SELECT * FROM payment_transactions WHERE order_id = $1 ORDER BY created_at ASC",
						[orderId],
					);
					return res.rows.map(mapTransaction);
				},
				recordWebhookEventIfNew: async ({ event }) => {
					const res = await this.query(
						`
						INSERT INTO processed_webhook_events
						(provider, event_id, event_type, payload_hash, received_at, processed_at, payment_transaction_id)
						VALUES ($1, $2, $3, $4, $5, $6, $7)
						ON CONFLICT (provider, event_id) DO NOTHING
						RETURNING *
					`,
						[
							event.provider,
							event.eventId,
							event.eventType,
							event.payloadHash,
							event.receivedAt.toISOString(),
							event.processedAt ? event.processedAt.toISOString() : null,
							event.paymentTransactionId ?? null,
						],
					);
					if (res.rows[0]) {
						return { inserted: true, event: mapWebhook(res.rows[0]) };
					}
					const existing = await findWebhookEvent({
						provider: event.provider,
						eventId: event.eventId,
					});
					if (!existing) {
						throw new Error(
							`Webhook conflict without existing row for ${event.provider}:${event.eventId}`,
						);
					}
					return { inserted: false, event: existing };
				},
				markWebhookEventProcessed: async (input) => {
					await this.query(
						`
						UPDATE processed_webhook_events
						SET processed_at = $1, payment_transaction_id = $2
						WHERE provider = $3 AND event_id = $4
					`,
						[
							input.processedAt.toISOString(),
							input.paymentTransactionId ?? null,
							input.provider,
							input.eventId,
						],
					);
				},
				findWebhookEvent,
			},
			memberships: {
				saveMembership,
				updateMembership: saveMembership,
				findMembershipById: async ({ id }) => {
					const res = await this.query(
						"SELECT * FROM memberships WHERE id = $1",
						[id],
					);
					return res.rows[0] ? mapMembership(res.rows[0]) : null;
				},
				findMembershipByUserAndPlan: async ({ userId, planId }) => {
					const res = await this.query(
						"SELECT * FROM memberships WHERE user_id = $1 AND plan_id = $2",
						[userId, planId],
					);
					return res.rows[0] ? mapMembership(res.rows[0]) : null;
				},
				findMembershipsByUserId: async ({ userId }) => {
					const res = await this.query(
						"SELECT * FROM memberships WHERE user_id = $1 ORDER BY valid_until DESC",
						[userId],
					);
					return res.rows.map(mapMembership);
				},
				listAllMemberships: async () => {
					const res = await this.query(
						"SELECT * FROM memberships ORDER BY valid_until DESC",
					);
					return res.rows.map(mapMembership);
				},
				findExpiredMemberships: async ({ now }) => {
					const res = await this.query(
						"SELECT * FROM memberships WHERE status = 'active' AND valid_until < $1",
						[now.toISOString()],
					);
					return res.rows.map(mapMembership);
				},
				appendMembershipAudit: async ({ entry }) => {
					await this.query(
						`
						INSERT INTO membership_audit_log
						(id, membership_id, user_id, source, actor_id, reason, previous_valid_until, new_valid_until, created_at)
						VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
					`,
						[
							entry.id,
							entry.membershipId,
							entry.userId,
							entry.source,
							entry.actorId,
							entry.reason,
							entry.previousValidUntil
								? entry.previousValidUntil.toISOString()
								: null,
							entry.newValidUntil ? entry.newValidUntil.toISOString() : null,
							entry.createdAt.toISOString(),
						],
					);
				},
				listMembershipAudit: async ({ membershipId }) => {
					const res = await this.query(
						"SELECT * FROM membership_audit_log WHERE membership_id = $1 ORDER BY created_at ASC",
						[membershipId],
					);
					return res.rows.map(mapMembershipAudit);
				},
			},
			outbox: {
				enqueueDeliveryJobIfNew: async ({ job }) => {
					const res = await this.query(
						`
						INSERT INTO delivery_jobs
						(id, idempotency_key, kind, membership_id, user_id, resource_id, payload_json, result_json, status, attempt_count, max_attempts, next_attempt_at, lease_owner, lease_until, fencing_token, external_call_started_at, last_error, error_class, created_at, updated_at)
						VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
						ON CONFLICT (idempotency_key) DO NOTHING
						RETURNING *
					`,
						[
							job.id,
							job.idempotencyKey,
							job.kind,
							job.membershipId,
							job.userId,
							job.resourceId ?? null,
							job.payloadJson,
							job.resultJson ?? null,
							job.status,
							job.attemptCount,
							job.maxAttempts,
							job.nextAttemptAt.toISOString(),
							job.leaseOwner ?? null,
							job.leaseUntil ? job.leaseUntil.toISOString() : null,
							job.fencingToken,
							job.externalCallStartedAt
								? job.externalCallStartedAt.toISOString()
								: null,
							job.lastError ?? null,
							job.errorClass ?? null,
							job.createdAt.toISOString(),
							job.updatedAt.toISOString(),
						],
					);
					if (res.rows[0]) {
						return { inserted: true, job: mapJob(res.rows[0]) };
					}
					const existing = await findDeliveryJobByIdempotencyKey({
						key: job.idempotencyKey,
					});
					if (!existing) {
						throw new Error(
							`DeliveryJob conflict without existing row for key ${job.idempotencyKey}`,
						);
					}
					return { inserted: false, job: existing };
				},
				findDeliveryJobById: async ({ id }) => {
					const res = await this.query(
						"SELECT * FROM delivery_jobs WHERE id = $1",
						[id],
					);
					return res.rows[0] ? mapJob(res.rows[0]) : null;
				},
				findDeliveryJobByIdempotencyKey,
				listDeliveryJobs: async (filter) => {
					const clauses: string[] = [];
					const params: any[] = [];
					let idx = 1;
					if (filter?.status && filter.status.length > 0) {
						clauses.push(`status = ANY($${idx++}::text[])`);
						params.push(filter.status);
					}
					if (filter?.userId) {
						clauses.push(`user_id = $${idx++}`);
						params.push(filter.userId);
					}
					if (filter?.membershipId) {
						clauses.push(`membership_id = $${idx++}`);
						params.push(filter.membershipId);
					}
					const where =
						clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
					const limit = filter?.limit ? `LIMIT ${Number(filter.limit)}` : "";
					const res = await this.query(
						`SELECT * FROM delivery_jobs ${where} ORDER BY created_at ASC ${limit}`,
						params,
					);
					return res.rows.map(mapJob);
				},
				claimDeliveryJobBatch: async (input) => {
					const nowIso = input.now.toISOString();
					const leaseUntilIso = new Date(
						input.now.getTime() + input.leaseDurationMs,
					).toISOString();

					const res = await this.query(
						`
						WITH picked AS (
							SELECT id FROM delivery_jobs
							WHERE status IN ('pending', 'retry_wait')
							  AND next_attempt_at <= $1
							ORDER BY next_attempt_at ASC, created_at ASC
							FOR UPDATE SKIP LOCKED
							LIMIT $2
						)
						UPDATE delivery_jobs d
						SET status = 'processing',
							attempt_count = d.attempt_count + 1,
							fencing_token = d.fencing_token + 1,
							lease_owner = $3,
							lease_until = $4,
							external_call_started_at = NULL,
							updated_at = $1
						FROM picked
						WHERE d.id = picked.id
						RETURNING d.*
					`,
						[nowIso, input.limit, input.workerId, leaseUntilIso],
					);
					return res.rows.map(mapJob);
				},
				updateDeliveryJobWithFencing: async ({
					job,
					expectedFencingToken,
				}) => {
					const res = await this.query(
						`
						UPDATE delivery_jobs
						SET result_json = $1,
							status = $2,
							attempt_count = $3,
							next_attempt_at = $4,
							lease_owner = $5,
							lease_until = $6,
							external_call_started_at = $7,
							last_error = $8,
							error_class = $9,
							updated_at = $10
						WHERE id = $11 AND fencing_token = $12
					`,
						[
							job.resultJson ?? null,
							job.status,
							job.attemptCount,
							job.nextAttemptAt.toISOString(),
							job.leaseOwner ?? null,
							job.leaseUntil ? job.leaseUntil.toISOString() : null,
							job.externalCallStartedAt
								? job.externalCallStartedAt.toISOString()
								: null,
							job.lastError ?? null,
							job.errorClass ?? null,
							job.updatedAt.toISOString(),
							job.id,
							expectedFencingToken,
						],
					);
					return (res.rowCount ?? 0) > 0;
				},
				saveDeliveryJob: async ({ job }) => {
					await this.query(
						`
						UPDATE delivery_jobs
						SET result_json = $1,
							status = $2,
							attempt_count = $3,
							next_attempt_at = $4,
							lease_owner = $5,
							lease_until = $6,
							fencing_token = $7,
							external_call_started_at = $8,
							last_error = $9,
							error_class = $10,
							updated_at = $11
						WHERE id = $12
					`,
						[
							job.resultJson ?? null,
							job.status,
							job.attemptCount,
							job.nextAttemptAt.toISOString(),
							job.leaseOwner ?? null,
							job.leaseUntil ? job.leaseUntil.toISOString() : null,
							job.fencingToken,
							job.externalCallStartedAt
								? job.externalCallStartedAt.toISOString()
								: null,
							job.lastError ?? null,
							job.errorClass ?? null,
							job.updatedAt.toISOString(),
							job.id,
						],
					);
				},
				findExpiredDeliveryLeases: async ({ now }) => {
					const res = await this.query(
						`
						SELECT * FROM delivery_jobs
						WHERE status = 'processing' AND lease_until IS NOT NULL AND lease_until <= $1
						ORDER BY lease_until ASC
					`,
						[now.toISOString()],
					);
					return res.rows.map(mapJob);
				},
				appendDeliveryJobAudit: async ({ entry }) => {
					await this.query(
						`
						INSERT INTO delivery_job_audit_log
						(id, job_id, action, actor_id, reason, detail, created_at)
						VALUES ($1, $2, $3, $4, $5, $6, $7)
					`,
						[
							entry.id,
							entry.jobId,
							entry.action,
							entry.actorId,
							entry.reason ?? null,
							entry.detail ?? null,
							entry.createdAt.toISOString(),
						],
					);
				},
				listDeliveryJobAudit: async ({ jobId }) => {
					const res = await this.query(
						"SELECT * FROM delivery_job_audit_log WHERE job_id = $1 ORDER BY created_at ASC",
						[jobId],
					);
					return res.rows.map(mapJobAudit);
				},
				recordNotificationIfNew: async (input) => {
					const res = await this.query(
						`
						INSERT INTO sent_notifications (membership_id, kind, bucket, sent_at)
						VALUES ($1, $2, $3, $4)
						ON CONFLICT (membership_id, kind, bucket) DO NOTHING
					`,
						[
							input.membershipId,
							input.kind,
							input.bucket,
							input.sentAt.toISOString(),
						],
					);
					return (res.rowCount ?? 0) > 0;
				},
				hasNotificationBeenSent: async (input) => {
					const res = await this.query(
						"SELECT 1 FROM sent_notifications WHERE membership_id = $1 AND kind = $2 AND bucket = $3",
						[input.membershipId, input.kind, input.bucket],
					);
					return (res.rowCount ?? 0) > 0;
				},
			},
			messaging: {
				getTemplate: async ({ key }) => {
					const res = await this.query(
						"SELECT * FROM message_templates WHERE key = $1",
						[key],
					);
					const row = res.rows[0];
					if (!row) return null;
					return {
						key: row.key,
						content: row.content,
						updatedAt: new Date(row.updated_at),
					};
				},
				saveTemplate: async ({ key, content }) => {
					await this.query(
						`
						INSERT INTO message_templates (key, content, updated_at)
						VALUES ($1, $2, $3)
						ON CONFLICT (key) DO UPDATE SET content = EXCLUDED.content, updated_at = EXCLUDED.updated_at
					`,
						[key, content, new Date().toISOString()],
					);
				},
				deleteTemplate: async ({ key }) => {
					await this.query("DELETE FROM message_templates WHERE key = $1", [
						key,
					]);
				},
			},
		};
	}
}
