import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertTestToolsAccess,
  evaluateTestToolsMutationSafety,
  TEST_TOOLS_SECRET_HEADER,
  verifySecretConstantTime,
} from "@/lib/test-tools-auth";

const VALID_SECRET = "test-tools-super-secret-value-123";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("test-tools authentication and database safety", () => {
  it("verifies secrets in constant time without accepting empty or mismatched values", () => {
    expect(verifySecretConstantTime(VALID_SECRET, VALID_SECRET)).toBe(true);
    expect(verifySecretConstantTime("wrong", VALID_SECRET)).toBe(false);
    expect(verifySecretConstantTime("", VALID_SECRET)).toBe(false);
    expect(verifySecretConstantTime(null, VALID_SECRET)).toBe(false);
    expect(verifySecretConstantTime(undefined, VALID_SECRET)).toBe(false);
  });

  it("disables test tools in production by default unless ALLOW_TEST_TOOLS=true", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ALLOW_TEST_TOOLS", "");
    vi.stubEnv("TEST_TOOLS_SECRET", VALID_SECRET);

    const req = new Request("http://localhost:3000/api/test-tools/overview", {
      headers: { [TEST_TOOLS_SECRET_HEADER]: VALID_SECRET },
    });
    const res = assertTestToolsAccess(req);
    expect(res?.status).toBe(403);
    expect(await res?.json()).toMatchObject({ code: "TEST_TOOLS_DISABLED" });
  });

  it("fails closed with 503 when TEST_TOOLS_SECRET is missing or too short", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("TEST_TOOLS_SECRET", "too-short");

    const req = new Request("http://localhost:3000/api/test-tools/overview", {
      headers: { [TEST_TOOLS_SECRET_HEADER]: "too-short" },
    });
    const res = assertTestToolsAccess(req);
    expect(res?.status).toBe(503);
    expect(await res?.json()).toMatchObject({
      code: "TEST_TOOLS_NOT_CONFIGURED",
    });
  });

  it("rejects missing or invalid x-test-tools-secret with 401 without leaking secret", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("TEST_TOOLS_SECRET", VALID_SECRET);

    const missing = assertTestToolsAccess(
      new Request("http://localhost:3000/api/test-tools/overview"),
    );
    expect(missing?.status).toBe(401);

    const wrong = assertTestToolsAccess(
      new Request("http://localhost:3000/api/test-tools/overview", {
        headers: { [TEST_TOOLS_SECRET_HEADER]: "wrong-secret-value-123" },
      }),
    );
    expect(wrong?.status).toBe(401);
    const body = await wrong?.json();
    expect(JSON.stringify(body)).not.toContain(VALID_SECRET);
  });

  it("allows access when enabled and secret matches exactly", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ALLOW_TEST_TOOLS", "true");
    vi.stubEnv("TEST_TOOLS_SECRET", VALID_SECRET);

    const req = new Request("http://localhost:3000/api/test-tools/overview", {
      headers: { [TEST_TOOLS_SECRET_HEADER]: VALID_SECRET },
    });
    expect(assertTestToolsAccess(req)).toBeNull();
  });

  it("blocks mutations in development and production when DATABASE_URL is missing or invalid", () => {
    for (const nodeEnv of ["development", "production"] as const) {
      const missing = evaluateTestToolsMutationSafety({
        nodeEnv,
        allowTestTools: true,
        databaseUrl: undefined,
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        productionDatabaseUrl: undefined,
      });
      expect(missing.allowed).toBe(false);

      const invalid = evaluateTestToolsMutationSafety({
        nodeEnv,
        allowTestTools: true,
        databaseUrl: "mysql://alice:secret@localhost:3306/db",
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        productionDatabaseUrl: undefined,
      });
      expect(invalid.allowed).toBe(false);
      expect(invalid.reason).not.toContain("secret");
      expect(invalid.reason).not.toContain("alice");
    }
  });

  it("blocks mutations in development and production when TEST_DATABASE_URL is missing or invalid", () => {
    for (const nodeEnv of ["development", "production"] as const) {
      const missing = evaluateTestToolsMutationSafety({
        nodeEnv,
        allowTestTools: true,
        databaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        testDatabaseUrl: undefined,
        productionDatabaseUrl: undefined,
      });
      expect(missing.allowed).toBe(false);

      const invalid = evaluateTestToolsMutationSafety({
        nodeEnv,
        allowTestTools: true,
        databaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        testDatabaseUrl: "not-a-valid-url://secret-token",
        productionDatabaseUrl: undefined,
      });
      expect(invalid.allowed).toBe(false);
      expect(invalid.reason).not.toContain("secret-token");
    }
  });

  it("blocks mutations in development and production when DATABASE_URL does not match TEST_DATABASE_URL", () => {
    for (const nodeEnv of ["development", "production"] as const) {
      const mismatch = evaluateTestToolsMutationSafety({
        nodeEnv,
        allowTestTools: true,
        databaseUrl:
          "postgresql://u:p@ep-dev-111-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb",
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        productionDatabaseUrl: undefined,
      });
      expect(mismatch.allowed).toBe(false);
    }
  });

  it("blocks mutations when PRODUCTION_DATABASE_URL is invalid or matches DATABASE_URL", () => {
    for (const nodeEnv of ["development", "production"] as const) {
      const invalidProd = evaluateTestToolsMutationSafety({
        nodeEnv,
        allowTestTools: true,
        databaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        productionDatabaseUrl: "invalid://prod-secret@host",
      });
      expect(invalidProd.allowed).toBe(false);
      expect(invalidProd.reason).not.toContain("prod-secret");

      const matchesProd = evaluateTestToolsMutationSafety({
        nodeEnv,
        allowTestTools: true,
        databaseUrl:
          "postgresql://u:p@ep-prod-111-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb",
        testDatabaseUrl:
          "postgresql://u:p@ep-prod-111.c-5.ap-southeast-1.aws.neon.tech/neondb",
        productionDatabaseUrl:
          "postgresql://u:p@ep-prod-111.c-5.ap-southeast-1.aws.neon.tech/neondb",
      });
      expect(matchesProd.allowed).toBe(false);
    }
  });

  it("blocks mutations in production when ALLOW_TEST_TOOLS is not exactly 'true'", () => {
    vi.stubEnv("ALLOW_TEST_TOOLS", "1");
    expect(
      evaluateTestToolsMutationSafety({
        nodeEnv: "production",
        databaseUrl:
          "postgresql://u:p@ep-test-222-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb",
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        productionDatabaseUrl: undefined,
      }).allowed,
    ).toBe(false);

    vi.stubEnv("ALLOW_TEST_TOOLS", "true");
    expect(
      evaluateTestToolsMutationSafety({
        nodeEnv: "production",
        databaseUrl:
          "postgresql://u:p@ep-test-222-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb",
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        productionDatabaseUrl: undefined,
      }).allowed,
    ).toBe(true);
  });

  it("allows mutations for equivalent Neon pooled and direct URLs in both development and production", () => {
    expect(
      evaluateTestToolsMutationSafety({
        nodeEnv: "development",
        databaseUrl:
          "postgresql://u:p@ep-test-222-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech:5432/neondb?connect_timeout=60",
        productionDatabaseUrl:
          "postgresql://u:p@ep-prod-111.c-5.ap-southeast-1.aws.neon.tech/neondb",
      }).allowed,
    ).toBe(true);

    expect(
      evaluateTestToolsMutationSafety({
        nodeEnv: "production",
        allowTestTools: true,
        databaseUrl:
          "postgresql://u:p@ep-test-222-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb",
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb",
        productionDatabaseUrl:
          "postgresql://u:p@ep-prod-111.c-5.ap-southeast-1.aws.neon.tech/neondb",
      }).allowed,
    ).toBe(true);
  });

  it("rejects ambiguous PostgreSQL destination override query parameters", () => {
    const baseUrl =
      "postgresql://alice:super-secret@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb";
    const blockedParams = [
      "host",
      "hostaddr",
      "service",
      "port",
      "dbname",
    ] as const;

    for (const param of blockedParams) {
      const urlWithParam = `${baseUrl}?${param}=override-target.internal`;

      const inDb = evaluateTestToolsMutationSafety({
        nodeEnv: "development",
        databaseUrl: urlWithParam,
        testDatabaseUrl: baseUrl,
        productionDatabaseUrl: undefined,
      });
      expect(inDb.allowed).toBe(false);
      expect(inDb.reason).not.toContain("super-secret");
      expect(inDb.reason).not.toContain("alice");
      expect(inDb.reason).not.toContain("override-target.internal");

      const inTestDb = evaluateTestToolsMutationSafety({
        nodeEnv: "development",
        databaseUrl: baseUrl,
        testDatabaseUrl: urlWithParam,
        productionDatabaseUrl: undefined,
      });
      expect(inTestDb.allowed).toBe(false);
      expect(inTestDb.reason).not.toContain("super-secret");
      expect(inTestDb.reason).not.toContain("override-target.internal");

      const inProdDb = evaluateTestToolsMutationSafety({
        nodeEnv: "development",
        databaseUrl: baseUrl,
        testDatabaseUrl: baseUrl,
        productionDatabaseUrl: urlWithParam,
      });
      expect(inProdDb.allowed).toBe(false);
      expect(inProdDb.reason).not.toContain("super-secret");
      expect(inProdDb.reason).not.toContain("override-target.internal");
    }
  });

  it("rejects destination override query parameters case-insensitively", () => {
    const baseUrl =
      "postgresql://alice:super-secret@ep-test-222.c-5.ap-southeast-1.aws.neon.tech/neondb";
    const mixedCaseParams = [
      "HOST",
      "HostAddr",
      "SeRvIcE",
      "PORT",
      "DbName",
    ] as const;

    for (const param of mixedCaseParams) {
      const result = evaluateTestToolsMutationSafety({
        nodeEnv: "development",
        databaseUrl: `${baseUrl}?sslmode=require&${param}=evil.internal`,
        testDatabaseUrl: baseUrl,
        productionDatabaseUrl: undefined,
      });
      expect(result.allowed).toBe(false);
      expect(result.reason).not.toContain("super-secret");
      expect(result.reason).not.toContain("evil.internal");
    }
  });

  it("allows valid PostgreSQL URLs with benign query parameters and Neon pooled/unpooled matching", () => {
    expect(
      evaluateTestToolsMutationSafety({
        nodeEnv: "development",
        databaseUrl:
          "postgresql://u:p@ep-test-222-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
        testDatabaseUrl:
          "postgresql://u:p@ep-test-222.c-5.ap-southeast-1.aws.neon.tech:5432/neondb?connect_timeout=60&schema=public",
        productionDatabaseUrl:
          "postgresql://u:p@ep-prod-111.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
      }).allowed,
    ).toBe(true);
  });
});
