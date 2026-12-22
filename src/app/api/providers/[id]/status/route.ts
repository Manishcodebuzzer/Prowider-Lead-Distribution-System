import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError, ValidationError } from "@/lib/errors";
import {
  providerIdParamSchema,
  updateProviderStatusSchema,
} from "@/lib/validations/provider";
import { updateProviderStatus } from "@/services/provider.service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  const authError = assertAdminAccess(request);
  if (authError) {
    return authError;
  }

  try {
    const { id } = providerIdParamSchema.parse(await context.params);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Request body must be valid JSON.");
    }

    const input = updateProviderStatusSchema.parse(body);
    const result = await updateProviderStatus(id, input);

    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
