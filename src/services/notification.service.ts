import {
  NotificationStatus,
  type Prisma,
  type PrismaClient,
} from "@/generated/prisma/client";
import { getPrismaClient } from "@/lib/db/prisma";
import { ConflictError, NotFoundError } from "@/lib/errors";
import {
  simulatedNotificationSender,
  type NotificationPayload,
  type NotificationSender,
  type NotificationSendResult,
} from "@/services/notification-sender";
import type {
  NotificationDto,
  NotificationRetryResultDto,
} from "@/types/notification";

export const NOTIFICATION_BACKOFF_BASE_MS = 60_000;
export const NOTIFICATION_BACKOFF_CAP_MS = 60 * 60_000;
export const NOTIFICATION_LEASE_DURATION_MS = 60_000;
export const MAX_NOTIFICATION_ERROR_LENGTH = 500;

export interface NotificationServiceOptions {
  prisma?: PrismaClient;
  sender?: NotificationSender;
  now?: () => Date;
  leaseDurationMs?: number;
}

interface ClaimedNotificationRow {
  notification_id: string;
  claimed_attempts: number;
  lead_assignment_id: string;
  lead_id: string;
  provider_id: string;
  provider_name: string;
  provider_email: string | null;
  service_id: string;
  service_name: string;
  service_slug: string;
  customer_name: string;
  city: string;
}

interface NotificationRecord {
  id: string;
  leadAssignmentId: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  nextRetryAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function toNotificationDto(row: NotificationRecord): NotificationDto {
  return {
    id: row.id,
    leadAssignmentId: row.leadAssignmentId,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    nextRetryAt: row.nextRetryAt?.toISOString() ?? null,
    sentAt: row.sentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Computes exponential retry backoff: 1m, 2m, 4m, 8m, ... capped at 60m.
 */
export function computeNextRetryAt(attempts: number, now = new Date()): Date {
  const exponent = Math.max(0, attempts - 1);
  const delayMs = Math.min(
    NOTIFICATION_BACKOFF_CAP_MS,
    NOTIFICATION_BACKOFF_BASE_MS * 2 ** exponent,
  );
  return new Date(now.getTime() + delayMs);
}

/**
 * Strips stack traces, URLs, credentials, tokens, and excessive length so
 * stored notification errors are safe to persist and return over APIs.
 */
export function sanitizeNotificationError(error: unknown): string {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Notification delivery failed.";

  // Keep only the first line to remove embedded stack traces.
  const firstLine = rawMessage.split(/\r?\n/, 1)[0] ?? "";

  const redacted = firstLine
    .replace(
      /\b(?:postgres(?:ql)?|https?|smtps?|rediss?|amqps?|mysql|mongodb(?:\+srv)?):\/\/[^\s]+/gi,
      "[REDACTED_URL]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, "Basic [REDACTED]")
    .replace(
      /(?:^|(?<=[\s,;&?(]))([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|authorization|access_token|client_secret|refresh_token))\s*[:=]\s*[^\s,;]+/gi,
      "$1=[REDACTED]",
    )
    .replace(/\s+/g, " ")
    .trim();

  if (!redacted) {
    return "Notification delivery failed.";
  }

  return redacted.length > MAX_NOTIFICATION_ERROR_LENGTH
    ? `${redacted.slice(0, MAX_NOTIFICATION_ERROR_LENGTH - 3)}...`
    : redacted;
}

/**
 * Idempotently creates one PENDING notification row per assignment inside an
 * existing database transaction. Safe to invoke repeatedly due to the unique
 * constraint on notifications.lead_assignment_id.
 */
export async function ensureNotificationsForAssignments(
  tx: Prisma.TransactionClient,
  assignmentIds: readonly string[],
): Promise<void> {
  if (assignmentIds.length === 0) {
    return;
  }

  await tx.notification.createMany({
    data: assignmentIds.map((leadAssignmentId) => ({
      leadAssignmentId,
      status: NotificationStatus.PENDING,
      attempts: 0,
    })),
    skipDuplicates: true,
  });
}

function isLeaseActive(
  row: {
    status: NotificationStatus;
    attempts: number;
    nextRetryAt: Date | null;
  },
  now: Date,
): boolean {
  return (
    row.status === NotificationStatus.PENDING &&
    row.attempts > 0 &&
    row.nextRetryAt !== null &&
    row.nextRetryAt > now
  );
}

/**
 * Atomically claims a notification row in a single SQL round trip using
 * UPDATE ... RETURNING joined with delivery payload metadata.
 * Preserves row-level locking, SENT rejection, active lease checks, expired
 * lease recovery, and backoff enforcement without holding an interactive tx.
 */
async function claimNotificationForDelivery(
  prisma: PrismaClient,
  params: {
    notificationId: string;
    bypassBackoff: boolean;
    leaseDurationMs: number;
    now: Date;
  },
): Promise<{
  notificationId: string;
  claimedAttempts: number;
  payload: NotificationPayload;
}> {
  const nowIso = params.now.toISOString();
  const leaseExpiresIso = new Date(
    params.now.getTime() + params.leaseDurationMs,
  ).toISOString();

  const claimedRows = await prisma.$queryRaw<ClaimedNotificationRow[]>`
    WITH claimed AS (
      UPDATE "notifications" n
      SET "status" = 'PENDING'::"NotificationStatus",
          "attempts" = n."attempts" + 1,
          "next_retry_at" = ${leaseExpiresIso}::timestamptz,
          "updated_at" = NOW()
      WHERE n."id" = ${params.notificationId}::uuid
        AND n."status" <> 'SENT'::"NotificationStatus"
        AND NOT (
          n."status" = 'PENDING'::"NotificationStatus"
          AND n."attempts" > 0
          AND n."next_retry_at" IS NOT NULL
          AND n."next_retry_at" > ${nowIso}::timestamptz
        )
        AND (
          ${params.bypassBackoff}::boolean = true
          OR n."status" <> 'FAILED'::"NotificationStatus"
          OR n."next_retry_at" IS NULL
          OR n."next_retry_at" <= ${nowIso}::timestamptz
        )
      RETURNING n."id", n."lead_assignment_id", n."attempts"
    )
    SELECT
      c."id" AS "notification_id",
      c."attempts" AS "claimed_attempts",
      la."id" AS "lead_assignment_id",
      l."id" AS "lead_id",
      p."id" AS "provider_id",
      p."name" AS "provider_name",
      p."email" AS "provider_email",
      s."id" AS "service_id",
      s."name" AS "service_name",
      s."slug" AS "service_slug",
      l."customer_name",
      l."city"
    FROM claimed c
    INNER JOIN "lead_assignments" la ON la."id" = c."lead_assignment_id"
    INNER JOIN "providers" p ON p."id" = la."provider_id"
    INNER JOIN "leads" l ON l."id" = la."lead_id"
    INNER JOIN "services" s ON s."id" = l."service_id"
  `;

  const claimed = claimedRows[0];
  if (claimed) {
    return {
      notificationId: claimed.notification_id,
      claimedAttempts: claimed.claimed_attempts,
      payload: {
        notificationId: claimed.notification_id,
        leadAssignmentId: claimed.lead_assignment_id,
        leadId: claimed.lead_id,
        providerId: claimed.provider_id,
        providerName: claimed.provider_name,
        providerEmail: claimed.provider_email,
        serviceId: claimed.service_id,
        serviceName: claimed.service_name,
        serviceSlug: claimed.service_slug,
        customerName: claimed.customer_name,
        city: claimed.city,
      },
    };
  }

  // Only perform a follow-up read on rejection to return the exact error code.
  const existing = await prisma.notification.findUnique({
    where: { id: params.notificationId },
    select: {
      status: true,
      attempts: true,
      nextRetryAt: true,
    },
  });

  if (!existing) {
    throw new NotFoundError(
      "Notification not found.",
      "NOTIFICATION_NOT_FOUND",
    );
  }

  if (existing.status === NotificationStatus.SENT) {
    throw new ConflictError(
      "Notification has already been sent.",
      "NOTIFICATION_ALREADY_SENT",
    );
  }

  if (isLeaseActive(existing, params.now)) {
    throw new ConflictError(
      "Notification delivery is already in progress.",
      "NOTIFICATION_DELIVERY_IN_PROGRESS",
    );
  }

  if (
    !params.bypassBackoff &&
    existing.status === NotificationStatus.FAILED &&
    existing.nextRetryAt !== null &&
    existing.nextRetryAt > params.now
  ) {
    throw new ConflictError(
      "Notification retry is not due yet.",
      "NOTIFICATION_RETRY_NOT_DUE",
    );
  }

  throw new ConflictError(
    "Notification delivery is already in progress.",
    "NOTIFICATION_DELIVERY_IN_PROGRESS",
  );
}

/**
 * Fenced single-query finalization using UPDATE ... RETURNING.
 * Prevents a stale worker whose lease expired from overwriting a newer retry.
 */
async function finalizeNotificationDelivery(
  prisma: PrismaClient,
  params: {
    notificationId: string;
    claimedAttempts: number;
    outcome: NotificationSendResult;
    now: Date;
    throwOnLeaseLost: boolean;
  },
): Promise<{ superseded: boolean; record: NotificationRecord }> {
  const sentAtIso = params.outcome.ok ? params.now.toISOString() : null;
  const lastError = params.outcome.ok
    ? null
    : sanitizeNotificationError(params.outcome.error);
  const nextRetryAtIso = params.outcome.ok
    ? null
    : computeNextRetryAt(params.claimedAttempts, params.now).toISOString();

  const updatedRows = await prisma.$queryRaw<NotificationRecord[]>`
    UPDATE "notifications"
    SET "status" = ${params.outcome.ok ? "SENT" : "FAILED"}::"NotificationStatus",
        "sent_at" = ${sentAtIso}::timestamptz,
        "last_error" = ${lastError},
        "next_retry_at" = ${nextRetryAtIso}::timestamptz,
        "updated_at" = NOW()
    WHERE "id" = ${params.notificationId}::uuid
      AND "status" = 'PENDING'::"NotificationStatus"
      AND "attempts" = ${params.claimedAttempts}
    RETURNING
      "id",
      "lead_assignment_id" AS "leadAssignmentId",
      "status",
      "attempts",
      "last_error" AS "lastError",
      "next_retry_at" AS "nextRetryAt",
      "sent_at" AS "sentAt",
      "created_at" AS "createdAt",
      "updated_at" AS "updatedAt"
  `;

  const updated = updatedRows[0];
  if (!updated) {
    if (params.throwOnLeaseLost) {
      throw new ConflictError(
        "Notification lease was superseded by a newer attempt.",
        "NOTIFICATION_LEASE_LOST",
      );
    }

    const current = await prisma.notification.findUniqueOrThrow({
      where: { id: params.notificationId },
    });
    return { superseded: true, record: current };
  }

  return { superseded: false, record: updated };
}

async function executeNotificationAttempt(
  prisma: PrismaClient,
  notificationId: string,
  params: {
    sender: NotificationSender;
    bypassBackoff: boolean;
    throwOnLeaseLost: boolean;
    leaseDurationMs: number;
    nowFn: () => Date;
  },
): Promise<NotificationRetryResultDto> {
  const claim = await claimNotificationForDelivery(prisma, {
    notificationId,
    bypassBackoff: params.bypassBackoff,
    leaseDurationMs: params.leaseDurationMs,
    now: params.nowFn(),
  });

  // Delivery strictly executes outside any database transaction.
  let outcome: NotificationSendResult;
  try {
    outcome = await params.sender.send(claim.payload);
  } catch (error) {
    outcome = { ok: false, error: sanitizeNotificationError(error) };
  }

  const finalized = await finalizeNotificationDelivery(prisma, {
    notificationId: claim.notificationId,
    claimedAttempts: claim.claimedAttempts,
    outcome,
    now: params.nowFn(),
    throwOnLeaseLost: params.throwOnLeaseLost,
  });

  return {
    ...toNotificationDto(finalized.record),
    delivered:
      !finalized.superseded &&
      finalized.record.status === NotificationStatus.SENT,
  };
}

/**
 * Protected manual retry for a PENDING (unclaimed or expired lease) or FAILED
 * notification. Manual authorized retries bypass nextRetryAt backoff, while
 * still rejecting already-SENT notifications and active in-flight leases.
 */
export async function retryNotificationDelivery(
  notificationId: string,
  options?: NotificationServiceOptions,
): Promise<NotificationRetryResultDto> {
  const prisma = options?.prisma ?? getPrismaClient();
  const sender = options?.sender ?? simulatedNotificationSender;
  const nowFn = options?.now ?? (() => new Date());
  const leaseDurationMs =
    options?.leaseDurationMs ?? NOTIFICATION_LEASE_DURATION_MS;

  return executeNotificationAttempt(prisma, notificationId, {
    sender,
    bypassBackoff: true,
    throwOnLeaseLost: true,
    leaseDurationMs,
    nowFn,
  });
}

/**
 * Best-effort post-commit notification dispatch for newly assigned leads.
 * Each assignment is processed independently outside any allocation transaction.
 * Failures are recorded on the notification row and never thrown back to callers.
 */
export async function dispatchNotificationsForAssignments(
  prisma: PrismaClient,
  assignmentIds: readonly string[],
  options?: Omit<NotificationServiceOptions, "prisma">,
): Promise<NotificationRetryResultDto[]> {
  if (assignmentIds.length === 0) {
    return [];
  }

  const sender = options?.sender ?? simulatedNotificationSender;
  const nowFn = options?.now ?? (() => new Date());
  const leaseDurationMs =
    options?.leaseDurationMs ?? NOTIFICATION_LEASE_DURATION_MS;

  let notifications: Array<{ id: string }>;
  try {
    notifications = await prisma.notification.findMany({
      where: { leadAssignmentId: { in: [...assignmentIds] } },
      select: { id: true },
    });
  } catch (error) {
    console.error(
      "Notification dispatch error:",
      error instanceof Error ? error.name : "UnknownError",
    );
    return [];
  }

  const results: NotificationRetryResultDto[] = [];

  for (const notification of notifications) {
    try {
      const result = await executeNotificationAttempt(prisma, notification.id, {
        sender,
        bypassBackoff: false,
        throwOnLeaseLost: false,
        leaseDurationMs,
        nowFn,
      });
      results.push(result);
    } catch (error) {
      console.error(
        "Notification dispatch error:",
        error instanceof Error ? error.name : "UnknownError",
      );
      // Never let a single notification failure disrupt remaining assignments
      // or roll back/fail an already-committed lead allocation.
    }
  }

  return results;
}
