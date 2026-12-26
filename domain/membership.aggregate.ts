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

export const MembershipSchema = z.object({
	id: z.string().uuid(),
	userId: z.string().min(1),
	planId: z.string().uuid(),
	resources: z.array(ResourceRefSchema).min(1),
	status: z.enum(["active", "expired", "revoked"]),
	validUntil: z.date(),
	inviteIssued: z.boolean().default(false),
	revokeReason: z.string().optional(),
	createdAt: z.date(),
	updatedAt: z.date(),
});

export type MembershipProps = z.infer<typeof MembershipSchema>;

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
		 */
		extend: (
			state,
			durationDays: number,
			resources?: ResourceRef[],
			now: Date = new Date(),
		) => {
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
			if (resources && resources.length > 0) {
				state.resources = resources;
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

		markInviteIssued: (state, now: Date = new Date()) => {
			state.inviteIssued = true;
			state.updatedAt = now;
		},

		expire: (state, now: Date = new Date()) => {
			if (state.status !== "active") {
				throw new Error(
					`Cannot expire membership from state: ${state.status}`,
				);
			}
			state.status = "expired";
			state.inviteIssued = false;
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
			state.inviteIssued = false;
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
