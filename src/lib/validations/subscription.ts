import { z } from "zod";

import { PaymentEventProcessingStatus } from "@/generated/prisma/client";

const DECIMAL_AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;

const amountSchema = z
  .union([z.number(), z.string()])
  .transform((value) => (typeof value === "number" ? String(value) : value.trim()))
  .refine(
    (value) => DECIMAL_AMOUNT_PATTERN.test(value),
    "Amount must be a positive number with at most 2 decimal places",
  )
  .transform((value) => Number(value))
  .refine(
    (value) => Number.isFinite(value) && value > 0 && value <= 9_999_999_999.99,
    "Amount must be greater than 0 and at most 9999999999.99",
  )
  .transform((value) => value.toFixed(2));

const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code");

export const createSubscriptionSchema = z.object({
  providerId: z.string().uuid("Invalid provider ID format"),
  amount: amountSchema,
  currency: currencySchema.default("INR"),
});

export type CreateSubscriptionInput = z.infer<typeof createSubscriptionSchema>;

export const PAYMENT_WEBHOOK_EVENT_TYPES = [
  "payment.succeeded",
  "payment.failed",
] as const;

export const paymentWebhookSchema = z.object({
  eventId: z
    .string()
    .trim()
    .min(1, "eventId is required")
    .max(255, "eventId must be at most 255 characters"),
  eventType: z.enum(PAYMENT_WEBHOOK_EVENT_TYPES),
  externalReference: z
    .string()
    .trim()
    .min(1, "externalReference is required")
    .max(255, "externalReference must be at most 255 characters"),
  amount: amountSchema,
  currency: currencySchema,
  occurredAt: z.string().datetime({ offset: true }).optional(),
});

export type PaymentWebhookInput = z.infer<typeof paymentWebhookSchema>;

export const subscriptionListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type SubscriptionListQuery = z.infer<typeof subscriptionListQuerySchema>;

export const paymentEventListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  paymentId: z.string().uuid("Invalid payment ID format").optional(),
  processingStatus: z.nativeEnum(PaymentEventProcessingStatus).optional(),
  eventType: z.string().trim().min(1).max(120).optional(),
});

export type PaymentEventListQuery = z.infer<typeof paymentEventListQuerySchema>;
