import { z } from "zod";
import { createAggregate } from "@sotajs/core";
import { MoneySchema, type Money } from "./money.value-object";

export const ResourceRefSchema = z.object({
	id: z.string().min(1),
	type: z.enum(["telegram_channel", "telegram_chat"]).default("telegram_channel"),
});

export type ResourceRef = z.infer<typeof ResourceRefSchema>;

export const PlanSchema = z.object({
	id: z.string().uuid(),
	name: z.string().min(1),
	price: MoneySchema,
	durationDays: z.number().int().positive(),
	resources: z.array(ResourceRefSchema).min(1),
	version: z.number().int().positive().default(1),
	createdAt: z.date(),
	updatedAt: z.date(),
});

export type PlanProps = z.infer<typeof PlanSchema>;

export const Plan = createAggregate({
	name: "Plan",
	schema: PlanSchema,
	invariants: [
		(props) => {
			if (props.durationDays <= 0) {
				throw new Error("Duration must be positive");
			}
			if (props.resources.length === 0) {
				throw new Error("Plan must grant access to at least one resource");
			}
		},
	],
	actions: {
		updatePrice: (state, newPrice: Money, now: Date = new Date()) => {
			const parsed = MoneySchema.parse(newPrice);
			state.price = parsed;
			state.version += 1;
			state.updatedAt = now;
		},
		addResource: (state, resource: ResourceRef, now: Date = new Date()) => {
			const parsed = ResourceRefSchema.parse(resource);
			if (state.resources.some((r) => r.id === parsed.id)) {
				return;
			}
			state.resources.push(parsed);
			state.version += 1;
			state.updatedAt = now;
		},
	},
});

export type Plan = ReturnType<typeof Plan.create>;
