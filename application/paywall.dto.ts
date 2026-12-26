import type {
	Money,
	ResourceRef,
	PlanProps,
	PaymentOrderProps,
	MembershipProps,
} from "../domain";

export type MoneyDto = Money;
export type ResourceRefDto = ResourceRef;
export type PlanDto = PlanProps;
export type PaymentOrderDto = PaymentOrderProps;
export type MembershipDto = MembershipProps;

export interface TemplateDto {
	key: string;
	content: string;
	updatedAt?: Date;
}

export type MessageTemplateDto = TemplateDto;
