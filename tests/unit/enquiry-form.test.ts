import { describe, expect, it } from "vitest";

import { ApiClientError } from "@/lib/api-client";
import {
  buildEnquiryPayload,
  describeEnquiryApiError,
  describeLeadSubmissionOutcome,
  extractFieldErrorsFromApi,
  validateEnquiryForm,
} from "@/lib/enquiry-form";
import type { CreateLeadResultDto } from "@/types/lead";

function makeLeadResult(
  status: "ALLOCATED" | "FAILED" | "PENDING_ALLOCATION",
  providerNames: string[] = [],
): CreateLeadResultDto {
  return {
    lead: {
      id: "550e8400-e29b-41d4-a716-446655440000",
      customerName: "Asha Rao",
      mobileNumber: "+919876543210",
      city: "Bengaluru",
      description: "Need service inspection",
      service: { id: "svc-1", name: "Service 1", slug: "service-1" },
      status,
      allocationFailureReason: status === "FAILED" ? "Quota exhausted" : null,
      createdAt: "2026-12-22T10:00:00.000Z",
      updatedAt: "2026-12-22T10:00:01.000Z",
    },
    assignments: providerNames.map((name, i) => ({
      id: `asg-${i}`,
      providerId: `prov-${i}`,
      providerName: name,
      providerEmail: `provider${i + 1}@example.com`,
      providerIsActive: true,
      assignedAt: "2026-12-22T10:00:01.000Z",
    })),
    attempt: {
      id: "att-1",
      status: status === "ALLOCATED" ? "SUCCEEDED" : "FAILED",
      failureReason: status === "FAILED" ? "Quota exhausted" : null,
      attemptedAt: "2026-12-22T10:00:00.000Z",
      completedAt: "2026-12-22T10:00:01.000Z",
    },
  };
}

describe("enquiry form helpers", () => {
  it("validates required fields and lengths consistently with POST /api/leads", () => {
    const errors = validateEnquiryForm({
      customerName: "A",
      mobileNumber: "123",
      city: "",
      serviceSlug: "",
      description: "   ",
    });

    expect(errors.customerName).toBeTruthy();
    expect(errors.mobileNumber).toBeTruthy();
    expect(errors.city).toBeTruthy();
    expect(errors.serviceSlug).toBeTruthy();
    expect(errors.description).toBeTruthy();
  });

  it("accepts valid formatted mobile numbers and normalizes payload", () => {
    const values = {
      customerName: "  Asha Rao  ",
      mobileNumber: "+91 (98765) 43-210",
      city: " Bengaluru ",
      serviceSlug: " service-1 ",
      description: "  Need assistance  ",
    };

    expect(validateEnquiryForm(values)).toEqual({});
    expect(buildEnquiryPayload(values)).toEqual({
      customerName: "Asha Rao",
      mobileNumber: "+919876543210",
      city: "Bengaluru",
      serviceSlug: "service-1",
      description: "Need assistance",
    });
  });

  it("maps API field errors and 409 DUPLICATE_LEAD cleanly", () => {
    const validationErr = new ApiClientError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Request validation failed",
      details: [
        { path: "mobileNumber", message: "Invalid mobile number" },
        { path: "unknownField", message: "Ignored" },
      ],
    });
    expect(extractFieldErrorsFromApi(validationErr)).toEqual({
      mobileNumber: "Invalid mobile number",
    });

    const dupErr = new ApiClientError({
      status: 409,
      code: "DUPLICATE_LEAD",
      message: "Duplicate",
    });
    const dupPresentation = describeEnquiryApiError(dupErr);
    expect(dupPresentation.variant).toBe("warning");
    expect(dupPresentation.title).toMatch(/already submitted/i);
  });

  it("renders allocated provider names and reassures users when allocation is pending", () => {
    const allocated = describeLeadSubmissionOutcome(
      makeLeadResult("ALLOCATED", ["Provider 1", "Provider 2", "Provider 3"]),
    );
    expect(allocated.variant).toBe("success");
    expect(allocated.allocationPending).toBe(false);
    expect(allocated.assignedProviderNames).toEqual([
      "Provider 1",
      "Provider 2",
      "Provider 3",
    ]);

    const failedAllocation = describeLeadSubmissionOutcome(
      makeLeadResult("FAILED", []),
    );
    expect(failedAllocation.variant).toBe("warning");
    expect(failedAllocation.allocationPending).toBe(true);
    expect(failedAllocation.description).toMatch(/safely saved/i);
    expect(failedAllocation.description).toMatch(/no information was lost/i);
  });
});
