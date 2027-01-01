import { defineFeature, port } from "@sotajs/core";

export const ClockFeature = defineFeature({
	now: port<(_input: void) => Date>(),
});

export async function getCurrentTime(): Promise<Date> {
	const { now } = ClockFeature.use();
	return await now(undefined);
}
