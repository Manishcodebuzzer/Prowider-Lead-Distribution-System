import { z } from "zod";

import { LeadStatus } from "@/generated/prisma/client";
import { isValidNormalizedMobile, normalizeMobileNumber } from "@/lib/phone";

export const uuidParamSchema = z.object({
  id: z.string().uuid("Invalid lead ID format"),
});

export const createLeadSchema = z.object({
  customerName: z
    .string()
    .trim()
    .min(2, "Customer name must be at least 2 characters")
    .max(150, "Customer name must be at most 150 characters"),
  mobileNumber: z
    .string()
    .transform(normalizeMobileNumber)
    .refine(
      isValidNormalizedMobile,
      "Mobile number must contain 10 to 15 digits (optional leading +)",
    ),
  city: z
    .string()
    .trim()
    .min(2, "City must be at least 2 characters")
    .max(120, "City must be at most 120 characters"),
  description: z
    .string()
    .trim()
    .min(1, "Description is required")
    .max(2000, "Description must be at most 2000 characters"),
  serviceSlug: z
    .string()
    .trim()
    .min(1, "Service slug is required")
    .max(80, "Service slug must be at most 80 characters"),
});

export type CreateLeadInput = z.infer<typeof createLeadSchema>;

export const leadListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.nativeEnum(LeadStatus).optional(),
  serviceSlug: z.string().trim().min(1).max(80).optional(),
  providerId: z.string().uuid("Invalid provider ID format").optional(),
  search: z.string().trim().min(1).max(150).optional(),
  sortBy: z.enum(["createdAt", "updatedAt"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

export type LeadListQuery = z.infer<typeof leadListQuerySchema>;
