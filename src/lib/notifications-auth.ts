import { NextResponse } from "next/server";

import { verifySecretConstantTime } from "@/lib/test-tools-auth";
import { getNotificationsAdminSecret } from "@/lib/validations/env";

export const NOTIFICATIONS_ADMIN_SECRET_HEADER = "x-notifications-admin-secret";

/**
 * Validates requests to protected notification recovery endpoints using the
 * dedicated NOTIFICATIONS_ADMIN_SECRET. Fails closed with 503 if unconfigured
 * or 401 if missing/invalid. Never exposes secret values in responses.
 */
export function assertNotificationsAdminAccess(
  request: Request,
): NextResponse | null {
  const expectedSecret = getNotificationsAdminSecret();
  if (!expectedSecret) {
    return NextResponse.json(
      {
        error: "Notification retry authentication is not configured.",
        code: "NOTIFICATIONS_NOT_CONFIGURED",
      },
      { status: 503 },
    );
  }

  const providedSecret = request.headers.get(NOTIFICATIONS_ADMIN_SECRET_HEADER);
  if (!verifySecretConstantTime(providedSecret, expectedSecret)) {
    return NextResponse.json(
      {
        error: "Invalid or missing notifications admin secret.",
        code: "NOTIFICATIONS_UNAUTHORIZED",
      },
      { status: 401 },
    );
  }

  return null;
}
