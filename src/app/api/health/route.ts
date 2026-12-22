import { NextResponse } from "next/server";

import { siteConfig } from "@/config/site";
import type { HealthResponse } from "@/types";

export async function GET(): Promise<NextResponse<HealthResponse>> {
  return NextResponse.json(
    {
      status: "ok",
      service: siteConfig.name,
      timestamp: new Date().toISOString(),
    },
    { status: 200 },
  );
}
