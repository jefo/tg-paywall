import { FeaturePorts } from "@sotajs/core";
import Database from "bun:sqlite";
import { BillingFeature } from "../../application/features/billing.feature";
import type { PaymentOrderDto } from "../../application/paywall.dto";

export class SqliteOrderAdapter
	implements FeaturePorts<typeof BillingFeature>
{
	private db: Database;

	constructor(
		dbOrPath: Database | string = process.env.SQLITE_PATH || "paywall.sqlite",
	) {
		if (dbOrPath instanceof Database) {
			this.db = dbOrPath;
		} else {
			const path = dbOrPath.replace(/^file:/, "");
			this.db = new Database(path);
		}
		this.initSchema();
	}

	private initSchema(): void {
		this.db.run(`
			CREATE TABLE IF NOT EXISTS payment_orders (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				plan_id TEXT NOT NULL,
				amount REAL NOT NULL,
				currency TEXT NOT NULL,
				status TEXT NOT NULL,
				provider TEXT,
				external_payment_id TEXT,
				membership_id TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)
		`);
	}

	private mapRow(row: any): PaymentOrderDto {
		return {
			id: row.id,
			userId: row.user_id,
			planId: row.plan_id,
			money: { amount: Number(row.amount), currency: row.currency },
			status: row.status,
			provider: row.provider || undefined,
			externalPaymentId: row.external_payment_id || undefined,
			membershipId: row.membership_id || undefined,
			createdAt: new Date(row.created_at),
			updatedAt: new Date(row.updated_at),
		};
	}

	async saveOrder(input: { order: PaymentOrderDto }): Promise<void> {
		this.db
			.prepare(`
				INSERT OR REPLACE INTO payment_orders
				(id, user_id, plan_id, amount, currency, status, provider, external_payment_id, membership_id, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`)
			.run(
				input.order.id,
				input.order.userId,
				input.order.planId,
				input.order.money.amount,
				input.order.money.currency,
				input.order.status,
				input.order.provider ?? null,
				input.order.externalPaymentId ?? null,
				input.order.membershipId ?? null,
				input.order.createdAt.toISOString(),
				input.order.updatedAt.toISOString(),
			);
	}

	async updateOrder(input: { order: PaymentOrderDto }): Promise<void> {
		await this.saveOrder(input);
	}

	async findOrderById(input: { id: string }): Promise<PaymentOrderDto | null> {
		const row = this.db
			.prepare("SELECT * FROM payment_orders WHERE id = ?")
			.get(input.id);
		return row ? this.mapRow(row) : null;
	}

	async findOrdersByUserId(input: {
		userId: string;
	}): Promise<PaymentOrderDto[]> {
		const rows = this.db
			.prepare(
				"SELECT * FROM payment_orders WHERE user_id = ? ORDER BY created_at DESC",
			)
			.all(input.userId);
		return rows.map((row) => this.mapRow(row));
	}

	close(): void {
		this.db.close();
	}
}
