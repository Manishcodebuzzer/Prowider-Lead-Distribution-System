import { z } from "zod";

const serverEnvSchema = z.object({
  DATABASE_URL: z
    .string()
    .min(1, "DATABASE_URL is required")
    .refine(
      (value) =>
        value.startsWith("postgresql://") || value.startsWith("postgres://"),
      "DATABASE_URL must be a valid PostgreSQL connection string",
    ),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/**
 * Validates and returns server-side environment variables.
 * Call this inside server-only modules when database access is needed.
 */
export function getServerEnv(): ServerEnv {
  const parsed = serverEnvSchema.safeParse({
    DATABASE_URL: process.env.DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid server environment configuration: ${details}`);
  }

  return parsed.data;
}

const webhookSecretSchema = z
  .string()
  .trim()
  .min(16, "PAYMENT_WEBHOOK_SECRET must be at least 16 characters");

/**
 * Lazily validates and returns the shared HMAC secret for payment webhooks.
 * Returns null if unconfigured so callers can emit a safe HTTP error without
 * exposing environment values.
 */
export function getPaymentWebhookSecret(): string | null {
  const parsed = webhookSecretSchema.safeParse(
    process.env.PAYMENT_WEBHOOK_SECRET,
  );
  return parsed.success ? parsed.data : null;
}
