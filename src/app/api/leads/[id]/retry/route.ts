import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/errors";
import { uuidParamSchema } from "@/lib/validations/lead";
import { retryLeadAllocation } from "@/services/lead.service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(_request: Request, context: RouteContext) {
  try {
    const { id } = uuidParamSchema.parse(await context.params);
    const result = await retryLeadAllocation(id);

    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
