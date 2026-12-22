import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/errors";
import { assertNotificationsAdminAccess } from "@/lib/notifications-auth";
import { notificationIdParamSchema } from "@/lib/validations/notification";
import { retryNotificationDelivery } from "@/services/notification.service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const authError = assertNotificationsAdminAccess(request);
  if (authError) {
    return authError;
  }

  try {
    const { id } = notificationIdParamSchema.parse(await context.params);
    const result = await retryNotificationDelivery(id);

    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
