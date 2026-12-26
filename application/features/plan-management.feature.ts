import { defineFeature, port } from '@sotajs/core';
import type { PlanDto } from "../paywall.dto";

export const PlanManagementFeature = defineFeature({
	savePlan: port<(input: { plan: PlanDto }) => void>(),
	findPlanById: port<(input: { id: string }) => PlanDto | null>(),
	findPlanByName: port<(input: { name: string }) => PlanDto | null>(),
	listPlans: port<() => PlanDto[]>(),
});
