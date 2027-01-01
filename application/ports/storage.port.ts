import type {
	PlanDto,
	PaymentOrderDto,
	PaymentTransactionDto,
	ProcessedWebhookEventDto,
	MembershipDto,
	MembershipAuditEntryDto,
	DeliveryJobDto,
	DeliveryJobStatusDto,
	DeliveryJobAuditEntryDto,
	TemplateDto,
} from "../paywall.dto";

export interface PlanRepository {
	savePlan(plan: PlanDto): Promise<void>;
	findPlanById(id: string): Promise<PlanDto | null>;
	findPlanByName(name: string): Promise<PlanDto | null>;
	listPlans(): Promise<PlanDto[]>;
}

export interface OrderRepository {
	saveOrder(order: PaymentOrderDto): Promise<void>;
	updateOrder(order: PaymentOrderDto): Promise<void>;
	findOrderById(id: string): Promise<PaymentOrderDto | null>;
	findOrdersByUserId(userId: string): Promise<PaymentOrderDto[]>;
}

export interface PaymentTransactionRepository {
	insertOrFindByExternalId(
		tx: PaymentTransactionDto,
	): Promise<{ inserted: boolean; transaction: PaymentTransactionDto }>;
	updateTransaction(tx: PaymentTransactionDto): Promise<void>;
	findTransactionById(id: string): Promise<PaymentTransactionDto | null>;
	findTransactionByExternalId(
		provider: string,
		externalPaymentId: string,
	): Promise<PaymentTransactionDto | null>;
	findTransactionsByOrderId(orderId: string): Promise<PaymentTransactionDto[]>;
}

export interface WebhookEventRepository {
	recordIfNew(
		event: ProcessedWebhookEventDto,
	): Promise<{ inserted: boolean; event: ProcessedWebhookEventDto }>;
	markProcessed(input: {
		provider: string;
		eventId: string;
		processedAt: Date;
		paymentTransactionId?: string;
	}): Promise<void>;
	findWebhookEvent(
		provider: string,
		eventId: string,
	): Promise<ProcessedWebhookEventDto | null>;
}

export interface MembershipRepository {
	saveMembership(membership: MembershipDto): Promise<void>;
	updateMembership(membership: MembershipDto): Promise<void>;
	findMembershipById(id: string): Promise<MembershipDto | null>;
	findMembershipByUserAndPlan(
		userId: string,
		planId: string,
	): Promise<MembershipDto | null>;
	findMembershipsByUserId(userId: string): Promise<MembershipDto[]>;
	listAllMemberships(): Promise<MembershipDto[]>;
	findExpiredMemberships(now: Date): Promise<MembershipDto[]>;
	appendAudit(entry: MembershipAuditEntryDto): Promise<void>;
	listAuditByMembershipId(
		membershipId: string,
	): Promise<MembershipAuditEntryDto[]>;
}

export interface DeliveryJobRepository {
	enqueueIfNew(
		job: DeliveryJobDto,
	): Promise<{ inserted: boolean; job: DeliveryJobDto }>;
	findJobById(id: string): Promise<DeliveryJobDto | null>;
	findJobByIdempotencyKey(key: string): Promise<DeliveryJobDto | null>;
	listJobs(filter?: {
		status?: DeliveryJobStatusDto[];
		userId?: string;
		membershipId?: string;
		limit?: number;
	}): Promise<DeliveryJobDto[]>;
	claimBatch(input: {
		workerId: string;
		limit: number;
		leaseDurationMs: number;
		now: Date;
	}): Promise<DeliveryJobDto[]>;
	updateWithFencing(
		job: DeliveryJobDto,
		expectedFencingToken: number,
	): Promise<boolean>;
	saveJob(job: DeliveryJobDto): Promise<void>;
	findExpiredLeases(now: Date): Promise<DeliveryJobDto[]>;
	appendAudit(entry: DeliveryJobAuditEntryDto): Promise<void>;
	listAuditByJobId(jobId: string): Promise<DeliveryJobAuditEntryDto[]>;
}

export interface NotificationDeduplicationRepository {
	recordIfNew(input: {
		membershipId: string;
		kind: string;
		bucket: string;
		sentAt: Date;
	}): Promise<boolean>;
	hasBeenSent(input: {
		membershipId: string;
		kind: string;
		bucket: string;
	}): Promise<boolean>;
}

export interface TemplateRepository {
	getTemplate(key: string): Promise<TemplateDto | null>;
	saveTemplate(template: TemplateDto): Promise<void>;
	deleteTemplate(key: string): Promise<void>;
	listTemplates(): Promise<TemplateDto[]>;
}

export interface PaywallTransactionContext {
	plans: PlanRepository;
	orders: OrderRepository;
	transactions: PaymentTransactionRepository;
	webhooks: WebhookEventRepository;
	memberships: MembershipRepository;
	deliveryJobs: DeliveryJobRepository;
	notifications: NotificationDeduplicationRepository;
	templates: TemplateRepository;
	/**
	 * Serializes concurrent access/revocation decisions for a (userId, resourceId) pair
	 * within the active transaction.
	 */
	lockUserResource(userId: string, resourceId: string): Promise<void>;
}

export interface PaywallTransactionPort {
	runInTransaction<T>(
		operation: (tx: PaywallTransactionContext) => Promise<T>,
	): Promise<T>;
}
