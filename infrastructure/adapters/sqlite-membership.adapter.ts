import { FeaturePorts } from "@sotajs/core";
import Database from "bun:sqlite";
import { MembershipFeature } from "../../application/features/membership.feature";
import type { MembershipDto, ResourceRefDto } from "../../application/paywall.dto";

export class SqliteMembershipAdapter
	implements FeaturePorts<typeof MembershipFeature>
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
			CREATE TABLE IF NOT EXISTS memberships (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				plan_id TEXT NOT NULL,
				resources_json TEXT NOT NULL,
				status TEXT NOT NULL,
				valid_until TEXT NOT NULL,
				invite_issued INTEGER NOT NULL DEFAULT 0,
				revoke_reason TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE(user_id, plan_id)
			)
		`);
	}

	private mapRow(row: any): MembershipDto {
		return {
			id: row.id,
			userId: row.user_id,
			planId: row.plan_id,
			resources: JSON.parse(row.resources_json) as ResourceRefDto[],
			status: row.status,
			validUntil: new Date(row.valid_until),
			inviteIssued: row.invite_issued === 1,
			revokeReason: row.revoke_reason || undefined,
			createdAt: new Date(row.created_at),
			updatedAt: new Date(row.updated_at),
		};
	}

	async saveMembership(input: { membership: MembershipDto }): Promise<void> {
		this.db
			.prepare(`
				INSERT OR REPLACE INTO memberships
				(id, user_id, plan_id, resources_json, status, valid_until, invite_issued, revoke_reason, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`)
			.run(
				input.membership.id,
				input.membership.userId,
				input.membership.planId,
				JSON.stringify(input.membership.resources),
				input.membership.status,
				input.membership.validUntil.toISOString(),
				input.membership.inviteIssued ? 1 : 0,
				input.membership.revokeReason ?? null,
				input.membership.createdAt.toISOString(),
				input.membership.updatedAt.toISOString(),
			);
	}

	async updateMembership(input: { membership: MembershipDto }): Promise<void> {
		await this.saveMembership(input);
	}

	async findMembershipById(input: {
		id: string;
	}): Promise<MembershipDto | null> {
		const row = this.db
			.prepare("SELECT * FROM memberships WHERE id = ?")
			.get(input.id);
		return row ? this.mapRow(row) : null;
	}

	async findMembershipByUserAndPlan(input: {
		userId: string;
		planId: string;
	}): Promise<MembershipDto | null> {
		const row = this.db
			.prepare("SELECT * FROM memberships WHERE user_id = ? AND plan_id = ?")
			.get(input.userId, input.planId);
		return row ? this.mapRow(row) : null;
	}

	async findMembershipsByUserId(input: {
		userId: string;
	}): Promise<MembershipDto[]> {
		const rows = this.db
			.prepare(
				"SELECT * FROM memberships WHERE user_id = ? ORDER BY valid_until DESC",
			)
			.all(input.userId);
		return rows.map((row) => this.mapRow(row));
	}

	async listAllMemberships(): Promise<MembershipDto[]> {
		const rows = this.db
			.prepare("SELECT * FROM memberships ORDER BY valid_until DESC")
			.all();
		return rows.map((row) => this.mapRow(row));
	}

	async findExpiredMemberships(input: {
		now: Date;
	}): Promise<MembershipDto[]> {
		const rows = this.db
			.prepare(
				"SELECT * FROM memberships WHERE status = 'active' AND valid_until < ?",
			)
			.all(input.now.toISOString());
		return rows.map((row) => this.mapRow(row));
	}

	close(): void {
		this.db.close();
	}
}
