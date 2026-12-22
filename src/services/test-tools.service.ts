import crypto from "node:crypto";

import { POST as paymentWebhookRoutePost } from "@/app/api/webhook/payment-success/route";
import { ALLOCATION_TRANSACTION_OPTIONS } from "@/config/distribution-rules";
import {
  LeadStatus,
  PaymentEventProcessingStatus,
  Prisma,
  type PrismaClient,
} from "@/generated/prisma/client";
import { formatUtcMonth, getUtcMonthStart } from "@/lib/date";
import { getPrismaClient } from "@/lib/db/prisma";
import {
  AppError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/errors";
import { evaluateTestToolsMutationSafety } from "@/lib/test-tools-auth";
import { getPaymentWebhookSecret } from "@/lib/validations/env";
import { paymentWebhookSchema } from "@/lib/validations/subscription";
import {
  TEST_TOOL_EVENT_PREFIX,
  TEST_TOOL_MARKER,
  TEST_TOOL_MOBILE_PREFIX,
  type LeadBurstInput,
  type WebhookSimulateInput,
} from "@/lib/validations/test-tools";
import {
  signWebhookPayload,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@/lib/webhook-signature";
import { createAndAllocateLead } from "@/services/lead.service";
import { listProviders } from "@/services/provider.service";
import {
  createPendingSubscription,
  listPaymentEvents,
  processVerifiedPaymentWebhook,
} from "@/services/subscription.service";
import type {
  ClearTestDataResultDto,
  LeadBurstItemDto,
  LeadBurstResultDto,
  QuotaAdjustmentDto,
  QuotaSkipDto,
  TestToolsOverviewDto,
  WebhookSimulateResultDto,
} from "@/types/test-tools";

export interface TestToolsServiceOptions {
  prisma?: PrismaClient;
  webhookSecret?: string;
}

const SYNTHETIC_LEAD_WHERE: Prisma.LeadWhereInput = {
  AND: [
    { customerName: { startsWith: TEST_TOOL_MARKER } },
    { mobileNumber: { startsWith: TEST_TOOL_MOBILE_PREFIX } },
    { description: { startsWith: TEST_TOOL_MARKER } },
  ],
};

function isSyntheticLead(lead: {
  customerName: string;
  mobileNumber: string;
  description: string;
}): boolean {
  return (
    lead.customerName.startsWith(TEST_TOOL_MARKER) &&
    lead.mobileNumber.startsWith(TEST_TOOL_MOBILE_PREFIX) &&
    lead.description.startsWith(TEST_TOOL_MARKER)
  );
}

/**
 * Generates a unique phone number in the reserved +99 synthetic range that
 * passes isValidNormalizedMobile (/^\+?\d{10,15}$/) and fits VarChar(20).
 */
export function buildSyntheticMobileNumber(
  runSeedDigits: string,
  index: number,
): string {
  const seed = runSeedDigits.replace(/\D/g, "").slice(-10).padStart(10, "0");
  const suffix = String(index).padStart(2, "0");
  return `${TEST_TOOL_MOBILE_PREFIX}${seed}${suffix}`;
}

export async function getTestToolsOverview(
  options?: TestToolsServiceOptions,
): Promise<TestToolsOverviewDto> {
  const prisma = options?.prisma ?? getPrismaClient();

  const [
    providersResult,
    allocationStates,
    pendingOrFailedLeads,
    recentAttempts,
    paymentEventsResult,
    recentSubscriptions,
    syntheticLeadCount,
    syntheticEventCount,
  ] = await Promise.all([
    listProviders(
      {
        page: 1,
        limit: 50,
        sortBy: "name",
        sortOrder: "asc",
      },
      { prisma },
    ),
    prisma.allocationState.findMany({
      orderBy: { service: { name: "asc" } },
      include: {
        service: {
          select: { id: true, name: true, slug: true },
        },
      },
    }),
    prisma.lead.findMany({
      where: {
        status: {
          in: [LeadStatus.PENDING_ALLOCATION, LeadStatus.FAILED],
        },
      },
      orderBy: { createdAt: "desc" },
      take: 25,
      include: {
        service: { select: { name: true, slug: true } },
      },
    }),
    prisma.allocationAttempt.findMany({
      orderBy: { attemptedAt: "desc" },
      take: 25,
      include: {
        lead: {
          select: {
            customerName: true,
            service: { select: { slug: true } },
          },
        },
      },
    }),
    listPaymentEvents({ page: 1, limit: 25 }, { prisma }),
    prisma.subscription.findMany({
      orderBy: { createdAt: "desc" },
      take: 20,
      include: {
        provider: { select: { name: true } },
        payments: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
    }),
    prisma.lead.count({ where: SYNTHETIC_LEAD_WHERE }),
    prisma.paymentEvent.count({
      where: { eventId: { startsWith: TEST_TOOL_EVENT_PREFIX } },
    }),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    mutationSafety: evaluateTestToolsMutationSafety(),
    providers: providersResult.data,
    allocationStates: allocationStates.map((state) => ({
      id: state.id,
      serviceId: state.service.id,
      serviceName: state.service.name,
      serviceSlug: state.service.slug,
      rotationIndex: state.rotationIndex,
      updatedAt: state.updatedAt.toISOString(),
    })),
    pendingOrFailedLeads: pendingOrFailedLeads.map((lead) => ({
      id: lead.id,
      customerName: lead.customerName,
      mobileNumber: lead.mobileNumber,
      serviceName: lead.service.name,
      serviceSlug: lead.service.slug,
      status: lead.status,
      allocationFailureReason: lead.allocationFailureReason,
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
      isSyntheticTestLead: isSyntheticLead(lead),
    })),
    recentAttempts: recentAttempts.map((attempt) => ({
      id: attempt.id,
      leadId: attempt.leadId,
      customerName: attempt.lead.customerName,
      serviceSlug: attempt.lead.service.slug,
      status: attempt.status,
      failureReason: attempt.failureReason,
      attemptedAt: attempt.attemptedAt.toISOString(),
      completedAt: attempt.completedAt?.toISOString() ?? null,
    })),
    recentPaymentEvents: paymentEventsResult.data.map((event) => ({
      ...event,
      isSyntheticEvent: event.eventId.startsWith(TEST_TOOL_EVENT_PREFIX),
    })),
    recentSubscriptions: recentSubscriptions.map((sub) => {
      const latestPayment = sub.payments[0];
      return {
        id: sub.id,
        providerId: sub.providerId,
        providerName: sub.provider.name,
        status: sub.status,
        startDate: sub.startDate?.toISOString() ?? null,
        endDate: sub.endDate?.toISOString() ?? null,
        latestPaymentStatus: latestPayment?.status ?? null,
        latestPaymentAmount: latestPayment
          ? latestPayment.amount.toFixed(2)
          : null,
        latestPaymentCurrency: latestPayment?.currency ?? null,
        createdAt: sub.createdAt.toISOString(),
      };
    }),
    syntheticCounts: {
      leads: syntheticLeadCount,
      paymentEvents: syntheticEventCount,
    },
  };
}

/**
 * Generates 1, 10, or 20 concurrent synthetic leads through the real
 * createAndAllocateLead() service without bypassing quota or rotation locks.
 */
export async function runSyntheticLeadBurst(
  input: LeadBurstInput,
  options?: TestToolsServiceOptions,
): Promise<LeadBurstResultDto> {
  const runId = crypto.randomUUID().slice(0, 8);
  const numericSeed = `${Date.now()}${crypto.randomInt(100, 999)}`;
  const startedAt = Date.now();

  const requests = Array.from({ length: input.count }, (_, idx) => {
    const mobileNumber = buildSyntheticMobileNumber(numericSeed, idx);
    return {
      index: idx + 1,
      payload: {
        customerName: `${TEST_TOOL_MARKER}Run ${runId} #${idx + 1}`,
        mobileNumber,
        city: "Test City",
        description: `${TEST_TOOL_MARKER}Synthetic concurrency burst (${runId}) for ${input.serviceSlug}.`,
        serviceSlug: input.serviceSlug,
      },
    };
  });

  const settled = await Promise.allSettled(
    requests.map((req) =>
      createAndAllocateLead(
        req.payload,
        options?.prisma ? { prisma: options.prisma } : undefined,
      ),
    ),
  );

  let allocatedCount = 0;
  let failedBusinessCount = 0;
  let conflictCount = 0;
  let infraErrorCount = 0;

  const items: LeadBurstItemDto[] = settled.map((result, idx) => {
    const req = requests[idx]!;
    if (result.status === "fulfilled") {
      const value = result.value;
      if (value.lead.status === LeadStatus.ALLOCATED) {
        allocatedCount += 1;
      } else {
        failedBusinessCount += 1;
      }
      return {
        index: req.index,
        mobileNumber: req.payload.mobileNumber,
        ok: value.lead.status === LeadStatus.ALLOCATED,
        leadId: value.lead.id,
        status: value.lead.status,
        assignedProviders: value.assignments.map((a) => a.providerName),
        failureReason: value.lead.allocationFailureReason,
      };
    }

    const reason: unknown = result.reason;
    if (reason instanceof ConflictError) {
      conflictCount += 1;
      return {
        index: req.index,
        mobileNumber: req.payload.mobileNumber,
        ok: false,
        errorCode: reason.code,
        errorMessage: reason.message,
      };
    }

    infraErrorCount += 1;
    return {
      index: req.index,
      mobileNumber: req.payload.mobileNumber,
      ok: false,
      errorCode: reason instanceof AppError ? reason.code : "INFRA_ERROR",
      errorMessage:
        reason instanceof AppError
          ? reason.message
          : "Unexpected database or server error during lead creation.",
    };
  });

  return {
    runId,
    serviceSlug: input.serviceSlug,
    requestedCount: input.count,
    durationMs: Date.now() - startedAt,
    allocatedCount,
    failedBusinessCount,
    conflictCount,
    infraErrorCount,
    items,
  };
}

function readJsonStringField(
  payload: Prisma.JsonValue,
  key: string,
): string | null {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const val = (payload as Record<string, unknown>)[key];
    return typeof val === "string" ? val : null;
  }
  return null;
}

async function dispatchSignedWebhook(
  rawBody: string,
  signature: string,
  secret: string,
  options?: TestToolsServiceOptions,
): Promise<{ status: number; body: Record<string, unknown> }> {
  // When an isolated Prisma client is injected (integration tests), run the exact
  // same HMAC verification + schema parse + transactional processor against that
  // client so tests never touch the global DATABASE_URL.
  if (options?.prisma) {
    if (!verifyWebhookSignature(rawBody, signature, secret)) {
      return {
        status: 401,
        body: {
          error: "Invalid or missing webhook signature",
          code: "INVALID_WEBHOOK_SIGNATURE",
        },
      };
    }

    const parsed = paymentWebhookSchema.parse(JSON.parse(rawBody));
    const result = await processVerifiedPaymentWebhook(parsed, {
      prisma: options.prisma,
    });
    return {
      status: result.outcome === "rejected" ? 400 : 200,
      body: { data: result },
    };
  }

  // Standard runtime path: invoke the real webhook route handler directly.
  const request = new Request(
    "http://internal.prowider.local/api/webhook/payment-success",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [WEBHOOK_SIGNATURE_HEADER]: signature,
      },
      body: rawBody,
    },
  );
  const response = await paymentWebhookRoutePost(request);
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body };
}

/**
 * Simulates payment webhooks server-side using the real signature verification
 * and processing pipeline. Never returns the webhook secret or signature.
 * Never allows arbitrary external references to target real customer payments.
 */
export async function simulateWebhookEvent(
  input: WebhookSimulateInput,
  options?: TestToolsServiceOptions,
): Promise<WebhookSimulateResultDto> {
  const prisma = options?.prisma ?? getPrismaClient();
  const secret = options?.webhookSecret ?? getPaymentWebhookSecret();

  if (!secret) {
    throw new AppError(
      500,
      "WEBHOOK_NOT_CONFIGURED",
      "Payment webhook verification is not configured.",
    );
  }

  // 1. Invalid signature test: send a bad signature without creating stray DB rows.
  if (input.mode === "invalid_signature") {
    const eventId = `${TEST_TOOL_EVENT_PREFIX}invalidsig_${crypto.randomUUID()}`;
    const externalReference = `sub_testtool_invalidsig_${crypto.randomUUID()}`;
    const rawBody = JSON.stringify({
      eventId,
      eventType: "payment.succeeded",
      externalReference,
      amount: "999.00",
      currency: "INR",
      occurredAt: new Date().toISOString(),
    });

    const dispatched = await dispatchSignedWebhook(
      rawBody,
      "0".repeat(64),
      secret,
      options,
    );

    return {
      mode: "invalid_signature",
      httpStatus: dispatched.status,
      eventId,
      externalReference,
      outcome:
        typeof dispatched.body.code === "string"
          ? dispatched.body.code
          : "rejected",
      message:
        typeof dispatched.body.error === "string"
          ? dispatched.body.error
          : "Invalid webhook signature rejected with no database mutation.",
    };
  }

  // 2. Duplicate replay: strictly restricted to an existing evt_testtool_* event.
  if (input.mode === "duplicate") {
    const targetEvent = input.eventId
      ? await prisma.paymentEvent.findUnique({
          where: { eventId: input.eventId },
        })
      : await prisma.paymentEvent.findFirst({
          where: {
            eventId: { startsWith: TEST_TOOL_EVENT_PREFIX },
            processingStatus: PaymentEventProcessingStatus.PROCESSED,
          },
          orderBy: { createdAt: "desc" },
        });

    if (!targetEvent) {
      throw new NotFoundError(
        "No previous test-tool webhook event found to replay. Run a success or failed simulation first.",
        "TEST_TOOL_EVENT_NOT_FOUND",
      );
    }

    if (!targetEvent.eventId.startsWith(TEST_TOOL_EVENT_PREFIX)) {
      throw new ValidationError(
        "Duplicate replay is restricted to events created by test tools.",
      );
    }

    const externalReference = readJsonStringField(
      targetEvent.payload,
      "externalReference",
    );
    const amount = readJsonStringField(targetEvent.payload, "amount");
    const currency = readJsonStringField(targetEvent.payload, "currency");
    const eventType = readJsonStringField(targetEvent.payload, "eventType");

    if (!externalReference || !amount || !currency || !eventType) {
      throw new ValidationError(
        "Stored test-tool webhook event payload is incomplete and cannot be replayed.",
      );
    }

    const rawBody = JSON.stringify({
      eventId: targetEvent.eventId,
      eventType,
      externalReference,
      amount,
      currency,
    });
    const signature = signWebhookPayload(rawBody, secret);
    const dispatched = await dispatchSignedWebhook(
      rawBody,
      signature,
      secret,
      options,
    );
    const data = dispatched.body.data as Record<string, unknown> | undefined;

    return {
      mode: "duplicate",
      httpStatus: dispatched.status,
      eventId: targetEvent.eventId,
      externalReference,
      outcome: typeof data?.outcome === "string" ? data.outcome : "unknown",
      message:
        typeof data?.message === "string"
          ? data.message
          : "Duplicate webhook replayed.",
      paymentStatus: data?.paymentStatus as WebhookSimulateResultDto["paymentStatus"],
      subscriptionStatus:
        data?.subscriptionStatus as WebhookSimulateResultDto["subscriptionStatus"],
      quotaReset: typeof data?.quotaReset === "boolean" ? data.quotaReset : undefined,
    };
  }

  // 3. Success or failed simulation: always create a fresh synthetic pending subscription.
  if (!input.providerId) {
    throw new ValidationError(
      "providerId is required for success and failed webhook simulations.",
    );
  }

  const pending = await createPendingSubscription(
    {
      providerId: input.providerId,
      amount: "999.00",
      currency: "INR",
    },
    { prisma },
  );

  const eventId = `${TEST_TOOL_EVENT_PREFIX}${input.mode}_${crypto.randomUUID()}`;
  const eventType =
    input.mode === "success" ? "payment.succeeded" : "payment.failed";
  const rawBody = JSON.stringify({
    eventId,
    eventType,
    externalReference: pending.payment.externalReference,
    amount: pending.payment.amount,
    currency: pending.payment.currency,
    occurredAt: new Date().toISOString(),
  });

  const signature = signWebhookPayload(rawBody, secret);
  const dispatched = await dispatchSignedWebhook(
    rawBody,
    signature,
    secret,
    options,
  );
  const data = dispatched.body.data as Record<string, unknown> | undefined;

  return {
    mode: input.mode,
    httpStatus: dispatched.status,
    eventId,
    externalReference: pending.payment.externalReference,
    outcome: typeof data?.outcome === "string" ? data.outcome : "unknown",
    message:
      typeof data?.message === "string"
        ? data.message
        : `Simulated ${eventType} webhook executed.`,
    paymentStatus: data?.paymentStatus as WebhookSimulateResultDto["paymentStatus"],
    subscriptionStatus:
      data?.subscriptionStatus as WebhookSimulateResultDto["subscriptionStatus"],
    quotaReset: typeof data?.quotaReset === "boolean" ? data.quotaReset : undefined,
  };
}

/**
 * Safely deletes ONLY positively identified synthetic [TEST-TOOL] leads and their
 * child records in strict FK order (notifications -> lead_assignments ->
 * allocation_attempts -> leads), plus isolated evt_testtool_* payment events.
 *
 * Never uses TRUNCATE. Never deletes providers, services, provider_services,
 * allocation_states, subscriptions, payments, or real customer leads.
 * Never resets rotation_index. Never allows negative quota counts.
 */
export async function clearSyntheticTestData(
  options?: TestToolsServiceOptions,
): Promise<ClearTestDataResultDto> {
  const prisma = options?.prisma ?? getPrismaClient();

  return prisma.$transaction(async (tx) => {
    const syntheticLeads = await tx.lead.findMany({
      where: SYNTHETIC_LEAD_WHERE,
      select: { id: true },
    });
    const leadIds = syntheticLeads.map((l) => l.id);

    let notificationsDeleted = 0;
    let leadAssignmentsDeleted = 0;
    let allocationAttemptsDeleted = 0;
    let leadsDeleted = 0;
    const quotasAdjusted: QuotaAdjustmentDto[] = [];
    const quotasSkipped: QuotaSkipDto[] = [];

    if (leadIds.length > 0) {
      const assignments = await tx.leadAssignment.findMany({
        where: { leadId: { in: leadIds } },
        select: { id: true, providerId: true, assignedAt: true },
      });
      const assignmentIds = assignments.map((a) => a.id);

      // Group assignments by (providerId, UTC monthStart) for safe quota accounting.
      const groupMap = new Map<
        string,
        {
          providerId: string;
          monthStart: Date;
          count: number;
          earliestAssignedAt: Date;
        }
      >();
      for (const assignment of assignments) {
        const monthStart = getUtcMonthStart(assignment.assignedAt);
        const key = `${assignment.providerId}:${formatUtcMonth(monthStart)}`;
        const existing = groupMap.get(key);
        if (!existing) {
          groupMap.set(key, {
            providerId: assignment.providerId,
            monthStart,
            count: 1,
            earliestAssignedAt: assignment.assignedAt,
          });
        } else {
          existing.count += 1;
          if (assignment.assignedAt < existing.earliestAssignedAt) {
            existing.earliestAssignedAt = assignment.assignedAt;
          }
        }
      }

      // Delete children in strict FK-safe order (ON DELETE RESTRICT).
      if (assignmentIds.length > 0) {
        const notifRes = await tx.notification.deleteMany({
          where: { leadAssignmentId: { in: assignmentIds } },
        });
        notificationsDeleted = notifRes.count;

        const asgRes = await tx.leadAssignment.deleteMany({
          where: { id: { in: assignmentIds } },
        });
        leadAssignmentsDeleted = asgRes.count;
      }

      const attemptRes = await tx.allocationAttempt.deleteMany({
        where: { leadId: { in: leadIds } },
      });
      allocationAttemptsDeleted = attemptRes.count;

      const leadRes = await tx.lead.deleteMany({
        where: { id: { in: leadIds } },
      });
      leadsDeleted = leadRes.count;

      // Sort deterministically by providerId + month to avoid deadlocks.
      const sortedGroups = Array.from(groupMap.values()).sort((a, b) =>
        `${a.providerId}:${a.monthStart.toISOString()}`.localeCompare(
          `${b.providerId}:${b.monthStart.toISOString()}`,
        ),
      );

      for (const group of sortedGroups) {
        const monthIso = group.monthStart.toISOString().slice(0, 10);
        const monthLabel = formatUtcMonth(group.monthStart);

        const lockedRows = await tx.$queryRaw<
          Array<{ id: string; used_count: number }>
        >`
          SELECT "id", "used_count"
          FROM "provider_monthly_quotas"
          WHERE "provider_id" = ${group.providerId}::uuid
            AND "month" = ${monthIso}::date
          FOR UPDATE
        `;
        const quotaRow = lockedRows[0];
        if (!quotaRow) {
          quotasSkipped.push({
            providerId: group.providerId,
            month: monthLabel,
            removedAssignments: group.count,
            reason: "QUOTA_RECORD_NOT_FOUND",
          });
          continue;
        }

        // Skip decrementing if a successful payment webhook may have reset quota
        // since the earliest deleted test assignment.
        const possibleReset = await tx.paymentEvent.findFirst({
          where: {
            processingStatus: PaymentEventProcessingStatus.PROCESSED,
            eventType: "payment.succeeded",
            processedAt: { gte: group.earliestAssignedAt },
            payment: { providerId: group.providerId },
          },
          select: { id: true },
        });

        if (possibleReset) {
          quotasSkipped.push({
            providerId: group.providerId,
            month: monthLabel,
            removedAssignments: group.count,
            reason: "POSSIBLE_QUOTA_RESET_SINCE_ASSIGNMENT",
          });
          continue;
        }

        const nextUsedCount = Math.max(0, quotaRow.used_count - group.count);
        await tx.$executeRaw`
          UPDATE "provider_monthly_quotas"
          SET "used_count" = GREATEST(0, "used_count" - ${group.count}),
              "updated_at" = NOW()
          WHERE "id" = ${quotaRow.id}::uuid
        `;

        quotasAdjusted.push({
          providerId: group.providerId,
          month: monthLabel,
          removedAssignments: group.count,
          previousUsedCount: quotaRow.used_count,
          newUsedCount: nextUsedCount,
        });
      }
    }

    // Only delete payment_events positively identified as evt_testtool_* where no
    // non-test event is attached to the same payment record.
    const paymentEventsDeleted = await tx.$executeRaw`
      DELETE FROM "payment_events" pe
      WHERE starts_with(pe."event_id", ${TEST_TOOL_EVENT_PREFIX})
        AND NOT EXISTS (
          SELECT 1
          FROM "payment_events" pe2
          WHERE pe2."payment_id" = pe."payment_id"
            AND NOT starts_with(pe2."event_id", ${TEST_TOOL_EVENT_PREFIX})
        )
    `;

    return {
      deleted: {
        notifications: notificationsDeleted,
        leadAssignments: leadAssignmentsDeleted,
        allocationAttempts: allocationAttemptsDeleted,
        leads: leadsDeleted,
        paymentEvents: Number(paymentEventsDeleted),
      },
      quotasAdjusted,
      quotasSkipped,
      note: "Subscriptions, payments, providers, services, provider_services, allocation_states (rotation_index), and real customer leads were preserved.",
    };
  }, ALLOCATION_TRANSACTION_OPTIONS);
}
