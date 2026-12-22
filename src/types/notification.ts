import type { NotificationStatus } from "@/generated/prisma/client";

export interface NotificationDto {
  id: string;
  leadAssignmentId: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  nextRetryAt: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRetryResultDto extends NotificationDto {
  delivered: boolean;
}
