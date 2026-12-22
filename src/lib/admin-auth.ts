import { NextResponse } from "next/server";

import { verifySecretConstantTime } from "@/lib/test-tools-auth";
import { getAdminApiSecret } from "@/lib/validations/env";

export const ADMIN_SECRET_HEADER = "x-admin-secret";

/**
 * Validates requests to protected admin/dashboard/provider/lead endpoints using
 * ADMIN_API_SECRET. Fails closed with 503 if unconfigured or 401 if missing/invalid.
 * Reuses constant-time SHA-256 digest comparison and never exposes secrets.
 */
export function assertAdminAccess(request: Request): NextResponse | null {
  const expectedSecret = getAdminApiSecret();
  if (!expectedSecret) {
    return NextResponse.json(
      {
        error: "Admin API authentication is not configured.",
        code: "ADMIN_AUTH_NOT_CONFIGURED",
      },
      { status: 503 },
    );
  }

  const providedSecret = request.headers.get(ADMIN_SECRET_HEADER);
  if (!verifySecretConstantTime(providedSecret, expectedSecret)) {
    return NextResponse.json(
      {
        error: "Invalid or missing admin secret.",
        code: "ADMIN_UNAUTHORIZED",
      },
      { status: 401 },
    );
  }

  return null;
}
