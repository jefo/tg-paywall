import { z } from "zod";
import { Plan, MoneySchema, ResourceRefSchema } from "../../domain";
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
	.refine((d) => Boolean(d.channelId || (d.resources && d.resources.length > 0)), {
		message: "Either channelId or resources[] is required",
	});

type CreatePlanInput = z.input<typeof CreatePlanInputSchema>;

export const createPlanCommand = async (input: CreatePlanInput) => {
	const data = CreatePlanInputSchema.parse(input);
	const { savePlan, findPlanByName } = PlanManagementFeature.use();
	const { logger } = LoggingFeature.use();

	const existingPlan = await findPlanByName({ name: data.name });
	if (existingPlan) {
		throw new Error(`Plan with name "${data.name}" already exists`);
	}

	const resources =
		data.resources ??
		[{ id: data.channelId!, type: "telegram_channel" as const }];

	const plan = Plan.create({
		id: crypto.randomUUID(),
		name: data.name,
		price: MoneySchema.parse({ amount: data.price, currency: data.currency }),
		durationDays: data.durationDays,
		resources,
		createdAt: new Date(),
		updatedAt: new Date(),
	});

	await savePlan({ plan: plan.props });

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
