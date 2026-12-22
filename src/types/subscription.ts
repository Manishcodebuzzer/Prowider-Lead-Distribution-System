import type {
  PaymentEventProcessingStatus,
  PaymentStatus,
  SubscriptionStatus,
} from "@/generated/prisma/client";

export interface PaymentSummaryDto {
  id: string;
  providerId: string;
  subscriptionId: string;
  amount: string;
  currency: string;
  status: PaymentStatus;
  externalReference: string;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionDto {
  id: string;
  providerId: string;
  status: SubscriptionStatus;
  startDate: string | null;
  endDate: string | null;
  payments: PaymentSummaryDto[];
  createdAt: string;
  updatedAt: string;
}

export interface SubscribeResultDto {
  subscription: Omit<SubscriptionDto, "payments">;
  payment: PaymentSummaryDto;
}

export interface PaymentEventSummaryDto {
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
}

export type WebhookOutcome =
  | "processed"
  | "duplicate_ignored"
  | "ignored"
  | "rejected";

export interface WebhookProcessingResultDto {
  outcome: WebhookOutcome;
  eventId: string;
  paymentId: string;
  subscriptionId: string;
  paymentStatus: PaymentStatus;
  subscriptionStatus: SubscriptionStatus;
  quotaReset: boolean;
  message: string;
}
