export interface NotificationPayload {
  notificationId: string;
  leadAssignmentId: string;
  leadId: string;
  providerId: string;
  providerName: string;
  providerEmail: string | null;
  serviceId: string;
  serviceName: string;
  serviceSlug: string;
  customerName: string;
  city: string;
}

export type NotificationSendResult =
  | { ok: true }
  | { ok: false; error: string };

export interface NotificationSender {
  send(payload: NotificationPayload): Promise<NotificationSendResult>;
}

/**
 * Default simulated notification sender for environments without an external
 * email/SMS provider. Always succeeds deterministically without network I/O.
 */
export const simulatedNotificationSender: NotificationSender = {
  async send(): Promise<NotificationSendResult> {
    return { ok: true };
  },
};
