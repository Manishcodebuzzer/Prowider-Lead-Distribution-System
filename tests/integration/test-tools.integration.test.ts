import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  LeadStatus,
  PaymentEventProcessingStatus,
  PaymentStatus,
  PrismaClient,
  SubscriptionStatus,
} from "@/generated/prisma/client";
import { getUtcMonthStart } from "@/lib/date";
import { createAndAllocateLead, retryLeadAllocation } from "@/services/lead.service";
import { createPendingSubscription } from "@/services/subscription.service";
import {
  clearSyntheticTestData,
  getTestToolsOverview,
  runSyntheticLeadBurst,
  simulateWebhookEvent,
} from "@/services/test-tools.service";

import { assertIsolatedTestDatabaseUrl } from "./db-isolation";

const TEST_WEBHOOK_SECRET = "isolated-test-webhook-secret-12345";

/**
 * Isolated PostgreSQL integration tests for Phase 7B protected test tools.
 *
 * SAFETY: assertIsolatedTestDatabaseUrl() runs BEFORE any Prisma client or
 * database connection is created.
 */
describe("Phase 7B protected test tools (isolated DB)", () => {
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

  it("runs concurrent synthetic lead burst of 10 and enforces quota", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    // Pre-use 8 of P1's 10 quota so only 2 of 10 burst leads can allocate.
    await client.providerMonthlyQuota.create({
      data: {
        providerId: p1Id,
        month: currentMonth,
        quotaLimit: 10,
        usedCount: 8,
      },
    });

    const result = await runSyntheticLeadBurst(
      { count: 10, serviceSlug: "service-1" },
      { prisma: client },
    );

    expect(result.requestedCount).toBe(10);
    expect(result.allocatedCount).toBe(2);
    expect(result.failedBusinessCount).toBe(8);
    expect(result.infraErrorCount).toBe(0);
    expect(result.conflictCount).toBe(0);
    expect(result.items).toHaveLength(10);

    const p1Quota = await client.providerMonthlyQuota.findUnique({
      where: { providerId_month: { providerId: p1Id, month: currentMonth } },
    });
    expect(p1Quota?.usedCount).toBe(10);

    const overview = await getTestToolsOverview({ prisma: client });
    expect(overview.syntheticCounts.leads).toBe(10);
    expect(overview.pendingOrFailedLeads).toHaveLength(8);

    // Retry one failed lead while exhausted -> still fails cleanly.
    const failedLeadId = overview.pendingOrFailedLeads[0]!.id;
    const retryFailed = await retryLeadAllocation(failedLeadId, {
      prisma: client,
    });
    expect(retryFailed.lead.status).toBe(LeadStatus.FAILED);
  });

  it("simulates all four webhook modes with real HMAC verification and idempotency", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    await client.providerMonthlyQuota.create({
      data: {
        providerId: p1Id,
        month: currentMonth,
        quotaLimit: 10,
        usedCount: 7,
      },
    });

    // 1. invalid_signature -> 401 and zero DB mutation.
    const invalidRes = await simulateWebhookEvent(
      { mode: "invalid_signature" },
      { prisma: client, webhookSecret: TEST_WEBHOOK_SECRET },
    );
    expect(invalidRes.httpStatus).toBe(401);
    expect(invalidRes.outcome).toBe("INVALID_WEBHOOK_SIGNATURE");
    expect(await client.paymentEvent.count()).toBe(0);
    expect(await client.payment.count()).toBe(0);

    // 2. failed -> marks payment & subscription FAILED, quota untouched.
    const failedRes = await simulateWebhookEvent(
      { mode: "failed", providerId: p1Id },
      { prisma: client, webhookSecret: TEST_WEBHOOK_SECRET },
    );
    expect(failedRes.httpStatus).toBe(200);
    expect(failedRes.paymentStatus).toBe(PaymentStatus.FAILED);
    expect(failedRes.subscriptionStatus).toBe(SubscriptionStatus.FAILED);
    expect(failedRes.quotaReset).toBe(false);
    expect(
      (
        await client.providerMonthlyQuota.findUnique({
          where: { providerId_month: { providerId: p1Id, month: currentMonth } },
        })
      )?.usedCount,
    ).toBe(7);

    // 3. success -> activates subscription and resets quota once.
    const successRes = await simulateWebhookEvent(
      { mode: "success", providerId: p1Id },
      { prisma: client, webhookSecret: TEST_WEBHOOK_SECRET },
    );
    expect(successRes.httpStatus).toBe(200);
    expect(successRes.paymentStatus).toBe(PaymentStatus.SUCCESS);
    expect(successRes.subscriptionStatus).toBe(SubscriptionStatus.ACTIVE);
    expect(successRes.quotaReset).toBe(true);
    expect(
      (
        await client.providerMonthlyQuota.findUnique({
          where: { providerId_month: { providerId: p1Id, month: currentMonth } },
        })
      )?.usedCount,
    ).toBe(0);

    // Use 1 lead after reset so we can verify duplicate replay does NOT reset again.
    await createAndAllocateLead(
      {
        customerName: "Real Customer After Reset",
        mobileNumber: "+919876500001",
        city: "Bengaluru",
        description: "Real enquiry",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    // 4. duplicate -> replays test event, returns duplicate_ignored, quota stays 1.
    const dupRes = await simulateWebhookEvent(
      { mode: "duplicate", eventId: successRes.eventId },
      { prisma: client, webhookSecret: TEST_WEBHOOK_SECRET },
    );
    expect(dupRes.httpStatus).toBe(200);
    expect(dupRes.outcome).toBe("duplicate_ignored");
    expect(dupRes.quotaReset).toBe(false);
    expect(
      (
        await client.providerMonthlyQuota.findUnique({
          where: { providerId_month: { providerId: p1Id, month: currentMonth } },
        })
      )?.usedCount,
    ).toBe(1);
  });

  it("clears only synthetic leads and isolated test events while preserving real data, payments, and subscriptions", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    // Real customer lead.
    const realLead = await createAndAllocateLead(
      {
        customerName: "Real Customer",
        mobileNumber: "+919876543210",
        city: "Mumbai",
        description: "Genuine customer request",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    // Synthetic lead burst of 1.
    const burst = await runSyntheticLeadBurst(
      { count: 1, serviceSlug: "service-1" },
      { prisma: client },
    );
    expect(burst.allocatedCount).toBe(1);

    // Test webhook event creates subscription + payment + evt_testtool_* event.
    await simulateWebhookEvent(
      { mode: "failed", providerId: p1Id },
      { prisma: client, webhookSecret: TEST_WEBHOOK_SECRET },
    );

    const beforeRotation = (
      await client.allocationState.findUnique({
        where: { serviceId: serviceIds["service-1"]! },
      })
    )?.rotationIndex;

    const cleared = await clearSyntheticTestData({ prisma: client });

    expect(cleared.deleted.leads).toBe(1);
    expect(cleared.deleted.leadAssignments).toBe(3);
    expect(cleared.deleted.allocationAttempts).toBe(1);
    expect(cleared.deleted.paymentEvents).toBe(1);

    // Real lead, providers, services, subscriptions, payments, and rotationIndex preserved.
    expect(
      await client.lead.findUnique({ where: { id: realLead.lead.id } }),
    ).not.toBeNull();
    expect(await client.lead.count()).toBe(1);
    expect(await client.provider.count()).toBe(8);
    expect(await client.service.count()).toBe(3);
    expect(await client.subscription.count()).toBe(1);
    expect(await client.payment.count()).toBe(1);
    expect(await client.paymentEvent.count()).toBe(0);

    const afterRotation = (
      await client.allocationState.findUnique({
        where: { serviceId: serviceIds["service-1"]! },
      })
    )?.rotationIndex;
    expect(afterRotation).toBe(beforeRotation);

    const p1Quota = await client.providerMonthlyQuota.findUnique({
      where: { providerId_month: { providerId: p1Id, month: currentMonth } },
    });
    expect(p1Quota?.usedCount).toBe(1);
  });

  it("skips quota adjustment when a payment webhook reset may have occurred after the synthetic assignment", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    // 1. Create and allocate a synthetic Service 1 lead (assigns P1, P2, P3).
    const burst = await runSyntheticLeadBurst(
      { count: 1, serviceSlug: "service-1" },
      { prisma: client },
    );
    expect(burst.allocatedCount).toBe(1);

    // 2. Process a successful payment webhook for Provider 1 after the assignment
    //    (resets P1's current month quota usedCount to 0).
    const successRes = await simulateWebhookEvent(
      { mode: "success", providerId: p1Id },
      { prisma: client, webhookSecret: TEST_WEBHOOK_SECRET },
    );
    expect(successRes.httpStatus).toBe(200);
    expect(successRes.quotaReset).toBe(true);

    // 3. Allocate a real lead for Provider 1 so usedCount becomes 1 after the reset.
    await createAndAllocateLead(
      {
        customerName: "Real Customer Post Reset",
        mobileNumber: "+919876540002",
        city: "Bengaluru",
        description: "Post-reset genuine lead",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    // 4. Clear synthetic test data and verify P1 quota decrement is skipped.
    const cleared = await clearSyntheticTestData({ prisma: client });
    expect(cleared.deleted.leads).toBe(1);

    const p1Skip = cleared.quotasSkipped.find((s) => s.providerId === p1Id);
    expect(p1Skip).toBeDefined();
    expect(p1Skip?.reason).toBe("POSSIBLE_QUOTA_RESET_SINCE_ASSIGNMENT");
    expect(
      cleared.quotasAdjusted.find((a) => a.providerId === p1Id),
    ).toBeUndefined();

    const p1Quota = await client.providerMonthlyQuota.findUnique({
      where: { providerId_month: { providerId: p1Id, month: currentMonth } },
    });
    expect(p1Quota?.usedCount).toBe(1);
  });

  it("preserves both events when a payment has mixed evt_testtool_* and non-test events", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    const { payment } = await createPendingSubscription(
      { providerId: p1Id, amount: "999.00", currency: "INR" },
      { prisma: client },
    );

    await client.paymentEvent.createMany({
      data: [
        {
          eventId: "evt_testtool_mixed_001",
          paymentId: payment.id,
          eventType: "payment.failed",
          signatureValid: true,
          processingStatus: PaymentEventProcessingStatus.PROCESSED,
          payload: {
            eventId: "evt_testtool_mixed_001",
            eventType: "payment.failed",
            externalReference: payment.externalReference,
            amount: "999.00",
            currency: "INR",
          },
          processedAt: new Date(),
        },
        {
          eventId: "evt_real_mixed_001",
          paymentId: payment.id,
          eventType: "payment.succeeded",
          signatureValid: true,
          processingStatus: PaymentEventProcessingStatus.PROCESSED,
          payload: {
            eventId: "evt_real_mixed_001",
            eventType: "payment.succeeded",
            externalReference: payment.externalReference,
            amount: "999.00",
            currency: "INR",
          },
          processedAt: new Date(),
        },
      ],
    });

    const cleared = await clearSyntheticTestData({ prisma: client });
    expect(cleared.deleted.paymentEvents).toBe(0);

    const remainingEvents = await client.paymentEvent.findMany({
      where: { paymentId: payment.id },
      orderBy: { eventId: "asc" },
    });
    expect(remainingEvents.map((e) => e.eventId)).toEqual([
      "evt_real_mixed_001",
      "evt_testtool_mixed_001",
    ]);
  });
});
