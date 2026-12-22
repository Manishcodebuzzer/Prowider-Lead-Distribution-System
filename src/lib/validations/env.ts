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

const testToolsSecretSchema = z
  .string()
  .trim()
  .min(16, "TEST_TOOLS_SECRET must be at least 16 characters");

/**
 * Lazily validates and returns the server-side secret protecting /test-tools APIs.
 * Returns null if missing or too short so callers fail closed without leaking values.
 */
export function getTestToolsSecret(): string | null {
  const parsed = testToolsSecretSchema.safeParse(process.env.TEST_TOOLS_SECRET);
  return parsed.success ? parsed.data : null;
}

const notificationsAdminSecretSchema = z
  .string()
  .trim()
  .min(16, "NOTIFICATIONS_ADMIN_SECRET must be at least 16 characters");

/**
 * Lazily validates and returns the dedicated server-side secret protecting
 * notification retry endpoints. Returns null if missing or too short so callers
 * fail closed without leaking environment values.
 */
export function getNotificationsAdminSecret(): string | null {
  const parsed = notificationsAdminSecretSchema.safeParse(
    process.env.NOTIFICATIONS_ADMIN_SECRET,
  );
  return parsed.success ? parsed.data : null;
}

const adminApiSecretSchema = z
  .string()
  .trim()
  .min(16, "ADMIN_API_SECRET must be at least 16 characters");

/**
 * Lazily validates and returns the server-side secret protecting admin/provider
 * management APIs, lead reads/retries, subscriptions, and payment events.
 * Returns null if missing or too short so callers fail closed without leaking values.
 */
export function getAdminApiSecret(): string | null {
  const parsed = adminApiSecretSchema.safeParse(process.env.ADMIN_API_SECRET);
  return parsed.success ? parsed.data : null;
}

/**
 * Test tools are disabled in production unless ALLOW_TEST_TOOLS="true" is explicitly set.
 */
export function isTestToolsEnabled(): boolean {
  if (process.env.NODE_ENV === "production") {
    return process.env.ALLOW_TEST_TOOLS === "true";
  }
  return true;
}

export interface TestToolsEnvUrls {
  nodeEnv: string;
  databaseUrl: string | undefined;
  testDatabaseUrl: string | undefined;
  productionDatabaseUrl: string | undefined;
}

export function getTestToolsEnvUrls(): TestToolsEnvUrls {
  return {
    nodeEnv: process.env.NODE_ENV ?? "development",
    databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
    testDatabaseUrl: process.env.TEST_DATABASE_URL?.trim() || undefined,
    productionDatabaseUrl: process.env.PRODUCTION_DATABASE_URL?.trim() || undefined,
  };
}
