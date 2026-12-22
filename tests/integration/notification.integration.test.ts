import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LeadStatus,
  NotificationStatus,
  PrismaClient,
} from "@/generated/prisma/client";
import { getUtcMonthStart } from "@/lib/date";
import { ConflictError, NotFoundError } from "@/lib/errors";
import {
  createAndAllocateLead,
  retryLeadAllocation,
} from "@/services/lead.service";
import type { NotificationSender } from "@/services/notification-sender";
import {
  dispatchNotificationsForAssignments,
  ensureNotificationsForAssignments,
  retryNotificationDelivery,
} from "@/services/notification.service";

import { assertIsolatedTestDatabaseUrl } from "./db-isolation";

/**
 * Isolated PostgreSQL integration suite for Phase 7C notification creation,
 * post-commit delivery durability, retry recovery, and lease concurrency.
 *
 * SAFETY: assertIsolatedTestDatabaseUrl() runs BEFORE any Prisma client or
 * database connection is created.
 */
describe("Phase 7C notification failure recovery (isolated DB)", () => {
  let prisma: PrismaClient | undefined;
  let serviceIds: Record<string, string> = {};
  let providerIdsByEmail: Record<string, string> = {};
  const currentMonth = getUtcMonthStart();

  beforeAll(() => {
    const isolatedUrl = assertIsolatedTestDatabaseUrl();
    const adapter = new PrismaPg({ connectionString: isolatedUrl });
    prisma = new PrismaClient({ adapter });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  function db(): PrismaClient {
    if (!prisma) {
      throw new Error("Isolated Prisma client was not initialized.");
    }
    return prisma;
  }

  beforeEach(async () => {
    const client = db();
    await client.$executeRaw`
      TRUNCATE TABLE
        "notifications",
        "payment_events",
        "payments",
        "subscriptions",
        "allocation_attempts",
        "lead_assignments",
        "leads",
        "provider_monthly_quotas",
        "allocation_states",
        "provider_services",
        "providers",
        "services"
      CASCADE
    `;

    const services = await Promise.all(
      [
        { name: "Service 1", slug: "service-1", description: "Test S1" },
        { name: "Service 2", slug: "service-2", description: "Test S2" },
        { name: "Service 3", slug: "service-3", description: "Test S3" },
      ].map((s) => client.service.create({ data: { ...s, isActive: true } })),
    );
    serviceIds = Object.fromEntries(services.map((s) => [s.slug, s.id]));

    const providers = await Promise.all(
      Array.from({ length: 8 }, (_, idx) => {
        const num = idx + 1;
        return client.provider.create({
          data: {
            name: `Provider ${num}`,
            email: `provider${num}@example.com`,
            isActive: true,
            monthlyQuota: 10,
          },
        });
      }),
    );
    providerIdsByEmail = Object.fromEntries(
      providers.map((p) => [p.email!, p.id]),
    );

    for (const provider of providers) {
      const num = Number(provider.name.replace("Provider ", ""));
      const slugs =
        num <= 4 ? ["service-1", "service-3"] : ["service-2", "service-3"];
      for (const slug of slugs) {
        await client.providerService.create({
          data: {
            providerId: provider.id,
            serviceId: serviceIds[slug]!,
          },
        });
      }
    }

    await client.allocationState.createMany({
      data: Object.values(serviceIds).map((serviceId) => ({
        serviceId,
        rotationIndex: 0,
      })),
    });
  });

  it("creates one notification per assignment and delivers them post-commit", async () => {
    const client = db();
    const result = await createAndAllocateLead(
      {
        customerName: "Notif Success",
        mobileNumber: "9100000001",
        city: "Delhi",
        description: "Need service 1",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    expect(result.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(result.assignments).toHaveLength(3);

    const assignmentIds = result.assignments.map((a) => a.id);
    const notifications = await client.notification.findMany({
      where: { leadAssignmentId: { in: assignmentIds } },
    });

    expect(notifications).toHaveLength(3);
    for (const notification of notifications) {
      expect(notification.status).toBe(NotificationStatus.SENT);
      expect(notification.attempts).toBe(1);
      expect(notification.sentAt).not.toBeNull();
      expect(notification.lastError).toBeNull();
      expect(notification.nextRetryAt).toBeNull();
    }

    // Calling ensureNotificationsForAssignments again stays strictly idempotent.
    await client.$transaction(async (tx) => {
      await ensureNotificationsForAssignments(tx, assignmentIds);
    });
    const afterReensure = await client.notification.findMany({
      where: { leadAssignmentId: { in: assignmentIds } },
    });
    expect(afterReensure).toHaveLength(3);
  });

  it("handles partial sender failure without blocking other notifications or rolling back allocation", async () => {
    const client = db();
    const partialSender: NotificationSender = {
      async send(payload) {
        if (payload.providerEmail === "provider1@example.com") {
          return { ok: false, error: "Temporary SMTP timeout" };
        }
        return { ok: true };
      },
    };

    const result = await createAndAllocateLead(
      {
        customerName: "Partial Failure",
        mobileNumber: "9100000002",
        city: "Mumbai",
        description: "Need service 1",
        serviceSlug: "service-1",
      },
      { prisma: client, notificationSender: partialSender },
    );

    expect(result.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(result.assignments).toHaveLength(3);

    const notifications = await client.notification.findMany({
      where: {
        leadAssignmentId: { in: result.assignments.map((a) => a.id) },
      },
      include: {
        leadAssignment: {
          include: { provider: { select: { email: true } } },
        },
      },
    });

    expect(notifications).toHaveLength(3);
    const failed = notifications.filter(
      (n) => n.status === NotificationStatus.FAILED,
    );
    const sent = notifications.filter(
      (n) => n.status === NotificationStatus.SENT,
    );

    expect(failed).toHaveLength(1);
    expect(failed[0]!.leadAssignment.provider.email).toBe(
      "provider1@example.com",
    );
    expect(failed[0]!.attempts).toBe(1);
    expect(failed[0]!.lastError).toBe("Temporary SMTP timeout");
    expect(failed[0]!.nextRetryAt).not.toBeNull();
    expect(failed[0]!.sentAt).toBeNull();

    expect(sent).toHaveLength(2);
    for (const s of sent) {
      expect(s.attempts).toBe(1);
      expect(s.sentAt).not.toBeNull();
    }
  });

  it("preserves committed allocation, quotas, and rotation when all notifications throw", async () => {
    const client = db();
    const throwingSender: NotificationSender = {
      async send() {
        throw new Error(
          "SMTP crashed token=supersecret123\n    at mailer.ts:99:1",
        );
      },
    };

    const result = await createAndAllocateLead(
      {
        customerName: "Complete Failure",
        mobileNumber: "9100000003",
        city: "Pune",
        description: "Need service 1",
        serviceSlug: "service-1",
      },
      { prisma: client, notificationSender: throwingSender },
    );

    expect(result.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(result.assignments).toHaveLength(3);

    const leadInDb = await client.lead.findUniqueOrThrow({
      where: { id: result.lead.id },
    });
    expect(leadInDb.status).toBe(LeadStatus.ALLOCATED);

    const quotas = await client.providerMonthlyQuota.findMany({
      where: { month: currentMonth, usedCount: { gt: 0 } },
    });
    expect(quotas).toHaveLength(3);

    const state = await client.allocationState.findUniqueOrThrow({
      where: { serviceId: serviceIds["service-1"]! },
    });
    expect(state.rotationIndex).toBe(2);

    const notifications = await client.notification.findMany({
      where: {
        leadAssignmentId: { in: result.assignments.map((a) => a.id) },
      },
    });
    expect(notifications).toHaveLength(3);
    for (const notification of notifications) {
      expect(notification.status).toBe(NotificationStatus.FAILED);
      expect(notification.attempts).toBe(1);
      expect(notification.lastError).not.toContain("supersecret123");
      expect(notification.lastError).not.toContain("at mailer.ts");
      expect(notification.lastError).toContain("token=[REDACTED]");
      expect(notification.nextRetryAt).not.toBeNull();
    }
  });

  it("creates and dispatches notifications when retryLeadAllocation succeeds", async () => {
    const client = db();
    // Temporarily deactivate mandatory provider 1 so initial allocation fails.
    await client.provider.update({
      where: { id: providerIdsByEmail["provider1@example.com"]! },
      data: { isActive: false },
    });

    const initial = await createAndAllocateLead(
      {
        customerName: "Retry Lead",
        mobileNumber: "9100000004",
        city: "Chennai",
        description: "Need service 1",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );
    expect(initial.lead.status).toBe(LeadStatus.FAILED);
    expect(await client.notification.count()).toBe(0);

    // Re-activate provider 1 and retry allocation.
    await client.provider.update({
      where: { id: providerIdsByEmail["provider1@example.com"]! },
      data: { isActive: true },
    });

    const retried = await retryLeadAllocation(initial.lead.id, {
      prisma: client,
    });
    expect(retried.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(retried.assignments).toHaveLength(3);

    const notifications = await client.notification.findMany({
      where: {
        leadAssignmentId: { in: retried.assignments.map((a) => a.id) },
      },
    });
    expect(notifications).toHaveLength(3);
    expect(
      notifications.every((n) => n.status === NotificationStatus.SENT),
    ).toBe(true);
  });

  it("manual retry bypasses nextRetryAt, handles repeated failure and success, and rejects SENT or unknown IDs", async () => {
    const client = db();
    const failOnce: NotificationSender = {
      async send() {
        return { ok: false, error: "Initial failure" };
      },
    };

    const created = await createAndAllocateLead(
      {
        customerName: "Manual Retry",
        mobileNumber: "9100000005",
        city: "Jaipur",
        description: "Need service 1",
        serviceSlug: "service-1",
      },
      { prisma: client, notificationSender: failOnce },
    );

    const notification = await client.notification.findFirstOrThrow({
      where: { leadAssignmentId: created.assignments[0]!.id },
    });
    expect(notification.status).toBe(NotificationStatus.FAILED);
    expect(notification.attempts).toBe(1);
    expect(notification.nextRetryAt!.getTime()).toBeGreaterThan(Date.now());

    // Second failure should bypass future nextRetryAt, increment attempts, and extend backoff.
    const failedAgain = await retryNotificationDelivery(notification.id, {
      prisma: client,
      sender: { async send() { return { ok: false, error: "Still failing" }; } },
    });
    expect(failedAgain.delivered).toBe(false);
    expect(failedAgain.status).toBe(NotificationStatus.FAILED);
    expect(failedAgain.attempts).toBe(2);
    expect(failedAgain.lastError).toBe("Still failing");
    expect(failedAgain.nextRetryAt).not.toBeNull();
    expect(failedAgain.sentAt).toBeNull();

    // Third attempt succeeds.
    const succeeded = await retryNotificationDelivery(notification.id, {
      prisma: client,
      sender: { async send() { return { ok: true }; } },
    });
    expect(succeeded.delivered).toBe(true);
    expect(succeeded.status).toBe(NotificationStatus.SENT);
    expect(succeeded.attempts).toBe(3);
    expect(succeeded.lastError).toBeNull();
    expect(succeeded.nextRetryAt).toBeNull();
    expect(succeeded.sentAt).not.toBeNull();

    // Retrying an already SENT notification rejects with 409 without invoking sender.
    const sendSpy = vi.fn(async () => ({ ok: true as const }));
    await expect(
      retryNotificationDelivery(notification.id, {
        prisma: client,
        sender: { send: sendSpy },
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "NOTIFICATION_ALREADY_SENT",
    });
    expect(sendSpy).not.toHaveBeenCalled();

    const unchanged = await client.notification.findUniqueOrThrow({
      where: { id: notification.id },
    });
    expect(unchanged.attempts).toBe(3);

    // Unknown ID rejects with 404.
    await expect(
      retryNotificationDelivery("99999999-9999-4999-8999-999999999999", {
        prisma: client,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("prevents concurrent duplicate deliveries via an active lease and recovers expired leases", async () => {
    const client = db();
    const created = await createAndAllocateLead(
      {
        customerName: "Lease Test",
        mobileNumber: "9100000006",
        city: "Hyderabad",
        description: "Need service 1",
        serviceSlug: "service-1",
      },
      {
        prisma: client,
        notificationSender: {
          async send() {
            return { ok: false, error: "Temporary failure" };
          },
        },
      },
    );

    const notification = await client.notification.findFirstOrThrow({
      where: { leadAssignmentId: created.assignments[0]!.id },
    });

    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });

    const slowSender: NotificationSender = {
      async send() {
        signalStarted();
        await sendGate;
        return { ok: true };
      },
    };

    const firstAttemptPromise = retryNotificationDelivery(notification.id, {
      prisma: client,
      sender: slowSender,
      leaseDurationMs: 60_000,
    });

    await started;

    // While first attempt holds the active lease, a concurrent retry must be rejected.
    const secondSpy = vi.fn(async () => ({ ok: true as const }));
    await expect(
      retryNotificationDelivery(notification.id, {
        prisma: client,
        sender: { send: secondSpy },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ConflictError &&
        err.code === "NOTIFICATION_DELIVERY_IN_PROGRESS",
    );
    expect(secondSpy).not.toHaveBeenCalled();

    releaseSend();
    const firstResult = await firstAttemptPromise;
    expect(firstResult.status).toBe(NotificationStatus.SENT);
    expect(firstResult.attempts).toBe(2);

    // Simulate a crashed worker with an expired PENDING lease on a second notification.
    const crashedNotif = await client.notification.findFirstOrThrow({
      where: { leadAssignmentId: created.assignments[1]!.id },
    });
    await client.notification.update({
      where: { id: crashedNotif.id },
      data: {
        status: NotificationStatus.PENDING,
        attempts: 1,
        nextRetryAt: new Date(Date.now() - 5_000),
      },
    });

    const recovered = await retryNotificationDelivery(crashedNotif.id, {
      prisma: client,
      sender: { async send() { return { ok: true }; } },
    });
    expect(recovered.delivered).toBe(true);
    expect(recovered.status).toBe(NotificationStatus.SENT);
    expect(recovered.attempts).toBe(2);
    expect(recovered.sentAt).not.toBeNull();
  });

  it("rejects stale manual retry with NOTIFICATION_LEASE_LOST and prevents stale automatic dispatch from overwriting newer result", async () => {
    const client = db();
    const created = await createAndAllocateLead(
      {
        customerName: "Stale Fencing Test",
        mobileNumber: "9100000007",
        city: "Kolkata",
        description: "Need service 1",
        serviceSlug: "service-1",
      },
      {
        prisma: client,
        notificationSender: {
          async send() {
            return { ok: false, error: "Initial failure" };
          },
        },
      },
    );

    // Case 1: Stale manual retry loses its expired lease before finalizing.
    const manualNotif = await client.notification.findFirstOrThrow({
      where: { leadAssignmentId: created.assignments[0]!.id },
    });

    let staleManualStarted!: () => void;
    const staleManualInFlight = new Promise<void>((resolve) => {
      staleManualStarted = resolve;
    });
    let releaseStaleManual!: () => void;
    const staleManualGate = new Promise<void>((resolve) => {
      releaseStaleManual = resolve;
    });

    const staleManualPromise = retryNotificationDelivery(manualNotif.id, {
      prisma: client,
      leaseDurationMs: 1,
      sender: {
        async send() {
          staleManualStarted();
          await staleManualGate;
          return { ok: false, error: "Stale failure should not overwrite SENT" };
        },
      },
    });

    await staleManualInFlight;
    // Force lease expiry so a newer retry can reclaim while the stale worker is still in flight.
    await client.notification.update({
      where: { id: manualNotif.id },
      data: { nextRetryAt: new Date(Date.now() - 5_000) },
    });

    const newerManual = await retryNotificationDelivery(manualNotif.id, {
      prisma: client,
      sender: { async send() { return { ok: true }; } },
    });
    expect(newerManual.delivered).toBe(true);
    expect(newerManual.status).toBe(NotificationStatus.SENT);
    expect(newerManual.attempts).toBe(3);

    releaseStaleManual();
    await expect(staleManualPromise).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ConflictError && err.code === "NOTIFICATION_LEASE_LOST",
    );

    const manualAfter = await client.notification.findUniqueOrThrow({
      where: { id: manualNotif.id },
    });
    expect(manualAfter.status).toBe(NotificationStatus.SENT);
    expect(manualAfter.attempts).toBe(3);
    expect(manualAfter.lastError).toBeNull();

    // Case 2: Stale automatic dispatch is superseded without overwriting the newer worker's state.
    const autoAssignmentId = created.assignments[1]!.id;
    const autoNotif = await client.notification.findFirstOrThrow({
      where: { leadAssignmentId: autoAssignmentId },
    });
    await client.notification.update({
      where: { id: autoNotif.id },
      data: {
        status: NotificationStatus.PENDING,
        attempts: 0,
        lastError: null,
        nextRetryAt: null,
      },
    });

    let staleAutoStarted!: () => void;
    const staleAutoInFlight = new Promise<void>((resolve) => {
      staleAutoStarted = resolve;
    });
    let releaseStaleAuto!: () => void;
    const staleAutoGate = new Promise<void>((resolve) => {
      releaseStaleAuto = resolve;
    });

    const staleAutoPromise = dispatchNotificationsForAssignments(
      client,
      [autoAssignmentId],
      {
        leaseDurationMs: 1,
        sender: {
          async send() {
            staleAutoStarted();
            await staleAutoGate;
            return { ok: false, error: "Stale auto failure" };
          },
        },
      },
    );

    await staleAutoInFlight;
    await client.notification.update({
      where: { id: autoNotif.id },
      data: { nextRetryAt: new Date(Date.now() - 5_000) },
    });

    const newerAuto = await retryNotificationDelivery(autoNotif.id, {
      prisma: client,
      sender: { async send() { return { ok: true }; } },
    });
    expect(newerAuto.delivered).toBe(true);
    expect(newerAuto.status).toBe(NotificationStatus.SENT);
    expect(newerAuto.attempts).toBe(2);

    releaseStaleAuto();
    const staleAutoResults = await staleAutoPromise;
    expect(staleAutoResults).toHaveLength(1);
    expect(staleAutoResults[0]!.delivered).toBe(false);

    const autoAfter = await client.notification.findUniqueOrThrow({
      where: { id: autoNotif.id },
    });
    expect(autoAfter.status).toBe(NotificationStatus.SENT);
    expect(autoAfter.attempts).toBe(2);
    expect(autoAfter.lastError).toBeNull();
  });

  it("logs only error class name on dispatch failure and preserves committed allocation", async () => {
    const client = db();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const originalFindMany = client.notification.findMany.bind(
      client.notification,
    );
    const findManySpy = vi
      .spyOn(client.notification, "findMany")
      .mockRejectedValueOnce(new Error("SENSITIVE_DB_PASSWORD=topsecret"));

    try {
      const result = await createAndAllocateLead(
        {
          customerName: "Safe Log Test",
          mobileNumber: "9100000008",
          city: "Surat",
          description: "Need service 1",
          serviceSlug: "service-1",
        },
        { prisma: client },
      );

      expect(result.lead.status).toBe(LeadStatus.ALLOCATED);
      expect(result.assignments).toHaveLength(3);
      expect(errorSpy).toHaveBeenCalledWith(
        "Notification dispatch error:",
        "Error",
      );
      const loggedText = JSON.stringify(errorSpy.mock.calls);
      expect(loggedText).not.toContain("topsecret");
      expect(loggedText).not.toContain("SENSITIVE_DB_PASSWORD");
      expect(loggedText).not.toContain("Safe Log Test");

      const leadInDb = await client.lead.findUniqueOrThrow({
        where: { id: result.lead.id },
      });
      expect(leadInDb.status).toBe(LeadStatus.ALLOCATED);
    } finally {
      findManySpy.mockImplementation(originalFindMany);
      findManySpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
