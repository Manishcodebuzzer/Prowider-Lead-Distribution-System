import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError, ValidationError } from "@/lib/errors";
import {
  providerIdParamSchema,
  updateProviderSchema,
} from "@/lib/validations/provider";
import { getProviderById, updateProvider } from "@/services/provider.service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const authError = assertAdminAccess(request);
  if (authError) {
    return authError;
  }

  try {
    const { id } = providerIdParamSchema.parse(await context.params);
    const provider = await getProviderById(id);

    return NextResponse.json({ data: provider }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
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

    const input = updateProviderSchema.parse(body);
    const provider = await updateProvider(id, input);

    return NextResponse.json({ data: provider }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
