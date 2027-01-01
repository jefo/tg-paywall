import { z } from "zod";
import { createAggregate, type IDomainEvent } from "@sotajs/core";
import { ResourceRefSchema, type ResourceRef } from "./plan.aggregate";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export class MembershipExtendedEvent implements IDomainEvent {
	constructor(
		public readonly aggregateId: string,
		public readonly userId: string,
		public readonly validUntil: Date,
		public readonly timestamp: Date = new Date(),
	) {}
}

export class MembershipExpiredEvent implements IDomainEvent {
	constructor(
		public readonly aggregateId: string,
		public readonly userId: string,
		public readonly timestamp: Date = new Date(),
	) {}
}

export class MembershipRevokedEvent implements IDomainEvent {
	constructor(
		public readonly aggregateId: string,
		public readonly userId: string,
		public readonly reason: string,
		public readonly timestamp: Date = new Date(),
	) {}
}

/**
 * Membership represents a pure business entitlement (right to access a snapshot
 * of resources until validUntil). Telegram invite/DM/kick synchronization state
 * lives in DeliveryJob (Transactional Outbox), never here.
 */
export const MembershipSchema = z.object({
	id: z.string().uuid(),
	userId: z.string().min(1),
	planId: z.string().uuid(),
	planVersion: z.number().int().positive().default(1),
	resources: z.array(ResourceRefSchema).min(1),
	status: z.enum(["active", "expired", "revoked"]),
	validUntil: z.date(),
	revokeReason: z.string().optional(),
	createdAt: z.date(),
	updatedAt: z.date(),
});

export type MembershipProps = z.infer<typeof MembershipSchema>;

export const MembershipAuditSourceSchema = z.enum([
	"payment",
	"manual",
	"expiration",
	"revoke",
]);

export type MembershipAuditSource = z.infer<typeof MembershipAuditSourceSchema>;

export const MembershipAuditEntrySchema = z.object({
	id: z.string().uuid(),
	membershipId: z.string().uuid(),
	userId: z.string().min(1),
	source: MembershipAuditSourceSchema,
	actorId: z.string().min(1),
	reason: z.string().min(1),
	previousValidUntil: z.date().optional(),
	newValidUntil: z.date().optional(),
	createdAt: z.date(),
});

export type MembershipAuditEntry = z.infer<typeof MembershipAuditEntrySchema>;

export const Membership = createAggregate({
	name: "Membership",
	schema: MembershipSchema,
	invariants: [
		(props) => {
			if (props.resources.length === 0) {
				throw new Error("Membership must cover at least one resource");
			}
		},
	],
	actions: {
		/**
		 * Extends an active membership from max(validUntil, now) + durationDays,
		 * or reactivates an expired/revoked membership starting from now.
		 * Preserves existing resource snapshot unless a new snapshot is explicitly provided.
		 */
		extend: (
			state,
			durationDays: number,
			options?: {
				resources?: ResourceRef[];
				planVersion?: number;
				now?: Date;
			},
		) => {
			const now = options?.now ?? new Date();
			if (durationDays <= 0) {
				throw new Error("Extension durationDays must be positive");
			}
			const baseMs =
				state.status === "active" && state.validUntil.getTime() > now.getTime()
					? state.validUntil.getTime()
					: now.getTime();
			state.status = "active";
			state.validUntil = new Date(baseMs + durationDays * MS_PER_DAY);
			state.revokeReason = undefined;
			if (options?.resources && options.resources.length > 0) {
				state.resources = options.resources.map((r) => ({ ...r }));
			}
			if (options?.planVersion !== undefined) {
				state.planVersion = options.planVersion;
			}
			state.updatedAt = now;

			return {
				event: new MembershipExtendedEvent(
					state.id,
					state.userId,
					state.validUntil,
					now,
				),
			};
		},

		expire: (state, now: Date = new Date()) => {
			if (state.status !== "active") {
				throw new Error(
					`Cannot expire membership from state: ${state.status}`,
				);
			}
			state.status = "expired";
			state.updatedAt = now;

			return {
				event: new MembershipExpiredEvent(state.id, state.userId, now),
			};
		},

		revoke: (state, reason = "manual", now: Date = new Date()) => {
			if (state.status === "revoked") {
				throw new Error("Membership is already revoked");
			}
			state.status = "revoked";
			state.revokeReason = reason;
			state.updatedAt = now;

			return {
				event: new MembershipRevokedEvent(state.id, state.userId, reason, now),
			};
		},
	},
	computed: {
		isActive: (props: MembershipProps) => props.status === "active",
		isExpired: (props: MembershipProps) =>
			props.status === "active" && Date.now() > props.validUntil.getTime(),
	},
});

export type Membership = ReturnType<typeof Membership.create>;

export function membershipIsValidAt(
	props: MembershipProps,
	now: Date = new Date(),
): boolean {
	return props.status === "active" && now.getTime() <= props.validUntil.getTime();
}

export function membershipHasAccessTo(
	props: MembershipProps,
	resourceId: string,
	now: Date = new Date(),
): boolean {
	return (
		membershipIsValidAt(props, now) &&
		props.resources.some((r) => r.id === resourceId)
	);
}

/**
 * Effective access invariant across overlapping memberships:
 * Access(u, r, t) = exists m: m.userId = u && r in m.resources && m.hasAccessTo(r, t).
 * Revoking a user from Telegram resource r is ONLY allowed when Access(u, r, t) === false.
 */
export function hasEffectiveAccessTo(
	memberships: readonly MembershipProps[],
	userId: string,
	resourceId: string,
	now: Date = new Date(),
): boolean {
	return memberships.some(
		(m) => m.userId === userId && membershipHasAccessTo(m, resourceId, now),
	);
}

export function membershipDaysRemaining(
	props: MembershipProps,
	now: Date = new Date(),
): number {
	if (props.status !== "active") return 0;
	const diffMs = props.validUntil.getTime() - now.getTime();
	if (diffMs <= 0) return 0;
	return Math.max(1, Math.ceil(diffMs / MS_PER_DAY));
}

export function membershipIsExpiringWithin(
	props: MembershipProps,
	withinDays: number,
	now: Date = new Date(),
): boolean {
	if (props.status !== "active") return false;
	const diffMs = props.validUntil.getTime() - now.getTime();
	return diffMs > 0 && diffMs <= withinDays * MS_PER_DAY;
}

/**
 * Pure domain helper: computes a stable deduplication bucket for pre-expiration reminders.
 */
export function computeExpiringReminderBucket(
	props: MembershipProps,
	now: Date,
): { daysLeft: number; bucket: string } {
	const daysLeft = membershipDaysRemaining(props, now);
	const bucket = `${props.validUntil.toISOString().slice(0, 10)}:d${daysLeft}`;
	return { daysLeft, bucket };
}

/**
 * Pure domain helper: creates a new Membership or extends an existing one for a plan snapshot.
 */
export function provisionMembershipForPlan(input: {
	existing: MembershipProps | null;
	userId: string;
	planId: string;
	planVersion: number;
	resources: ResourceRef[];
	durationDays: number;
	now: Date;
}): {
	membership: Membership;
	wasActive: boolean;
	isNew: boolean;
	previousValidUntil?: Date;
} {
	const { existing, userId, planId, planVersion, resources, durationDays, now } =
		input;

	if (existing) {
		const membership = Membership.create(existing);
		membership.actions.extend(durationDays, {
			resources,
			planVersion,
			now,
		});
		return {
			membership,
			wasActive: existing.status === "active",
			isNew: false,
			previousValidUntil: existing.validUntil,
		};
	}

	const membership = Membership.create({
		id: crypto.randomUUID(),
		userId,
		planId,
		planVersion,
		resources: resources.map((r) => ({ ...r })),
		status: "active",
		validUntil: now,
		createdAt: now,
		updatedAt: now,
	});
	membership.actions.extend(durationDays, {
		resources,
		planVersion,
		now,
	});
	return {
		membership,
		wasActive: false,
		isNew: true,
		previousValidUntil: undefined,
	};
}

/**
 * Pure domain helper: partitions resources into those that must be revoked in Telegram
 * vs those retained because another active Membership still grants effective access.
 */
export function partitionResourcesForRevocation(input: {
	allUserMemberships: readonly MembershipProps[];
	userId: string;
	targetResources: readonly ResourceRef[];
	now: Date;
}): { toRevoke: ResourceRef[]; retained: ResourceRef[] } {
	const toRevoke: ResourceRef[] = [];
	const retained: ResourceRef[] = [];
	for (const resource of input.targetResources) {
		if (
			hasEffectiveAccessTo(
				input.allUserMemberships,
				input.userId,
				resource.id,
				input.now,
			)
		) {
			retained.push(resource);
		} else {
			toRevoke.push(resource);
		}
	}
	return { toRevoke, retained };
}
