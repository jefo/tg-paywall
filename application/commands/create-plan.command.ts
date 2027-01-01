import { z } from "zod";
import { Plan, MoneySchema, ResourceRefSchema } from "../../domain";
import { runInTransaction } from "../features/transaction.feature";
import { getCurrentTime } from "../features/clock.feature";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { LoggingFeature } from "../features/logging.feature";

const CreatePlanInputSchema = z
	.object({
		name: z.string().min(1),
		price: z.number().nonnegative(),
		currency: z.string().length(3),
		durationDays: z.number().int().positive(),
		channelId: z.string().min(1).optional(),
		resources: z.array(ResourceRefSchema).min(1).optional(),
	})
	.refine(
		(d) => Boolean(d.channelId || (d.resources && d.resources.length > 0)),
		{
			message: "Either channelId or resources[] is required",
		},
	);

type CreatePlanInput = z.input<typeof CreatePlanInputSchema>;

export const createPlanCommand = async (input: CreatePlanInput) => {
	const data = CreatePlanInputSchema.parse(input);
	const { findPlanByName, savePlan } = PlanManagementFeature.use();
	const { logger } = LoggingFeature.use();

	const plan = await runInTransaction(async () => {
		const existingPlan = await findPlanByName({ name: data.name });
		if (existingPlan) {
			throw new Error(`Plan with name "${data.name}" already exists`);
		}

		const resources =
			data.resources ??
			[{ id: data.channelId!, type: "telegram_channel" as const }];
		const now = await getCurrentTime();

		const created = Plan.create({
			id: crypto.randomUUID(),
			name: data.name,
			price: MoneySchema.parse({ amount: data.price, currency: data.currency }),
			durationDays: data.durationDays,
			resources,
			version: 1,
			createdAt: now,
			updatedAt: now,
		});

		await savePlan({ plan: created.props });
		return created;
	});

	await logger({
		level: "info",
		message: `New plan created: ${plan.props.name}`,
		context: {
			planId: plan.id,
			resources: plan.props.resources.map((r) => r.id),
		},
	});

	return { planId: plan.id };
};
