import { NextResponse } from "next/server";

import { handleApiError, ValidationError } from "@/lib/errors";
import {
  assertTestToolsAccess,
  assertTestToolsMutationAllowed,
} from "@/lib/test-tools-auth";
import { leadBurstSchema } from "@/lib/validations/test-tools";
import { runSyntheticLeadBurst } from "@/services/test-tools.service";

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

    const input = leadBurstSchema.parse(body);
    const result = await runSyntheticLeadBurst(input);

    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
