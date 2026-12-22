import type {
  AllocationAttemptStatus,
  LeadStatus,
} from "@/generated/prisma/client";

export interface ServiceSummaryDto {
  id: string;
  name: string;
  slug: string;
  description: string;
}

export interface LeadServiceDto {
  id: string;
  name: string;
  slug: string;
}

export interface LeadDto {
  id: string;
  customerName: string;
  mobileNumber: string;
  city: string;
  description: string;
  service: LeadServiceDto;
  status: LeadStatus;
  allocationFailureReason: string | null;
  assignmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LeadAssignmentDto {
  id: string;
  providerId: string;
  providerName: string;
  providerEmail: string | null;
  providerIsActive: boolean;
  assignedAt: string;
}

export interface AllocationAttemptDto {
  id: string;
  status: AllocationAttemptStatus;
  failureReason: string | null;
  attemptedAt: string;
  completedAt: string | null;
}

export interface LeadDetailDto extends LeadDto {
  assignments: LeadAssignmentDto[];
  allocationAttempts: AllocationAttemptDto[];
}

export interface CreateLeadResultDto {
  lead: Omit<LeadDto, "assignmentCount">;
  assignments: LeadAssignmentDto[];
  attempt: AllocationAttemptDto;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: PaginationMeta;
}
