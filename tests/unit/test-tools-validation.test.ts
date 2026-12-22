import { describe, expect, it } from "vitest";

import { isValidNormalizedMobile } from "@/lib/phone";
import {
  CLEAR_TEST_DATA_CONFIRMATION,
  clearTestDataSchema,
  leadBurstSchema,
  webhookSimulateSchema,
} from "@/lib/validations/test-tools";
import { buildSyntheticMobileNumber } from "@/services/test-tools.service";

describe("test-tools validation schemas", () => {
  it("accepts only burst counts 1, 10, 20 and services 1..3", () => {
    expect(leadBurstSchema.parse({ count: 1, serviceSlug: "service-1" })).toEqual({
      count: 1,
      serviceSlug: "service-1",
    });
    expect(leadBurstSchema.parse({ count: 10, serviceSlug: "service-2" })).toEqual({
      count: 10,
      serviceSlug: "service-2",
    });
    expect(leadBurstSchema.parse({ count: 20, serviceSlug: "service-3" })).toEqual({
      count: 20,
      serviceSlug: "service-3",
    });

    expect(
      leadBurstSchema.safeParse({ count: 0, serviceSlug: "service-1" }).success,
    ).toBe(false);
    expect(
      leadBurstSchema.safeParse({ count: 5, serviceSlug: "service-1" }).success,
    ).toBe(false);
    expect(
      leadBurstSchema.safeParse({ count: 25, serviceSlug: "service-1" }).success,
    ).toBe(false);
    expect(
      leadBurstSchema.safeParse({ count: 1, serviceSlug: "service-4" }).success,
    ).toBe(false);
  });

  it("generates reserved +99 synthetic numbers that satisfy mobile validation", () => {
    const mobile = buildSyntheticMobileNumber("1734864000123", 19);
    expect(mobile.startsWith("+99")).toBe(true);
    expect(mobile.length).toBeLessThanOrEqual(20);
    expect(isValidNormalizedMobile(mobile)).toBe(true);
  });

  it("accepts valid webhook simulation modes and restricts eventId prefix", () => {
    expect(webhookSimulateSchema.parse({ mode: "success" })).toEqual({
      mode: "success",
    });
    expect(webhookSimulateSchema.parse({ mode: "failed" })).toEqual({
      mode: "failed",
    });
    expect(
      webhookSimulateSchema.parse({
        mode: "duplicate",
        eventId: "evt_testtool_abc",
      }),
    ).toEqual({
      mode: "duplicate",
      eventId: "evt_testtool_abc",
    });
    expect(
      webhookSimulateSchema.parse({ mode: "invalid_signature" }),
    ).toEqual({ mode: "invalid_signature" });

    expect(
      webhookSimulateSchema.safeParse({ mode: "refund" }).success,
    ).toBe(false);
    expect(
      webhookSimulateSchema.safeParse({
        mode: "duplicate",
        eventId: "evt_real_payment_123",
      }).success,
    ).toBe(false);
  });

  it("requires exact CLEAR_TEST_DATA confirmation token", () => {
    expect(
      clearTestDataSchema.parse({ confirm: CLEAR_TEST_DATA_CONFIRMATION }),
    ).toEqual({ confirm: "CLEAR_TEST_DATA" });
    expect(clearTestDataSchema.safeParse({ confirm: "clear" }).success).toBe(
      false,
    );
    expect(clearTestDataSchema.safeParse({}).success).toBe(false);
  });
});
