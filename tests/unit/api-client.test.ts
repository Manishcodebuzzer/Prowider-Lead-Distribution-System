import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiClientError,
  apiGet,
  apiGetPaginated,
  apiPost,
  isAbortError,
} from "@/lib/api-client";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("api-client", () => {
  it("unwraps standard { data } responses on GET and POST", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "s1", name: "Service 1" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { id: "lead-1" } }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      );
    globalThis.fetch = fetchMock;

    const services = await apiGet<Array<{ id: string; name: string }>>(
      "/api/services",
    );
    expect(services).toEqual([{ id: "s1", name: "Service 1" }]);

    const created = await apiPost<{ id: string }, { city: string }>(
      "/api/leads",
      { city: "Bengaluru" },
    );
    expect(created).toEqual({ id: "lead-1" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("POST");
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({ city: "Bengaluru" }),
    );
  });

  it("unwraps paginated { data, pagination } responses", async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [{ id: "p1" }],
          pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const res = await apiGetPaginated<{
      data: Array<{ id: string }>;
      pagination: { total: number };
    }>("/api/providers");
    expect(res.data).toEqual([{ id: "p1" }]);
    expect(res.pagination.total).toBe(1);
  });

  it("preserves HTTP status, code, message, and details on API errors", async () => {
    globalThis.fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "Request validation failed",
            code: "VALIDATION_ERROR",
            details: [{ path: "mobileNumber", message: "Invalid mobile" }],
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "A lead for this mobile number and service already exists.",
            code: "DUPLICATE_LEAD",
            details: { existingLeadId: "abc", existingStatus: "ALLOCATED" },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      );

    await expect(apiPost("/api/leads", {})).rejects.toMatchObject({
      name: "ApiClientError",
      status: 400,
      code: "VALIDATION_ERROR",
      details: [{ path: "mobileNumber", message: "Invalid mobile" }],
    });

    await expect(apiPost("/api/leads", {})).rejects.toMatchObject({
      name: "ApiClientError",
      status: 409,
      code: "DUPLICATE_LEAD",
      details: { existingLeadId: "abc", existingStatus: "ALLOCATED" },
    });
  });

  it("handles invalid JSON, missing data envelope, and network errors safely", async () => {
    globalThis.fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("<html>502 Bad Gateway</html>", { status: 502 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      )
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(apiGet("/api/services")).rejects.toMatchObject({
      status: 502,
      code: "INVALID_JSON_RESPONSE",
    });

    await expect(apiGet("/api/services")).rejects.toMatchObject({
      status: 502,
      code: "INVALID_RESPONSE_SHAPE",
    });

    try {
      await apiGet("/api/services");
      expect.unreachable("Should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).code).toBe("NETWORK_ERROR");
      expect((error as ApiClientError).status).toBe(0);
    }
  });

  it("passes AbortSignal through and rethrows AbortError untouched", async () => {
    const controller = new AbortController();
    const abortError = new DOMException("Aborted", "AbortError");
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(abortError);
    globalThis.fetch = fetchMock;

    try {
      await apiGet("/api/providers", { signal: controller.signal });
      expect.unreachable("Should have thrown AbortError");
    } catch (error) {
      expect(isAbortError(error)).toBe(true);
    }
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });
});
