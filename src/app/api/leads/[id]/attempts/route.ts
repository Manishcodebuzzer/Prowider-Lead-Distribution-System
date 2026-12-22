import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError } from "@/lib/errors";
import { uuidParamSchema } from "@/lib/validations/lead";
import { getLeadAttempts } from "@/services/lead.service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const authError = assertAdminAccess(request);
  if (authError) {
    return authError;
  }

  try {
    const { id } = uuidParamSchema.parse(await context.params);
    const attempts = await getLeadAttempts(id);

    return NextResponse.json({ data: attempts }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
