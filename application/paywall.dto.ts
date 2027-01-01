import type {
	Money,
	ResourceRef,
	PlanProps,
	PaymentOrderProps,
	PaymentTransactionProps,
	ProcessedWebhookEvent,
	MembershipProps,
	MembershipAuditEntry,
	DeliveryJobProps,
	DeliveryJobStatus,
	DeliveryJobAuditEntry,
} from "../domain";

export type MoneyDto = Money;
export type ResourceRefDto = ResourceRef;
export type PlanDto = PlanProps;
export type PaymentOrderDto = PaymentOrderProps;
export type PaymentTransactionDto = PaymentTransactionProps;
export type ProcessedWebhookEventDto = ProcessedWebhookEvent;
export type MembershipDto = MembershipProps;
export type MembershipAuditEntryDto = MembershipAuditEntry;
export type DeliveryJobDto = DeliveryJobProps;
export type DeliveryJobStatusDto = DeliveryJobStatus;
export type DeliveryJobAuditEntryDto = DeliveryJobAuditEntry;

export interface TemplateDto {
	key: string;
	content: string;
	updatedAt?: Date;
}

export type MessageTemplateDto = TemplateDto;
