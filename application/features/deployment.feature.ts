import { defineFeature, port } from '@sotajs/core';
import type { DeployInput, DeployResult } from "../deployment.dto";

export const DeploymentFeature = defineFeature({
	deploy: port<(input: DeployInput) => DeployResult>(),
});
