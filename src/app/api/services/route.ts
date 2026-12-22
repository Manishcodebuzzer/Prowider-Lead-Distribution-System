import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/errors";
import { listActiveServices } from "@/services/service-catalog.service";

export async function GET() {
  try {
    const services = await listActiveServices();
    return NextResponse.json({ data: services }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
