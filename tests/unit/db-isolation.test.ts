import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  assertIsolatedTestDatabaseUrl,
  isSameDatabaseIdentity,
  parseNormalizedPostgresIdentity,
} from "../../tests/integration/db-isolation";

const tempDirs: string[] = [];

function createTempEnvFile(content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prowider-iso-"));
  tempDirs.push(dir);
  const filePath = path.join(dir, ".env");
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("database isolation guard", () => {
  it("fails clearly when TEST_DATABASE_URL is missing", () => {
    const envFile = createTempEnvFile("");
    expect(() => assertIsolatedTestDatabaseUrl({}, envFile)).toThrowError(
      /TEST_DATABASE_URL is required/,
    );
  });

  it("rejects non-PostgreSQL or malformed URLs without leaking credentials", () => {
    const envFile = createTempEnvFile("");
    try {
      assertIsolatedTestDatabaseUrl(
        { TEST_DATABASE_URL: "mysql://alice:supersecret@localhost:3306/testdb" },
        envFile,
      );
      expect.unreachable("Should have thrown");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toMatch(/protocol must be postgresql/i);
      expect(message).not.toContain("supersecret");
      expect(message).not.toContain("alice");
    }
  });

  it("rejects host, hostaddr, and service query parameters without leaking values or credentials", () => {
    const envFile = createTempEnvFile("");
    const cases: Array<{ param: string; url: string }> = [
      {
        param: "host",
        url: "postgresql://alice:secret1@safe-test.local:5432/testdb?host=prod-override.internal",
      },
      {
        param: "hostaddr",
        url: "postgresql://alice:secret2@safe-test.local:5432/testdb?hostaddr=10.0.0.99",
      },
      {
        param: "service",
        url: "postgresql://alice:secret3@safe-test.local:5432/testdb?service=prod_pg_service",
      },
      {
        param: "host",
        url: "postgresql://alice:secret4@safe-test.local:5432/testdb?HOST=prod-upper.internal",
      },
    ];

    for (const testCase of cases) {
      try {
        assertIsolatedTestDatabaseUrl(
          { TEST_DATABASE_URL: testCase.url },
          envFile,
        );
        expect.unreachable(`Should have rejected ${testCase.param}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).toMatch(
          new RegExp(`query parameter "${testCase.param}"`, "i"),
        );
        expect(message).not.toContain("alice");
        expect(message).not.toContain("secret");
        expect(message).not.toContain("prod-override.internal");
        expect(message).not.toContain("10.0.0.99");
        expect(message).not.toContain("prod_pg_service");
        expect(message).not.toContain("prod-upper.internal");
      }
    }
  });

  it("normalizes Neon -pooler hostname, default port, and query params to the same identity", () => {
    const pooled = parseNormalizedPostgresIdentity(
      "postgresql://u1:p1@ep-demo-abc-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
      "DATABASE_URL",
    );
    const direct = parseNormalizedPostgresIdentity(
      "postgresql://u2:p2@ep-demo-abc.c-5.ap-southeast-1.aws.neon.tech:5432/neondb?connect_timeout=60",
      "TEST_DATABASE_URL",
    );

    expect(isSameDatabaseIdentity(pooled, direct)).toBe(true);
  });

  it("normalizes percent-encoded database names and rejects invalid encoding safely", () => {
    const encoded = parseNormalizedPostgresIdentity(
      "postgresql://user:pw@localhost:5432/Prowider%2DDev",
      "DATABASE_URL",
    );
    const plain = parseNormalizedPostgresIdentity(
      "postgresql://user:pw@localhost:5432/prowider-dev",
      "TEST_DATABASE_URL",
    );

    expect(encoded.database).toBe("prowider-dev");
    expect(isSameDatabaseIdentity(encoded, plain)).toBe(true);

    const envFile = createTempEnvFile(
      'DATABASE_URL="postgresql://alice:topsecret@localhost:5432/Prowider%2DDev"\n',
    );
    expect(() =>
      assertIsolatedTestDatabaseUrl(
        { TEST_DATABASE_URL: "postgresql://bob:pw@localhost:5432/prowider-dev" },
        envFile,
      ),
    ).toThrowError(/same database as DATABASE_URL/);

    try {
      assertIsolatedTestDatabaseUrl(
        {
          TEST_DATABASE_URL:
            "postgresql://alice:topsecret@localhost:5432/bad%ZZname",
        },
        createTempEnvFile(""),
      );
      expect.unreachable("Should have rejected invalid percent-encoding");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toMatch(/invalid percent-encoding/i);
      expect(message).not.toContain("alice");
      expect(message).not.toContain("topsecret");
      expect(message).not.toContain("bad%ZZname");
    }
  });

  it("fails closed on malformed non-placeholder protected URLs without leaking credentials", () => {
    const envFile = createTempEnvFile(
      [
        'DATABASE_URL="not-a-valid-url://alice:supersecret@real-host"',
        'SHADOW_DATABASE_URL="postgresql://bob:shadowsecret@localhost:5432/shadow?host=override.internal"',
      ].join("\n"),
    );

    try {
      assertIsolatedTestDatabaseUrl(
        { TEST_DATABASE_URL: "postgresql://u:p@localhost:5432/prowider_test" },
        envFile,
      );
      expect.unreachable("Should have failed closed on malformed DATABASE_URL");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toMatch(/Invalid DATABASE_URL/);
      expect(message).not.toContain("alice");
      expect(message).not.toContain("supersecret");
      expect(message).not.toContain("real-host");
    }

    const shadowEnvFile = createTempEnvFile(
      'SHADOW_DATABASE_URL="postgresql://bob:shadowsecret@localhost:5432/shadow?host=override.internal"\n',
    );
    try {
      assertIsolatedTestDatabaseUrl(
        { TEST_DATABASE_URL: "postgresql://u:p@localhost:5432/prowider_test" },
        shadowEnvFile,
      );
      expect.unreachable("Should have failed closed on ambiguous SHADOW_DATABASE_URL");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toMatch(/Invalid SHADOW_DATABASE_URL/);
      expect(message).not.toContain("bob");
      expect(message).not.toContain("shadowsecret");
      expect(message).not.toContain("override.internal");
    }
  });

  it("ignores explicitly recognized placeholder protected URLs safely", () => {
    const envFile = createTempEnvFile(
      [
        'DATABASE_URL="postgresql://USERNAME:PASSWORD@localhost:5432/prowider?schema=public"',
        'DATABASE_URL_UNPOOLED="postgresql://johndoe:randompassword@localhost:5432/mydb?schema=public"',
      ].join("\n"),
    );

    const testUrl = "postgresql://u:p@localhost:5432/prowider_test";
    expect(
      assertIsolatedTestDatabaseUrl(
        { TEST_DATABASE_URL: testUrl },
        envFile,
      ),
    ).toBe(testUrl);
  });

  it("refuses when TEST_DATABASE_URL matches a Neon endpoint loaded from .env only", () => {
    const envFile = createTempEnvFile(
      [
        'DATABASE_URL="postgresql://u:secret@ep-app-123-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require"',
        'DATABASE_URL_UNPOOLED="postgresql://u:secret@ep-app-123.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require"',
        'SHADOW_DATABASE_URL="postgresql://u:secret@ep-shadow-999.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require"',
      ].join("\n"),
    );

    try {
      assertIsolatedTestDatabaseUrl(
        {
          TEST_DATABASE_URL:
            "postgresql://other:pw@ep-app-123.c-5.ap-southeast-1.aws.neon.tech:5432/neondb?connect_timeout=60",
        },
        envFile,
      );
      expect.unreachable("Should have thrown");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toMatch(/same database as DATABASE_URL/);
      expect(message).not.toContain("secret");
      expect(message).not.toContain("ep-app-123");
    }
  });

  it("refuses when TEST_DATABASE_URL matches SHADOW_DATABASE_URL", () => {
    const envFile = createTempEnvFile(
      'SHADOW_DATABASE_URL="postgresql://u:p@ep-shadow-999.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require"\n',
    );

    expect(() =>
      assertIsolatedTestDatabaseUrl(
        {
          TEST_DATABASE_URL:
            "postgresql://u:p@ep-shadow-999-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb",
        },
        envFile,
      ),
    ).toThrowError(/SHADOW_DATABASE_URL/);
  });

  it("allows a genuinely distinct database URL or different database name on localhost", () => {
    const envFile = createTempEnvFile(
      'DATABASE_URL="postgresql://u:p@localhost:5432/prowider_dev"\n',
    );

    const distinctNeon =
      "postgresql://u:p@ep-isolated-test-777.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
    expect(
      assertIsolatedTestDatabaseUrl(
        { TEST_DATABASE_URL: distinctNeon },
        envFile,
      ),
    ).toBe(distinctNeon);

    const distinctLocalDb = "postgresql://u:p@localhost:5432/prowider_test";
    expect(
      assertIsolatedTestDatabaseUrl(
        { TEST_DATABASE_URL: distinctLocalDb },
        envFile,
      ),
    ).toBe(distinctLocalDb);
  });
});
