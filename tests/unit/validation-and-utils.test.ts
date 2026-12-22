import { describe, expect, it } from "vitest";

import { getUtcMonthStart } from "@/lib/date";
import { normalizeMobileNumber, isValidNormalizedMobile } from "@/lib/phone";
import {
  createLeadSchema,
  leadListQuerySchema,
  uuidParamSchema,
} from "@/lib/validations/lead";

describe("getUtcMonthStart", () => {
  it("normalizes mid-month timestamps to first of month UTC midnight", () => {
    const input = new Date("2026-12-22T23:59:59.999Z");
    const result = getUtcMonthStart(input);
    expect(result.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("preserves the UTC month even when timezone offsets cross midnight", () => {
    const input = new Date("2027-01-01T00:30:00.000+05:30"); // 2026-12-31T19:00:00.000Z
    const result = getUtcMonthStart(input);
    expect(result.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("phone utilities", () => {
  it("normalizes spaces, hyphens, and parentheses", () => {
    expect(normalizeMobileNumber(" +91 (98765) 43-210 ")).toBe("+919876543210");
  });

  it("validates 10 to 15 digits with optional leading +", () => {
    expect(isValidNormalizedMobile("9876543210")).toBe(true);
    expect(isValidNormalizedMobile("+919876543210")).toBe(true);
    expect(isValidNormalizedMobile("12345")).toBe(false);
    expect(isValidNormalizedMobile("98765abc10")).toBe(false);
  });
});

describe("lead validation schemas", () => {
  it("parses and normalizes a valid createLead payload", () => {
    const parsed = createLeadSchema.parse({
      customerName: "  Asha Rao  ",
      mobileNumber: "+91 98765-43210",
      city: " Bengaluru ",
      description: "Need plumbing inspection.",
      serviceSlug: "service-1",
    });

    expect(parsed).toEqual({
      customerName: "Asha Rao",
      mobileNumber: "+919876543210",
      city: "Bengaluru",
      description: "Need plumbing inspection.",
      serviceSlug: "service-1",
    });
  });

  it("rejects invalid mobile numbers and empty fields", () => {
    const result = createLeadSchema.safeParse({
      customerName: "A",
      mobileNumber: "123",
      city: "",
      description: "",
      serviceSlug: "",
    });
    expect(result.success).toBe(false);
  });

  it("applies pagination and sorting defaults in leadListQuerySchema", () => {
    const parsed = leadListQuerySchema.parse({});
    expect(parsed).toEqual({
      page: 1,
      limit: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
  });

  it("coerces valid query params and rejects out-of-range limits", () => {
    const valid = leadListQuerySchema.parse({
      page: "2",
      limit: "50",
      status: "FAILED",
      serviceSlug: "service-2",
    });
    expect(valid.page).toBe(2);
    expect(valid.limit).toBe(50);
    expect(valid.status).toBe("FAILED");

    expect(leadListQuerySchema.safeParse({ limit: "500" }).success).toBe(false);
  });

  it("validates UUID path params", () => {
    expect(
      uuidParamSchema.safeParse({
        id: "550e8400-e29b-41d4-a716-446655440000",
      }).success,
    ).toBe(true);
    expect(uuidParamSchema.safeParse({ id: "not-a-uuid" }).success).toBe(false);
  });
});
