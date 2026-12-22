import {
  ALLOCATION_TRANSACTION_OPTIONS,
  getProviderRoleForService,
  getProviderRoles,
} from "@/config/distribution-rules";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import {
  formatUtcMonth,
  getUtcMonthStart,
  parseUtcMonthParam,
} from "@/lib/date";
import { getPrismaClient } from "@/lib/db/prisma";
import {
  ConflictError,
  isPrismaKnownError,
  NotFoundError,
  ValidationError,
} from "@/lib/errors";
import { normalizeMobileNumber } from "@/lib/phone";
import type {
  AddProviderServiceInput,
  CreateProviderInput,
  ProviderListQuery,
  ProviderQuotaQuery,
  UpdateProviderInput,
  UpdateProviderQuotaInput,
  UpdateProviderStatusInput,
} from "@/lib/validations/provider";
import type { PaginatedResponse } from "@/types/lead";
import type {
  ProviderDetailDto,
  ProviderDto,
  ProviderQuotaDto,
  ProviderQuotaSummaryDto,
  ProviderServiceSummaryDto,
  ProviderStatusResultDto,
} from "@/types/provider";

export interface ProviderServiceOptions {
  prisma?: PrismaClient;
}

interface LockedProviderRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  is_active: boolean;
  monthly_quota: number;
}

interface LockedQuotaRow {
  id: string;
  provider_id: string;
  month: Date;
  quota_limit: number;
  used_count: number;
  created_at: Date;
  updated_at: Date;
}

const providerWithRelationsInclude = (currentMonth: Date) =>
  ({
    providerServices: {
      orderBy: { service: { name: "asc" } },
      include: {
        service: {
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
          },
        },
      },
    },
    monthlyQuotas: {
      where: { month: currentMonth },
      take: 1,
    },
  }) satisfies Prisma.ProviderInclude;

type ProviderWithRelations = Prisma.ProviderGetPayload<{
  include: ReturnType<typeof providerWithRelationsInclude>;
}>;

function toMonthDateString(monthStart: Date): string {
  return monthStart.toISOString().slice(0, 10);
}

function normalizeEmail(
  email: string | null | undefined,
): string | null | undefined {
  if (email === undefined) {
    return undefined;
  }
  if (email === null) {
    return null;
  }
  return email.trim().toLowerCase();
}

function normalizePhone(
  phone: string | null | undefined,
): string | null | undefined {
  if (phone === undefined) {
    return undefined;
  }
  if (phone === null) {
    return null;
  }
  return normalizeMobileNumber(phone);
}

function mapProviderServiceSummary(
  providerEmail: string | null,
  mapping: {
    createdAt: Date;
    service: {
      id: string;
      name: string;
      slug: string;
      isActive: boolean;
    };
  },
): ProviderServiceSummaryDto {
  return {
    serviceId: mapping.service.id,
    serviceName: mapping.service.name,
    serviceSlug: mapping.service.slug,
    serviceIsActive: mapping.service.isActive,
    role: getProviderRoleForService(providerEmail, mapping.service.slug),
    mappedAt: mapping.createdAt.toISOString(),
  };
}

function mapQuotaSummary(
  currentMonth: Date,
  defaultQuota: number,
  quotaRow?: { quotaLimit: number; usedCount: number },
): ProviderQuotaSummaryDto {
  const quotaLimit = quotaRow?.quotaLimit ?? defaultQuota;
  const usedCount = quotaRow?.usedCount ?? 0;

  return {
    month: formatUtcMonth(currentMonth),
    quotaLimit,
    usedCount,
    remaining: Math.max(0, quotaLimit - usedCount),
    persisted: Boolean(quotaRow),
  };
}

function mapQuotaDto(row: {
  id: string;
  month: Date;
  quotaLimit: number;
  usedCount: number;
  createdAt: Date;
  updatedAt: Date;
}): ProviderQuotaDto {
  return {
    id: row.id,
    month: formatUtcMonth(row.month),
    quotaLimit: row.quotaLimit,
    usedCount: row.usedCount,
    remaining: Math.max(0, row.quotaLimit - row.usedCount),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapProviderDto(
  provider: ProviderWithRelations,
  currentMonth: Date,
): ProviderDto {
  return {
    id: provider.id,
    name: provider.name,
    email: provider.email,
    phone: provider.phone,
    isActive: provider.isActive,
    monthlyQuota: provider.monthlyQuota,
    services: provider.providerServices.map((mapping) =>
      mapProviderServiceSummary(provider.email, mapping),
    ),
    currentMonthQuota: mapQuotaSummary(
      currentMonth,
      provider.monthlyQuota,
      provider.monthlyQuotas[0],
    ),
    createdAt: provider.createdAt.toISOString(),
    updatedAt: provider.updatedAt.toISOString(),
  };
}

/**
 * Ensures the (providerId, month) row exists, acquires a row-level FOR UPDATE lock,
 * verifies quotaLimit >= usedCount, and updates quotaLimit atomically.
 * Never acquires services or allocation_states locks, so it cannot deadlock with Phase 4.
 */
async function upsertAndUpdateQuotaInTx(
  tx: Prisma.TransactionClient,
  providerId: string,
  monthStart: Date,
  quotaLimit: number,
): Promise<ProviderQuotaDto> {
  const monthIso = toMonthDateString(monthStart);

  await tx.providerMonthlyQuota.createMany({
    data: [
      {
        providerId,
        month: monthStart,
        quotaLimit,
        usedCount: 0,
      },
    ],
    skipDuplicates: true,
  });

  const lockedRows = await tx.$queryRaw<LockedQuotaRow[]>`
    SELECT "id", "provider_id", "month", "quota_limit", "used_count", "created_at", "updated_at"
    FROM "provider_monthly_quotas"
    WHERE "provider_id" = ${providerId}::uuid
      AND "month" = ${monthIso}::date
    FOR UPDATE
  `;

  const locked = lockedRows[0];
  if (!locked) {
    throw new Error("Failed to lock provider monthly quota record");
  }

  if (quotaLimit < locked.used_count) {
    throw new ConflictError(
      `Quota limit (${quotaLimit}) cannot be lower than current usage (${locked.used_count}) for ${formatUtcMonth(monthStart)}.`,
      "QUOTA_LIMIT_BELOW_USAGE",
      {
        month: formatUtcMonth(monthStart),
        usedCount: locked.used_count,
        requestedQuotaLimit: quotaLimit,
      },
    );
  }

  const updated = await tx.providerMonthlyQuota.update({
    where: { id: locked.id },
    data: { quotaLimit },
  });

  return mapQuotaDto(updated);
}

export async function createProvider(
  input: CreateProviderInput,
  options?: ProviderServiceOptions,
): Promise<ProviderDto> {
  const prisma = options?.prisma ?? getPrismaClient();
  const currentMonth = getUtcMonthStart();
  const email = normalizeEmail(input.email) ?? null;
  const phone = normalizePhone(input.phone) ?? null;

  try {
    const provider = await prisma.provider.create({
      data: {
        name: input.name.trim(),
        email,
        phone,
        isActive: input.isActive,
        monthlyQuota: input.monthlyQuota,
      },
      include: providerWithRelationsInclude(currentMonth),
    });

    return mapProviderDto(provider, currentMonth);
  } catch (error) {
    if (isPrismaKnownError(error, "P2002")) {
      throw new ConflictError(
        "A provider with this email address already exists.",
        "PROVIDER_EMAIL_EXISTS",
      );
    }
    throw error;
  }
}

export async function listProviders(
  query: ProviderListQuery,
  options?: ProviderServiceOptions,
): Promise<PaginatedResponse<ProviderDto>> {
  const prisma = options?.prisma ?? getPrismaClient();
  const currentMonth = getUtcMonthStart();

  const where: Prisma.ProviderWhereInput = {
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    ...(query.serviceSlug
      ? {
          providerServices: {
            some: {
              service: { slug: query.serviceSlug },
            },
          },
        }
      : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" } },
            { email: { contains: query.search, mode: "insensitive" } },
            { phone: { contains: query.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const skip = (query.page - 1) * query.limit;

  const [total, rows] = await Promise.all([
    prisma.provider.count({ where }),
    prisma.provider.findMany({
      where,
      skip,
      take: query.limit,
      orderBy: { [query.sortBy]: query.sortOrder },
      include: providerWithRelationsInclude(currentMonth),
    }),
  ]);

  return {
    data: rows.map((row) => mapProviderDto(row, currentMonth)),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function getProviderById(
  providerId: string,
  options?: ProviderServiceOptions,
): Promise<ProviderDetailDto> {
  const prisma = options?.prisma ?? getPrismaClient();
  const currentMonth = getUtcMonthStart();

  const provider = await prisma.provider.findUnique({
    where: { id: providerId },
    include: providerWithRelationsInclude(currentMonth),
  });

  if (!provider) {
    throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
  }

  return {
    ...mapProviderDto(provider, currentMonth),
    ruleImpacts: getProviderRoles(provider.email),
  };
}

export async function updateProvider(
  providerId: string,
  input: UpdateProviderInput,
  options?: ProviderServiceOptions,
): Promise<ProviderDetailDto> {
  const prisma = options?.prisma ?? getPrismaClient();
  const currentMonth = getUtcMonthStart();

  const normalizedIncomingEmail = normalizeEmail(input.email);
  const normalizedIncomingPhone = normalizePhone(input.phone);

  try {
    return await prisma.$transaction(async (tx) => {
      const lockedProviders = await tx.$queryRaw<LockedProviderRow[]>`
        SELECT "id", "name", "email", "phone", "is_active", "monthly_quota"
        FROM "providers"
        WHERE "id" = ${providerId}::uuid
        FOR UPDATE
      `;
      const existing = lockedProviders[0];
      if (!existing) {
        throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
      }

      const currentNormalizedEmail = existing.email
        ? existing.email.trim().toLowerCase()
        : null;
      const existingRoles = getProviderRoles(currentNormalizedEmail);

      if (
        normalizedIncomingEmail !== undefined &&
        normalizedIncomingEmail !== currentNormalizedEmail &&
        existingRoles.length > 0
      ) {
        throw new ConflictError(
          "Provider email is referenced by distribution rules and cannot be changed.",
          "PROVIDER_EMAIL_LOCKED_BY_RULE",
          { ruleImpacts: existingRoles },
        );
      }

      const updateData: Prisma.ProviderUpdateInput = {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(normalizedIncomingEmail !== undefined
          ? { email: normalizedIncomingEmail }
          : {}),
        ...(normalizedIncomingPhone !== undefined
          ? { phone: normalizedIncomingPhone }
          : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.monthlyQuota !== undefined
          ? { monthlyQuota: input.monthlyQuota }
          : {}),
      };

      await tx.provider.update({
        where: { id: providerId },
        data: updateData,
      });

      if (input.monthlyQuota !== undefined && input.applyToCurrentMonth) {
        await upsertAndUpdateQuotaInTx(
          tx,
          providerId,
          currentMonth,
          input.monthlyQuota,
        );
      }

      const updated = await tx.provider.findUniqueOrThrow({
        where: { id: providerId },
        include: providerWithRelationsInclude(currentMonth),
      });

      return {
        ...mapProviderDto(updated, currentMonth),
        ruleImpacts: getProviderRoles(updated.email),
      };
    }, ALLOCATION_TRANSACTION_OPTIONS);
  } catch (error) {
    if (isPrismaKnownError(error, "P2002")) {
      throw new ConflictError(
        "A provider with this email address already exists.",
        "PROVIDER_EMAIL_EXISTS",
      );
    }
    throw error;
  }
}

export async function updateProviderStatus(
  providerId: string,
  input: UpdateProviderStatusInput,
  options?: ProviderServiceOptions,
): Promise<ProviderStatusResultDto> {
  const prisma = options?.prisma ?? getPrismaClient();

  try {
    const updated = await prisma.provider.update({
      where: { id: providerId },
      data: { isActive: input.isActive },
      select: {
        id: true,
        name: true,
        email: true,
        isActive: true,
        updatedAt: true,
      },
    });

    return {
      provider: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        isActive: updated.isActive,
        updatedAt: updated.updatedAt.toISOString(),
      },
      ruleImpacts: getProviderRoles(updated.email),
    };
  } catch (error) {
    if (isPrismaKnownError(error, "P2025")) {
      throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
    }
    throw error;
  }
}

export async function listProviderServices(
  providerId: string,
  options?: ProviderServiceOptions,
): Promise<ProviderServiceSummaryDto[]> {
  const prisma = options?.prisma ?? getPrismaClient();

  const provider = await prisma.provider.findUnique({
    where: { id: providerId },
    select: {
      id: true,
      email: true,
      providerServices: {
        orderBy: { service: { name: "asc" } },
        include: {
          service: {
            select: {
              id: true,
              name: true,
              slug: true,
              isActive: true,
            },
          },
        },
      },
    },
  });

  if (!provider) {
    throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
  }

  return provider.providerServices.map((mapping) =>
    mapProviderServiceSummary(provider.email, mapping),
  );
}

export async function addProviderService(
  providerId: string,
  input: AddProviderServiceInput,
  options?: ProviderServiceOptions,
): Promise<ProviderServiceSummaryDto> {
  const prisma = options?.prisma ?? getPrismaClient();

  const [provider, service] = await Promise.all([
    prisma.provider.findUnique({
      where: { id: providerId },
      select: { id: true, email: true },
    }),
    prisma.service.findUnique({
      where: { slug: input.serviceSlug.trim() },
      select: { id: true, name: true, slug: true, isActive: true },
    }),
  ]);

  if (!provider) {
    throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
  }
  if (!service) {
    throw new NotFoundError(
      `Service "${input.serviceSlug}" not found.`,
      "SERVICE_NOT_FOUND",
    );
  }

  try {
    const mapping = await prisma.providerService.create({
      data: {
        providerId: provider.id,
        serviceId: service.id,
      },
      include: {
        service: {
          select: { id: true, name: true, slug: true, isActive: true },
        },
      },
    });

    return mapProviderServiceSummary(provider.email, mapping);
  } catch (error) {
    if (isPrismaKnownError(error, "P2002")) {
      throw new ConflictError(
        `Provider is already mapped to service "${service.slug}".`,
        "MAPPING_ALREADY_EXISTS",
      );
    }
    throw error;
  }
}

export async function removeProviderService(
  providerId: string,
  serviceId: string,
  options?: ProviderServiceOptions,
): Promise<{
  deleted: true;
  providerId: string;
  serviceId: string;
  serviceSlug: string;
}> {
  const prisma = options?.prisma ?? getPrismaClient();

  return prisma.$transaction(async (tx) => {
    const lockedProviders = await tx.$queryRaw<LockedProviderRow[]>`
      SELECT "id", "name", "email", "phone", "is_active", "monthly_quota"
      FROM "providers"
      WHERE "id" = ${providerId}::uuid
      FOR UPDATE
    `;
    const provider = lockedProviders[0];
    if (!provider) {
      throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
    }

    const mapping = await tx.providerService.findUnique({
      where: {
        providerId_serviceId: { providerId, serviceId },
      },
      include: {
        service: {
          select: { id: true, slug: true },
        },
      },
    });

    if (!mapping) {
      throw new NotFoundError(
        "Provider-service mapping not found.",
        "MAPPING_NOT_FOUND",
      );
    }

    const role = getProviderRoleForService(provider.email, mapping.service.slug);
    if (role === "MANDATORY") {
      throw new ConflictError(
        `Cannot remove mandatory provider mapping for service "${mapping.service.slug}".`,
        "MANDATORY_MAPPING_PROTECTED",
        { serviceSlug: mapping.service.slug, role },
      );
    }
    if (role === "ROTATING") {
      throw new ConflictError(
        `Cannot remove rotating-pool provider mapping for service "${mapping.service.slug}".`,
        "ROTATING_MAPPING_PROTECTED",
        { serviceSlug: mapping.service.slug, role },
      );
    }

    await tx.providerService.delete({
      where: { id: mapping.id },
    });

    return {
      deleted: true,
      providerId,
      serviceId,
      serviceSlug: mapping.service.slug,
    };
  }, ALLOCATION_TRANSACTION_OPTIONS);
}

export async function listProviderQuotas(
  providerId: string,
  query: ProviderQuotaQuery,
  options?: ProviderServiceOptions,
): Promise<ProviderQuotaDto[]> {
  const prisma = options?.prisma ?? getPrismaClient();

  const providerExists = await prisma.provider.findUnique({
    where: { id: providerId },
    select: { id: true },
  });
  if (!providerExists) {
    throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
  }

  let monthFilter: Date | undefined;
  if (query.month) {
    const parsedMonth = parseUtcMonthParam(query.month);
    if (!parsedMonth) {
      throw new ValidationError(
        "Month must be in YYYY-MM format with a valid calendar month (01-12)",
      );
    }
    monthFilter = parsedMonth;
  }

  const rows = await prisma.providerMonthlyQuota.findMany({
    where: {
      providerId,
      ...(monthFilter ? { month: monthFilter } : {}),
    },
    orderBy: { month: "desc" },
    take: query.limit,
  });

  return rows.map(mapQuotaDto);
}

export async function upsertProviderQuotaForMonth(
  providerId: string,
  monthParam: string,
  input: UpdateProviderQuotaInput,
  options?: ProviderServiceOptions,
): Promise<ProviderQuotaDto> {
  const prisma = options?.prisma ?? getPrismaClient();
  const monthStart = parseUtcMonthParam(monthParam);
  if (!monthStart) {
    throw new ValidationError(
      "Month must be in YYYY-MM format with a valid calendar month (01-12)",
    );
  }

  return prisma.$transaction(async (tx) => {
    const providerExists = await tx.provider.findUnique({
      where: { id: providerId },
      select: { id: true },
    });
    if (!providerExists) {
      throw new NotFoundError("Provider not found.", "PROVIDER_NOT_FOUND");
    }

    return upsertAndUpdateQuotaInTx(
      tx,
      providerId,
      monthStart,
      input.quotaLimit,
    );
  }, ALLOCATION_TRANSACTION_OPTIONS);
}
