import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/errors";
import { uuidParamSchema } from "@/lib/validations/lead";
import { getLeadAttempts } from "@/services/lead.service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { id } = uuidParamSchema.parse(await context.params);
    const attempts = await getLeadAttempts(id);

    return NextResponse.json({ data: attempts }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
