import Database from "bun:sqlite";
import type {
	PaywallTransactionContext,
	PaywallTransactionPort,
	PlanRepository,
	OrderRepository,
	PaymentTransactionRepository,
	WebhookEventRepository,
	MembershipRepository,
	DeliveryJobRepository,
	NotificationDeduplicationRepository,
	TemplateRepository,
} from "../../application/ports/storage.port";
import type {
	PlanDto,
	PaymentOrderDto,
	PaymentTransactionDto,
	ProcessedWebhookEventDto,
	MembershipDto,
	MembershipAuditEntryDto,
	DeliveryJobDto,
	DeliveryJobStatusDto,
	DeliveryJobAuditEntryDto,
	ResourceRefDto,
	TemplateDto,
} from "../../application/paywall.dto";

/**
 * Single-connection SQLite Unit of Work implementing PaywallTransactionPort.
 *
 * All participating repositories execute on the same Database instance inside
 * a serialized BEGIN IMMEDIATE transaction so payment confirmation,
 * deduplication, entitlement update, and outbox enqueue commit atomically.
 */
export class SqliteUnitOfWork implements PaywallTransactionPort {
	public readonly db: Database;
	private txQueue: Promise<void> = Promise.resolve();
	private readonly context: PaywallTransactionContext;

	constructor(
		dbOrPath: Database | string = process.env.SQLITE_PATH || "paywall.sqlite",
	) {
		if (dbOrPath instanceof Database) {
			this.db = dbOrPath;
		} else {
			const path = dbOrPath.replace(/^file:/, "");
			this.db = new Database(path);
		}
		this.db.run("PRAGMA journal_mode = WAL");
		this.db.run("PRAGMA busy_timeout = 5000");
		this.initSchema();
		this.context = this.buildContext();
	}

	private initSchema(): void {
		this.db.run(`
			CREATE TABLE IF NOT EXISTS plans (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL UNIQUE,
				price_amount REAL NOT NULL,
				price_currency TEXT NOT NULL,
				duration_days INTEGER NOT NULL,
				resources_json TEXT NOT NULL,
				version INTEGER NOT NULL DEFAULT 1,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)
		`);

		this.db.run(`
			CREATE TABLE IF NOT EXISTS payment_orders (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				plan_id TEXT NOT NULL,
				amount REAL NOT NULL,
				currency TEXT NOT NULL,
				status TEXT NOT NULL,
				paid_transaction_id TEXT,
				membership_id TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)
		`);

		this.db.run(`
			CREATE TABLE IF NOT EXISTS payment_transactions (
				id TEXT PRIMARY KEY,
				order_id TEXT NOT NULL,
				provider TEXT NOT NULL,
				external_payment_id TEXT NOT NULL,
				amount REAL NOT NULL,
				currency TEXT NOT NULL,
				status TEXT NOT NULL,
				failure_reason TEXT,
				confirmed_at TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE(provider, external_payment_id)
			)
		`);

		this.db.run(`
			CREATE TABLE IF NOT EXISTS processed_webhook_events (
				provider TEXT NOT NULL,
				event_id TEXT NOT NULL,
				event_type TEXT NOT NULL,
				payload_hash TEXT NOT NULL,
				received_at TEXT NOT NULL,
				processed_at TEXT,
				payment_transaction_id TEXT,
				PRIMARY KEY (provider, event_id)
			)
		`);

		this.db.run(`
			CREATE TABLE IF NOT EXISTS memberships (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				plan_id TEXT NOT NULL,
				plan_version INTEGER NOT NULL DEFAULT 1,
				resources_json TEXT NOT NULL,
				status TEXT NOT NULL,
				valid_until TEXT NOT NULL,
				revoke_reason TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE(user_id, plan_id)
			)
		`);

		this.db.run(`
			CREATE TABLE IF NOT EXISTS membership_audit_log (
				id TEXT PRIMARY KEY,
				membership_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				source TEXT NOT NULL,
				actor_id TEXT NOT NULL,
				reason TEXT NOT NULL,
				previous_valid_until TEXT,
				new_valid_until TEXT,
				created_at TEXT NOT NULL
			)
		`);

		this.db.run(`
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
				next_attempt_at TEXT NOT NULL,
				lease_owner TEXT,
				lease_until TEXT,
				fencing_token INTEGER NOT NULL DEFAULT 0,
				external_call_started_at TEXT,
				last_error TEXT,
				error_class TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)
		`);

		this.db.run(`
			CREATE TABLE IF NOT EXISTS delivery_job_audit_log (
				id TEXT PRIMARY KEY,
				job_id TEXT NOT NULL,
				action TEXT NOT NULL,
				actor_id TEXT NOT NULL,
				reason TEXT,
				detail TEXT,
				created_at TEXT NOT NULL
			)
		`);

		this.db.run(`
			CREATE TABLE IF NOT EXISTS sent_notifications (
				membership_id TEXT NOT NULL,
				kind TEXT NOT NULL,
				bucket TEXT NOT NULL,
				sent_at TEXT NOT NULL,
				PRIMARY KEY (membership_id, kind, bucket)
			)
		`);

		this.db.run(`
			CREATE TABLE IF NOT EXISTS message_templates (
				key TEXT PRIMARY KEY,
				content TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)
		`);
	}

	async runInTransaction<T>(
		operation: (tx: PaywallTransactionContext) => Promise<T>,
	): Promise<T> {
		const prev = this.txQueue;
		let release!: () => void;
		this.txQueue = new Promise<void>((resolve) => {
			release = resolve;
		});

		await prev;
		this.db.run("BEGIN IMMEDIATE");
		try {
			const result = await operation(this.context);
			this.db.run("COMMIT");
			return result;
		} catch (err) {
			try {
				this.db.run("ROLLBACK");
			} catch {
				// ignore rollback error if already rolled back
			}
			throw err;
		} finally {
			release();
		}
	}

	/**
	 * Read-only / direct access to repositories sharing the same SQLite connection.
	 */
	get repos(): PaywallTransactionContext {
		return this.context;
	}

	close(): void {
		this.db.close();
	}

	private buildContext(): PaywallTransactionContext {
		const db = this.db;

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

		const plans: PlanRepository = {
			async savePlan(plan) {
				db.prepare(`
					INSERT INTO plans (id, name, price_amount, price_currency, duration_days, resources_json, version, created_at, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(id) DO UPDATE SET
						name = excluded.name,
						price_amount = excluded.price_amount,
						price_currency = excluded.price_currency,
						duration_days = excluded.duration_days,
						resources_json = excluded.resources_json,
						version = excluded.version,
						updated_at = excluded.updated_at
				`).run(
					plan.id,
					plan.name,
					plan.price.amount,
					plan.price.currency,
					plan.durationDays,
					JSON.stringify(plan.resources),
					plan.version,
					plan.createdAt.toISOString(),
					plan.updatedAt.toISOString(),
				);
			},
			async findPlanById(id) {
				const row = db.prepare("SELECT * FROM plans WHERE id = ?").get(id);
				return row ? mapPlan(row) : null;
			},
			async findPlanByName(name) {
				const row = db.prepare("SELECT * FROM plans WHERE name = ?").get(name);
				return row ? mapPlan(row) : null;
			},
			async listPlans() {
				const rows = db
					.prepare("SELECT * FROM plans ORDER BY created_at DESC")
					.all();
				return rows.map(mapPlan);
			},
		};

		const orders: OrderRepository = {
			async saveOrder(order) {
				db.prepare(`
					INSERT INTO payment_orders (id, user_id, plan_id, amount, currency, status, paid_transaction_id, membership_id, created_at, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(id) DO UPDATE SET
						status = excluded.status,
						paid_transaction_id = excluded.paid_transaction_id,
						membership_id = excluded.membership_id,
						updated_at = excluded.updated_at
				`).run(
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
				);
			},
			async updateOrder(order) {
				await orders.saveOrder(order);
			},
			async findOrderById(id) {
				const row = db
					.prepare("SELECT * FROM payment_orders WHERE id = ?")
					.get(id);
				return row ? mapOrder(row) : null;
			},
			async findOrdersByUserId(userId) {
				const rows = db
					.prepare(
						"SELECT * FROM payment_orders WHERE user_id = ? ORDER BY created_at DESC",
					)
					.all(userId);
				return rows.map(mapOrder);
			},
		};

		const transactions: PaymentTransactionRepository = {
			async insertOrFindByExternalId(tx) {
				const res = db
					.prepare(`
						INSERT OR IGNORE INTO payment_transactions
						(id, order_id, provider, external_payment_id, amount, currency, status, failure_reason, confirmed_at, created_at, updated_at)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					`)
					.run(
						tx.id,
						tx.orderId,
						tx.provider,
						tx.externalPaymentId,
						tx.money.amount,
						tx.money.currency,
						tx.status,
						tx.failureReason ?? null,
						tx.confirmedAt ? tx.confirmedAt.toISOString() : null,
						tx.createdAt.toISOString(),
						tx.updatedAt.toISOString(),
					);
				if (res.changes > 0) {
					return { inserted: true, transaction: tx };
				}
				const existing = await transactions.findTransactionByExternalId(
					tx.provider,
					tx.externalPaymentId,
				);
				if (!existing) {
					throw new Error(
						`Transaction conflict without existing row for ${tx.provider}:${tx.externalPaymentId}`,
					);
				}
				return { inserted: false, transaction: existing };
			},
			async updateTransaction(tx) {
				db.prepare(`
					UPDATE payment_transactions
					SET status = ?, failure_reason = ?, confirmed_at = ?, updated_at = ?
					WHERE id = ?
				`).run(
					tx.status,
					tx.failureReason ?? null,
					tx.confirmedAt ? tx.confirmedAt.toISOString() : null,
					tx.updatedAt.toISOString(),
					tx.id,
				);
			},
			async findTransactionById(id) {
				const row = db
					.prepare("SELECT * FROM payment_transactions WHERE id = ?")
					.get(id);
				return row ? mapTransaction(row) : null;
			},
			async findTransactionByExternalId(provider, externalPaymentId) {
				const row = db
					.prepare(
						"SELECT * FROM payment_transactions WHERE provider = ? AND external_payment_id = ?",
					)
					.get(provider, externalPaymentId);
				return row ? mapTransaction(row) : null;
			},
			async findTransactionsByOrderId(orderId) {
				const rows = db
					.prepare(
						"SELECT * FROM payment_transactions WHERE order_id = ? ORDER BY created_at ASC",
					)
					.all(orderId);
				return rows.map(mapTransaction);
			},
		};

		const webhooks: WebhookEventRepository = {
			async recordIfNew(event) {
				const res = db
					.prepare(`
						INSERT OR IGNORE INTO processed_webhook_events
						(provider, event_id, event_type, payload_hash, received_at, processed_at, payment_transaction_id)
						VALUES (?, ?, ?, ?, ?, ?, ?)
					`)
					.run(
						event.provider,
						event.eventId,
						event.eventType,
						event.payloadHash,
						event.receivedAt.toISOString(),
						event.processedAt ? event.processedAt.toISOString() : null,
						event.paymentTransactionId ?? null,
					);
				if (res.changes > 0) {
					return { inserted: true, event };
				}
				const existing = await webhooks.findWebhookEvent(
					event.provider,
					event.eventId,
				);
				if (!existing) {
					throw new Error(
						`Webhook conflict without existing row for ${event.provider}:${event.eventId}`,
					);
				}
				return { inserted: false, event: existing };
			},
			async markProcessed(input) {
				db.prepare(`
					UPDATE processed_webhook_events
					SET processed_at = ?, payment_transaction_id = ?
					WHERE provider = ? AND event_id = ?
				`).run(
					input.processedAt.toISOString(),
					input.paymentTransactionId ?? null,
					input.provider,
					input.eventId,
				);
			},
			async findWebhookEvent(provider, eventId) {
				const row = db
					.prepare(
						"SELECT * FROM processed_webhook_events WHERE provider = ? AND event_id = ?",
					)
					.get(provider, eventId);
				return row ? mapWebhook(row) : null;
			},
		};

		const memberships: MembershipRepository = {
			async saveMembership(membership) {
				db.prepare(`
					INSERT INTO memberships (id, user_id, plan_id, plan_version, resources_json, status, valid_until, revoke_reason, created_at, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(id) DO UPDATE SET
						plan_version = excluded.plan_version,
						resources_json = excluded.resources_json,
						status = excluded.status,
						valid_until = excluded.valid_until,
						revoke_reason = excluded.revoke_reason,
						updated_at = excluded.updated_at
				`).run(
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
				);
			},
			async updateMembership(membership) {
				await memberships.saveMembership(membership);
			},
			async findMembershipById(id) {
				const row = db
					.prepare("SELECT * FROM memberships WHERE id = ?")
					.get(id);
				return row ? mapMembership(row) : null;
			},
			async findMembershipByUserAndPlan(userId, planId) {
				const row = db
					.prepare(
						"SELECT * FROM memberships WHERE user_id = ? AND plan_id = ?",
					)
					.get(userId, planId);
				return row ? mapMembership(row) : null;
			},
			async findMembershipsByUserId(userId) {
				const rows = db
					.prepare(
						"SELECT * FROM memberships WHERE user_id = ? ORDER BY valid_until DESC",
					)
					.all(userId);
				return rows.map(mapMembership);
			},
			async listAllMemberships() {
				const rows = db
					.prepare("SELECT * FROM memberships ORDER BY valid_until DESC")
					.all();
				return rows.map(mapMembership);
			},
			async findExpiredMemberships(now) {
				const rows = db
					.prepare(
						"SELECT * FROM memberships WHERE status = 'active' AND valid_until < ?",
					)
					.all(now.toISOString());
				return rows.map(mapMembership);
			},
			async appendAudit(entry) {
				db.prepare(`
					INSERT INTO membership_audit_log
					(id, membership_id, user_id, source, actor_id, reason, previous_valid_until, new_valid_until, created_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
				`).run(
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
				);
			},
			async listAuditByMembershipId(membershipId) {
				const rows = db
					.prepare(
						"SELECT * FROM membership_audit_log WHERE membership_id = ? ORDER BY created_at ASC",
					)
					.all(membershipId);
				return rows.map(mapMembershipAudit);
			},
		};

		const deliveryJobs: DeliveryJobRepository = {
			async enqueueIfNew(job) {
				const res = db
					.prepare(`
						INSERT OR IGNORE INTO delivery_jobs
						(id, idempotency_key, kind, membership_id, user_id, resource_id, payload_json, result_json, status, attempt_count, max_attempts, next_attempt_at, lease_owner, lease_until, fencing_token, external_call_started_at, last_error, error_class, created_at, updated_at)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					`)
					.run(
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
					);
				if (res.changes > 0) {
					return { inserted: true, job };
				}
				const existing = await deliveryJobs.findJobByIdempotencyKey(
					job.idempotencyKey,
				);
				if (!existing) {
					throw new Error(
						`DeliveryJob conflict without existing row for key ${job.idempotencyKey}`,
					);
				}
				return { inserted: false, job: existing };
			},
			async findJobById(id) {
				const row = db
					.prepare("SELECT * FROM delivery_jobs WHERE id = ?")
					.get(id);
				return row ? mapJob(row) : null;
			},
			async findJobByIdempotencyKey(key) {
				const row = db
					.prepare("SELECT * FROM delivery_jobs WHERE idempotency_key = ?")
					.get(key);
				return row ? mapJob(row) : null;
			},
			async listJobs(filter) {
				const clauses: string[] = [];
				const params: any[] = [];
				if (filter?.status && filter.status.length > 0) {
					clauses.push(
						`status IN (${filter.status.map(() => "?").join(", ")})`,
					);
					params.push(...filter.status);
				}
				if (filter?.userId) {
					clauses.push("user_id = ?");
					params.push(filter.userId);
				}
				if (filter?.membershipId) {
					clauses.push("membership_id = ?");
					params.push(filter.membershipId);
				}
				const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
				const limit = filter?.limit ? `LIMIT ${Number(filter.limit)}` : "";
				const rows = db
					.prepare(
						`SELECT * FROM delivery_jobs ${where} ORDER BY created_at ASC ${limit}`,
					)
					.all(...params);
				return rows.map(mapJob);
			},
			async claimBatch(input) {
				const nowIso = input.now.toISOString();
				const leaseUntilIso = new Date(
					input.now.getTime() + input.leaseDurationMs,
				).toISOString();

				const candidates = db
					.prepare(`
						SELECT id FROM delivery_jobs
						WHERE status IN ('pending', 'retry_wait')
						  AND next_attempt_at <= ?
						ORDER BY next_attempt_at ASC, created_at ASC
						LIMIT ?
					`)
					.all(nowIso, input.limit) as Array<{ id: string }>;

				const claimed: DeliveryJobDto[] = [];
				for (const { id } of candidates) {
					const row = db
						.prepare(`
							UPDATE delivery_jobs
							SET status = 'processing',
								attempt_count = attempt_count + 1,
								fencing_token = fencing_token + 1,
								lease_owner = ?,
								lease_until = ?,
								external_call_started_at = NULL,
								updated_at = ?
							WHERE id = ?
							  AND status IN ('pending', 'retry_wait')
							  AND next_attempt_at <= ?
							RETURNING *
						`)
						.get(input.workerId, leaseUntilIso, nowIso, id, nowIso);
					if (row) {
						claimed.push(mapJob(row));
					}
				}
				return claimed;
			},
			async updateWithFencing(job, expectedFencingToken) {
				const res = db
					.prepare(`
						UPDATE delivery_jobs
						SET result_json = ?,
							status = ?,
							attempt_count = ?,
							next_attempt_at = ?,
							lease_owner = ?,
							lease_until = ?,
							external_call_started_at = ?,
							last_error = ?,
							error_class = ?,
							updated_at = ?
						WHERE id = ? AND fencing_token = ?
					`)
					.run(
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
					);
				return res.changes > 0;
			},
			async saveJob(job) {
				db.prepare(`
					UPDATE delivery_jobs
					SET result_json = ?,
						status = ?,
						attempt_count = ?,
						next_attempt_at = ?,
						lease_owner = ?,
						lease_until = ?,
						fencing_token = ?,
						external_call_started_at = ?,
						last_error = ?,
						error_class = ?,
						updated_at = ?
					WHERE id = ?
				`).run(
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
				);
			},
			async findExpiredLeases(now) {
				const rows = db
					.prepare(`
						SELECT * FROM delivery_jobs
						WHERE status = 'processing' AND lease_until IS NOT NULL AND lease_until <= ?
						ORDER BY lease_until ASC
					`)
					.all(now.toISOString());
				return rows.map(mapJob);
			},
			async appendAudit(entry) {
				db.prepare(`
					INSERT INTO delivery_job_audit_log
					(id, job_id, action, actor_id, reason, detail, created_at)
					VALUES (?, ?, ?, ?, ?, ?, ?)
				`).run(
					entry.id,
					entry.jobId,
					entry.action,
					entry.actorId,
					entry.reason ?? null,
					entry.detail ?? null,
					entry.createdAt.toISOString(),
				);
			},
			async listAuditByJobId(jobId) {
				const rows = db
					.prepare(
						"SELECT * FROM delivery_job_audit_log WHERE job_id = ? ORDER BY created_at ASC",
					)
					.all(jobId);
				return rows.map(mapJobAudit);
			},
		};

		const notifications: NotificationDeduplicationRepository = {
			async recordIfNew(input) {
				const res = db
					.prepare(`
						INSERT OR IGNORE INTO sent_notifications (membership_id, kind, bucket, sent_at)
						VALUES (?, ?, ?, ?)
					`)
					.run(
						input.membershipId,
						input.kind,
						input.bucket,
						input.sentAt.toISOString(),
					);
				return res.changes > 0;
			},
			async hasBeenSent(input) {
				const row = db
					.prepare(
						"SELECT 1 FROM sent_notifications WHERE membership_id = ? AND kind = ? AND bucket = ?",
					)
					.get(input.membershipId, input.kind, input.bucket);
				return Boolean(row);
			},
		};

		const templates: TemplateRepository = {
			async getTemplate(key) {
				const row = db
					.prepare("SELECT * FROM message_templates WHERE key = ?")
					.get(key) as any;
				if (!row) return null;
				return {
					key: row.key,
					content: row.content,
					updatedAt: new Date(row.updated_at),
				};
			},
			async saveTemplate(template) {
				db.prepare(`
					INSERT INTO message_templates (key, content, updated_at)
					VALUES (?, ?, ?)
					ON CONFLICT(key) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at
				`).run(
					template.key,
					template.content,
					(template.updatedAt ?? new Date()).toISOString(),
				);
			},
			async deleteTemplate(key) {
				db.prepare("DELETE FROM message_templates WHERE key = ?").run(key);
			},
			async listTemplates() {
				const rows = db
					.prepare("SELECT * FROM message_templates ORDER BY key ASC")
					.all() as any[];
				return rows.map((row) => ({
					key: row.key,
					content: row.content,
					updatedAt: new Date(row.updated_at),
				}));
			},
		};

		return {
			plans,
			orders,
			transactions,
			webhooks,
			memberships,
			deliveryJobs,
			notifications,
			templates,
			async lockUserResource(_userId: string, _resourceId: string) {
				// SQLite BEGIN IMMEDIATE already serializes all writers on this DB.
			},
		};
	}
}
