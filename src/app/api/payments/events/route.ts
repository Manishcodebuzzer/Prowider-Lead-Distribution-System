import { NextResponse } from "next/server";

import { assertAdminAccess } from "@/lib/admin-auth";
import { handleApiError } from "@/lib/errors";
import { paymentEventListQuerySchema } from "@/lib/validations/subscription";
import { listPaymentEvents } from "@/services/subscription.service";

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

    const query = paymentEventListQuerySchema.parse(rawQuery);
    const result = await listPaymentEvents(query);

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
