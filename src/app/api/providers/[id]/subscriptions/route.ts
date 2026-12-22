import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError } from "@/lib/errors";
import { providerIdParamSchema } from "@/lib/validations/provider";
import { subscriptionListQuerySchema } from "@/lib/validations/subscription";
import { listProviderSubscriptions } from "@/services/subscription.service";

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
    const { searchParams } = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      rawQuery[key] = value;
    });

    const query = subscriptionListQuerySchema.parse(rawQuery);
    const result = await listProviderSubscriptions(id, query);

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
