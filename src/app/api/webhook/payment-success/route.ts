import { NextResponse } from "next/server";

import { AppError, handleApiError, ValidationError } from "@/lib/errors";
import { getPaymentWebhookSecret } from "@/lib/validations/env";
import { paymentWebhookSchema } from "@/lib/validations/subscription";
import {
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@/lib/webhook-signature";
import { processVerifiedPaymentWebhook } from "@/services/subscription.service";

export async function POST(request: Request) {
  try {
    const secret = getPaymentWebhookSecret();
    if (!secret) {
      throw new AppError(
        500,
        "WEBHOOK_NOT_CONFIGURED",
        "Payment webhook verification is not configured.",
      );
    }

    // Read the exact raw body before JSON parsing for HMAC-SHA256 verification.
    const rawBody = await request.text();
    const signatureHeader = request.headers.get(WEBHOOK_SIGNATURE_HEADER);

    if (!verifyWebhookSignature(rawBody, signatureHeader, secret)) {
      return NextResponse.json(
        {
          error: "Invalid or missing webhook signature",
          code: "INVALID_WEBHOOK_SIGNATURE",
        },
        { status: 401 },
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new ValidationError("Webhook body must be valid JSON.");
    }

    const input = paymentWebhookSchema.parse(body);
    const result = await processVerifiedPaymentWebhook(input);

    const status = result.outcome === "rejected" ? 400 : 200;
    return NextResponse.json({ data: result }, { status });
  } catch (error) {
    return handleApiError(error);
  }
}
