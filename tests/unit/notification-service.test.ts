import { afterEach, describe, expect, it, vi } from "vitest";

import { POST as retryNotificationRoutePost } from "@/app/api/notifications/[id]/retry/route";
import {
  assertNotificationsAdminAccess,
  NOTIFICATIONS_ADMIN_SECRET_HEADER,
} from "@/lib/notifications-auth";
import { notificationIdParamSchema } from "@/lib/validations/notification";
import { simulatedNotificationSender } from "@/services/notification-sender";
import {
  computeNextRetryAt,
  dispatchNotificationsForAssignments,
  MAX_NOTIFICATION_ERROR_LENGTH,
  NOTIFICATION_BACKOFF_BASE_MS,
  NOTIFICATION_BACKOFF_CAP_MS,
  retryNotificationDelivery,
  sanitizeNotificationError,
} from "@/services/notification.service";
import { NotificationStatus, type PrismaClient } from "@/generated/prisma/client";

const VALID_ADMIN_SECRET = "notifications-admin-secret-value-987654";
const DIFFERENT_TEST_TOOLS_SECRET = "test-tools-other-secret-value-123456";
const VALID_UUID = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("notification backoff and sanitization", () => {
  it("computes exponential retry backoff capped at 60 minutes", () => {
    const now = new Date("2026-12-22T12:00:00.000Z");

    expect(computeNextRetryAt(0, now).getTime() - now.getTime()).toBe(
      NOTIFICATION_BACKOFF_BASE_MS,
    );
    expect(computeNextRetryAt(1, now).getTime() - now.getTime()).toBe(
      NOTIFICATION_BACKOFF_BASE_MS,
    );
    expect(computeNextRetryAt(2, now).getTime() - now.getTime()).toBe(
      NOTIFICATION_BACKOFF_BASE_MS * 2,
    );
    expect(computeNextRetryAt(3, now).getTime() - now.getTime()).toBe(
      NOTIFICATION_BACKOFF_BASE_MS * 4,
    );
    expect(computeNextRetryAt(10, now).getTime() - now.getTime()).toBe(
      NOTIFICATION_BACKOFF_CAP_MS,
    );
  });

  it("sanitizes stack traces, credentials, URLs, and truncates long errors", () => {
    const errorWithSecrets = new Error(
      "Failed connecting to postgresql://alice:s3cr3t@db.internal/app Bearer tok_abc123 password=hunter2 api_key=key_999\n    at sendEmail (/app/src/mailer.ts:42:11)\n    at processTicksAndRejections",
    );

    const sanitized = sanitizeNotificationError(errorWithSecrets);
    expect(sanitized).not.toContain("s3cr3t");
    expect(sanitized).not.toContain("alice");
    expect(sanitized).not.toContain("tok_abc123");
    expect(sanitized).not.toContain("hunter2");
    expect(sanitized).not.toContain("key_999");
    expect(sanitized).not.toContain("at sendEmail");
    expect(sanitized).toContain("[REDACTED_URL]");
    expect(sanitized).toContain("Bearer [REDACTED]");
    expect(sanitized).toContain("password=[REDACTED]");
    expect(sanitized).toContain("api_key=[REDACTED]");

    expect(sanitizeNotificationError("   \n  ")).toBe(
      "Notification delivery failed.",
    );
    expect(sanitizeNotificationError(null)).toBe(
      "Notification delivery failed.",
    );

    const longMessage = "x".repeat(MAX_NOTIFICATION_ERROR_LENGTH + 200);
    const truncated = sanitizeNotificationError(longMessage);
    expect(truncated.length).toBe(MAX_NOTIFICATION_ERROR_LENGTH);
    expect(truncated.endsWith("...")).toBe(true);
  });

  it("redacts mail, cache, queue, database URLs, Basic auth, and token/secret variants", () => {
    const urls = [
      "smtp://mailer:smtp-pass@smtp.example.com:587",
      "smtps://mailer:smtps-pass@smtp.example.com:465",
      "redis://default:redis-pass@redis.internal:6379/0",
      "rediss://default:rediss-pass@redis.internal:6380/0",
      "amqp://broker:amqp-pass@mq.internal:5672/vhost",
      "amqps://broker:amqps-pass@mq.internal:5671/vhost",
      "mysql://admin:mysql-pass@mysql.internal:3306/app",
      "mongodb://admin:mongo-pass@mongo.internal:27017/app",
      "mongodb+srv://admin:atlas-pass@cluster.mongodb.net/app",
    ];

    for (const url of urls) {
      const sanitized = sanitizeNotificationError(`Connection failed: ${url}`);
      expect(sanitized).toBe("Connection failed: [REDACTED_URL]");
      expect(sanitized).not.toContain("pass");
    }

    const authAndKeys = sanitizeNotificationError(
      "Auth failed Basic dXNlcjpzZWNyZXQ= access_token=acc123 oauth_access_token=oacc456 _access_token=uacc789 client_secret=cs123 refresh_token=rt456 _refresh_token=urt789",
    );
    expect(authAndKeys).not.toContain("dXNlcjpzZWNyZXQ=");
    expect(authAndKeys).not.toContain("acc123");
    expect(authAndKeys).not.toContain("oacc456");
    expect(authAndKeys).not.toContain("uacc789");
    expect(authAndKeys).not.toContain("cs123");
    expect(authAndKeys).not.toContain("rt456");
    expect(authAndKeys).not.toContain("urt789");
    expect(authAndKeys).toContain("Basic [REDACTED]");
    expect(authAndKeys).toContain("access_token=[REDACTED]");
    expect(authAndKeys).toContain("oauth_access_token=[REDACTED]");
    expect(authAndKeys).toContain("_access_token=[REDACTED]");
    expect(authAndKeys).toContain("client_secret=[REDACTED]");
    expect(authAndKeys).toContain("refresh_token=[REDACTED]");
    expect(authAndKeys).toContain("_refresh_token=[REDACTED]");
  });

  it("default simulated sender succeeds without external I/O", async () => {
    const result = await simulatedNotificationSender.send({
      notificationId: VALID_UUID,
      leadAssignmentId: VALID_UUID,
      leadId: VALID_UUID,
      providerId: VALID_UUID,
      providerName: "Provider 1",
      providerEmail: "provider1@example.com",
      serviceId: VALID_UUID,
      serviceName: "Service 1",
      serviceSlug: "service-1",
      customerName: "Test Customer",
      city: "Delhi",
    });

    expect(result).toEqual({ ok: true });
  });
});

describe("notification validation and dedicated admin authentication", () => {
  it("validates notification UUID route parameters", () => {
    expect(notificationIdParamSchema.safeParse({ id: VALID_UUID }).success).toBe(
      true,
    );
    expect(
      notificationIdParamSchema.safeParse({ id: "not-a-uuid" }).success,
    ).toBe(false);
  });

  it("fails closed with 503 when NOTIFICATIONS_ADMIN_SECRET is missing or too short", async () => {
    vi.stubEnv("NOTIFICATIONS_ADMIN_SECRET", "");
    const missingRes = assertNotificationsAdminAccess(
      new Request(`http://localhost/api/notifications/${VALID_UUID}/retry`, {
        method: "POST",
        headers: { [NOTIFICATIONS_ADMIN_SECRET_HEADER]: VALID_ADMIN_SECRET },
      }),
    );
    expect(missingRes?.status).toBe(503);
    expect(await missingRes?.json()).toMatchObject({
      code: "NOTIFICATIONS_NOT_CONFIGURED",
    });

    vi.stubEnv("NOTIFICATIONS_ADMIN_SECRET", "short");
    const shortRes = assertNotificationsAdminAccess(
      new Request(`http://localhost/api/notifications/${VALID_UUID}/retry`, {
        method: "POST",
        headers: { [NOTIFICATIONS_ADMIN_SECRET_HEADER]: "short" },
      }),
    );
    expect(shortRes?.status).toBe(503);
  });

  it("rejects missing, wrong, or test-tools secrets with 401 without leaking secret", async () => {
    vi.stubEnv("NOTIFICATIONS_ADMIN_SECRET", VALID_ADMIN_SECRET);
    vi.stubEnv("TEST_TOOLS_SECRET", DIFFERENT_TEST_TOOLS_SECRET);

    const missing = assertNotificationsAdminAccess(
      new Request(`http://localhost/api/notifications/${VALID_UUID}/retry`, {
        method: "POST",
      }),
    );
    expect(missing?.status).toBe(401);

    const wrong = assertNotificationsAdminAccess(
      new Request(`http://localhost/api/notifications/${VALID_UUID}/retry`, {
        method: "POST",
        headers: {
          [NOTIFICATIONS_ADMIN_SECRET_HEADER]: DIFFERENT_TEST_TOOLS_SECRET,
        },
      }),
    );
    expect(wrong?.status).toBe(401);
    const body = await wrong?.json();
    expect(JSON.stringify(body)).not.toContain(VALID_ADMIN_SECRET);
  });

  it("allows requests presenting the matching NOTIFICATIONS_ADMIN_SECRET", () => {
    vi.stubEnv("NOTIFICATIONS_ADMIN_SECRET", VALID_ADMIN_SECRET);

    const req = new Request(
      `http://localhost/api/notifications/${VALID_UUID}/retry`,
      {
        method: "POST",
        headers: { [NOTIFICATIONS_ADMIN_SECRET_HEADER]: VALID_ADMIN_SECRET },
      },
    );
    expect(assertNotificationsAdminAccess(req)).toBeNull();
  });

  it("route handler enforces auth before UUID validation and returns 400 for invalid UUID", async () => {
    vi.stubEnv("NOTIFICATIONS_ADMIN_SECRET", VALID_ADMIN_SECRET);

    const unauthRes = await retryNotificationRoutePost(
      new Request("http://localhost/api/notifications/not-a-uuid/retry", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(unauthRes.status).toBe(401);

    const badIdRes = await retryNotificationRoutePost(
      new Request("http://localhost/api/notifications/not-a-uuid/retry", {
        method: "POST",
        headers: { [NOTIFICATIONS_ADMIN_SECRET_HEADER]: VALID_ADMIN_SECRET },
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(badIdRes.status).toBe(400);
    expect(await badIdRes.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("stale-worker finalization fencing and safe diagnostics", () => {
  function createMockPrisma(otherWorkerRecord: {
    id: string;
    leadAssignmentId: string;
    status: NotificationStatus;
    attempts: number;
    lastError: string | null;
    nextRetryAt: Date | null;
    sentAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    const claimedRow = [
      {
        notification_id: VALID_UUID,
        claimed_attempts: 2,
        lead_assignment_id: VALID_UUID,
        lead_id: VALID_UUID,
        provider_id: VALID_UUID,
        provider_name: "Provider 1",
        provider_email: "p1@example.com",
        service_id: VALID_UUID,
        service_name: "Service 1",
        service_slug: "service-1",
        customer_name: "Customer",
        city: "Delhi",
      },
    ];

    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce(claimedRow)
        .mockResolvedValueOnce([]),
      notification: {
        findMany: vi.fn(async () => [{ id: VALID_UUID }]),
        findUnique: vi.fn(async () => null),
        findUniqueOrThrow: vi.fn(async () => otherWorkerRecord),
      },
    };

    return prisma as unknown as PrismaClient;
  }

  it("throws NOTIFICATION_LEASE_LOST when manual retry finalize updates 0 rows", async () => {
    const now = new Date();
    const mockPrisma = createMockPrisma({
      id: VALID_UUID,
      leadAssignmentId: VALID_UUID,
      status: NotificationStatus.SENT,
      attempts: 3,
      lastError: null,
      nextRetryAt: null,
      sentAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await expect(
      retryNotificationDelivery(VALID_UUID, {
        prisma: mockPrisma,
        sender: { async send() { return { ok: true }; } },
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "NOTIFICATION_LEASE_LOST",
    });
  });

  it("returns delivered=false when automatic dispatch finalize updates 0 rows", async () => {
    const now = new Date();
    const mockPrisma = createMockPrisma({
      id: VALID_UUID,
      leadAssignmentId: VALID_UUID,
      status: NotificationStatus.SENT,
      attempts: 3,
      lastError: null,
      nextRetryAt: null,
      sentAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const results = await dispatchNotificationsForAssignments(
      mockPrisma,
      [VALID_UUID],
      { sender: { async send() { return { ok: true }; } } },
    );

    expect(results).toHaveLength(1);
    expect(results[0]!.delivered).toBe(false);
    expect(results[0]!.attempts).toBe(3);
  });

  it("logs only error class name when notification dispatch fails unexpectedly", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const mockPrisma = {
      notification: {
        findMany: vi.fn(async () => {
          throw new TypeError("secret=should-not-log");
        }),
      },
    } as unknown as PrismaClient;

    try {
      const results = await dispatchNotificationsForAssignments(mockPrisma, [
        VALID_UUID,
      ]);
      expect(results).toEqual([]);
      expect(errorSpy).toHaveBeenCalledWith(
        "Notification dispatch error:",
        "TypeError",
      );
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(
        "should-not-log",
      );
    } finally {
      errorSpy.mockRestore();
    }
  });
});
