import { describe, expect, it } from "vitest";

import {
  getProviderRoleForService,
  getProviderRoles,
} from "@/config/distribution-rules";
import { formatUtcMonth, parseUtcMonthParam } from "@/lib/date";
import {
  addProviderServiceSchema,
  createProviderSchema,
  providerIdParamSchema,
  providerListQuerySchema,
  providerQuotaParamSchema,
  providerQuotaQuerySchema,
  providerServiceParamSchema,
  updateProviderQuotaSchema,
  updateProviderSchema,
  updateProviderStatusSchema,
} from "@/lib/validations/provider";

describe("UTC month helpers", () => {
  it("parses valid YYYY-MM strings into UTC month-start dates", () => {
    const parsed = parseUtcMonthParam("2026-12");
    expect(parsed?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(formatUtcMonth(parsed!)).toBe("2026-12");
  });

  it("rejects invalid month formats and out-of-range months", () => {
    expect(parseUtcMonthParam("2026-00")).toBeNull();
    expect(parseUtcMonthParam("2026-13")).toBeNull();
    expect(parseUtcMonthParam("2026-12-01")).toBeNull();
    expect(parseUtcMonthParam("2026-1")).toBeNull();
    expect(parseUtcMonthParam("invalid")).toBeNull();
  });
});

describe("distribution-rule provider role lookups", () => {
  it("returns exact mandatory and rotating roles for seeded providers", () => {
    expect(getProviderRoles("provider1@example.com")).toEqual([
      { serviceSlug: "service-1", role: "MANDATORY" },
      { serviceSlug: "service-3", role: "MANDATORY" },
    ]);
    expect(getProviderRoles("PROVIDER2@EXAMPLE.COM")).toEqual([
      { serviceSlug: "service-1", role: "ROTATING" },
      { serviceSlug: "service-3", role: "ROTATING" },
    ]);
    expect(getProviderRoles("provider4@example.com")).toEqual([
      { serviceSlug: "service-1", role: "ROTATING" },
      { serviceSlug: "service-3", role: "MANDATORY" },
    ]);
    expect(getProviderRoles("provider5@example.com")).toEqual([
      { serviceSlug: "service-2", role: "MANDATORY" },
      { serviceSlug: "service-3", role: "ROTATING" },
    ]);
    expect(getProviderRoles("provider8@example.com")).toEqual([
      { serviceSlug: "service-2", role: "ROTATING" },
      { serviceSlug: "service-3", role: "ROTATING" },
    ]);
    expect(getProviderRoles("custom@example.com")).toEqual([]);
    expect(getProviderRoles(null)).toEqual([]);
  });

  it("returns exact role for a specific service", () => {
    expect(
      getProviderRoleForService("provider1@example.com", "service-1"),
    ).toBe("MANDATORY");
    expect(
      getProviderRoleForService("provider1@example.com", "service-2"),
    ).toBe("UNASSIGNED");
    expect(
      getProviderRoleForService("provider2@example.com", "service-1"),
    ).toBe("ROTATING");
    expect(
      getProviderRoleForService("provider4@example.com", "service-3"),
    ).toBe("MANDATORY");
    expect(
      getProviderRoleForService("provider4@example.com", "service-1"),
    ).toBe("ROTATING");
    expect(
      getProviderRoleForService("provider4@example.com", "unknown-service"),
    ).toBe("UNASSIGNED");
  });
});

describe("provider validation schemas", () => {
  it("applies defaults and normalizes email and phone in createProviderSchema", () => {
    const parsed = createProviderSchema.parse({
      name: "  Apex Services  ",
      email: "  APEX@Example.COM ",
      phone: "+91 (98765) 43-210",
    });

    expect(parsed).toEqual({
      name: "Apex Services",
      email: "apex@example.com",
      phone: "+919876543210",
      isActive: true,
      monthlyQuota: 10,
    });
  });

  it("rejects invalid provider quota bounds and emails on create", () => {
    expect(
      createProviderSchema.safeParse({
        name: "Bad Quota",
        monthlyQuota: 0,
      }).success,
    ).toBe(false);

    expect(
      createProviderSchema.safeParse({
        name: "Bad Quota High",
        monthlyQuota: 10001,
      }).success,
    ).toBe(false);

    expect(
      createProviderSchema.safeParse({
        name: "Bad Email",
        email: "not-an-email",
      }).success,
    ).toBe(false);
  });

  it("defaults applyToCurrentMonth to false and rejects empty PATCH bodies", () => {
    expect(updateProviderSchema.safeParse({}).success).toBe(false);
    expect(
      updateProviderSchema.safeParse({ applyToCurrentMonth: true }).success,
    ).toBe(false);

    const parsed = updateProviderSchema.parse({ monthlyQuota: 20 });
    expect(parsed).toEqual({
      monthlyQuota: 20,
      applyToCurrentMonth: false,
    });

    const optIn = updateProviderSchema.parse({
      monthlyQuota: 25,
      applyToCurrentMonth: true,
    });
    expect(optIn.applyToCurrentMonth).toBe(true);
  });

  it("validates status, service mapping, quota update, and route params", () => {
    const validUuid = "550e8400-e29b-41d4-a716-446655440000";

    expect(updateProviderStatusSchema.parse({ isActive: false })).toEqual({
      isActive: false,
    });
    expect(
      addProviderServiceSchema.parse({ serviceSlug: " service-1 " }),
    ).toEqual({ serviceSlug: "service-1" });
    expect(updateProviderQuotaSchema.parse({ quotaLimit: 15 })).toEqual({
      quotaLimit: 15,
    });
    expect(updateProviderQuotaSchema.safeParse({ quotaLimit: 0 }).success).toBe(
      false,
    );
    expect(providerIdParamSchema.safeParse({ id: validUuid }).success).toBe(
      true,
    );
    expect(providerIdParamSchema.safeParse({ id: "bad-id" }).success).toBe(
      false,
    );
    expect(
      providerServiceParamSchema.safeParse({ id: validUuid, serviceId: validUuid })
        .success,
    ).toBe(true);
    expect(
      providerQuotaParamSchema.safeParse({ id: validUuid, month: "2026-12" })
        .success,
    ).toBe(true);
    expect(
      providerQuotaParamSchema.safeParse({ id: validUuid, month: "2026-13" })
        .success,
    ).toBe(false);
  });

  it("validates provider list and quota query params", () => {
    const listQuery = providerListQuerySchema.parse({
      page: "2",
      limit: "10",
      isActive: "false",
      serviceSlug: "service-1",
    });
    expect(listQuery).toEqual({
      page: 2,
      limit: 10,
      isActive: false,
      serviceSlug: "service-1",
      sortBy: "name",
      sortOrder: "asc",
    });

    expect(
      providerQuotaQuerySchema.parse({ month: "2026-12" }),
    ).toEqual({
      month: "2026-12",
      limit: 12,
    });
    expect(
      providerQuotaQuerySchema.safeParse({ month: "2026-00" }).success,
    ).toBe(false);
  });
});
