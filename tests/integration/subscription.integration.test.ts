import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  AllocationAttemptStatus,
  LeadStatus,
  PaymentEventProcessingStatus,
  PaymentStatus,
  PrismaClient,
  SubscriptionStatus,
} from "@/generated/prisma/client";
import { getUtcMonthStart } from "@/lib/date";
import { ConflictError, NotFoundError } from "@/lib/errors";
import {
  createAndAllocateLead,
  listLeads,
  retryLeadAllocation,
} from "@/services/lead.service";
import {
  createPendingSubscription,
  listPaymentEvents,
  listProviderSubscriptions,
  processVerifiedPaymentWebhook,
} from "@/services/subscription.service";

import { assertIsolatedTestDatabaseUrl } from "./db-isolation";

/**
 * Isolated PostgreSQL integration suite for Phase 6 subscriptions, payment
 * webhooks, idempotent quota reset, provider lead filtering, and lead retry.
 *
 * SAFETY: assertIsolatedTestDatabaseUrl() runs BEFORE any Prisma client or
 * database connection is created.
 */
describe("Phase 6 subscriptions, webhooks & lead recovery (isolated DB)", () => {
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

  it("creates pending subscription and payment atomically and rejects unknown provider", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    const result = await createPendingSubscription(
      { providerId: p1Id, amount: "1499.00", currency: "INR" },
      { prisma: client },
    );

    expect(result.subscription.status).toBe(SubscriptionStatus.PENDING);
    expect(result.subscription.startDate).toBeNull();
    expect(result.subscription.endDate).toBeNull();
    expect(result.payment.status).toBe(PaymentStatus.PENDING);
    expect(result.payment.amount).toBe("1499.00");
    expect(result.payment.currency).toBe("INR");
    expect(result.payment.externalReference).toMatch(/^sub_/);

    await expect(
      createPendingSubscription(
        {
          providerId: "00000000-0000-4000-8000-000000000000",
          amount: "999.00",
          currency: "INR",
        },
        { prisma: client },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);

    const subs = await listProviderSubscriptions(
      p1Id,
      { page: 1, limit: 10 },
      { prisma: client },
    );
    expect(subs.pagination.total).toBe(1);
    expect(subs.data[0]?.payments).toHaveLength(1);
  });

  it("activates subscription, resets current month quota once, preserves quota limit, and ignores duplicate eventId", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    // Set custom quota limit 15 with usedCount 6 for Provider 1.
    await client.providerMonthlyQuota.create({
      data: {
        providerId: p1Id,
        month: currentMonth,
        quotaLimit: 15,
        usedCount: 6,
      },
    });

    const { payment } = await createPendingSubscription(
      { providerId: p1Id, amount: "999.00", currency: "INR" },
      { prisma: client },
    );

    const processed = await processVerifiedPaymentWebhook(
      {
        eventId: "evt_success_001",
        eventType: "payment.succeeded",
        externalReference: payment.externalReference,
        amount: "999.00",
        currency: "INR",
      },
      { prisma: client },
    );

    expect(processed.outcome).toBe("processed");
    expect(processed.paymentStatus).toBe(PaymentStatus.SUCCESS);
    expect(processed.subscriptionStatus).toBe(SubscriptionStatus.ACTIVE);
    expect(processed.quotaReset).toBe(true);

    const quotaAfterReset = await client.providerMonthlyQuota.findUnique({
      where: { providerId_month: { providerId: p1Id, month: currentMonth } },
    });
    expect(quotaAfterReset?.usedCount).toBe(0);
    expect(quotaAfterReset?.quotaLimit).toBe(15);

    // Allocate 1 lead so usedCount becomes 1, then replay duplicate eventId.
    await createAndAllocateLead(
      {
        customerName: "After Reset",
        mobileNumber: "9510000001",
        city: "Bengaluru",
        description: "Verify replay does not reset again",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    const duplicate = await processVerifiedPaymentWebhook(
      {
        eventId: "evt_success_001",
        eventType: "payment.succeeded",
        externalReference: payment.externalReference,
        amount: "999.00",
        currency: "INR",
      },
      { prisma: client },
    );
    expect(duplicate.outcome).toBe("duplicate_ignored");
    expect(duplicate.quotaReset).toBe(false);

    const quotaAfterDuplicate = await client.providerMonthlyQuota.findUnique({
      where: { providerId_month: { providerId: p1Id, month: currentMonth } },
    });
    expect(quotaAfterDuplicate?.usedCount).toBe(1);
    expect(quotaAfterDuplicate?.quotaLimit).toBe(15);

    const events = await listPaymentEvents(
      { page: 1, limit: 10, paymentId: payment.id },
      { prisma: client },
    );
    expect(events.pagination.total).toBe(1);
    expect(events.data[0]?.processingStatus).toBe(
      PaymentEventProcessingStatus.PROCESSED,
    );
  });

  it("handles concurrent duplicate webhooks safely with exactly one quota reset", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    await client.providerMonthlyQuota.create({
      data: {
        providerId: p1Id,
        month: currentMonth,
        quotaLimit: 10,
        usedCount: 9,
      },
    });

    const { payment } = await createPendingSubscription(
      { providerId: p1Id, amount: "1200.00", currency: "INR" },
      { prisma: client },
    );

    const outcomes = await Promise.all(
      Array.from({ length: 5 }, () =>
        processVerifiedPaymentWebhook(
          {
            eventId: "evt_concurrent_dup",
            eventType: "payment.succeeded",
            externalReference: payment.externalReference,
            amount: "1200.00",
            currency: "INR",
          },
          { prisma: client },
        ),
      ),
    );

    const processed = outcomes.filter((o) => o.outcome === "processed");
    const duplicates = outcomes.filter((o) => o.outcome === "duplicate_ignored");
    expect(processed).toHaveLength(1);
    expect(duplicates).toHaveLength(4);
    expect(processed[0]?.quotaReset).toBe(true);
    expect(duplicates.every((d) => !d.quotaReset)).toBe(true);

    expect(
      await client.paymentEvent.count({ where: { paymentId: payment.id } }),
    ).toBe(1);
    const quota = await client.providerMonthlyQuota.findUnique({
      where: { providerId_month: { providerId: p1Id, month: currentMonth } },
    });
    expect(quota?.usedCount).toBe(0);
    expect(quota?.quotaLimit).toBe(10);
  });

  it("handles failed payments, amount/currency mismatches, unknown refs, and out-of-order events", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    await client.providerMonthlyQuota.create({
      data: {
        providerId: p1Id,
        month: currentMonth,
        quotaLimit: 10,
        usedCount: 5,
      },
    });

    // Unknown external reference rejected with 404.
    await expect(
      processVerifiedPaymentWebhook(
        {
          eventId: "evt_unknown_ref",
          eventType: "payment.succeeded",
          externalReference: "sub_does_not_exist",
          amount: "500.00",
          currency: "INR",
        },
        { prisma: client },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);

    const sub1 = await createPendingSubscription(
      { providerId: p1Id, amount: "500.00", currency: "INR" },
      { prisma: client },
    );

    // Amount mismatch -> recorded as FAILED event, state & quota untouched.
    const mismatch = await processVerifiedPaymentWebhook(
      {
        eventId: "evt_mismatch_001",
        eventType: "payment.succeeded",
        externalReference: sub1.payment.externalReference,
        amount: "499.00",
        currency: "INR",
      },
      { prisma: client },
    );
    expect(mismatch.outcome).toBe("rejected");
    expect(mismatch.paymentStatus).toBe(PaymentStatus.PENDING);
    expect(mismatch.quotaReset).toBe(false);

    // Failed payment event transitions PENDING -> FAILED without resetting quota.
    const failed = await processVerifiedPaymentWebhook(
      {
        eventId: "evt_failed_001",
        eventType: "payment.failed",
        externalReference: sub1.payment.externalReference,
        amount: "500.00",
        currency: "INR",
      },
      { prisma: client },
    );
    expect(failed.outcome).toBe("processed");
    expect(failed.paymentStatus).toBe(PaymentStatus.FAILED);
    expect(failed.subscriptionStatus).toBe(SubscriptionStatus.FAILED);
    expect(failed.quotaReset).toBe(false);

    const quotaAfterFail = await client.providerMonthlyQuota.findUnique({
      where: { providerId_month: { providerId: p1Id, month: currentMonth } },
    });
    expect(quotaAfterFail?.usedCount).toBe(5);

    // Late success recovers out-of-order failure and resets quota once.
    const recovered = await processVerifiedPaymentWebhook(
      {
        eventId: "evt_late_success_001",
        eventType: "payment.succeeded",
        externalReference: sub1.payment.externalReference,
        amount: "500.00",
        currency: "INR",
      },
      { prisma: client },
    );
    expect(recovered.outcome).toBe("processed");
    expect(recovered.paymentStatus).toBe(PaymentStatus.SUCCESS);
    expect(recovered.subscriptionStatus).toBe(SubscriptionStatus.ACTIVE);
    expect(recovered.quotaReset).toBe(true);

    // Stale failed event arriving AFTER success is IGNORED and never reverses SUCCESS.
    const staleFail = await processVerifiedPaymentWebhook(
      {
        eventId: "evt_stale_fail_001",
        eventType: "payment.failed",
        externalReference: sub1.payment.externalReference,
        amount: "500.00",
        currency: "INR",
      },
      { prisma: client },
    );
    expect(staleFail.outcome).toBe("ignored");
    expect(staleFail.paymentStatus).toBe(PaymentStatus.SUCCESS);
    expect(staleFail.subscriptionStatus).toBe(SubscriptionStatus.ACTIVE);
    expect(staleFail.quotaReset).toBe(false);

    const subAfter = await client.subscription.findUnique({
      where: { id: sub1.subscription.id },
    });
    expect(subAfter?.status).toBe(SubscriptionStatus.ACTIVE);
  });

  it("filters leads by providerId accurately while preserving pagination", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;
    const p5Id = providerIdsByEmail["provider5@example.com"]!;

    // 1 Service 1 lead (assigns P1, P2, P3) + 1 Service 2 lead (assigns P5, P6, P7).
    const s1Lead = await createAndAllocateLead(
      {
        customerName: "S1 Lead",
        mobileNumber: "9520000001",
        city: "Mumbai",
        description: "S1",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );
    const s2Lead = await createAndAllocateLead(
      {
        customerName: "S2 Lead",
        mobileNumber: "9520000002",
        city: "Delhi",
        description: "S2",
        serviceSlug: "service-2",
      },
      { prisma: client },
    );

    const p1Leads = await listLeads(
      {
        page: 1,
        limit: 10,
        providerId: p1Id,
        sortBy: "createdAt",
        sortOrder: "desc",
      },
      { prisma: client },
    );
    expect(p1Leads.pagination.total).toBe(1);
    expect(p1Leads.data[0]?.id).toBe(s1Lead.lead.id);

    const p5Leads = await listLeads(
      {
        page: 1,
        limit: 10,
        providerId: p5Id,
        sortBy: "createdAt",
        sortOrder: "desc",
      },
      { prisma: client },
    );
    expect(p5Leads.pagination.total).toBe(1);
    expect(p5Leads.data[0]?.id).toBe(s2Lead.lead.id);
  });

  it("retries FAILED and PENDING_ALLOCATION leads safely and prevents concurrent double allocation", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    // Exhaust Provider 1 so the initial lead fails allocation.
    await client.providerMonthlyQuota.create({
      data: {
        providerId: p1Id,
        month: currentMonth,
        quotaLimit: 10,
        usedCount: 10,
      },
    });

    const initial = await createAndAllocateLead(
      {
        customerName: "Retry Customer",
        mobileNumber: "9530000001",
        city: "Pune",
        description: "Will fail first",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );
    expect(initial.lead.status).toBe(LeadStatus.FAILED);

    // Retry while still exhausted -> records 2nd FAILED attempt, still 0 assignments.
    const stillFailed = await retryLeadAllocation(initial.lead.id, {
      prisma: client,
    });
    expect(stillFailed.lead.status).toBe(LeadStatus.FAILED);
    expect(stillFailed.assignments).toHaveLength(0);
    expect(
      await client.allocationAttempt.count({
        where: { leadId: initial.lead.id },
      }),
    ).toBe(2);

    // Reset Provider 1 quota via subscription webhook, then fire 4 concurrent retries!
    const { payment } = await createPendingSubscription(
      { providerId: p1Id, amount: "999.00", currency: "INR" },
      { prisma: client },
    );
    await processVerifiedPaymentWebhook(
      {
        eventId: "evt_retry_unblock",
        eventType: "payment.succeeded",
        externalReference: payment.externalReference,
        amount: "999.00",
        currency: "INR",
      },
      { prisma: client },
    );

    const retryOutcomes = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        retryLeadAllocation(initial.lead.id, { prisma: client }),
      ),
    );

    const winners = retryOutcomes.filter((o) => o.status === "fulfilled");
    const losers = retryOutcomes.filter((o) => o.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(3);
    for (const loser of losers) {
      expect(loser.reason).toBeInstanceOf(ConflictError);
      expect((loser.reason as ConflictError).code).toBe("LEAD_ALREADY_ALLOCATED");
    }

    // Sequential retry on already ALLOCATED lead rejects with 409.
    await expect(
      retryLeadAllocation(initial.lead.id, { prisma: client }),
    ).rejects.toMatchObject({
      code: "LEAD_ALREADY_ALLOCATED",
      statusCode: 409,
    });

    const [assignmentCount, p1Quota, attempts] = await Promise.all([
      client.leadAssignment.count({ where: { leadId: initial.lead.id } }),
      client.providerMonthlyQuota.findUnique({
        where: { providerId_month: { providerId: p1Id, month: currentMonth } },
      }),
      client.allocationAttempt.findMany({ where: { leadId: initial.lead.id } }),
    ]);

    expect(assignmentCount).toBe(3);
    expect(p1Quota?.usedCount).toBe(1);
    expect(
      attempts.filter((a) => a.status === AllocationAttemptStatus.SUCCEEDED),
    ).toHaveLength(1);
  });
});
