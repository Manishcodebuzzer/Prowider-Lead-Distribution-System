import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as healthGet } from "@/app/api/health/route";
import { GET as leadAssignmentsGet } from "@/app/api/leads/[id]/assignments/route";
import { GET as leadAttemptsGet } from "@/app/api/leads/[id]/attempts/route";
import { POST as leadRetryPost } from "@/app/api/leads/[id]/retry/route";
import { GET as leadByIdGet } from "@/app/api/leads/[id]/route";
import { GET as leadsListGet, POST as leadsCreatePost } from "@/app/api/leads/route";
import { GET as paymentEventsGet } from "@/app/api/payments/events/route";
import { PUT as providerQuotaPut } from "@/app/api/providers/[id]/quotas/[month]/route";
import { GET as providerQuotasGet } from "@/app/api/providers/[id]/quotas/route";
import {
  GET as providerByIdGet,
  PATCH as providerByIdPatch,
} from "@/app/api/providers/[id]/route";
import { DELETE as providerServiceDelete } from "@/app/api/providers/[id]/services/[serviceId]/route";
import {
  GET as providerServicesGet,
  POST as providerServicesPost,
} from "@/app/api/providers/[id]/services/route";
import { PATCH as providerStatusPatch } from "@/app/api/providers/[id]/status/route";
import { GET as providerSubscriptionsGet } from "@/app/api/providers/[id]/subscriptions/route";
import {
  GET as providersListGet,
  POST as providersCreatePost,
} from "@/app/api/providers/route";
import { GET as servicesGet } from "@/app/api/services/route";
import { POST as subscribePost } from "@/app/api/subscribe/route";
import { ADMIN_SECRET_HEADER, assertAdminAccess } from "@/lib/admin-auth";
import {
  createRateLimiter,
  getClientRateLimitKey,
  publicLeadSubmitLimiter,
} from "@/lib/rate-limit";

vi.mock("@/services/service-catalog.service", () => ({
  listActiveServices: vi.fn(async () => [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Service 1",
      slug: "service-1",
      description: "Test service",
    },
  ]),
}));

const VALID_ADMIN_SECRET = "admin-api-super-secret-value-123456";
const TEST_TOOLS_SECRET = "test-tools-other-secret-value-654321";
const NOTIFICATIONS_SECRET = "notifications-other-secret-value-789012";
const WEBHOOK_SECRET = "payment-webhook-other-secret-value-345678";

beforeEach(() => {
  publicLeadSubmitLimiter.reset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("admin API authentication helper", () => {
  it("fails closed with 503 when ADMIN_API_SECRET is missing or shorter than 16 chars", async () => {
    vi.stubEnv("ADMIN_API_SECRET", "");
    const missing = assertAdminAccess(
      new Request("http://localhost/api/providers", {
        headers: { [ADMIN_SECRET_HEADER]: VALID_ADMIN_SECRET },
      }),
    );
    expect(missing?.status).toBe(503);
    expect(await missing?.json()).toMatchObject({
      code: "ADMIN_AUTH_NOT_CONFIGURED",
    });

    vi.stubEnv("ADMIN_API_SECRET", "too-short");
    const short = assertAdminAccess(
      new Request("http://localhost/api/providers", {
        headers: { [ADMIN_SECRET_HEADER]: "too-short" },
      }),
    );
    expect(short?.status).toBe(503);
  });

  it("rejects missing, wrong, and cross-service secrets with 401 without leaking secret", async () => {
    vi.stubEnv("ADMIN_API_SECRET", VALID_ADMIN_SECRET);
    vi.stubEnv("TEST_TOOLS_SECRET", TEST_TOOLS_SECRET);
    vi.stubEnv("NOTIFICATIONS_ADMIN_SECRET", NOTIFICATIONS_SECRET);
    vi.stubEnv("PAYMENT_WEBHOOK_SECRET", WEBHOOK_SECRET);

    const missing = assertAdminAccess(
      new Request("http://localhost/api/providers"),
    );
    expect(missing?.status).toBe(401);

    for (const badSecret of [
      "completely-wrong-secret-value",
      TEST_TOOLS_SECRET,
      NOTIFICATIONS_SECRET,
      WEBHOOK_SECRET,
    ]) {
      const res = assertAdminAccess(
        new Request("http://localhost/api/providers", {
          headers: { [ADMIN_SECRET_HEADER]: badSecret },
        }),
      );
      expect(res?.status).toBe(401);
      const body = await res?.json();
      expect(body).toMatchObject({ code: "ADMIN_UNAUTHORIZED" });
      expect(JSON.stringify(body)).not.toContain(VALID_ADMIN_SECRET);
    }
  });

  it("allows requests presenting the exact matching ADMIN_API_SECRET", () => {
    vi.stubEnv("ADMIN_API_SECRET", VALID_ADMIN_SECRET);
    const req = new Request("http://localhost/api/providers", {
      headers: { [ADMIN_SECRET_HEADER]: VALID_ADMIN_SECRET },
    });
    expect(assertAdminAccess(req)).toBeNull();
  });
});

describe("protected route handlers reject unauthorized requests before validation or DB access", () => {
  const invalidIdContext = {
    params: Promise.resolve({ id: "not-a-uuid" }),
  };
  const invalidProviderServiceContext = {
    params: Promise.resolve({ id: "not-a-uuid", serviceId: "not-a-uuid" }),
  };
  const invalidQuotaContext = {
    params: Promise.resolve({ id: "not-a-uuid", month: "invalid" }),
  };

  const protectedCases: Array<{
    name: string;
    invoke: (headers?: HeadersInit) => Promise<Response>;
    expectedAuthorizedStatus: number;
  }> = [
    {
      name: "POST /api/providers",
      invoke: (headers) =>
        providersCreatePost(
          new Request("http://localhost/api/providers", {
            method: "POST",
            headers,
            body: "{bad-json",
          }),
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/providers",
      invoke: (headers) =>
        providersListGet(
          new Request("http://localhost/api/providers?page=0", { headers }),
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/providers/[id]",
      invoke: (headers) =>
        providerByIdGet(
          new Request("http://localhost/api/providers/not-a-uuid", { headers }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "PATCH /api/providers/[id]",
      invoke: (headers) =>
        providerByIdPatch(
          new Request("http://localhost/api/providers/not-a-uuid", {
            method: "PATCH",
            headers,
            body: "{}",
          }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "PATCH /api/providers/[id]/status",
      invoke: (headers) =>
        providerStatusPatch(
          new Request("http://localhost/api/providers/not-a-uuid/status", {
            method: "PATCH",
            headers,
            body: "{}",
          }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/providers/[id]/services",
      invoke: (headers) =>
        providerServicesGet(
          new Request("http://localhost/api/providers/not-a-uuid/services", {
            headers,
          }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "POST /api/providers/[id]/services",
      invoke: (headers) =>
        providerServicesPost(
          new Request("http://localhost/api/providers/not-a-uuid/services", {
            method: "POST",
            headers,
            body: "{}",
          }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "DELETE /api/providers/[id]/services/[serviceId]",
      invoke: (headers) =>
        providerServiceDelete(
          new Request(
            "http://localhost/api/providers/not-a-uuid/services/not-a-uuid",
            { method: "DELETE", headers },
          ),
          invalidProviderServiceContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/providers/[id]/quotas",
      invoke: (headers) =>
        providerQuotasGet(
          new Request("http://localhost/api/providers/not-a-uuid/quotas", {
            headers,
          }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "PUT /api/providers/[id]/quotas/[month]",
      invoke: (headers) =>
        providerQuotaPut(
          new Request(
            "http://localhost/api/providers/not-a-uuid/quotas/invalid",
            { method: "PUT", headers, body: "{}" },
          ),
          invalidQuotaContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/providers/[id]/subscriptions",
      invoke: (headers) =>
        providerSubscriptionsGet(
          new Request(
            "http://localhost/api/providers/not-a-uuid/subscriptions",
            { headers },
          ),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/leads",
      invoke: (headers) =>
        leadsListGet(
          new Request("http://localhost/api/leads?page=0", { headers }),
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/leads/[id]",
      invoke: (headers) =>
        leadByIdGet(
          new Request("http://localhost/api/leads/not-a-uuid", { headers }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/leads/[id]/assignments",
      invoke: (headers) =>
        leadAssignmentsGet(
          new Request("http://localhost/api/leads/not-a-uuid/assignments", {
            headers,
          }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/leads/[id]/attempts",
      invoke: (headers) =>
        leadAttemptsGet(
          new Request("http://localhost/api/leads/not-a-uuid/attempts", {
            headers,
          }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "POST /api/leads/[id]/retry",
      invoke: (headers) =>
        leadRetryPost(
          new Request("http://localhost/api/leads/not-a-uuid/retry", {
            method: "POST",
            headers,
          }),
          invalidIdContext,
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "POST /api/subscribe",
      invoke: (headers) =>
        subscribePost(
          new Request("http://localhost/api/subscribe", {
            method: "POST",
            headers,
            body: "{bad-json",
          }),
        ),
      expectedAuthorizedStatus: 400,
    },
    {
      name: "GET /api/payments/events",
      invoke: (headers) =>
        paymentEventsGet(
          new Request("http://localhost/api/payments/events?page=0", {
            headers,
          }),
        ),
      expectedAuthorizedStatus: 400,
    },
  ];

  it("returns 401 when unauthorized and proceeds to validation (400) when authorized", async () => {
    vi.stubEnv("ADMIN_API_SECRET", VALID_ADMIN_SECRET);

    for (const testCase of protectedCases) {
      const unauth = await testCase.invoke();
      expect(unauth.status, `${testCase.name} without auth`).toBe(401);

      const wrong = await testCase.invoke({
        [ADMIN_SECRET_HEADER]: "wrong-admin-secret-value",
      });
      expect(wrong.status, `${testCase.name} wrong auth`).toBe(401);

      const authorized = await testCase.invoke({
        [ADMIN_SECRET_HEADER]: VALID_ADMIN_SECRET,
      });
      expect(
        authorized.status,
        `${testCase.name} with valid auth`,
      ).toBe(testCase.expectedAuthorizedStatus);
    }
  });
});

describe("public endpoints remain accessible and POST /api/leads enforces rate limiting", () => {
  it("keeps GET /api/health, GET /api/services, and POST /api/leads public even when ADMIN_API_SECRET is unset", async () => {
    vi.stubEnv("ADMIN_API_SECRET", "");

    const health = await healthGet();
    expect(health.status).toBe(200);

    const services = await servicesGet();
    expect(services.status).toBe(200);
    expect(await services.json()).toMatchObject({
      data: [{ slug: "service-1" }],
    });

    const invalidLead = await leadsCreatePost(
      new Request("http://localhost/api/leads", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.10" },
        body: "{bad-json",
      }),
    );
    expect(invalidLead.status).toBe(400);
  });

  it("rate limits excessive POST /api/leads submissions per IP with 429 and Retry-After", async () => {
    vi.stubEnv("ADMIN_API_SECRET", VALID_ADMIN_SECRET);

    for (let i = 0; i < 10; i += 1) {
      const res = await leadsCreatePost(
        new Request("http://localhost/api/leads", {
          method: "POST",
          headers: { "x-forwarded-for": "198.51.100.42" },
          body: "{bad-json",
        }),
      );
      expect(res.status).toBe(400);
    }

    const blocked = await leadsCreatePost(
      new Request("http://localhost/api/leads", {
        method: "POST",
        headers: { "x-forwarded-for": "198.51.100.42" },
        body: "{bad-json",
      }),
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toMatchObject({ code: "RATE_LIMITED" });

    // A different IP is unaffected.
    const otherIp = await leadsCreatePost(
      new Request("http://localhost/api/leads", {
        method: "POST",
        headers: { "x-forwarded-for": "198.51.100.99" },
        body: "{bad-json",
      }),
    );
    expect(otherIp.status).toBe(400);
  });

  it("rate limiter resets after window expires and bounds stored keys", () => {
    const limiter = createRateLimiter({
      windowMs: 1_000,
      maxRequests: 2,
      maxKeys: 2,
    });

    expect(limiter.check("a", 0).allowed).toBe(true);
    expect(limiter.check("a", 100).allowed).toBe(true);
    expect(limiter.check("a", 200).allowed).toBe(false);
    expect(limiter.check("a", 1_001).allowed).toBe(true);

    // Adding additional keys stays bounded without throwing.
    expect(limiter.check("b", 1_100).allowed).toBe(true);
    expect(limiter.check("c", 1_200).allowed).toBe(true);

    expect(
      getClientRateLimitKey(
        new Request("http://localhost/api/leads", {
          headers: { "x-forwarded-for": " 203.0.113.1 , 10.0.0.1" },
        }),
      ),
    ).toBe("203.0.113.1");
    expect(
      getClientRateLimitKey(
        new Request("http://localhost/api/leads", {
          headers: { "x-real-ip": "203.0.113.2" },
        }),
      ),
    ).toBe("203.0.113.2");
    expect(
      getClientRateLimitKey(new Request("http://localhost/api/leads")),
    ).toBe("unknown");
  });
});
