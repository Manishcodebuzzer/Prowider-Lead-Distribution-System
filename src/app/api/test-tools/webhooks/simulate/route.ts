import { NextResponse } from "next/server";

import { handleApiError, ValidationError } from "@/lib/errors";
import {
  assertTestToolsAccess,
  assertTestToolsMutationAllowed,
} from "@/lib/test-tools-auth";
import { webhookSimulateSchema } from "@/lib/validations/test-tools";
import { simulateWebhookEvent } from "@/services/test-tools.service";

export async function POST(request: Request) {
  const authError = assertTestToolsAccess(request);
  if (authError) {
    return authError;
  }

  const safetyError = assertTestToolsMutationAllowed();
  if (safetyError) {
    return safetyError;
  }

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Request body must be valid JSON.");
    }

    const input = webhookSimulateSchema.parse(body);
    const result = await simulateWebhookEvent(input);

    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
