import { FeaturePorts } from "@sotajs/core";
import Database from "bun:sqlite";
import { PlanManagementFeature } from "../../application/features/plan-management.feature";
import type { PlanDto, ResourceRefDto } from "../../application/paywall.dto";

export class SqlitePlanAdapter
	implements FeaturePorts<typeof PlanManagementFeature>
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
			CREATE TABLE IF NOT EXISTS plans (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL UNIQUE,
				price_amount REAL NOT NULL,
				price_currency TEXT NOT NULL,
				duration_days INTEGER NOT NULL,
				resources_json TEXT NOT NULL,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)
		`);
	}

	private mapRow(row: any): PlanDto {
		return {
			id: row.id,
			name: row.name,
			price: {
				amount: Number(row.price_amount),
				currency: row.price_currency,
			},
			durationDays: Number(row.duration_days),
			resources: JSON.parse(row.resources_json) as ResourceRefDto[],
			version: Number(row.version ?? 1),
			createdAt: new Date(row.created_at),
			updatedAt: new Date(row.updated_at),
		};
	}

	async savePlan(input: { plan: PlanDto }): Promise<void> {
		this.db
			.prepare(`
				INSERT OR REPLACE INTO plans
				(id, name, price_amount, price_currency, duration_days, resources_json, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			`)
			.run(
				input.plan.id,
				input.plan.name,
				input.plan.price.amount,
				input.plan.price.currency,
				input.plan.durationDays,
				JSON.stringify(input.plan.resources),
				input.plan.createdAt.toISOString(),
				input.plan.updatedAt.toISOString(),
			);
	}

	async findPlanById(input: { id: string }): Promise<PlanDto | null> {
		const row = this.db
			.prepare("SELECT * FROM plans WHERE id = ?")
			.get(input.id);
		return row ? this.mapRow(row) : null;
	}

	async findPlanByName(input: { name: string }): Promise<PlanDto | null> {
		const row = this.db
			.prepare("SELECT * FROM plans WHERE name = ?")
			.get(input.name);
		return row ? this.mapRow(row) : null;
	}

	async listPlans(): Promise<PlanDto[]> {
		const rows = this.db
			.prepare("SELECT * FROM plans ORDER BY created_at DESC")
			.all();
		return rows.map((row) => this.mapRow(row));
	}

	close(): void {
		this.db.close();
	}
}
