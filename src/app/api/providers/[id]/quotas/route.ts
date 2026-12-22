import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/errors";
import {
  providerIdParamSchema,
  providerQuotaQuerySchema,
} from "@/lib/validations/provider";
import { listProviderQuotas } from "@/services/provider.service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const { id } = providerIdParamSchema.parse(await context.params);
    const { searchParams } = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      rawQuery[key] = value;
    });

    const query = providerQuotaQuerySchema.parse(rawQuery);
    const quotas = await listProviderQuotas(id, query);

    return NextResponse.json({ data: quotas }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
