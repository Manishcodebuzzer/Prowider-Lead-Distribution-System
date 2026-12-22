import { NextResponse } from "next/server";

import { handleApiError, ValidationError } from "@/lib/errors";
import { createSubscriptionSchema } from "@/lib/validations/subscription";
import { createPendingSubscription } from "@/services/subscription.service";

export async function POST(request: Request) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Request body must be valid JSON.");
    }

    const input = createSubscriptionSchema.parse(body);
    const result = await createPendingSubscription(input);

    return NextResponse.json({ data: result }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
