import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/errors";
import { providerServiceParamSchema } from "@/lib/validations/provider";
import { removeProviderService } from "@/services/provider.service";

interface RouteContext {
  params: Promise<{ id: string; serviceId: string }>;
}

export async function DELETE(_request: Request, context: RouteContext) {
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
