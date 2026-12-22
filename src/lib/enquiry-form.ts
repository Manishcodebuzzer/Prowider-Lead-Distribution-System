import { ApiClientError } from "@/lib/api-client";
import { isValidNormalizedMobile, normalizeMobileNumber } from "@/lib/phone";
import type { CreateLeadResultDto } from "@/types/lead";

export interface EnquiryFormValues {
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceSlug: string;
  description: string;
}

export type EnquiryFieldName = keyof EnquiryFormValues;
export type EnquiryFieldErrors = Partial<Record<EnquiryFieldName, string>>;

export const EMPTY_ENQUIRY_VALUES: EnquiryFormValues = {
  customerName: "",
  mobileNumber: "",
  city: "",
  serviceSlug: "",
  description: "",
};

const VALID_FIELD_NAMES = new Set<EnquiryFieldName>([
  "customerName",
  "mobileNumber",
  "city",
  "serviceSlug",
  "description",
]);

/**
 * Validates customer enquiry fields on the client using the same bounds
 * enforced by POST /api/leads (`createLeadSchema`).
 */
export function validateEnquiryForm(
  values: EnquiryFormValues,
): EnquiryFieldErrors {
  const errors: EnquiryFieldErrors = {};

  const customerName = values.customerName.trim();
  if (!customerName) {
    errors.customerName = "Customer name is required.";
  } else if (customerName.length < 2) {
    errors.customerName = "Customer name must be at least 2 characters.";
  } else if (customerName.length > 150) {
    errors.customerName = "Customer name must be at most 150 characters.";
  }

  const normalizedPhone = normalizeMobileNumber(values.mobileNumber);
  if (!normalizedPhone) {
    errors.mobileNumber = "Mobile number is required.";
  } else if (!isValidNormalizedMobile(normalizedPhone)) {
    errors.mobileNumber =
      "Mobile number must contain 10 to 15 digits (optional leading +).";
  }

  const city = values.city.trim();
  if (!city) {
    errors.city = "City is required.";
  } else if (city.length < 2) {
    errors.city = "City must be at least 2 characters.";
  } else if (city.length > 120) {
    errors.city = "City must be at most 120 characters.";
  }

  const serviceSlug = values.serviceSlug.trim();
  if (!serviceSlug) {
    errors.serviceSlug = "Please select a service.";
  } else if (serviceSlug.length > 80) {
    errors.serviceSlug = "Selected service is invalid.";
  }

  const description = values.description.trim();
  if (!description) {
    errors.description = "Please describe your service requirement.";
  } else if (description.length > 2000) {
    errors.description = "Description must be at most 2000 characters.";
  }

  return errors;
}

export function buildEnquiryPayload(
  values: EnquiryFormValues,
): EnquiryFormValues {
  return {
    customerName: values.customerName.trim(),
    mobileNumber: normalizeMobileNumber(values.mobileNumber),
    city: values.city.trim(),
    serviceSlug: values.serviceSlug.trim(),
    description: values.description.trim(),
  };
}

export function extractFieldErrorsFromApi(
  error: ApiClientError,
): EnquiryFieldErrors {
  if (!Array.isArray(error.details)) {
    return {};
  }

  const fieldErrors: EnquiryFieldErrors = {};
  for (const issue of error.details) {
    const field = issue.path as EnquiryFieldName;
    if (VALID_FIELD_NAMES.has(field) && !fieldErrors[field]) {
      fieldErrors[field] = issue.message;
    }
  }
  return fieldErrors;
}

export interface SubmissionOutcomePresentation {
  variant: "success" | "warning";
  title: string;
  description: string;
  assignedProviderNames: string[];
  allocationPending: boolean;
}

/**
 * Translates a 201 lead submission result into safe user-facing feedback.
 * Never implies that a saved lead was lost when immediate allocation fails.
 */
export function describeLeadSubmissionOutcome(
  result: CreateLeadResultDto,
): SubmissionOutcomePresentation {
  if (result.lead.status === "ALLOCATED") {
    const names = result.assignments.map((a) => a.providerName);
    return {
      variant: "success",
      title: "Enquiry submitted and assigned",
      description:
        names.length > 0
          ? `Your request for ${result.lead.service.name} has been recorded and assigned to ${names.length} service provider(s).`
          : `Your request for ${result.lead.service.name} has been recorded and allocated.`,
      assignedProviderNames: names,
      allocationPending: false,
    };
  }

  return {
    variant: "warning",
    title: "Enquiry received — allocation pending",
    description:
      `Your enquiry for ${result.lead.service.name} has been safely saved, and no information was lost. Immediate provider allocation could not be completed right now, so it remains queued for follow-up allocation.`,
    assignedProviderNames: [],
    allocationPending: true,
  };
}

export function describeEnquiryApiError(error: ApiClientError): {
  title: string;
  message: string;
  variant: "warning" | "destructive";
} {
  if (error.status === 409 && error.code === "DUPLICATE_LEAD") {
    return {
      variant: "warning",
      title: "Enquiry already submitted",
      message:
        "An enquiry for this mobile number and service already exists. You can submit a request for a different service if needed.",
    };
  }

  if (error.status === 404 && error.code === "SERVICE_NOT_FOUND") {
    return {
      variant: "destructive",
      title: "Service unavailable",
      message:
        "The selected service is no longer available. Please refresh the page and choose another service.",
    };
  }

  if (error.status === 400 && error.code === "VALIDATION_ERROR") {
    return {
      variant: "destructive",
      title: "Please review the form",
      message: "Some fields require attention before your enquiry can be submitted.",
    };
  }

  if (error.code === "NETWORK_ERROR") {
    return {
      variant: "destructive",
      title: "Connection issue",
      message: error.message,
    };
  }

  return {
    variant: "destructive",
    title: "Unable to submit enquiry",
    message: error.message,
  };
}
