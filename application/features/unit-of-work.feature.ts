import { defineFeature, port } from "@sotajs/core";
import type { PaywallTransactionContext } from "../ports/storage.port";

export const UnitOfWorkFeature = defineFeature({
	runInTransaction: port<
		(operation: (tx: PaywallTransactionContext) => Promise<unknown>) => unknown
	>(),
});

/**
 * Typed generic wrapper around UnitOfWorkFeature.use().runInTransaction.
 */
export async function runInTransaction<T>(
	operation: (tx: PaywallTransactionContext) => Promise<T>,
): Promise<T> {
	const { runInTransaction: exec } = UnitOfWorkFeature.use();
	return (await exec(
		operation as (tx: PaywallTransactionContext) => Promise<unknown>,
	)) as T;
}
