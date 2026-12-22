import crypto from "node:crypto";
import { NextResponse } from "next/server";

import {
  getTestToolsEnvUrls,
  getTestToolsSecret,
  isTestToolsEnabled,
  type TestToolsEnvUrls,
} from "@/lib/validations/env";

export const TEST_TOOLS_SECRET_HEADER = "x-test-tools-secret";

const POSTGRES_PROTOCOLS = new Set(["postgresql:", "postgres:"]);

const AMBIGUOUS_DESTINATION_PARAMS = new Set([
  "host",
  "hostaddr",
  "service",
  "port",
  "dbname",
]);

interface SimpleDbIdentity {
  hostname: string;
  port: string;
  database: string;
  neonEndpointId: string | null;
}

function parseSimplePostgresIdentity(rawUrl: string): SimpleDbIdentity | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (!POSTGRES_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) {
    return null;
  }

  for (const key of parsed.searchParams.keys()) {
    if (AMBIGUOUS_DESTINATION_PARAMS.has(key.trim().toLowerCase())) {
      return null;
    }
  }

  const trimmedPath = parsed.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmedPath) {
    return null;
  }

  let database: string;
  try {
    database = decodeURIComponent(trimmedPath).trim().toLowerCase();
  } catch {
    return null;
  }

  if (!database || database.includes("/") || database.includes("\0")) {
    return null;
  }

  const lower = parsed.hostname.toLowerCase();
  const labels = lower.split(".");
  const firstLabel = labels[0] ?? "";
  let hostname = lower;
  let neonEndpointId: string | null = null;

  if (lower.endsWith(".neon.tech") && firstLabel.startsWith("ep-")) {
    const normalizedEndpoint = firstLabel.replace(/-pooler$/i, "");
    labels[0] = normalizedEndpoint;
    hostname = labels.join(".");
    neonEndpointId = normalizedEndpoint;
  }

  return {
    hostname,
    port: parsed.port || "5432",
    database,
    neonEndpointId,
  };
}

function isSameIdentity(a: SimpleDbIdentity, b: SimpleDbIdentity): boolean {
  if (a.hostname === b.hostname && a.port === b.port && a.database === b.database) {
    return true;
  }
  if (
    a.neonEndpointId !== null &&
    b.neonEndpointId !== null &&
    a.neonEndpointId === b.neonEndpointId &&
    a.database === b.database
  ) {
    return true;
  }
  return false;
}

/**
 * Compares two secrets in constant time by hashing both to fixed 32-byte digests,
 * avoiding both content and length timing leaks.
 */
export function verifySecretConstantTime(
  provided: string | null | undefined,
  expected: string,
): boolean {
  if (!provided || !expected) {
    return false;
  }

  const providedDigest = crypto
    .createHash("sha256")
    .update(provided, "utf8")
    .digest();
  const expectedDigest = crypto
    .createHash("sha256")
    .update(expected, "utf8")
    .digest();

  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Validates that every /api/test-tools/** request is authorized.
 * Fails closed when disabled in production or when TEST_TOOLS_SECRET is unset/invalid.
 * Returns a NextResponse error when rejected, or null when authorized.
 */
export function assertTestToolsAccess(
  request: Request,
): NextResponse | null {
  if (!isTestToolsEnabled()) {
    return NextResponse.json(
      {
        error: "Test tools are disabled in this environment.",
        code: "TEST_TOOLS_DISABLED",
      },
      { status: 403 },
    );
  }

  const expectedSecret = getTestToolsSecret();
  if (!expectedSecret) {
    return NextResponse.json(
      {
        error: "Test tools authentication is not configured.",
        code: "TEST_TOOLS_NOT_CONFIGURED",
      },
      { status: 503 },
    );
  }

  const providedSecret = request.headers.get(TEST_TOOLS_SECRET_HEADER);
  if (!verifySecretConstantTime(providedSecret, expectedSecret)) {
    return NextResponse.json(
      {
        error: "Invalid or missing test tools secret.",
        code: "TEST_TOOLS_UNAUTHORIZED",
      },
      { status: 401 },
    );
  }

  return null;
}

export interface MutationSafetyEvaluation {
  allowed: boolean;
  reason?: string;
}

export interface MutationSafetyInput extends TestToolsEnvUrls {
  allowTestTools?: boolean;
}

/**
 * Explicit server-side safety check preventing mutating test-tool actions
 * (bursts, webhook simulations, retries, cleanup) from running unless
 * DATABASE_URL and TEST_DATABASE_URL are both configured, valid PostgreSQL URLs,
 * and identify the same database in ALL environments (including development).
 */
export function evaluateTestToolsMutationSafety(
  envUrls: MutationSafetyInput = getTestToolsEnvUrls(),
): MutationSafetyEvaluation {
  const allowTestTools =
    envUrls.allowTestTools ?? process.env.ALLOW_TEST_TOOLS === "true";

  if (envUrls.nodeEnv === "production" && !allowTestTools) {
    return {
      allowed: false,
      reason:
        "Mutating test tools are disabled in production unless ALLOW_TEST_TOOLS=true is explicitly set.",
    };
  }

  if (!envUrls.databaseUrl) {
    return {
      allowed: false,
      reason: "DATABASE_URL is not configured.",
    };
  }

  const activeIdentity = parseSimplePostgresIdentity(envUrls.databaseUrl);
  if (!activeIdentity) {
    return {
      allowed: false,
      reason: "DATABASE_URL is not a valid PostgreSQL URL.",
    };
  }

  if (!envUrls.testDatabaseUrl) {
    return {
      allowed: false,
      reason:
        "TEST_DATABASE_URL must be configured and match DATABASE_URL to permit mutating test tools.",
    };
  }

  const testIdentity = parseSimplePostgresIdentity(envUrls.testDatabaseUrl);
  if (!testIdentity) {
    return {
      allowed: false,
      reason: "TEST_DATABASE_URL is not a valid PostgreSQL URL.",
    };
  }

  if (!isSameIdentity(activeIdentity, testIdentity)) {
    return {
      allowed: false,
      reason:
        "Mutating test tools are blocked because DATABASE_URL does not match the configured isolated TEST_DATABASE_URL.",
    };
  }

  if (envUrls.productionDatabaseUrl) {
    const prodIdentity = parseSimplePostgresIdentity(
      envUrls.productionDatabaseUrl,
    );
    if (!prodIdentity) {
      return {
        allowed: false,
        reason:
          "Mutating test tools are blocked because PRODUCTION_DATABASE_URL is configured but invalid.",
      };
    }
    if (isSameIdentity(activeIdentity, prodIdentity)) {
      return {
        allowed: false,
        reason:
          "Mutating test tools are blocked because DATABASE_URL matches PRODUCTION_DATABASE_URL.",
      };
    }
  }

  return { allowed: true };
}

export function assertTestToolsMutationAllowed(): NextResponse | null {
  const safety = evaluateTestToolsMutationSafety();
  if (!safety.allowed) {
    return NextResponse.json(
      {
        error:
          safety.reason ??
          "Mutating test tools are disabled for the current database configuration.",
        code: "TEST_TOOLS_UNSAFE_DATABASE",
      },
      { status: 403 },
    );
  }
  return null;
}
