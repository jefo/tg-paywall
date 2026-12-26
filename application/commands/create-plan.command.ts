import { z } from "zod";
import { Plan } from "../../domain/plan.aggregate";
import { PlanManagementFeature } from "../features/plan-management.feature";
import { LoggingFeature } from "../features/logging.feature";

const CreatePlanInputSchema = z.object({
	name: z.string().min(1),
	price: z.number().positive(),
	currency: z.string().length(3),
	durationDays: z.number().positive(),
	channelId: z.string().min(1),
	group: z.string().default("standard"),
	accessLevel: z.enum(["resident", "legend"]).default("resident"),
	trialDays: z.number().nonnegative().default(0),
	isRecurring: z.boolean().default(false),
});

type CreatePlanInput = z.infer<typeof CreatePlanInputSchema>;

export const createPlanCommand = async (input: CreatePlanInput) => {
	const data = CreatePlanInputSchema.parse(input);

	const { savePlan, findPlanByName } = PlanManagementFeature.use();
	const { logger } = LoggingFeature.use();

	const existingPlan = await findPlanByName({ name: data.name });
	if (existingPlan) {
		throw new Error(`Plan with name "${data.name}" already exists`);
	}

	const plan = Plan.create({
		id: crypto.randomUUID(),
		...data,
		createdAt: new Date(),
		updatedAt: new Date(),
	});

	await savePlan({ plan: plan.props });

	await logger({
		level: "info",
		message: `New plan created: ${plan.props.name}`,
		context: { planId: plan.id, channelId: plan.props.channelId },
	});

	return {
		planId: plan.id,
	};
};
