import type {
  AllocationAttemptStatus,
  LeadStatus,
  PaymentEventProcessingStatus,
  PaymentStatus,
  SubscriptionStatus,
} from "@/generated/prisma/client";
import type { WebhookSimulationMode } from "@/lib/validations/test-tools";
import type { ProviderDto } from "@/types/provider";

export interface TestToolsAllocationStateDto {
  id: string;
  serviceId: string;
  serviceName: string;
  serviceSlug: string;
  rotationIndex: number;
  updatedAt: string;
}

export interface TestToolsPendingLeadDto {
  id: string;
  customerName: string;
  mobileNumber: string;
  serviceName: string;
  serviceSlug: string;
  status: LeadStatus;
  allocationFailureReason: string | null;
  createdAt: string;
  updatedAt: string;
  isSyntheticTestLead: boolean;
}

export interface TestToolsAttemptDto {
  id: string;
  leadId: string;
  customerName: string;
  serviceSlug: string;
  status: AllocationAttemptStatus;
  failureReason: string | null;
  attemptedAt: string;
  completedAt: string | null;
}

export interface TestToolsPaymentEventDto {
  id: string;
  eventId: string;
  paymentId: string;
  eventType: string;
  signatureValid: boolean;
  processingStatus: PaymentEventProcessingStatus;
  errorMessage: string | null;
  amount: string | null;
  currency: string | null;
  externalReference: string | null;
  processedAt: string | null;
  createdAt: string;
  isSyntheticEvent: boolean;
}

export interface TestToolsSubscriptionDto {
  id: string;
  providerId: string;
  providerName: string;
  status: SubscriptionStatus;
  startDate: string | null;
  endDate: string | null;
  latestPaymentStatus: PaymentStatus | null;
  latestPaymentAmount: string | null;
  latestPaymentCurrency: string | null;
  createdAt: string;
}

export interface TestToolsOverviewDto {
  generatedAt: string;
  mutationSafety: {
    allowed: boolean;
    reason?: string;
  };
  providers: ProviderDto[];
  allocationStates: TestToolsAllocationStateDto[];
  pendingOrFailedLeads: TestToolsPendingLeadDto[];
  recentAttempts: TestToolsAttemptDto[];
  recentPaymentEvents: TestToolsPaymentEventDto[];
  recentSubscriptions: TestToolsSubscriptionDto[];
  syntheticCounts: {
    leads: number;
    paymentEvents: number;
  };
}

export interface LeadBurstItemDto {
  index: number;
  mobileNumber: string;
  ok: boolean;
  leadId?: string;
  status?: LeadStatus;
  assignedProviders?: string[];
  failureReason?: string | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface LeadBurstResultDto {
  runId: string;
  serviceSlug: string;
  requestedCount: number;
  durationMs: number;
  allocatedCount: number;
  failedBusinessCount: number;
  conflictCount: number;
  infraErrorCount: number;
  items: LeadBurstItemDto[];
}

export interface WebhookSimulateResultDto {
  mode: WebhookSimulationMode;
  httpStatus: number;
  eventId: string;
  externalReference: string;
  outcome: string;
  message: string;
  paymentStatus?: PaymentStatus;
  subscriptionStatus?: SubscriptionStatus;
  quotaReset?: boolean;
}

export interface QuotaAdjustmentDto {
  providerId: string;
  month: string;
  removedAssignments: number;
  previousUsedCount: number;
  newUsedCount: number;
}

export interface QuotaSkipDto {
  providerId: string;
  month: string;
  removedAssignments: number;
  reason: string;
}

export interface ClearTestDataResultDto {
  deleted: {
    notifications: number;
    leadAssignments: number;
    allocationAttempts: number;
    leads: number;
    paymentEvents: number;
  };
  quotasAdjusted: QuotaAdjustmentDto[];
  quotasSkipped: QuotaSkipDto[];
  note: string;
}
