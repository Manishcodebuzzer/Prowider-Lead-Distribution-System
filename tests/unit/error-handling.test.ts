import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ConflictError,
  handleApiError,
  NotFoundError,
  ValidationError,
} from "@/lib/errors";

describe("handleApiError", () => {
  it("maps AppError subclasses to their status codes and error codes", async () => {
    const notFound = handleApiError(new NotFoundError("Lead missing", "LEAD_NOT_FOUND"));
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({
      error: "Lead missing",
      code: "LEAD_NOT_FOUND",
    });

    const conflict = handleApiError(
      new ConflictError("Duplicate lead", "DUPLICATE_LEAD", {
        existingLeadId: "abc",
      }),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({
      error: "Duplicate lead",
      code: "DUPLICATE_LEAD",
      details: { existingLeadId: "abc" },
    });

    const validation = handleApiError(new ValidationError("Bad JSON"));
    expect(validation.status).toBe(400);
  });

  it("maps ZodError to 400 VALIDATION_ERROR with issue details", async () => {
    const parsed = z.object({ name: z.string().min(2) }).safeParse({ name: "a" });
    if (parsed.success) {
      expect.unreachable("Expected Zod failure");
    }

    const res = handleApiError(parsed.error);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(Array.isArray(body.details)).toBe(true);
    expect(body.details[0].path).toBe("name");
  });

  it("maps unknown errors to 500 without leaking sensitive internal messages", async () => {
    const res = handleApiError(
      new Error("postgresql://secret_user:secret_pass@internal-host/db failed"),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    });
    expect(JSON.stringify(body)).not.toContain("secret_pass");
  });
});
