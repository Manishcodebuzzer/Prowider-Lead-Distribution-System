import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/errors";
import { assertTestToolsAccess } from "@/lib/test-tools-auth";
import { getTestToolsOverview } from "@/services/test-tools.service";

export async function GET(request: Request) {
  const authError = assertTestToolsAccess(request);
  if (authError) {
    return authError;
  }

  try {
    const overview = await getTestToolsOverview();
    return NextResponse.json({ data: overview }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
