import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  AllocationAttemptStatus,
  LeadStatus,
  PrismaClient,
} from "@/generated/prisma/client";
import { getUtcMonthStart } from "@/lib/date";
import { AllocationRuleError, ConflictError } from "@/lib/errors";
import {
  allocateLeadAtomically,
  recordBusinessAllocationFailure,
} from "@/services/allocation.service";
import { createAndAllocateLead } from "@/services/lead.service";

import { assertIsolatedTestDatabaseUrl } from "./db-isolation";

/**
 * Isolated PostgreSQL integration & concurrency suite.
 *
 * SAFETY: assertIsolatedTestDatabaseUrl() runs BEFORE any Prisma client or
 * database connection is created. It fails loudly when TEST_DATABASE_URL is
 * missing, invalid, or resolves to DATABASE_URL, DATABASE_URL_UNPOOLED, or
 * SHADOW_DATABASE_URL (checked against both process.env and .env).
 */
describe("Allocation engine integration & concurrency (isolated DB)", () => {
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

  async function captureLead(mobileNumber: string, serviceSlug: string) {
    const client = db();
    const serviceId = serviceIds[serviceSlug]!;
    const lead = await client.lead.create({
      data: {
        customerName: "Test Customer",
        mobileNumber,
        city: "Bengaluru",
        description: "Integration test lead",
        serviceId,
        status: LeadStatus.PENDING_ALLOCATION,
      },
    });
    const attempt = await client.allocationAttempt.create({
      data: {
        leadId: lead.id,
        status: AllocationAttemptStatus.PENDING,
      },
    });
    return { lead, attempt, serviceId };
  }

  async function setProviderQuota(
    email: string,
    usedCount: number,
    quotaLimit = 10,
    month = currentMonth,
  ) {
    const providerId = providerIdsByEmail[email]!;
    await db().providerMonthlyQuota.upsert({
      where: { providerId_month: { providerId, month } },
      update: { usedCount, quotaLimit },
      create: { providerId, month, usedCount, quotaLimit },
    });
  }

  async function assertBusinessFailureState(params: {
    leadId: string;
    attemptId: string;
    serviceId: string;
    expectedRotationIndex: number;
  }) {
    const client = db();
    const [lead, attempt, assignmentCount, state] = await Promise.all([
      client.lead.findUnique({ where: { id: params.leadId } }),
      client.allocationAttempt.findUnique({ where: { id: params.attemptId } }),
      client.leadAssignment.count({ where: { leadId: params.leadId } }),
      client.allocationState.findUnique({
        where: { serviceId: params.serviceId },
      }),
    ]);

    expect(lead?.status).toBe(LeadStatus.FAILED);
    expect(lead?.allocationFailureReason).toBeTruthy();
    expect(attempt?.status).toBe(AllocationAttemptStatus.FAILED);
    expect(attempt?.failureReason).toBeTruthy();
    expect(attempt?.completedAt).not.toBeNull();
    expect(assignmentCount).toBe(0);
    expect(state?.rotationIndex).toBe(params.expectedRotationIndex);
  }

  it("allocates Service 1, 2, and 3 with exact mandatory/rotating providers, quotas, and rotationIndex", async () => {
    const client = db();

    const l1 = await captureLead("9000000001", "service-1");
    const r1 = await allocateLeadAtomically(client, {
      leadId: l1.lead.id,
      attemptId: l1.attempt.id,
      serviceId: l1.serviceId,
      monthStart: currentMonth,
    });
    expect(r1.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(r1.attempt.status).toBe(AllocationAttemptStatus.SUCCEEDED);
    expect(r1.assignments).toHaveLength(3);
    expect(r1.assignments.map((a) => a.providerName).sort()).toEqual([
      "Provider 1",
      "Provider 2",
      "Provider 3",
    ]);

    const l2 = await captureLead("9000000002", "service-2");
    const r2 = await allocateLeadAtomically(client, {
      leadId: l2.lead.id,
      attemptId: l2.attempt.id,
      serviceId: l2.serviceId,
      monthStart: currentMonth,
    });
    expect(r2.assignments).toHaveLength(3);
    expect(r2.assignments.map((a) => a.providerName).sort()).toEqual([
      "Provider 5",
      "Provider 6",
      "Provider 7",
    ]);

    const l3 = await captureLead("9000000003", "service-3");
    const r3 = await allocateLeadAtomically(client, {
      leadId: l3.lead.id,
      attemptId: l3.attempt.id,
      serviceId: l3.serviceId,
      monthStart: currentMonth,
    });
    expect(r3.assignments).toHaveLength(3);
    expect(r3.assignments.map((a) => a.providerName).sort()).toEqual([
      "Provider 1",
      "Provider 2",
      "Provider 4",
    ]);

    const [s1State, s2State, s3State, p1Quota, p2Quota, p4Quota] =
      await Promise.all([
        client.allocationState.findUnique({
          where: { serviceId: serviceIds["service-1"]! },
        }),
        client.allocationState.findUnique({
          where: { serviceId: serviceIds["service-2"]! },
        }),
        client.allocationState.findUnique({
          where: { serviceId: serviceIds["service-3"]! },
        }),
        client.providerMonthlyQuota.findUnique({
          where: {
            providerId_month: {
              providerId: providerIdsByEmail["provider1@example.com"]!,
              month: currentMonth,
            },
          },
        }),
        client.providerMonthlyQuota.findUnique({
          where: {
            providerId_month: {
              providerId: providerIdsByEmail["provider2@example.com"]!,
              month: currentMonth,
            },
          },
        }),
        client.providerMonthlyQuota.findUnique({
          where: {
            providerId_month: {
              providerId: providerIdsByEmail["provider4@example.com"]!,
              month: currentMonth,
            },
          },
        }),
      ]);

    expect(s1State?.rotationIndex).toBe(2);
    expect(s2State?.rotationIndex).toBe(2);
    expect(s3State?.rotationIndex).toBe(1);
    expect(p1Quota?.usedCount).toBe(2);
    expect(p2Quota?.usedCount).toBe(2);
    expect(p4Quota?.usedCount).toBe(1);
  });

  it("persists fair round-robin rotation across full cycles for Service 1 and Service 3", async () => {
    const client = db();

    const s1Picks: string[][] = [];
    for (let i = 0; i < 3; i += 1) {
      const result = await createAndAllocateLead(
        {
          customerName: `S1 Customer ${i}`,
          mobileNumber: `901000000${i}`,
          city: "Bengaluru",
          description: "Round robin S1",
          serviceSlug: "service-1",
        },
        { prisma: client },
      );
      expect(result.lead.status).toBe(LeadStatus.ALLOCATED);
      s1Picks.push(
        result.assignments
          .map((a) => a.providerName)
          .filter((name) => name !== "Provider 1")
          .sort(),
      );
    }

    expect(s1Picks).toEqual([
      ["Provider 2", "Provider 3"],
      ["Provider 2", "Provider 4"],
      ["Provider 3", "Provider 4"],
    ]);
    const s1State = await client.allocationState.findUnique({
      where: { serviceId: serviceIds["service-1"]! },
    });
    expect(s1State?.rotationIndex).toBe(0);

    const s3RotatingOrder: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const result = await createAndAllocateLead(
        {
          customerName: `S3 Customer ${i}`,
          mobileNumber: `902000000${i}`,
          city: "Bengaluru",
          description: "Round robin S3",
          serviceSlug: "service-3",
        },
        { prisma: client },
      );
      expect(result.lead.status).toBe(LeadStatus.ALLOCATED);
      const rotating = result.assignments
        .map((a) => a.providerName)
        .filter((name) => name !== "Provider 1" && name !== "Provider 4");
      expect(rotating).toHaveLength(1);
      s3RotatingOrder.push(rotating[0]!);
    }

    expect(s3RotatingOrder).toEqual([
      "Provider 2",
      "Provider 3",
      "Provider 5",
      "Provider 6",
      "Provider 7",
      "Provider 8",
    ]);
    const s3State = await client.allocationState.findUnique({
      where: { serviceId: serviceIds["service-3"]! },
    });
    expect(s3State?.rotationIndex).toBe(0);
  });

  it("fails cleanly on inactive mandatory provider without consuming quota or advancing rotation", async () => {
    const client = db();
    await client.provider.update({
      where: { email: "provider1@example.com" },
      data: { isActive: false },
    });

    const result = await createAndAllocateLead(
      {
        customerName: "Inactive Mandatory",
        mobileNumber: "9030000001",
        city: "Pune",
        description: "Should fail",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    expect(result.assignments).toHaveLength(0);
    await assertBusinessFailureState({
      leadId: result.lead.id,
      attemptId: result.attempt.id,
      serviceId: serviceIds["service-1"]!,
      expectedRotationIndex: 0,
    });

    const totalUsed = await client.providerMonthlyQuota.aggregate({
      _sum: { usedCount: true },
    });
    expect(totalUsed._sum.usedCount ?? 0).toBe(0);
  });

  it("fails cleanly when mandatory provider quota is exhausted", async () => {
    const client = db();
    await setProviderQuota("provider5@example.com", 10, 10);

    const result = await createAndAllocateLead(
      {
        customerName: "Exhausted Mandatory",
        mobileNumber: "9030000002",
        city: "Pune",
        description: "Should fail",
        serviceSlug: "service-2",
      },
      { prisma: client },
    );

    expect(result.assignments).toHaveLength(0);
    expect(result.lead.allocationFailureReason).toContain(
      "MANDATORY_PROVIDER_QUOTA_EXHAUSTED",
    );
    await assertBusinessFailureState({
      leadId: result.lead.id,
      attemptId: result.attempt.id,
      serviceId: serviceIds["service-2"]!,
      expectedRotationIndex: 0,
    });

    const rotatingUsed = await client.providerMonthlyQuota.aggregate({
      where: {
        providerId: {
          in: [
            providerIdsByEmail["provider6@example.com"]!,
            providerIdsByEmail["provider7@example.com"]!,
            providerIdsByEmail["provider8@example.com"]!,
          ],
        },
      },
      _sum: { usedCount: true },
    });
    expect(rotatingUsed._sum.usedCount ?? 0).toBe(0);
  });

  it("skips an inactive rotating provider and assigns the remaining eligible rotating providers", async () => {
    const client = db();
    await client.provider.update({
      where: { email: "provider3@example.com" },
      data: { isActive: false },
    });

    const result = await createAndAllocateLead(
      {
        customerName: "Skip Inactive Rotating",
        mobileNumber: "9030000003",
        city: "Mumbai",
        description: "Should skip P3",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    expect(result.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(result.assignments.map((a) => a.providerName).sort()).toEqual([
      "Provider 1",
      "Provider 2",
      "Provider 4",
    ]);

    const p3Quota = await client.providerMonthlyQuota.findUnique({
      where: {
        providerId_month: {
          providerId: providerIdsByEmail["provider3@example.com"]!,
          month: currentMonth,
        },
      },
    });
    expect(p3Quota?.usedCount ?? 0).toBe(0);

    const state = await client.allocationState.findUnique({
      where: { serviceId: serviceIds["service-1"]! },
    });
    expect(state?.rotationIndex).toBe(0);
  });

  it("skips a rotating provider whose monthly quota is exhausted", async () => {
    const client = db();
    await setProviderQuota("provider2@example.com", 10, 10);

    const result = await createAndAllocateLead(
      {
        customerName: "Skip Exhausted Rotating",
        mobileNumber: "9030000004",
        city: "Mumbai",
        description: "Should skip P2",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    expect(result.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(result.assignments.map((a) => a.providerName).sort()).toEqual([
      "Provider 1",
      "Provider 3",
      "Provider 4",
    ]);

    const p2Quota = await client.providerMonthlyQuota.findUnique({
      where: {
        providerId_month: {
          providerId: providerIdsByEmail["provider2@example.com"]!,
          month: currentMonth,
        },
      },
    });
    expect(p2Quota?.usedCount).toBe(10);

    const state = await client.allocationState.findUnique({
      where: { serviceId: serviceIds["service-1"]! },
    });
    expect(state?.rotationIndex).toBe(0);
  });

  it("fails all-or-nothing when insufficient rotating providers are eligible", async () => {
    const client = db();
    await setProviderQuota("provider2@example.com", 10, 10);
    await client.provider.update({
      where: { email: "provider3@example.com" },
      data: { isActive: false },
    });

    const result = await createAndAllocateLead(
      {
        customerName: "Insufficient Rotating",
        mobileNumber: "9030000005",
        city: "Delhi",
        description: "Only P4 left for S1",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );

    expect(result.assignments).toHaveLength(0);
    expect(result.lead.allocationFailureReason).toContain(
      "INSUFFICIENT_ROTATING_PROVIDERS",
    );
    await assertBusinessFailureState({
      leadId: result.lead.id,
      attemptId: result.attempt.id,
      serviceId: serviceIds["service-1"]!,
      expectedRotationIndex: 0,
    });

    const p1Quota = await client.providerMonthlyQuota.findUnique({
      where: {
        providerId_month: {
          providerId: providerIdsByEmail["provider1@example.com"]!,
          month: currentMonth,
        },
      },
    });
    const p4Quota = await client.providerMonthlyQuota.findUnique({
      where: {
        providerId_month: {
          providerId: providerIdsByEmail["provider4@example.com"]!,
          month: currentMonth,
        },
      },
    });
    expect(p1Quota?.usedCount ?? 0).toBe(0);
    expect(p4Quota?.usedCount ?? 0).toBe(0);
  });

  it("rolls back quota updates and assignments when a mid-transaction error occurs", async () => {
    const client = db();
    const captured = await captureLead("9030000006", "service-1");

    const failingWrapper = new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === "$transaction") {
          return async (
            fn: (tx: unknown) => Promise<unknown>,
            opts?: unknown,
          ) =>
            target.$transaction(async (tx) => {
              const wrappedTx = new Proxy(tx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === "allocationState") {
                    return {
                      update: async () => {
                        throw new Error("Simulated mid-tx failure");
                      },
                    };
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return fn(wrappedTx);
            }, opts as Parameters<typeof target.$transaction>[1]);
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as PrismaClient;

    await expect(
      allocateLeadAtomically(failingWrapper, {
        leadId: captured.lead.id,
        attemptId: captured.attempt.id,
        serviceId: captured.serviceId,
        monthStart: currentMonth,
      }),
    ).rejects.toThrow("Simulated mid-tx failure");

    const [assignmentCount, totalUsed, state, lead, attempt] = await Promise.all([
      client.leadAssignment.count({ where: { leadId: captured.lead.id } }),
      client.providerMonthlyQuota.aggregate({ _sum: { usedCount: true } }),
      client.allocationState.findUnique({
        where: { serviceId: captured.serviceId },
      }),
      client.lead.findUnique({ where: { id: captured.lead.id } }),
      client.allocationAttempt.findUnique({ where: { id: captured.attempt.id } }),
    ]);

    expect(assignmentCount).toBe(0);
    expect(totalUsed._sum.usedCount ?? 0).toBe(0);
    expect(state?.rotationIndex).toBe(0);
    expect(lead?.status).toBe(LeadStatus.PENDING_ALLOCATION);
    expect(attempt?.status).toBe(AllocationAttemptStatus.PENDING);
  });

  it("handles high-contention simultaneous allocations for the same service without over-quota", async () => {
    const client = db();
    // Wait for every concurrent allocation to settle before asserting or running next beforeEach TRUNCATE.
    const settled = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        createAndAllocateLead(
          {
            customerName: `Burst S1 ${i}`,
            mobileNumber: `91000000${String(i).padStart(2, "0")}`,
            city: "Bengaluru",
            description: "High contention same service",
            serviceSlug: "service-1",
          },
          { prisma: client },
        ),
      ),
    );

    const rejected = settled.filter((s) => s.status === "rejected");
    expect(rejected).toEqual([]);
    const outcomes = settled.flatMap((s) =>
      s.status === "fulfilled" ? [s.value] : [],
    );

    const allocated = outcomes.filter((o) => o.lead.status === LeadStatus.ALLOCATED);
    const failed = outcomes.filter((o) => o.lead.status === LeadStatus.FAILED);

    expect(allocated).toHaveLength(10);
    expect(failed).toHaveLength(2);

    const [totalAssignments, quotas, state] = await Promise.all([
      client.leadAssignment.count(),
      client.providerMonthlyQuota.findMany({ where: { month: currentMonth } }),
      client.allocationState.findUnique({
        where: { serviceId: serviceIds["service-1"]! },
      }),
    ]);

    expect(totalAssignments).toBe(30);
    const quotaByProviderId = new Map(quotas.map((q) => [q.providerId, q]));
    const p1 = quotaByProviderId.get(providerIdsByEmail["provider1@example.com"]!);
    expect(p1?.usedCount).toBe(10);

    const rotatingSum = [2, 3, 4].reduce((acc, n) => {
      const q = quotaByProviderId.get(
        providerIdsByEmail[`provider${n}@example.com`]!,
      );
      expect(q?.usedCount).toBeLessThanOrEqual(10);
      return acc + (q?.usedCount ?? 0);
    }, 0);
    expect(rotatingSum).toBe(20);
    expect(state?.rotationIndex).toBeGreaterThanOrEqual(0);
    expect(state?.rotationIndex).toBeLessThan(3);
  });

  it("prevents over-quota and deadlocks under concurrent overlapping-service allocations", async () => {
    const client = db();
    const requests = [
      ...Array.from({ length: 5 }, (_, i) => ({
        customerName: `Overlap S1 ${i}`,
        mobileNumber: `921000000${i}`,
        city: "Bengaluru",
        description: "Overlap S1",
        serviceSlug: "service-1",
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        customerName: `Overlap S2 ${i}`,
        mobileNumber: `922000000${i}`,
        city: "Bengaluru",
        description: "Overlap S2",
        serviceSlug: "service-2",
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        customerName: `Overlap S3 ${i}`,
        mobileNumber: `923000000${i}`,
        city: "Bengaluru",
        description: "Overlap S3",
        serviceSlug: "service-3",
      })),
    ];

    // Wait for every concurrent allocation to settle before asserting or running next beforeEach TRUNCATE.
    const settled = await Promise.allSettled(
      requests.map((req) => createAndAllocateLead(req, { prisma: client })),
    );

    const rejected = settled.filter((s) => s.status === "rejected");
    expect(rejected).toEqual([]);
    const outcomes = settled.flatMap((s) =>
      s.status === "fulfilled" ? [s.value] : [],
    );

    const allocatedLeads = outcomes.filter(
      (o) => o.lead.status === LeadStatus.ALLOCATED,
    );
    const failedLeads = outcomes.filter((o) => o.lead.status === LeadStatus.FAILED);
    expect(allocatedLeads.length + failedLeads.length).toBe(15);

    const [leads, assignments, quotas] = await Promise.all([
      client.lead.findMany({
        include: {
          _count: { select: { assignments: true } },
          allocationAttempts: true,
        },
      }),
      client.leadAssignment.findMany(),
      client.providerMonthlyQuota.findMany({ where: { month: currentMonth } }),
    ]);

    for (const lead of leads) {
      expect(lead.allocationAttempts).toHaveLength(1);
      const attempt = lead.allocationAttempts[0]!;
      expect(attempt.completedAt).not.toBeNull();

      if (lead.status === LeadStatus.ALLOCATED) {
        expect(lead._count.assignments).toBe(3);
        expect(attempt.status).toBe(AllocationAttemptStatus.SUCCEEDED);
        expect(attempt.failureReason).toBeNull();
      } else {
        expect(lead.status).toBe(LeadStatus.FAILED);
        expect(lead._count.assignments).toBe(0);
        expect(attempt.status).toBe(AllocationAttemptStatus.FAILED);
        expect(attempt.failureReason).toBeTruthy();
      }
    }

    const assignmentCountByProvider = new Map<string, number>();
    for (const assignment of assignments) {
      assignmentCountByProvider.set(
        assignment.providerId,
        (assignmentCountByProvider.get(assignment.providerId) ?? 0) + 1,
      );
    }

    for (const q of quotas) {
      expect(q.usedCount).toBeGreaterThanOrEqual(0);
      expect(q.usedCount).toBeLessThanOrEqual(q.quotaLimit);
      expect(q.usedCount).toBe(assignmentCountByProvider.get(q.providerId) ?? 0);
    }
  });

  it("deduplicates concurrent identical lead submissions via unique constraint", async () => {
    const client = db();
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        createAndAllocateLead(
          {
            customerName: "Duplicate Burst",
            mobileNumber: "9300000001",
            city: "Chennai",
            description: "Same phone same service",
            serviceSlug: "service-1",
          },
          { prisma: client },
        ),
      ),
    );

    const succeeded = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");

    expect(succeeded).toHaveLength(1);
    expect(rejected).toHaveLength(4);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(ConflictError);
      expect((r.reason as ConflictError).code).toBe("DUPLICATE_LEAD");
    }

    const [leadCount, assignmentCount, attemptCount, p1Quota] =
      await Promise.all([
        client.lead.count(),
        client.leadAssignment.count(),
        client.allocationAttempt.count(),
        client.providerMonthlyQuota.findUnique({
          where: {
            providerId_month: {
              providerId: providerIdsByEmail["provider1@example.com"]!,
              month: currentMonth,
            },
          },
        }),
      ]);

    expect(leadCount).toBe(1);
    expect(assignmentCount).toBe(3);
    expect(attemptCount).toBe(1);
    expect(p1Quota?.usedCount).toBe(1);
  });

  it("allows the same mobile number to submit different services", async () => {
    const client = db();
    const r1 = await createAndAllocateLead(
      {
        customerName: "Multi Service User",
        mobileNumber: "9400000001",
        city: "Hyderabad",
        description: "First service",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );
    const r2 = await createAndAllocateLead(
      {
        customerName: "Multi Service User",
        mobileNumber: "9400000001",
        city: "Hyderabad",
        description: "Second service",
        serviceSlug: "service-2",
      },
      { prisma: client },
    );

    expect(r1.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(r2.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(await client.lead.count()).toBe(2);
    expect(await client.leadAssignment.count()).toBe(6);
  });

  it("deduplicates formatted phone number variants through createAndAllocateLead", async () => {
    const client = db();
    const first = await createAndAllocateLead(
      {
        customerName: "Formatted Phone",
        mobileNumber: "+91 98765-43210",
        city: "Bengaluru",
        description: "Original submission",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );
    expect(first.lead.mobileNumber).toBe("+919876543210");

    try {
      await createAndAllocateLead(
        {
          customerName: "Formatted Phone",
          mobileNumber: "+91 (98765) 43210",
          city: "Bengaluru",
          description: "Formatted duplicate",
          serviceSlug: "service-1",
        },
        { prisma: client },
      );
      expect.unreachable("Expected ConflictError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictError);
      const conflict = error as ConflictError;
      expect(conflict.code).toBe("DUPLICATE_LEAD");
      expect(conflict.details?.existingLeadId).toBe(first.lead.id);
    }

    expect(await client.lead.count()).toBe(1);
    expect(await client.leadAssignment.count()).toBe(3);
  });

  it("rechecks service.isActive inside the allocation transaction", async () => {
    const client = db();
    const captured = await captureLead("9500000001", "service-1");

    await client.service.update({
      where: { id: captured.serviceId },
      data: { isActive: false },
    });

    let caught: unknown;
    try {
      await allocateLeadAtomically(client, {
        leadId: captured.lead.id,
        attemptId: captured.attempt.id,
        serviceId: captured.serviceId,
        monthStart: currentMonth,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AllocationRuleError);
    expect((caught as AllocationRuleError).code).toBe("SERVICE_INACTIVE");

    await recordBusinessAllocationFailure(client, {
      leadId: captured.lead.id,
      attemptId: captured.attempt.id,
      reason: `${(caught as AllocationRuleError).code}: ${(caught as AllocationRuleError).message}`,
    });

    await assertBusinessFailureState({
      leadId: captured.lead.id,
      attemptId: captured.attempt.id,
      serviceId: captured.serviceId,
      expectedRotationIndex: 0,
    });
  });

  it("preserves PENDING_ALLOCATION and PENDING on unexpected infrastructure failures", async () => {
    const client = db();
    let txCalls = 0;

    const flakyPrisma = new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === "$transaction") {
          return async (...args: unknown[]) => {
            txCalls += 1;
            if (txCalls === 2) {
              throw new Error("Simulated transient database disconnect");
            }
            return (
              target.$transaction as (...innerArgs: unknown[]) => Promise<unknown>
            )(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as PrismaClient;

    await expect(
      createAndAllocateLead(
        {
          customerName: "Infra Failure User",
          mobileNumber: "9600000001",
          city: "Kochi",
          description: "Tx2 drops",
          serviceSlug: "service-1",
        },
        { prisma: flakyPrisma },
      ),
    ).rejects.toThrow("Simulated transient database disconnect");

    const leads = await client.lead.findMany({
      include: { allocationAttempts: true, assignments: true },
    });
    expect(leads).toHaveLength(1);
    expect(leads[0]!.status).toBe(LeadStatus.PENDING_ALLOCATION);
    expect(leads[0]!.allocationFailureReason).toBeNull();
    expect(leads[0]!.assignments).toHaveLength(0);
    expect(leads[0]!.allocationAttempts).toHaveLength(1);
    expect(leads[0]!.allocationAttempts[0]!.status).toBe(
      AllocationAttemptStatus.PENDING,
    );
    expect(leads[0]!.allocationAttempts[0]!.completedAt).toBeNull();
  });

  it("creates fresh zeroed quota rows on a new UTC month without resetting the previous month", async () => {
    const client = db();
    const l1 = await captureLead("9700000001", "service-1");
    await allocateLeadAtomically(client, {
      leadId: l1.lead.id,
      attemptId: l1.attempt.id,
      serviceId: l1.serviceId,
      monthStart: currentMonth,
    });

    const nextMonth = new Date(
      Date.UTC(currentMonth.getUTCFullYear(), currentMonth.getUTCMonth() + 1, 1),
    );
    const l2 = await captureLead("9700000002", "service-1");
    await allocateLeadAtomically(client, {
      leadId: l2.lead.id,
      attemptId: l2.attempt.id,
      serviceId: l2.serviceId,
      monthStart: nextMonth,
    });

    const [prevP1, nextP1] = await Promise.all([
      client.providerMonthlyQuota.findUnique({
        where: {
          providerId_month: {
            providerId: providerIdsByEmail["provider1@example.com"]!,
            month: currentMonth,
          },
        },
      }),
      client.providerMonthlyQuota.findUnique({
        where: {
          providerId_month: {
            providerId: providerIdsByEmail["provider1@example.com"]!,
            month: nextMonth,
          },
        },
      }),
    ]);

    expect(prevP1?.usedCount).toBe(1);
    expect(nextP1?.usedCount).toBe(1);
  });
});
