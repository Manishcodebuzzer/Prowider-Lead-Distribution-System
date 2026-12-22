import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { LeadStatus, PrismaClient } from "@/generated/prisma/client";
import { formatUtcMonth, getUtcMonthStart } from "@/lib/date";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { createAndAllocateLead } from "@/services/lead.service";
import {
  addProviderService,
  createProvider,
  getProviderById,
  listProviderQuotas,
  listProviders,
  listProviderServices,
  removeProviderService,
  updateProvider,
  updateProviderStatus,
  upsertProviderQuotaForMonth,
} from "@/services/provider.service";

import { assertIsolatedTestDatabaseUrl } from "./db-isolation";

/**
 * Isolated PostgreSQL integration suite for Phase 5 provider management & quotas.
 *
 * SAFETY: assertIsolatedTestDatabaseUrl() runs BEFORE any Prisma client or
 * database connection is created. Refuses to run unless TEST_DATABASE_URL points
 * to a genuinely separate database from DATABASE_URL, DATABASE_URL_UNPOOLED,
 * and SHADOW_DATABASE_URL.
 */
describe("Provider management & quotas integration (isolated DB)", () => {
  let prisma: PrismaClient | undefined;
  let serviceIds: Record<string, string> = {};
  let providerIdsByEmail: Record<string, string> = {};
  const currentMonth = getUtcMonthStart();
  const currentMonthStr = formatUtcMonth(currentMonth);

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

  it("creates, lists, filters, and retrieves providers with duplicate email protection", async () => {
    const client = db();

    const created = await createProvider(
      {
        name: "Provider Custom",
        email: "custom@example.com",
        phone: "+91 99999-88888",
        isActive: true,
        monthlyQuota: 15,
      },
      { prisma: client },
    );

    expect(created.name).toBe("Provider Custom");
    expect(created.email).toBe("custom@example.com");
    expect(created.phone).toBe("+919999988888");
    expect(created.monthlyQuota).toBe(15);
    expect(created.currentMonthQuota).toEqual({
      month: currentMonthStr,
      quotaLimit: 15,
      usedCount: 0,
      remaining: 15,
      persisted: false,
    });

    await expect(
      createProvider(
        {
          name: "Duplicate Email",
          email: "CUSTOM@example.com",
          isActive: true,
          monthlyQuota: 10,
        },
        { prisma: client },
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_EMAIL_EXISTS",
      statusCode: 409,
    });

    const filtered = await listProviders(
      {
        page: 1,
        limit: 10,
        serviceSlug: "service-1",
        sortBy: "name",
        sortOrder: "asc",
      },
      { prisma: client },
    );
    expect(filtered.pagination.total).toBe(4);
    expect(filtered.data.map((p) => p.name)).toEqual([
      "Provider 1",
      "Provider 2",
      "Provider 3",
      "Provider 4",
    ]);

    const searched = await listProviders(
      {
        page: 1,
        limit: 10,
        search: "custom@example.com",
        sortBy: "name",
        sortOrder: "asc",
      },
      { prisma: client },
    );
    expect(searched.pagination.total).toBe(1);
    expect(searched.data[0]?.id).toBe(created.id);

    const detail = await getProviderById(created.id, { prisma: client });
    expect(detail.ruleImpacts).toEqual([]);

    const p1Detail = await getProviderById(
      providerIdsByEmail["provider1@example.com"]!,
      { prisma: client },
    );
    expect(p1Detail.ruleImpacts).toEqual([
      { serviceSlug: "service-1", role: "MANDATORY" },
      { serviceSlug: "service-3", role: "MANDATORY" },
    ]);
  });

  it("separates default monthlyQuota updates from active current-month quota unless opted in", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    // Trigger 2 allocations so P1 has persisted quota (usedCount=2, quotaLimit=10).
    for (let i = 0; i < 2; i += 1) {
      await createAndAllocateLead(
        {
          customerName: `Quota User ${i}`,
          mobileNumber: `981000000${i}`,
          city: "Bengaluru",
          description: "Seed usage",
          serviceSlug: "service-1",
        },
        { prisma: client },
      );
    }

    // Default applyToCurrentMonth=false updates future default only.
    const futureOnly = await updateProvider(
      p1Id,
      { monthlyQuota: 20, applyToCurrentMonth: false },
      { prisma: client },
    );
    expect(futureOnly.monthlyQuota).toBe(20);
    expect(futureOnly.currentMonthQuota.quotaLimit).toBe(10);
    expect(futureOnly.currentMonthQuota.usedCount).toBe(2);
    expect(futureOnly.currentMonthQuota.persisted).toBe(true);

    // Explicit opt-in applyToCurrentMonth=true updates current month atomically.
    const optedIn = await updateProvider(
      p1Id,
      { monthlyQuota: 25, applyToCurrentMonth: true },
      { prisma: client },
    );
    expect(optedIn.monthlyQuota).toBe(25);
    expect(optedIn.currentMonthQuota.quotaLimit).toBe(25);
    expect(optedIn.currentMonthQuota.usedCount).toBe(2);
    expect(optedIn.currentMonthQuota.remaining).toBe(23);

    // Lowering below usedCount fails atomically and rolls back name + monthlyQuota.
    await expect(
      updateProvider(
        p1Id,
        {
          name: "Should Rollback",
          monthlyQuota: 1,
          applyToCurrentMonth: true,
        },
        { prisma: client },
      ),
    ).rejects.toMatchObject({
      code: "QUOTA_LIMIT_BELOW_USAGE",
      statusCode: 409,
    });

    const persistedAfterRollback = await getProviderById(p1Id, {
      prisma: client,
    });
    expect(persistedAfterRollback.name).toBe("Provider 1");
    expect(persistedAfterRollback.monthlyQuota).toBe(25);
    expect(persistedAfterRollback.currentMonthQuota.quotaLimit).toBe(25);
    expect(persistedAfterRollback.currentMonthQuota.usedCount).toBe(2);
  });

  it("blocks changing or clearing email for providers referenced by distribution rules", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    await expect(
      updateProvider(
        p1Id,
        { email: "renamed@example.com", applyToCurrentMonth: false },
        { prisma: client },
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_EMAIL_LOCKED_BY_RULE",
      statusCode: 409,
    });

    await expect(
      updateProvider(
        p1Id,
        { email: null, applyToCurrentMonth: false },
        { prisma: client },
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_EMAIL_LOCKED_BY_RULE",
      statusCode: 409,
    });

    // Updating non-rule provider email succeeds.
    const custom = await createProvider(
      {
        name: "Flexible Provider",
        email: "flex@example.com",
        isActive: true,
        monthlyQuota: 10,
      },
      { prisma: client },
    );
    const updated = await updateProvider(
      custom.id,
      { email: "flex-new@example.com", applyToCurrentMonth: false },
      { prisma: client },
    );
    expect(updated.email).toBe("flex-new@example.com");
  });

  it("toggles provider active status and integrates directly with Phase 4 allocation engine", async () => {
    const client = db();
    const p3Id = providerIdsByEmail["provider3@example.com"]!;
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    // Deactivate rotating Provider 3 -> Service 1 skips P3 and uses P2 + P4.
    const p3Status = await updateProviderStatus(
      p3Id,
      { isActive: false },
      { prisma: client },
    );
    expect(p3Status.provider.isActive).toBe(false);
    expect(p3Status.ruleImpacts).toEqual([
      { serviceSlug: "service-1", role: "ROTATING" },
      { serviceSlug: "service-3", role: "ROTATING" },
    ]);

    const allocated = await createAndAllocateLead(
      {
        customerName: "After P3 Deactivation",
        mobileNumber: "9820000001",
        city: "Pune",
        description: "Skips P3",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );
    expect(allocated.lead.status).toBe(LeadStatus.ALLOCATED);
    expect(allocated.assignments.map((a) => a.providerName).sort()).toEqual([
      "Provider 1",
      "Provider 2",
      "Provider 4",
    ]);

    // Deactivate mandatory Provider 1 -> Service 1 fails allocation cleanly.
    const p1Status = await updateProviderStatus(
      p1Id,
      { isActive: false },
      { prisma: client },
    );
    expect(p1Status.provider.isActive).toBe(false);
    expect(p1Status.ruleImpacts).toEqual([
      { serviceSlug: "service-1", role: "MANDATORY" },
      { serviceSlug: "service-3", role: "MANDATORY" },
    ]);

    const failed = await createAndAllocateLead(
      {
        customerName: "After P1 Deactivation",
        mobileNumber: "9820000002",
        city: "Pune",
        description: "Fails mandatory check",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );
    expect(failed.lead.status).toBe(LeadStatus.FAILED);
    expect(failed.assignments).toHaveLength(0);

    // Reactivating Provider 1 restores allocations.
    await updateProviderStatus(p1Id, { isActive: true }, { prisma: client });
    const recovered = await createAndAllocateLead(
      {
        customerName: "After P1 Reactivation",
        mobileNumber: "9820000003",
        city: "Pune",
        description: "Recovers cleanly",
        serviceSlug: "service-1",
      },
      { prisma: client },
    );
    expect(recovered.lead.status).toBe(LeadStatus.ALLOCATED);
  });

  it("enforces duplicate checks and protects mandatory and rotating mappings on delete", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;
    const p2Id = providerIdsByEmail["provider2@example.com"]!;
    const s1Id = serviceIds["service-1"]!;

    // Duplicate mapping rejected.
    await expect(
      addProviderService(p1Id, { serviceSlug: "service-1" }, { prisma: client }),
    ).rejects.toMatchObject({
      code: "MAPPING_ALREADY_EXISTS",
      statusCode: 409,
    });

    // Mandatory mapping deletion blocked.
    await expect(
      removeProviderService(p1Id, s1Id, { prisma: client }),
    ).rejects.toMatchObject({
      code: "MANDATORY_MAPPING_PROTECTED",
      statusCode: 409,
    });

    // Rotating mapping deletion blocked.
    await expect(
      removeProviderService(p2Id, s1Id, { prisma: client }),
    ).rejects.toMatchObject({
      code: "ROTATING_MAPPING_PROTECTED",
      statusCode: 409,
    });

    // Unassigned custom provider mapping can be added and removed freely.
    const custom = await createProvider(
      {
        name: "Unassigned Provider",
        email: "unassigned@example.com",
        isActive: true,
        monthlyQuota: 10,
      },
      { prisma: client },
    );

    const added = await addProviderService(
      custom.id,
      { serviceSlug: "service-1" },
      { prisma: client },
    );
    expect(added.role).toBe("UNASSIGNED");
    expect(added.serviceSlug).toBe("service-1");

    const services = await listProviderServices(custom.id, { prisma: client });
    expect(services).toHaveLength(1);

    const removed = await removeProviderService(custom.id, s1Id, {
      prisma: client,
    });
    expect(removed).toEqual({
      deleted: true,
      providerId: custom.id,
      serviceId: s1Id,
      serviceSlug: "service-1",
    });

    await expect(
      removeProviderService(custom.id, s1Id, { prisma: client }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("manages monthly quotas safely across UTC months without altering usedCount", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    const nextMonthDate = new Date(
      Date.UTC(currentMonth.getUTCFullYear(), currentMonth.getUTCMonth() + 1, 1),
    );
    const nextMonthStr = formatUtcMonth(nextMonthDate);

    // Create 3 allocations in the current month.
    for (let i = 0; i < 3; i += 1) {
      await createAndAllocateLead(
        {
          customerName: `Month User ${i}`,
          mobileNumber: `983000000${i}`,
          city: "Delhi",
          description: "Quota test",
          serviceSlug: "service-1",
        },
        { prisma: client },
      );
    }

    // Configure future UTC month independently.
    const futureQuota = await upsertProviderQuotaForMonth(
      p1Id,
      nextMonthStr,
      { quotaLimit: 30 },
      { prisma: client },
    );
    expect(futureQuota.month).toBe(nextMonthStr);
    expect(futureQuota.quotaLimit).toBe(30);
    expect(futureQuota.usedCount).toBe(0);
    expect(futureQuota.remaining).toBe(30);

    // Reject lowering current month below usedCount (3).
    await expect(
      upsertProviderQuotaForMonth(
        p1Id,
        currentMonthStr,
        { quotaLimit: 2 },
        { prisma: client },
      ),
    ).rejects.toMatchObject({
      code: "QUOTA_LIMIT_BELOW_USAGE",
      statusCode: 409,
    });

    // Updating current month to >= usedCount succeeds and preserves usedCount.
    const updatedCurrent = await upsertProviderQuotaForMonth(
      p1Id,
      currentMonthStr,
      { quotaLimit: 3 },
      { prisma: client },
    );
    expect(updatedCurrent.quotaLimit).toBe(3);
    expect(updatedCurrent.usedCount).toBe(3);
    expect(updatedCurrent.remaining).toBe(0);

    const quotas = await listProviderQuotas(
      p1Id,
      { limit: 12 },
      { prisma: client },
    );
    expect(quotas.map((q) => q.month)).toEqual([nextMonthStr, currentMonthStr]);
    expect(quotas[0]?.quotaLimit).toBe(30);
    expect(quotas[1]?.quotaLimit).toBe(3);
    expect(quotas[1]?.usedCount).toBe(3);
  });

  it("maintains quota invariants under concurrent quota updates and allocations", async () => {
    const client = db();
    const p1Id = providerIdsByEmail["provider1@example.com"]!;

    // Seed current month quota at 5 so allocations and quota reductions contend directly.
    await upsertProviderQuotaForMonth(
      p1Id,
      currentMonthStr,
      { quotaLimit: 5 },
      { prisma: client },
    );

    const allocationTasks = Array.from({ length: 6 }, (_, i) =>
      createAndAllocateLead(
        {
          customerName: `Race User ${i}`,
          mobileNumber: `984000000${i}`,
          city: "Chennai",
          description: "Concurrent quota update vs allocation",
          serviceSlug: "service-1",
        },
        { prisma: client },
      ),
    );

    const quotaUpdateTasks = [3, 4, 2, 6].map((limit) =>
      upsertProviderQuotaForMonth(
        p1Id,
        currentMonthStr,
        { quotaLimit: limit },
        { prisma: client },
      ),
    );

    const results = await Promise.allSettled([
      ...allocationTasks,
      ...quotaUpdateTasks,
    ]);

    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(ConflictError);
        expect((result.reason as ConflictError).code).toBe(
          "QUOTA_LIMIT_BELOW_USAGE",
        );
      }
    }

    const [p1Quota, p1Assignments] = await Promise.all([
      client.providerMonthlyQuota.findUnique({
        where: { providerId_month: { providerId: p1Id, month: currentMonth } },
      }),
      client.leadAssignment.count({ where: { providerId: p1Id } }),
    ]);

    expect(p1Quota).not.toBeNull();
    expect(p1Quota!.usedCount).toBe(p1Assignments);
    expect(p1Quota!.usedCount).toBeGreaterThanOrEqual(0);
    expect(p1Quota!.usedCount).toBeLessThanOrEqual(p1Quota!.quotaLimit);
  });
});
