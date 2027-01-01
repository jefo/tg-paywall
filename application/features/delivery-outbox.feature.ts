import { defineFeature, port } from "@sotajs/core";
import type {
	DeliveryJobDto,
	DeliveryJobStatusDto,
	DeliveryJobAuditEntryDto,
} from "../paywall.dto";

export const DeliveryOutboxFeature = defineFeature({
	enqueueDeliveryJobIfNew: port<
		(input: {
			job: DeliveryJobDto;
		}) => { inserted: boolean; job: DeliveryJobDto }
	>(),
	findDeliveryJobById: port<(input: { id: string }) => DeliveryJobDto | null>(),
	findDeliveryJobByIdempotencyKey: port<
		(input: { key: string }) => DeliveryJobDto | null
	>(),
	listDeliveryJobs: port<
		(input: {
			status?: DeliveryJobStatusDto[];
			userId?: string;
			membershipId?: string;
			limit?: number;
		}) => DeliveryJobDto[]
	>(),
	claimDeliveryJobBatch: port<
		(input: {
			workerId: string;
			limit: number;
			leaseDurationMs: number;
			now: Date;
		}) => DeliveryJobDto[]
	>(),
	updateDeliveryJobWithFencing: port<
		(input: {
			job: DeliveryJobDto;
			expectedFencingToken: number;
		}) => boolean
	>(),
	saveDeliveryJob: port<(input: { job: DeliveryJobDto }) => void>(),
	findExpiredDeliveryLeases: port<(input: { now: Date }) => DeliveryJobDto[]>(),
	appendDeliveryJobAudit: port<
		(input: { entry: DeliveryJobAuditEntryDto }) => void
	>(),
	listDeliveryJobAudit: port<
		(input: { jobId: string }) => DeliveryJobAuditEntryDto[]
	>(),
	recordNotificationIfNew: port<
		(input: {
			membershipId: string;
			kind: string;
			bucket: string;
			sentAt: Date;
		}) => boolean
	>(),
	hasNotificationBeenSent: port<
		(input: {
			membershipId: string;
			kind: string;
			bucket: string;
		}) => boolean
	>(),
});
