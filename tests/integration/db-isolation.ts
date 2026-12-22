import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

export interface NormalizedDbIdentity {
  hostname: string;
  port: string;
  database: string;
  neonEndpointId: string | null;
}

const PROTECTED_ENV_KEYS = [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "SHADOW_DATABASE_URL",
] as const;

const POSTGRES_PROTOCOLS = new Set(["postgresql:", "postgres:"]);

const AMBIGUOUS_DESTINATION_PARAMS = new Set([
  "host",
  "hostaddr",
  "service",
  "port",
  "dbname",
]);

const RECOGNIZED_PLACEHOLDER_URLS = new Set([
  "postgresql://USERNAME:PASSWORD@localhost:5432/prowider?schema=public",
  "postgresql://USERNAME:PASSWORD@localhost:5432/prowider",
  "postgresql://johndoe:randompassword@localhost:5432/mydb?schema=public",
]);

export function isRecognizedPlaceholderUrl(rawUrl: string): boolean {
  return RECOGNIZED_PLACEHOLDER_URLS.has(rawUrl.trim());
}

function extractNormalizedNeonParts(rawHostname: string): {
  hostname: string;
  neonEndpointId: string | null;
} {
  const lower = rawHostname.toLowerCase();
  const labels = lower.split(".");
  const firstLabel = labels[0] ?? "";

  if (lower.endsWith(".neon.tech") && firstLabel.startsWith("ep-")) {
    const normalizedEndpoint = firstLabel.replace(/-pooler$/i, "");
    labels[0] = normalizedEndpoint;
    return {
      hostname: labels.join("."),
      neonEndpointId: normalizedEndpoint,
    };
  }

  return { hostname: lower, neonEndpointId: null };
}

function normalizeDatabaseName(rawPathname: string, envVarName: string): string {
  const trimmedPath = rawPathname.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmedPath) {
    throw new Error(
      `Invalid ${envVarName}: database name is missing in URL path. Refusing to run integration tests.`,
    );
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(trimmedPath);
  } catch {
    throw new Error(
      `Invalid ${envVarName}: database name contains invalid percent-encoding. Refusing to run integration tests.`,
    );
  }

  const normalized = decoded.trim().toLowerCase();
  if (!normalized || normalized.includes("/") || normalized.includes("\0")) {
    throw new Error(
      `Invalid ${envVarName}: database name is malformed. Refusing to run integration tests.`,
    );
  }

  return normalized;
}

/**
 * Parses and normalizes a PostgreSQL URL into a credential-free comparison identity.
 * Never includes username, password, query parameter values, or full URL in errors.
 */
export function parseNormalizedPostgresIdentity(
  rawUrl: string,
  envVarName: string,
): NormalizedDbIdentity {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(
      `Invalid ${envVarName}: value is not a valid URL. Refusing to run integration tests.`,
    );
  }

  if (!POSTGRES_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Invalid ${envVarName}: protocol must be postgresql:// or postgres://. Refusing to run integration tests.`,
    );
  }

  if (!parsed.hostname) {
    throw new Error(
      `Invalid ${envVarName}: hostname is missing. Refusing to run integration tests.`,
    );
  }

  for (const key of parsed.searchParams.keys()) {
    const normalizedKey = key.trim().toLowerCase();
    if (AMBIGUOUS_DESTINATION_PARAMS.has(normalizedKey)) {
      throw new Error(
        `Invalid ${envVarName}: query parameter "${normalizedKey}" can override the connection destination and is not allowed. Refusing to run integration tests.`,
      );
    }
  }

  const database = normalizeDatabaseName(parsed.pathname, envVarName);
  const { hostname, neonEndpointId } = extractNormalizedNeonParts(parsed.hostname);
  const port = parsed.port || "5432";

  return {
    hostname,
    port,
    database,
    neonEndpointId,
  };
}

export function isSameDatabaseIdentity(
  a: NormalizedDbIdentity,
  b: NormalizedDbIdentity,
): boolean {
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
 * Reads protected database URLs from an optional .env file in memory without
 * mutating process.env or logging any values.
 */
export function readProtectedEnvUrls(
  envRecord: Record<string, string | undefined>,
  envFilePath: string = path.resolve(process.cwd(), ".env"),
): Array<{ key: (typeof PROTECTED_ENV_KEYS)[number]; value: string }> {
  let fileValues: Record<string, string> = {};
  if (fs.existsSync(envFilePath)) {
    const content = fs.readFileSync(envFilePath, "utf8");
    fileValues = dotenv.parse(content);
  }

  const results: Array<{ key: (typeof PROTECTED_ENV_KEYS)[number]; value: string }> = [];
  for (const key of PROTECTED_ENV_KEYS) {
    const fromProcess = envRecord[key]?.trim();
    if (fromProcess) {
      results.push({ key, value: fromProcess });
    }
    const fromFile = fileValues[key]?.trim();
    if (fromFile && fromFile !== fromProcess) {
      results.push({ key, value: fromFile });
    }
  }

  return results;
}

/**
 * Validates that TEST_DATABASE_URL is configured, is a valid unambiguous PostgreSQL URL,
 * and does not resolve to DATABASE_URL, DATABASE_URL_UNPOOLED, or SHADOW_DATABASE_URL
 * (from either process.env or .env). Fails closed on malformed non-placeholder
 * protected URLs. Never prints URLs or credentials.
 */
export function assertIsolatedTestDatabaseUrl(
  envRecord: Record<string, string | undefined> = process.env,
  envFilePath?: string,
): string {
  const testUrl = envRecord.TEST_DATABASE_URL?.trim();
  if (!testUrl) {
    throw new Error(
      "TEST_DATABASE_URL is required for integration tests. Refusing to run without an explicitly configured isolated test database.",
    );
  }

  const testIdentity = parseNormalizedPostgresIdentity(
    testUrl,
    "TEST_DATABASE_URL",
  );

  const protectedUrls = readProtectedEnvUrls(envRecord, envFilePath);
  for (const entry of protectedUrls) {
    if (isRecognizedPlaceholderUrl(entry.value)) {
      continue;
    }

    const protectedIdentity = parseNormalizedPostgresIdentity(
      entry.value,
      entry.key,
    );

    if (isSameDatabaseIdentity(testIdentity, protectedIdentity)) {
      throw new Error(
        `TEST_DATABASE_URL resolves to the same database as ${entry.key}. Refusing to run destructive integration tests.`,
      );
    }
  }

  return testUrl;
}
