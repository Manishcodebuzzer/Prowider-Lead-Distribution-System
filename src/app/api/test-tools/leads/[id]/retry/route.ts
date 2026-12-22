import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/errors";
import {
  assertTestToolsAccess,
  assertTestToolsMutationAllowed,
} from "@/lib/test-tools-auth";
import { uuidParamSchema } from "@/lib/validations/lead";
import { retryLeadAllocation } from "@/services/lead.service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const authError = assertTestToolsAccess(request);
  if (authError) {
    return authError;
  }

  const safetyError = assertTestToolsMutationAllowed();
  if (safetyError) {
    return safetyError;
  }

  try {
    const { id } = uuidParamSchema.parse(await context.params);
    const result = await retryLeadAllocation(id);

    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
