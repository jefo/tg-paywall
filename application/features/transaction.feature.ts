import { defineFeature, port } from "@sotajs/core";

export const TransactionFeature = defineFeature({
	runInTransaction: port<(operation: () => Promise<unknown>) => unknown>(),
	lockUserResource: port<(input: { userId: string; resourceId: string }) => void>(),
});

/**
 * Typed generic wrapper around TransactionFeature.use().runInTransaction.
 * Underlying storage adapters propagate the active DB transaction via AsyncLocalStorage
 * so every SotaJS Feature.use() call inside `operation` shares the same connection.
 */
export async function runInTransaction<T>(
	operation: () => Promise<T>,
): Promise<T> {
	const { runInTransaction: exec } = TransactionFeature.use();
	return (await exec(operation as () => Promise<unknown>)) as T;
}
