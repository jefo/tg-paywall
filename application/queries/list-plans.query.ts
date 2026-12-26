import { PlanManagementFeature } from "../features/plan-management.feature";
import type { PlanDto } from "../paywall.dto";

/**
 * Query: Получить все доступные тарифы.
 */
export const listPlansQuery = async (): Promise<PlanDto[]> => {
	const { listPlans } = PlanManagementFeature.use();
	return await listPlans();
};
