import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError, ValidationError } from "@/lib/errors";
import {
  addProviderServiceSchema,
  providerIdParamSchema,
} from "@/lib/validations/provider";
import {
  addProviderService,
  listProviderServices,
} from "@/services/provider.service";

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
    const services = await listProviderServices(id);

    return NextResponse.json({ data: services }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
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

    const input = addProviderServiceSchema.parse(body);
    const mapping = await addProviderService(id, input);

    return NextResponse.json({ data: mapping }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
