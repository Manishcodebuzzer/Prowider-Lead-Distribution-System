import { z } from "zod";

export const TEST_TOOL_MARKER = "[TEST-TOOL] ";
export const TEST_TOOL_MOBILE_PREFIX = "+99";
export const TEST_TOOL_EVENT_PREFIX = "evt_testtool_";
export const CLEAR_TEST_DATA_CONFIRMATION = "CLEAR_TEST_DATA";

export const TEST_TOOL_SERVICE_SLUGS = [
  "service-1",
  "service-2",
  "service-3",
] as const;

export const TEST_TOOL_BURST_COUNTS = [1, 10, 20] as const;

export const leadBurstSchema = z.object({
  count: z.union([z.literal(1), z.literal(10), z.literal(20)]),
  serviceSlug: z.enum(TEST_TOOL_SERVICE_SLUGS),
});

export type LeadBurstInput = z.infer<typeof leadBurstSchema>;

export const WEBHOOK_SIMULATION_MODES = [
  "success",
  "failed",
  "duplicate",
  "invalid_signature",
] as const;

export type WebhookSimulationMode = (typeof WEBHOOK_SIMULATION_MODES)[number];

export const webhookSimulateSchema = z.object({
  mode: z.enum(WEBHOOK_SIMULATION_MODES),
  providerId: z.string().uuid("Invalid provider ID format").optional(),
  eventId: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine(
      (value) => value.startsWith(TEST_TOOL_EVENT_PREFIX),
      `eventId must start with "${TEST_TOOL_EVENT_PREFIX}"`,
    )
    .optional(),
});

export type WebhookSimulateInput = z.infer<typeof webhookSimulateSchema>;

export const clearTestDataSchema = z.object({
  confirm: z.literal(CLEAR_TEST_DATA_CONFIRMATION),
});

export type ClearTestDataInput = z.infer<typeof clearTestDataSchema>;
