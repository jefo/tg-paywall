/**
 * Operator CLI for TG Paywall (M2 Operations):
 *
 *   bun run cli/ops.ts inspect <userId>
 *   bun run cli/ops.ts jobs [dead,unknown,retry_wait]
 *   bun run cli/ops.ts replay <jobId> --actor <operatorId> --reason "<text>" [--force-unknown]
 *   bun run cli/ops.ts resolve <jobId> --actor <operatorId> --reason "<text>" [--result '<json>']
 */

import "../paywall.composition";
import {
	inspectUserAccessQuery,
	listProblematicDeliveryJobsQuery,
	replayDeliveryJobCommand,
	resolveDeliveryJobCommand,
	type DeliveryJobStatusDto,
} from "../application";

function getFlag(args: string[], name: string): string | undefined {
	const idx = args.indexOf(name);
	if (idx === -1) return undefined;
	return args[idx + 1];
}

async function main() {
	const [cmd, target, ...rest] = process.argv.slice(2);

	if (cmd === "inspect" && target) {
		const snapshot = await inspectUserAccessQuery({ userId: target });
		console.log(JSON.stringify(snapshot, null, 2));
		return;
	}

	if (cmd === "jobs") {
		const statuses = target
			? (target.split(",") as DeliveryJobStatusDto[])
			: undefined;
		const jobs = await listProblematicDeliveryJobsQuery({ statuses });
		console.log(JSON.stringify(jobs, null, 2));
		return;
	}

	if (cmd === "replay" && target) {
		const actorId = getFlag(rest, "--actor") || "operator:cli";
		const reason = getFlag(rest, "--reason");
		if (!reason) {
			throw new Error("--reason is required for operator replay");
		}
		const forceUnknown = rest.includes("--force-unknown");
		const job = await replayDeliveryJobCommand({
			jobId: target,
			actorId,
			reason,
			forceUnknown,
		});
		console.log(JSON.stringify(job, null, 2));
		return;
	}

	if (cmd === "resolve" && target) {
		const actorId = getFlag(rest, "--actor") || "operator:cli";
		const reason = getFlag(rest, "--reason");
		if (!reason) {
			throw new Error("--reason is required for operator resolve");
		}
		const resultJson = getFlag(rest, "--result");
		const job = await resolveDeliveryJobCommand({
			jobId: target,
			actorId,
			reason,
			resultJson,
		});
		console.log(JSON.stringify(job, null, 2));
		return;
	}

	console.error(
		"Usage:\n" +
			"  bun run cli/ops.ts inspect <userId>\n" +
			"  bun run cli/ops.ts jobs [dead,unknown,retry_wait]\n" +
			"  bun run cli/ops.ts replay <jobId> --actor <id> --reason <text> [--force-unknown]\n" +
			"  bun run cli/ops.ts resolve <jobId> --actor <id> --reason <text> [--result <json>]",
	);
	process.exit(1);
}

if (import.meta.main) {
	main().catch((err) => {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	});
}
