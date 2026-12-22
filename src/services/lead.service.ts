import { ALLOCATION_TRANSACTION_OPTIONS } from "@/config/distribution-rules";
import {
  AllocationAttemptStatus,
  LeadStatus,
  type Prisma,
  type PrismaClient,
} from "@/generated/prisma/client";
import { getUtcMonthStart } from "@/lib/date";
import { getPrismaClient } from "@/lib/db/prisma";
import {
  AllocationRuleError,
  ConflictError,
  isPrismaKnownError,
  NotFoundError,
} from "@/lib/errors";
import { normalizeMobileNumber } from "@/lib/phone";
import type { CreateLeadInput, LeadListQuery } from "@/lib/validations/lead";
import {
  allocateLeadAtomically,
  recordBusinessAllocationFailure,
} from "@/services/allocation.service";
import type {
  AllocationAttemptDto,
  CreateLeadResultDto,
  LeadAssignmentDto,
  LeadDetailDto,
  LeadDto,
  PaginatedResponse,
} from "@/types/lead";

/**
 * Captures a new lead and synchronously attempts atomic allocation.
 *
 * Step 1 (Tx 1): Persist Lead (PENDING_ALLOCATION) + AllocationAttempt (PENDING).
 *   Duplicate (mobileNumber, serviceId) returns 409 Conflict without re-allocating.
 * Step 2 (Tx 2): Run atomic allocation with service active recheck and deterministic locking.
 * Step 3 (only for AllocationRuleError): Record FAILED status and reason while preserving
 *   zero assignments, zero quota consumed, and unchanged rotation_index.
 *   Unexpected infrastructure/DB errors are NOT marked as FAILED business outcomes;
 *   the lead stays PENDING_ALLOCATION for safe investigation/recovery.
 */
export interface LeadServiceOptions {
  prisma?: PrismaClient;
}

export async function createAndAllocateLead(
  input: CreateLeadInput,
  options?: LeadServiceOptions,
): Promise<CreateLeadResultDto> {
  const prisma = options?.prisma ?? getPrismaClient();
  const normalizedMobileNumber = normalizeMobileNumber(input.mobileNumber);

  const service = await prisma.service.findFirst({
    where: {
      slug: input.serviceSlug,
      isActive: true,
    },
    select: { id: true, slug: true },
  });

  if (!service) {
    throw new NotFoundError(
      `Active service "${input.serviceSlug}" was not found.`,
      "SERVICE_NOT_FOUND",
    );
  }

  let captured: { leadId: string; attemptId: string };
  try {
    captured = await prisma.$transaction(async (tx) => {
      const lead = await tx.lead.create({
        data: {
          customerName: input.customerName,
          mobileNumber: normalizedMobileNumber,
          city: input.city,
          description: input.description,
          serviceId: service.id,
          status: LeadStatus.PENDING_ALLOCATION,
        },
        select: { id: true },
      });

      const attempt = await tx.allocationAttempt.create({
        data: {
          leadId: lead.id,
          status: AllocationAttemptStatus.PENDING,
        },
        select: { id: true },
      });

      return { leadId: lead.id, attemptId: attempt.id };
    }, ALLOCATION_TRANSACTION_OPTIONS);
  } catch (error) {
    if (isPrismaKnownError(error, "P2002")) {
      const existing = await prisma.lead.findUnique({
        where: {
          mobileNumber_serviceId: {
            mobileNumber: normalizedMobileNumber,
            serviceId: service.id,
          },
        },
        select: { id: true, status: true },
      });

      throw new ConflictError(
        "A lead for this mobile number and service already exists.",
        "DUPLICATE_LEAD",
        existing
          ? { existingLeadId: existing.id, existingStatus: existing.status }
          : undefined,
      );
    }
    throw error;
  }

  try {
    return await allocateLeadAtomically(prisma, {
      leadId: captured.leadId,
      attemptId: captured.attemptId,
      serviceId: service.id,
      monthStart: getUtcMonthStart(),
    });
  } catch (error) {
    if (error instanceof AllocationRuleError) {
      const failed = await recordBusinessAllocationFailure(prisma, {
        leadId: captured.leadId,
        attemptId: captured.attemptId,
        reason: `${error.code}: ${error.message}`,
      });

      return {
        lead: failed.lead,
        assignments: [],
        attempt: failed.attempt,
      };
    }

    // Unexpected infrastructure/database failure: keep lead as PENDING_ALLOCATION
    // and attempt as PENDING for safe investigation/recovery.
    throw error;
  }
}

export async function listLeads(
  query: LeadListQuery,
): Promise<PaginatedResponse<LeadDto>> {
  const prisma = getPrismaClient();

  const where: Prisma.LeadWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.serviceSlug
      ? { service: { slug: query.serviceSlug } }
      : {}),
    ...(query.search
      ? {
          OR: [
            { customerName: { contains: query.search, mode: "insensitive" } },
            { mobileNumber: { contains: query.search, mode: "insensitive" } },
            { city: { contains: query.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const skip = (query.page - 1) * query.limit;

  const [total, rows] = await Promise.all([
    prisma.lead.count({ where }),
    prisma.lead.findMany({
      where,
      skip,
      take: query.limit,
      orderBy: { [query.sortBy]: query.sortOrder },
      include: {
        service: { select: { id: true, name: true, slug: true } },
        _count: { select: { assignments: true } },
      },
    }),
  ]);

  const data: LeadDto[] = rows.map((row) => ({
    id: row.id,
    customerName: row.customerName,
    mobileNumber: row.mobileNumber,
    city: row.city,
    description: row.description,
    service: row.service,
    status: row.status,
    allocationFailureReason: row.allocationFailureReason,
    assignmentCount: row._count.assignments,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));

  return {
    data,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function getLeadById(leadId: string): Promise<LeadDetailDto> {
  const prisma = getPrismaClient();

  const row = await prisma.lead.findUnique({
    where: { id: leadId },
    include: {
      service: { select: { id: true, name: true, slug: true } },
      assignments: {
        orderBy: { assignedAt: "asc" },
        include: {
          provider: {
            select: { id: true, name: true, email: true, isActive: true },
          },
        },
      },
      allocationAttempts: {
        orderBy: { attemptedAt: "desc" },
      },
    },
  });

  if (!row) {
    throw new NotFoundError("Lead not found.", "LEAD_NOT_FOUND");
  }

  return {
    id: row.id,
    customerName: row.customerName,
    mobileNumber: row.mobileNumber,
    city: row.city,
    description: row.description,
    service: row.service,
    status: row.status,
    allocationFailureReason: row.allocationFailureReason,
    assignmentCount: row.assignments.length,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    assignments: row.assignments.map((assignment) => ({
      id: assignment.id,
      providerId: assignment.provider.id,
      providerName: assignment.provider.name,
      providerEmail: assignment.provider.email,
      providerIsActive: assignment.provider.isActive,
      assignedAt: assignment.assignedAt.toISOString(),
    })),
    allocationAttempts: row.allocationAttempts.map((attempt) => ({
      id: attempt.id,
      status: attempt.status,
      failureReason: attempt.failureReason,
      attemptedAt: attempt.attemptedAt.toISOString(),
      completedAt: attempt.completedAt?.toISOString() ?? null,
    })),
  };
}

export async function getLeadAssignments(
  leadId: string,
): Promise<LeadAssignmentDto[]> {
  const prisma = getPrismaClient();

  const leadExists = await prisma.lead.findUnique({
    where: { id: leadId },
    select: { id: true },
  });
  if (!leadExists) {
    throw new NotFoundError("Lead not found.", "LEAD_NOT_FOUND");
  }

  const rows = await prisma.leadAssignment.findMany({
    where: { leadId },
    orderBy: { assignedAt: "asc" },
    include: {
      provider: {
        select: { id: true, name: true, email: true, isActive: true },
      },
    },
  });

  return rows.map((assignment) => ({
    id: assignment.id,
    providerId: assignment.provider.id,
    providerName: assignment.provider.name,
    providerEmail: assignment.provider.email,
    providerIsActive: assignment.provider.isActive,
    assignedAt: assignment.assignedAt.toISOString(),
  }));
}

export async function getLeadAttempts(
  leadId: string,
): Promise<AllocationAttemptDto[]> {
  const prisma = getPrismaClient();

  const leadExists = await prisma.lead.findUnique({
    where: { id: leadId },
    select: { id: true },
  });
  if (!leadExists) {
    throw new NotFoundError("Lead not found.", "LEAD_NOT_FOUND");
  }

  const rows = await prisma.allocationAttempt.findMany({
    where: { leadId },
    orderBy: { attemptedAt: "desc" },
  });

  return rows.map((attempt) => ({
    id: attempt.id,
    status: attempt.status,
    failureReason: attempt.failureReason,
    attemptedAt: attempt.attemptedAt.toISOString(),
    completedAt: attempt.completedAt?.toISOString() ?? null,
  }));
}
