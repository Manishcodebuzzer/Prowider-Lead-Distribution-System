import { z } from "zod";

import { parseUtcMonthParam } from "@/lib/date";
import { isValidNormalizedMobile, normalizeMobileNumber } from "@/lib/phone";

const MAX_MONTHLY_QUOTA = 10_000;

const optionalEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Email must be a valid email address")
  .max(255, "Email must be at most 255 characters");

const optionalPhoneSchema = z
  .string()
  .transform(normalizeMobileNumber)
  .refine(
    isValidNormalizedMobile,
    "Phone number must contain 10 to 15 digits (optional leading +)",
  );

const monthlyQuotaSchema = z
  .number()
  .int("Monthly quota must be an integer")
  .min(1, "Monthly quota must be at least 1")
  .max(MAX_MONTHLY_QUOTA, `Monthly quota must be at most ${MAX_MONTHLY_QUOTA}`);

const utcMonthSchema = z
  .string()
  .trim()
  .refine(
    (value) => parseUtcMonthParam(value) !== null,
    "Month must be in YYYY-MM format with a valid calendar month (01-12)",
  );

export const providerIdParamSchema = z.object({
  id: z.string().uuid("Invalid provider ID format"),
});

export const providerServiceParamSchema = z.object({
  id: z.string().uuid("Invalid provider ID format"),
  serviceId: z.string().uuid("Invalid service ID format"),
});

export const providerQuotaParamSchema = z.object({
  id: z.string().uuid("Invalid provider ID format"),
  month: utcMonthSchema,
});

export const createProviderSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Provider name must be at least 2 characters")
    .max(150, "Provider name must be at most 150 characters"),
  email: optionalEmailSchema.nullable().optional(),
  phone: optionalPhoneSchema.nullable().optional(),
  isActive: z.boolean().default(true),
  monthlyQuota: monthlyQuotaSchema.default(10),
});

export type CreateProviderInput = z.infer<typeof createProviderSchema>;

export const updateProviderSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Provider name must be at least 2 characters")
      .max(150, "Provider name must be at most 150 characters")
      .optional(),
    email: optionalEmailSchema.nullable().optional(),
    phone: optionalPhoneSchema.nullable().optional(),
    isActive: z.boolean().optional(),
    monthlyQuota: monthlyQuotaSchema.optional(),
    applyToCurrentMonth: z.boolean().default(false),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.email !== undefined ||
      data.phone !== undefined ||
      data.isActive !== undefined ||
      data.monthlyQuota !== undefined,
    {
      message: "At least one updatable provider field must be provided",
    },
  )
  .refine(
    (data) => !data.applyToCurrentMonth || data.monthlyQuota !== undefined,
    {
      message: "monthlyQuota is required when applyToCurrentMonth is true",
      path: ["applyToCurrentMonth"],
    },
  );

export type UpdateProviderInput = z.infer<typeof updateProviderSchema>;

export const updateProviderStatusSchema = z.object({
  isActive: z.boolean(),
});

export type UpdateProviderStatusInput = z.infer<
  typeof updateProviderStatusSchema
>;

export const addProviderServiceSchema = z.object({
  serviceSlug: z
    .string()
    .trim()
    .min(1, "Service slug is required")
    .max(80, "Service slug must be at most 80 characters"),
});

export type AddProviderServiceInput = z.infer<typeof addProviderServiceSchema>;

export const updateProviderQuotaSchema = z.object({
  quotaLimit: monthlyQuotaSchema,
});

export type UpdateProviderQuotaInput = z.infer<
  typeof updateProviderQuotaSchema
>;

const booleanQueryParamSchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

export const providerListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  isActive: booleanQueryParamSchema.optional(),
  serviceSlug: z.string().trim().min(1).max(80).optional(),
  search: z.string().trim().min(1).max(150).optional(),
  sortBy: z.enum(["name", "createdAt", "updatedAt"]).default("name"),
  sortOrder: z.enum(["asc", "desc"]).default("asc"),
});

export type ProviderListQuery = z.infer<typeof providerListQuerySchema>;

export const providerQuotaQuerySchema = z.object({
  month: utcMonthSchema.optional(),
  limit: z.coerce.number().int().min(1).max(60).default(12),
});

export type ProviderQuotaQuery = z.infer<typeof providerQuotaQuerySchema>;
