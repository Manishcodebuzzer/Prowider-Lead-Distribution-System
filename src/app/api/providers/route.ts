import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError, ValidationError } from "@/lib/errors";
import {
  createProviderSchema,
  providerListQuerySchema,
} from "@/lib/validations/provider";
import { createProvider, listProviders } from "@/services/provider.service";

export async function POST(request: Request) {
  const authError = assertAdminAccess(request);
  if (authError) {
    return authError;
  }

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Request body must be valid JSON.");
    }

    const input = createProviderSchema.parse(body);
    const provider = await createProvider(input);

    return NextResponse.json({ data: provider }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function GET(request: Request) {
  const authError = assertAdminAccess(request);
  if (authError) {
    return authError;
  }

  try {
    const { searchParams } = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      rawQuery[key] = value;
    });

    const query = providerListQuerySchema.parse(rawQuery);
    const result = await listProviders(query);

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
