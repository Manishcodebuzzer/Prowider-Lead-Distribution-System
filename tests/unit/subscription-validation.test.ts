import { describe, expect, it } from "vitest";

import { leadListQuerySchema } from "@/lib/validations/lead";
import {
  createSubscriptionSchema,
  paymentEventListQuerySchema,
  paymentWebhookSchema,
  subscriptionListQuerySchema,
} from "@/lib/validations/subscription";

const VALID_UUID = "550e8400-e29b-41d4-a716-446655440000";

describe("subscription & webhook validation schemas", () => {
  it("normalizes amount and currency in createSubscriptionSchema", () => {
    const parsed = createSubscriptionSchema.parse({
      providerId: VALID_UUID,
      amount: 499.5,
      currency: "inr",
    });

    expect(parsed).toEqual({
      providerId: VALID_UUID,
      amount: "499.50",
      currency: "INR",
    });
  });

  it("rejects invalid providerId, amount, and currency on subscribe", () => {
    expect(
      createSubscriptionSchema.safeParse({
        providerId: "not-a-uuid",
        amount: 100,
      }).success,
    ).toBe(false);
    expect(
      createSubscriptionSchema.safeParse({
        providerId: VALID_UUID,
        amount: 0,
      }).success,
    ).toBe(false);
    expect(
      createSubscriptionSchema.safeParse({
        providerId: VALID_UUID,
        amount: "12.345",
      }).success,
    ).toBe(false);
    expect(
      createSubscriptionSchema.safeParse({
        providerId: VALID_UUID,
        amount: 100,
        currency: "US",
      }).success,
    ).toBe(false);
  });

  it("validates payment webhook payloads for both succeeded and failed events", () => {
    const succeeded = paymentWebhookSchema.parse({
      eventId: " evt_001 ",
      eventType: "payment.succeeded",
      externalReference: " sub_ref_1 ",
      amount: "999",
      currency: "usd",
      occurredAt: "2026-12-22T10:00:00.000Z",
    });

    expect(succeeded).toEqual({
      eventId: "evt_001",
      eventType: "payment.succeeded",
      externalReference: "sub_ref_1",
      amount: "999.00",
      currency: "USD",
      occurredAt: "2026-12-22T10:00:00.000Z",
    });

    expect(
      paymentWebhookSchema.safeParse({
        eventId: "evt_002",
        eventType: "payment.unknown",
        externalReference: "sub_ref_1",
        amount: "999.00",
        currency: "USD",
      }).success,
    ).toBe(false);
  });

  it("validates subscription, payment event, and providerId lead query schemas", () => {
    expect(subscriptionListQuerySchema.parse({})).toEqual({
      page: 1,
      limit: 20,
    });
    expect(
      paymentEventListQuerySchema.parse({
        paymentId: VALID_UUID,
        processingStatus: "PROCESSED",
      }),
    ).toEqual({
      page: 1,
      limit: 20,
      paymentId: VALID_UUID,
      processingStatus: "PROCESSED",
    });
    expect(
      leadListQuerySchema.parse({ providerId: VALID_UUID }).providerId,
    ).toBe(VALID_UUID);
    expect(
      leadListQuerySchema.safeParse({ providerId: "invalid" }).success,
    ).toBe(false);
  });
});
