import crypto from "node:crypto";

import { ALLOCATION_TRANSACTION_OPTIONS } from "@/config/distribution-rules";
import {
  PaymentEventProcessingStatus,
  PaymentStatus,
  Prisma,
  SubscriptionStatus,
  type PrismaClient,
} from "@/generated/prisma/client";
import { getUtcMonthStart } from "@/lib/date";
import { getPrismaClient } from "@/lib/db/prisma";
import {
  ConflictError,
  isPrismaKnownError,
  NotFoundError,
} from "@/lib/errors";
import type {
  CreateSubscriptionInput,
  PaymentEventListQuery,
  PaymentWebhookInput,
  SubscriptionListQuery,
} from "@/lib/validations/subscription";
import type { PaginatedResponse } from "@/types/lead";
import type {
  PaymentEventSummaryDto,
  PaymentSummaryDto,
  SubscribeResultDto,
  SubscriptionDto,
  WebhookProcessingResultDto,
} from "@/types/subscription";

const SUBSCRIPTION_DURATION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface SubscriptionServiceOptions {
  prisma?: PrismaClient;
}

interface LockedPaymentRow {
  id: string;
  provider_id: string;
  subscription_id: string;
  amount: Prisma.Decimal | string;
  currency: string;
  status: PaymentStatus;
  external_reference: string;
}

interface LockedSubscriptionRow {
  id: string;
  provider_id: string;
  status: SubscriptionStatus;
  start_date: Date | null;
  end_date: Date | null;
}

interface LockedQuotaRow {
  id: string;
  quota_limit: number;
  used_count: number;
}

function toMonthDateString(monthStart: Date): string {
  return monthStart.toISOString().slice(0, 10);
}

function mapPaymentSummary(payment: {
  id: string;
  providerId: string;
  subscriptionId: string;
  amount: Prisma.Decimal;
  currency: string;
  status: PaymentStatus;
  externalReference: string;
  createdAt: Date;
  updatedAt: Date;
}): PaymentSummaryDto {
  return {
    id: payment.id,
    providerId: payment.providerId,
    subscriptionId: payment.subscriptionId,
    amount: payment.amount.toFixed(2),
    currency: payment.currency,
    status: payment.status,
    externalReference: payment.externalReference,
    createdAt: payment.createdAt.toISOString(),
    updatedAt: payment.updatedAt.toISOString(),
  };
}

function extractPayloadField(
  payload: Prisma.JsonValue,
  key: "amount" | "currency" | "externalReference",
): string | null {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const val = (payload as Record<string, unknown>)[key];
    return typeof val === "string" ? val : null;
  }
  return null;
}

function buildSanitizedWebhookPayload(
  input: PaymentWebhookInput,
): Prisma.InputJsonObject {
  return {
    eventId: input.eventId,
    eventType: input.eventType,
    externalReference: input.externalReference,
    amount: input.amount,
    currency: input.currency,
    ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
  };
}

/**
 * Atomically creates a PENDING subscription and PENDING payment for a provider.
 * Subscriptions are never activated before a verified payment.succeeded webhook.
 */
export async function createPendingSubscription(
  input: CreateSubscriptionInput,
  options?: SubscriptionServiceOptions,
): Promise<SubscribeResultDto> {
  const prisma = options?.prisma ?? getPrismaClient();

  return prisma.$transaction(async (tx) => {
    const provider = await tx.provider.findUnique({
      where: { id: input.providerId },
      select: { id: true },
    });

    if (!provider) {
      throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
    }

    const externalReference = `sub_${crypto.randomUUID()}`;
    const subscription = await tx.subscription.create({
      data: {
        providerId: provider.id,
        status: SubscriptionStatus.PENDING,
        startDate: null,
        endDate: null,
      },
    });

    const payment = await tx.payment.create({
      data: {
        providerId: provider.id,
        subscriptionId: subscription.id,
        amount: new Prisma.Decimal(input.amount),
        currency: input.currency,
        status: PaymentStatus.PENDING,
        externalReference,
      },
    });

    return {
      subscription: {
        id: subscription.id,
        providerId: subscription.providerId,
        status: subscription.status,
        startDate: subscription.startDate?.toISOString() ?? null,
        endDate: subscription.endDate?.toISOString() ?? null,
        createdAt: subscription.createdAt.toISOString(),
        updatedAt: subscription.updatedAt.toISOString(),
      },
      payment: mapPaymentSummary(payment),
    };
  }, ALLOCATION_TRANSACTION_OPTIONS);
}

/**
 * Processes an already HMAC-verified payment webhook inside a single transaction.
 *
 * Lock order (deadlock-free with Phase 4 and Phase 5):
 *   1. payments row (FOR UPDATE)
 *   2. subscriptions row (FOR UPDATE)
 *   3. provider_monthly_quotas row (FOR UPDATE) — only on genuine transition to SUCCESS
 *
 * Guarantees:
 *   - Duplicate eventId produces zero side effects (idempotent).
 *   - Amount/currency mismatch logs a FAILED PaymentEvent without changing payment/subscription/quota.
 *   - Successful payments can never be reversed by stale or failed events.
 *   - Current UTC month quota used_count is reset to 0 (preserving quota_limit) exactly once.
 */
export async function processVerifiedPaymentWebhook(
  input: PaymentWebhookInput,
  options?: SubscriptionServiceOptions,
): Promise<WebhookProcessingResultDto> {
  const prisma = options?.prisma ?? getPrismaClient();
  const sanitizedPayload = buildSanitizedWebhookPayload(input);
  const now = new Date();
  const currentMonth = getUtcMonthStart(now);
  const monthIso = toMonthDateString(currentMonth);

  try {
    return await prisma.$transaction(async (tx) => {
      // 1. Lock payment by externalReference (serializes concurrent events for this payment).
      const paymentRows = await tx.$queryRaw<LockedPaymentRow[]>`
        SELECT "id", "provider_id", "subscription_id", "amount", "currency", "status", "external_reference"
        FROM "payments"
        WHERE "external_reference" = ${input.externalReference}
        FOR UPDATE
      `;
      const payment = paymentRows[0];
      if (!payment) {
        throw new NotFoundError(
          "Payment reference was not found.",
          "PAYMENT_NOT_FOUND",
        );
      }

      // 2. Lock associated subscription row.
      const subscriptionRows = await tx.$queryRaw<LockedSubscriptionRow[]>`
        SELECT "id", "provider_id", "status", "start_date", "end_date"
        FROM "subscriptions"
        WHERE "id" = ${payment.subscription_id}::uuid
        FOR UPDATE
      `;
      const subscription = subscriptionRows[0];
      if (!subscription) {
        throw new Error("Subscription linked to payment is missing");
      }

      // 3. Idempotency check on eventId before performing any state mutation.
      const existingEvent = await tx.paymentEvent.findUnique({
        where: { eventId: input.eventId },
        select: { id: true, paymentId: true, processingStatus: true },
      });
      if (existingEvent) {
        if (existingEvent.paymentId !== payment.id) {
          throw new ConflictError(
            "Webhook event ID has already been recorded for another payment.",
            "DUPLICATE_EVENT_ID",
          );
        }

        return {
          outcome: "duplicate_ignored",
          eventId: input.eventId,
          paymentId: payment.id,
          subscriptionId: subscription.id,
          paymentStatus: payment.status,
          subscriptionStatus: subscription.status,
          quotaReset: false,
          message: "Duplicate webhook event ignored.",
        };
      }

      // 4. Validate amount and currency against the persisted payment record.
      const storedAmount = new Prisma.Decimal(payment.amount);
      const webhookAmount = new Prisma.Decimal(input.amount);
      const storedCurrency = payment.currency.trim().toUpperCase();
      if (
        !storedAmount.equals(webhookAmount) ||
        storedCurrency !== input.currency
      ) {
        await tx.paymentEvent.create({
          data: {
            eventId: input.eventId,
            paymentId: payment.id,
            eventType: input.eventType,
            signatureValid: true,
            processingStatus: PaymentEventProcessingStatus.FAILED,
            payload: sanitizedPayload,
            errorMessage: "Payment amount or currency mismatch.",
            processedAt: now,
          },
        });

        return {
          outcome: "rejected",
          eventId: input.eventId,
          paymentId: payment.id,
          subscriptionId: subscription.id,
          paymentStatus: payment.status,
          subscriptionStatus: subscription.status,
          quotaReset: false,
          message: "Webhook amount or currency does not match the payment.",
        };
      }

      // 5. Prevent out-of-order / stale events from reversing a succeeded payment.
      if (payment.status === PaymentStatus.SUCCESS) {
        await tx.paymentEvent.create({
          data: {
            eventId: input.eventId,
            paymentId: payment.id,
            eventType: input.eventType,
            signatureValid: true,
            processingStatus: PaymentEventProcessingStatus.IGNORED,
            payload: sanitizedPayload,
            errorMessage: "Payment has already succeeded; event ignored.",
            processedAt: now,
          },
        });

        return {
          outcome: "ignored",
          eventId: input.eventId,
          paymentId: payment.id,
          subscriptionId: subscription.id,
          paymentStatus: payment.status,
          subscriptionStatus: subscription.status,
          quotaReset: false,
          message: "Payment already succeeded; event ignored.",
        };
      }

      // 6. Handle payment.failed (only transitions PENDING -> FAILED).
      if (input.eventType === "payment.failed") {
        if (payment.status === PaymentStatus.FAILED) {
          await tx.paymentEvent.create({
            data: {
              eventId: input.eventId,
              paymentId: payment.id,
              eventType: input.eventType,
              signatureValid: true,
              processingStatus: PaymentEventProcessingStatus.IGNORED,
              payload: sanitizedPayload,
              errorMessage: "Payment is already marked failed; event ignored.",
              processedAt: now,
            },
          });

          return {
            outcome: "ignored",
            eventId: input.eventId,
            paymentId: payment.id,
            subscriptionId: subscription.id,
            paymentStatus: payment.status,
            subscriptionStatus: subscription.status,
            quotaReset: false,
            message: "Payment already marked failed; event ignored.",
          };
        }

        await tx.payment.update({
          where: { id: payment.id },
          data: { status: PaymentStatus.FAILED },
        });

        let nextSubscriptionStatus = subscription.status;
        if (subscription.status === SubscriptionStatus.PENDING) {
          await tx.subscription.update({
            where: { id: subscription.id },
            data: { status: SubscriptionStatus.FAILED },
          });
          nextSubscriptionStatus = SubscriptionStatus.FAILED;
        }

        await tx.paymentEvent.create({
          data: {
            eventId: input.eventId,
            paymentId: payment.id,
            eventType: input.eventType,
            signatureValid: true,
            processingStatus: PaymentEventProcessingStatus.PROCESSED,
            payload: sanitizedPayload,
            processedAt: now,
          },
        });

        return {
          outcome: "processed",
          eventId: input.eventId,
          paymentId: payment.id,
          subscriptionId: subscription.id,
          paymentStatus: PaymentStatus.FAILED,
          subscriptionStatus: nextSubscriptionStatus,
          quotaReset: false,
          message: "Payment failure recorded; quota unchanged.",
        };
      }

      // 7. Genuine transition (PENDING | FAILED) -> SUCCESS:
      //    Insert PaymentEvent, mark Payment SUCCESS, activate Subscription,
      //    and reset current UTC month quota used_count to 0 (preserving quota_limit).
      await tx.paymentEvent.create({
        data: {
          eventId: input.eventId,
          paymentId: payment.id,
          eventType: input.eventType,
          signatureValid: true,
          processingStatus: PaymentEventProcessingStatus.PROCESSED,
          payload: sanitizedPayload,
          processedAt: now,
        },
      });

      await tx.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.SUCCESS },
      });

      const endDate = new Date(
        now.getTime() + SUBSCRIPTION_DURATION_DAYS * MS_PER_DAY,
      );
      await tx.subscription.update({
        where: { id: subscription.id },
        data: {
          status: SubscriptionStatus.ACTIVE,
          startDate: now,
          endDate,
        },
      });

      // Reset current UTC month quota idempotently while preserving existing quota_limit.
      const provider = await tx.provider.findUnique({
        where: { id: payment.provider_id },
        select: { monthlyQuota: true },
      });
      const defaultLimit = provider?.monthlyQuota ?? 10;

      await tx.providerMonthlyQuota.createMany({
        data: [
          {
            providerId: payment.provider_id,
            month: currentMonth,
            quotaLimit: defaultLimit,
            usedCount: 0,
          },
        ],
        skipDuplicates: true,
      });

      const lockedQuotas = await tx.$queryRaw<LockedQuotaRow[]>`
        SELECT "id", "quota_limit", "used_count"
        FROM "provider_monthly_quotas"
        WHERE "provider_id" = ${payment.provider_id}::uuid
          AND "month" = ${monthIso}::date
        FOR UPDATE
      `;
      const lockedQuota = lockedQuotas[0];
      if (!lockedQuota) {
        throw new Error("Failed to lock provider monthly quota during reset");
      }

      await tx.$executeRaw`
        UPDATE "provider_monthly_quotas"
        SET "used_count" = 0, "updated_at" = NOW()
        WHERE "id" = ${lockedQuota.id}::uuid
      `;

      return {
        outcome: "processed",
        eventId: input.eventId,
        paymentId: payment.id,
        subscriptionId: subscription.id,
        paymentStatus: PaymentStatus.SUCCESS,
        subscriptionStatus: SubscriptionStatus.ACTIVE,
        quotaReset: true,
        message: "Payment succeeded, subscription activated, and monthly quota reset.",
      };
    }, ALLOCATION_TRANSACTION_OPTIONS);
  } catch (error) {
    // Handle rare race where the same event_id collided across concurrent requests
    // targeting different external references.
    if (isPrismaKnownError(error, "P2002")) {
      throw new ConflictError(
        "Webhook event ID has already been processed.",
        "DUPLICATE_EVENT_ID",
      );
    }
    throw error;
  }
}

export async function listProviderSubscriptions(
  providerId: string,
  query: SubscriptionListQuery,
  options?: SubscriptionServiceOptions,
): Promise<PaginatedResponse<SubscriptionDto>> {
  const prisma = options?.prisma ?? getPrismaClient();

  const providerExists = await prisma.provider.findUnique({
    where: { id: providerId },
    select: { id: true },
  });
  if (!providerExists) {
    throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
  }

  const where: Prisma.SubscriptionWhereInput = { providerId };
  const skip = (query.page - 1) * query.limit;

  const [total, rows] = await Promise.all([
    prisma.subscription.count({ where }),
    prisma.subscription.findMany({
      where,
      skip,
      take: query.limit,
      orderBy: { createdAt: "desc" },
      include: {
        payments: {
          orderBy: { createdAt: "desc" },
        },
      },
    }),
  ]);

  return {
    data: rows.map((sub) => ({
      id: sub.id,
      providerId: sub.providerId,
      status: sub.status,
      startDate: sub.startDate?.toISOString() ?? null,
      endDate: sub.endDate?.toISOString() ?? null,
      payments: sub.payments.map(mapPaymentSummary),
      createdAt: sub.createdAt.toISOString(),
      updatedAt: sub.updatedAt.toISOString(),
    })),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function listPaymentEvents(
  query: PaymentEventListQuery,
  options?: SubscriptionServiceOptions,
): Promise<PaginatedResponse<PaymentEventSummaryDto>> {
  const prisma = options?.prisma ?? getPrismaClient();

  const where: Prisma.PaymentEventWhereInput = {
    ...(query.paymentId ? { paymentId: query.paymentId } : {}),
    ...(query.processingStatus
      ? { processingStatus: query.processingStatus }
      : {}),
    ...(query.eventType ? { eventType: query.eventType } : {}),
  };
  const skip = (query.page - 1) * query.limit;

  const [total, rows] = await Promise.all([
    prisma.paymentEvent.count({ where }),
    prisma.paymentEvent.findMany({
      where,
      skip,
      take: query.limit,
      orderBy: { createdAt: "desc" },
    }),
  ]);

  return {
    data: rows.map((event) => ({
      id: event.id,
      eventId: event.eventId,
      paymentId: event.paymentId,
      eventType: event.eventType,
      signatureValid: event.signatureValid,
      processingStatus: event.processingStatus,
      errorMessage: event.errorMessage,
      amount: extractPayloadField(event.payload, "amount"),
      currency: extractPayloadField(event.payload, "currency"),
      externalReference: extractPayloadField(event.payload, "externalReference"),
      processedAt: event.processedAt?.toISOString() ?? null,
      createdAt: event.createdAt.toISOString(),
    })),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}
