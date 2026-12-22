import { afterEach, describe, expect, it } from "vitest";

import { POST as webhookPost } from "@/app/api/webhook/payment-success/route";
import {
  signWebhookPayload,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@/lib/webhook-signature";

const TEST_SECRET = "test-webhook-secret-minimum-16-chars";
const ORIGINAL_SECRET = process.env.PAYMENT_WEBHOOK_SECRET;

afterEach(() => {
  if (ORIGINAL_SECRET === undefined) {
    delete process.env.PAYMENT_WEBHOOK_SECRET;
  } else {
    process.env.PAYMENT_WEBHOOK_SECRET = ORIGINAL_SECRET;
  }
});

describe("webhook signature verification", () => {
  const payload = JSON.stringify({
    eventId: "evt_123",
    eventType: "payment.succeeded",
    externalReference: "sub_abc",
    amount: "999.00",
    currency: "INR",
  });

  it("accepts a valid raw hex HMAC-SHA256 signature and sha256= prefixed signature", () => {
    const signature = signWebhookPayload(payload, TEST_SECRET);

    expect(verifyWebhookSignature(payload, signature, TEST_SECRET)).toBe(true);
    expect(
      verifyWebhookSignature(payload, `sha256=${signature}`, TEST_SECRET),
    ).toBe(true);
  });

  it("rejects missing, empty, malformed, wrong-length, or tampered signatures", () => {
    const signature = signWebhookPayload(payload, TEST_SECRET);

    expect(verifyWebhookSignature(payload, null, TEST_SECRET)).toBe(false);
    expect(verifyWebhookSignature(payload, "", TEST_SECRET)).toBe(false);
    expect(verifyWebhookSignature(payload, "not-hex", TEST_SECRET)).toBe(false);
    expect(
      verifyWebhookSignature(payload, signature.slice(0, -2), TEST_SECRET),
    ).toBe(false);
    expect(
      verifyWebhookSignature(`${payload} `, signature, TEST_SECRET),
    ).toBe(false);
    expect(
      verifyWebhookSignature(payload, signature, "different-webhook-secret-123"),
    ).toBe(false);
  });

  it("returns 401 from webhook route when signature is missing or invalid", async () => {
    process.env.PAYMENT_WEBHOOK_SECRET = TEST_SECRET;

    const missingSigReq = new Request(
      "http://localhost:3000/api/webhook/payment-success",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      },
    );
    const missingRes = await webhookPost(missingSigReq);
    expect(missingRes.status).toBe(401);
    expect(await missingRes.json()).toMatchObject({
      code: "INVALID_WEBHOOK_SIGNATURE",
    });

    const invalidSigReq = new Request(
      "http://localhost:3000/api/webhook/payment-success",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [WEBHOOK_SIGNATURE_HEADER]: "0".repeat(64),
        },
        body: payload,
      },
    );
    const invalidRes = await webhookPost(invalidSigReq);
    expect(invalidRes.status).toBe(401);
    expect(await invalidRes.json()).toMatchObject({
      code: "INVALID_WEBHOOK_SIGNATURE",
    });
  });

  it("returns 500 safely without exposing env values when PAYMENT_WEBHOOK_SECRET is missing", async () => {
    delete process.env.PAYMENT_WEBHOOK_SECRET;

    const req = new Request(
      "http://localhost:3000/api/webhook/payment-success",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      },
    );
    const res = await webhookPost(req);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Payment webhook verification is not configured.",
      code: "WEBHOOK_NOT_CONFIGURED",
    });
  });
});
