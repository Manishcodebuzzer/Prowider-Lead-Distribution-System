import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError } from "@/lib/errors";
import { providerServiceParamSchema } from "@/lib/validations/provider";
import { removeProviderService } from "@/services/provider.service";

interface RouteContext {
  params: Promise<{ id: string; serviceId: string }>;
}

export async function DELETE(request: Request, context: RouteContext) {
  const authError = assertAdminAccess(request);
  if (authError) {
    return authError;
  }

  try {
    const { id, serviceId } = providerServiceParamSchema.parse(
      await context.params,
    );
    const result = await removeProviderService(id, serviceId);

    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
