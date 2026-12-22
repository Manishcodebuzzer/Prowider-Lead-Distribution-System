import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError, ValidationError } from "@/lib/errors";
import {
  providerQuotaParamSchema,
  updateProviderQuotaSchema,
} from "@/lib/validations/provider";
import { upsertProviderQuotaForMonth } from "@/services/provider.service";

interface RouteContext {
  params: Promise<{ id: string; month: string }>;
}

export async function PUT(request: Request, context: RouteContext) {
  const authError = assertAdminAccess(request);
  if (authError) {
    return authError;
  }

  try {
    const { id, month } = providerQuotaParamSchema.parse(await context.params);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Request body must be valid JSON.");
    }

    const input = updateProviderQuotaSchema.parse(body);
    const quota = await upsertProviderQuotaForMonth(id, month, input);

    return NextResponse.json({ data: quota }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
