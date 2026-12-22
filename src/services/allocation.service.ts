import {
  ALLOCATION_TRANSACTION_OPTIONS,
  getDistributionRule,
} from "@/config/distribution-rules";
import {
  AllocationAttemptStatus,
  LeadStatus,
  Prisma,
  type PrismaClient,
} from "@/generated/prisma/client";
import { AllocationRuleError, ConflictError } from "@/lib/errors";
import {
  selectProvidersForService,
  type AllocationCandidate,
} from "@/services/allocation-selector";
import { ensureNotificationsForAssignments } from "@/services/notification.service";
import type {
  AllocationAttemptDto,
  LeadAssignmentDto,
  LeadDto,
} from "@/types/lead";

export interface AllocateLeadParams {
  leadId: string;
  attemptId: string;
  serviceId: string;
  monthStart: Date;
}

export interface AllocationSuccessOutput {
  lead: Omit<LeadDto, "assignmentCount">;
  assignments: LeadAssignmentDto[];
  attempt: AllocationAttemptDto;
}

interface LockedServiceRow {
  id: string;
  slug: string;
  is_active: boolean;
}

interface LockedAllocationStateRow {
  id: string;
  rotation_index: number;
}

interface LockedLeadStatusRow {
  id: string;
  status: LeadStatus;
}

interface CandidateProviderRow {
  id: string;
  name: string;
  email: string;
  is_active: boolean;
  monthly_quota: number;
}

interface LockedQuotaRow {
  provider_id: string;
  quota_limit: number;
  used_count: number;
}

function toMonthDateString(monthStart: Date): string {
  return monthStart.toISOString().slice(0, 10);
}

/**
 * Executes atomic, deadlock-free lead allocation inside a single transaction.
 *
 * Lock order (total ordering prevents deadlocks across overlapping services):
 *   1. services row (FOR SHARE) — rechecks service.is_active inside the transaction.
 *   2. allocation_states row for serviceId (FOR UPDATE) — serializes rotation updates per service.
 *   3. provider_monthly_quotas rows (ORDER BY provider_id ASC FOR UPDATE) — consistent across S1/S2/S3.
 *
 * Throws AllocationRuleError for deterministic business failures so the transaction
 * rolls back completely without consuming quota or advancing rotation_index.
 * Any other thrown error represents an unexpected infrastructure/integrity failure.
 */
export async function allocateLeadAtomically(
  prisma: PrismaClient,
  params: AllocateLeadParams,
): Promise<AllocationSuccessOutput> {
  const monthIso = toMonthDateString(params.monthStart);

  return prisma.$transaction(async (tx) => {
    // 1. Recheck service active status under a shared row lock to avoid races.
    const serviceRows = await tx.$queryRaw<LockedServiceRow[]>`
      SELECT "id", "slug", "is_active"
      FROM "services"
      WHERE "id" = ${params.serviceId}::uuid
      FOR SHARE
    `;
    const serviceRow = serviceRows[0];
    if (!serviceRow || !serviceRow.is_active) {
      throw new AllocationRuleError(
        "SERVICE_INACTIVE",
        "The requested service is no longer active.",
      );
    }

    const rule = getDistributionRule(serviceRow.slug);
    if (!rule) {
      throw new AllocationRuleError(
        "RULE_NOT_CONFIGURED",
        `No distribution rule is configured for service "${serviceRow.slug}".`,
      );
    }

    // 2. Lock allocation_states for this service to serialize rotation updates.
    const stateRows = await tx.$queryRaw<LockedAllocationStateRow[]>`
      SELECT "id", "rotation_index"
      FROM "allocation_states"
      WHERE "service_id" = ${params.serviceId}::uuid
      FOR UPDATE
    `;
    const stateRow = stateRows[0];
    if (!stateRow) {
      throw new AllocationRuleError(
        "ALLOCATION_STATE_MISSING",
        `Allocation state is missing for service "${serviceRow.slug}".`,
      );
    }

    // 2b. Lock the target lead row and prevent double-allocation on concurrent retries.
    const leadRows = await tx.$queryRaw<LockedLeadStatusRow[]>`
      SELECT "id", "status"
      FROM "leads"
      WHERE "id" = ${params.leadId}::uuid
      FOR UPDATE
    `;
    const leadRow = leadRows[0];
    if (!leadRow) {
      throw new AllocationRuleError(
        "SERVICE_INACTIVE",
        "Target lead was not found during allocation.",
      );
    }
    if (leadRow.status === LeadStatus.ALLOCATED) {
      throw new ConflictError(
        "Lead has already been allocated.",
        "LEAD_ALREADY_ALLOCATED",
      );
    }

    // 3. Load candidate providers currently mapped to this service.
    const candidateEmails = Array.from(
      new Set([...rule.mandatoryEmails, ...rule.rotatingPoolEmails]),
    );
    const candidateRows = await tx.$queryRaw<CandidateProviderRow[]>`
      SELECT p."id", p."name", p."email", p."is_active", p."monthly_quota"
      FROM "providers" p
      INNER JOIN "provider_services" ps ON ps."provider_id" = p."id"
      WHERE ps."service_id" = ${params.serviceId}::uuid
        AND p."email" IN (${Prisma.join(candidateEmails)})
      ORDER BY p."id" ASC
    `;

    // 4. Lazily ensure monthly quota rows exist for the current UTC month.
    if (candidateRows.length > 0) {
      await tx.providerMonthlyQuota.createMany({
        data: candidateRows.map((provider) => ({
          providerId: provider.id,
          month: params.monthStart,
          quotaLimit: provider.monthly_quota,
          usedCount: 0,
        })),
        skipDuplicates: true,
      });
    }

    // 5. Lock quota rows in strictly ascending provider_id order (deadlock-free).
    const candidateIdSql = candidateRows.map(
      (provider) => Prisma.sql`${provider.id}::uuid`,
    );
    const lockedQuotaRows =
      candidateIdSql.length === 0
        ? []
        : await tx.$queryRaw<LockedQuotaRow[]>`
            SELECT "provider_id", "quota_limit", "used_count"
            FROM "provider_monthly_quotas"
            WHERE "month" = ${monthIso}::date
              AND "provider_id" IN (${Prisma.join(candidateIdSql)})
            ORDER BY "provider_id" ASC
            FOR UPDATE
          `;

    const quotaByProviderId = new Map<string, LockedQuotaRow>();
    for (const row of lockedQuotaRows) {
      quotaByProviderId.set(row.provider_id, row);
    }

    const candidates: AllocationCandidate[] = candidateRows.flatMap((provider) => {
      const quota = quotaByProviderId.get(provider.id);
      if (!quota) {
        return [];
      }
      return [
        {
          id: provider.id,
          name: provider.name,
          email: provider.email,
          isActive: provider.is_active,
          quotaLimit: quota.quota_limit,
          usedCount: quota.used_count,
        },
      ];
    });

    // 6. Select mandatory + rotating providers purely from locked state.
    const selection = selectProvidersForService(
      rule,
      candidates,
      stateRow.rotation_index,
    );

    // 7. Atomically increment quotas in a single guarded batch statement.
    const selectedIdsSorted = selection.selectedProviders
      .map((provider) => provider.id)
      .sort();
    const selectedIdSql = selectedIdsSorted.map(
      (providerId) => Prisma.sql`${providerId}::uuid`,
    );
    const affected =
      selectedIdSql.length === 0
        ? 0
        : await tx.$executeRaw`
            UPDATE "provider_monthly_quotas"
            SET "used_count" = "used_count" + 1, "updated_at" = NOW()
            WHERE "month" = ${monthIso}::date
              AND "used_count" < "quota_limit"
              AND "provider_id" IN (${Prisma.join(selectedIdSql)})
          `;
    if (affected !== selectedIdsSorted.length) {
      throw new Error(
        "Quota update invariant violated during atomic allocation",
      );
    }

    // 8. Persist assignments, advance rotation index, and finalize lead + attempt.
    const createdAssignments = await tx.leadAssignment.createManyAndReturn({
      data: selection.selectedProviders.map((provider) => ({
        leadId: params.leadId,
        providerId: provider.id,
      })),
      select: {
        id: true,
        providerId: true,
        assignedAt: true,
      },
    });

    await tx.allocationState.update({
      where: { id: stateRow.id },
      data: { rotationIndex: selection.nextRotationIndex },
    });

    const completedAt = new Date();
    const [updatedLead, updatedAttempt] = await Promise.all([
      tx.lead.update({
        where: { id: params.leadId },
        data: {
          status: LeadStatus.ALLOCATED,
          allocationFailureReason: null,
        },
        include: {
          service: {
            select: { id: true, name: true, slug: true },
          },
        },
      }),
      tx.allocationAttempt.update({
        where: { id: params.attemptId },
        data: {
          status: AllocationAttemptStatus.SUCCEEDED,
          failureReason: null,
          completedAt,
        },
      }),
    ]);

    const providerById = new Map(
      selection.selectedProviders.map((provider) => [provider.id, provider]),
    );
    const sortedAssignments = [...createdAssignments].sort(
      (a, b) => a.assignedAt.getTime() - b.assignedAt.getTime(),
    );

    // Idempotently create one durable PENDING notification per assignment inside
    // the allocation transaction. Delivery strictly happens post-commit.
    await ensureNotificationsForAssignments(
      tx,
      sortedAssignments.map((assignment) => assignment.id),
    );

    return {
      lead: {
        id: updatedLead.id,
        customerName: updatedLead.customerName,
        mobileNumber: updatedLead.mobileNumber,
        city: updatedLead.city,
        description: updatedLead.description,
        service: updatedLead.service,
        status: updatedLead.status,
        allocationFailureReason: updatedLead.allocationFailureReason,
        createdAt: updatedLead.createdAt.toISOString(),
        updatedAt: updatedLead.updatedAt.toISOString(),
      },
      assignments: sortedAssignments.map((assignment) => {
        const provider = providerById.get(assignment.providerId)!;
        return {
          id: assignment.id,
          providerId: provider.id,
          providerName: provider.name,
          providerEmail: provider.email,
          providerIsActive: provider.isActive,
          assignedAt: assignment.assignedAt.toISOString(),
        };
      }),
      attempt: {
        id: updatedAttempt.id,
        status: updatedAttempt.status,
        failureReason: updatedAttempt.failureReason,
        attemptedAt: updatedAttempt.attemptedAt.toISOString(),
        completedAt: updatedAttempt.completedAt?.toISOString() ?? null,
      },
    };
  }, ALLOCATION_TRANSACTION_OPTIONS);
}

/**
 * Records an expected business allocation failure without altering quotas,
 * assignments, or rotation_index. Should only be called for AllocationRuleError.
 */
export async function recordBusinessAllocationFailure(
  prisma: PrismaClient,
  params: {
    leadId: string;
    attemptId: string;
    reason: string;
  },
): Promise<{
  lead: Omit<LeadDto, "assignmentCount">;
  attempt: AllocationAttemptDto;
}> {
  const completedAt = new Date();

  return prisma.$transaction(async (tx) => {
    // Only transition lead to FAILED if it has not already been ALLOCATED by a concurrent request.
    await tx.lead.updateMany({
      where: {
        id: params.leadId,
        status: { not: LeadStatus.ALLOCATED },
      },
      data: {
        status: LeadStatus.FAILED,
        allocationFailureReason: params.reason,
      },
    });

    const [updatedLead, updatedAttempt] = await Promise.all([
      tx.lead.findUniqueOrThrow({
        where: { id: params.leadId },
        include: {
          service: {
            select: { id: true, name: true, slug: true },
          },
        },
      }),
      tx.allocationAttempt.update({
        where: { id: params.attemptId },
        data: {
          status: AllocationAttemptStatus.FAILED,
          failureReason: params.reason,
          completedAt,
        },
      }),
    ]);

    return {
      lead: {
        id: updatedLead.id,
        customerName: updatedLead.customerName,
        mobileNumber: updatedLead.mobileNumber,
        city: updatedLead.city,
        description: updatedLead.description,
        service: updatedLead.service,
        status: updatedLead.status,
        allocationFailureReason: updatedLead.allocationFailureReason,
        createdAt: updatedLead.createdAt.toISOString(),
        updatedAt: updatedLead.updatedAt.toISOString(),
      },
      attempt: {
        id: updatedAttempt.id,
        status: updatedAttempt.status,
        failureReason: updatedAttempt.failureReason,
        attemptedAt: updatedAttempt.attemptedAt.toISOString(),
        completedAt: updatedAttempt.completedAt?.toISOString() ?? null,
      },
    };
  }, ALLOCATION_TRANSACTION_OPTIONS);
}
