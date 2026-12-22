"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
} from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiClientError,
  apiGet,
  apiPost,
  isAbortError,
} from "@/lib/api-client";
import {
  buildEnquiryPayload,
  describeEnquiryApiError,
  describeLeadSubmissionOutcome,
  EMPTY_ENQUIRY_VALUES,
  extractFieldErrorsFromApi,
  validateEnquiryForm,
  type EnquiryFieldErrors,
  type EnquiryFieldName,
  type EnquiryFormValues,
} from "@/lib/enquiry-form";
import type { CreateLeadResultDto, ServiceSummaryDto } from "@/types/lead";

export function ServiceEnquiryForm() {
  const [services, setServices] = useState<ServiceSummaryDto[]>([]);
  const [servicesLoading, setServicesLoading] = useState(true);
  const [servicesError, setServicesError] = useState<string | null>(null);

  const [values, setValues] = useState<EnquiryFormValues>(EMPTY_ENQUIRY_VALUES);
  const [fieldErrors, setFieldErrors] = useState<EnquiryFieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const [formBanner, setFormBanner] = useState<{
    variant: "warning" | "destructive";
    title: string;
    message: string;
  } | null>(null);
  const [submissionResult, setSubmissionResult] =
    useState<CreateLeadResultDto | null>(null);

  const loadServices = useCallback(async (signal?: AbortSignal) => {
    setServicesLoading(true);
    setServicesError(null);
    try {
      const data = await apiGet<ServiceSummaryDto[]>("/api/services", { signal });
      setServices(data);
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      setServicesError(
        error instanceof ApiClientError
          ? error.message
          : "Unable to load services right now.",
      );
    } finally {
      if (!signal?.aborted) {
        setServicesLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    apiGet<ServiceSummaryDto[]>("/api/services", { signal: controller.signal })
      .then((data) => {
        if (active) {
          setServices(data);
          setServicesError(null);
        }
      })
      .catch((error) => {
        if (!active || isAbortError(error)) {
          return;
        }
        setServicesError(
          error instanceof ApiClientError
            ? error.message
            : "Unable to load services right now.",
        );
      })
      .finally(() => {
        if (active && !controller.signal.aborted) {
          setServicesLoading(false);
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const handleFieldChange = (field: EnquiryFieldName, nextValue: string) => {
    setValues((prev) => ({ ...prev, [field]: nextValue }));
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    if (formBanner) {
      setFormBanner(null);
    }
  };

  const handleReset = () => {
    setValues(EMPTY_ENQUIRY_VALUES);
    setFieldErrors({});
    setFormBanner(null);
    setSubmissionResult(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const validationErrors = validateEnquiryForm(values);
    if (Object.keys(validationErrors).length > 0) {
      setFieldErrors(validationErrors);
      setFormBanner({
        variant: "destructive",
        title: "Please review the form",
        message: "Fix the highlighted fields before submitting your enquiry.",
      });
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setFieldErrors({});
    setFormBanner(null);

    try {
      const payload = buildEnquiryPayload(values);
      const result = await apiPost<CreateLeadResultDto, EnquiryFormValues>(
        "/api/leads",
        payload,
      );
      setSubmissionResult(result);
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      if (error instanceof ApiClientError) {
        const apiFieldErrors = extractFieldErrorsFromApi(error);
        if (Object.keys(apiFieldErrors).length > 0) {
          setFieldErrors(apiFieldErrors);
        }
        setFormBanner(describeEnquiryApiError(error));
      } else {
        setFormBanner({
          variant: "destructive",
          title: "Unable to submit enquiry",
          message: "An unexpected error occurred. Please try again.",
        });
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (submissionResult) {
    const outcome = describeLeadSubmissionOutcome(submissionResult);
    const { lead } = submissionResult;

    return (
      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge
              variant={outcome.allocationPending ? "outline" : "default"}
            >
              {lead.status}
            </Badge>
            <span className="text-xs text-muted-foreground">
              Reference: <code>{lead.id.slice(0, 8)}</code>
            </span>
          </div>
          <CardTitle className="flex items-center gap-2 text-xl">
            {outcome.allocationPending ? (
              <Clock className="size-5 text-amber-600" aria-hidden="true" />
            ) : (
              <CheckCircle2
                className="size-5 text-emerald-600"
                aria-hidden="true"
              />
            )}
            <span>{outcome.title}</span>
          </CardTitle>
          <CardDescription>{outcome.description}</CardDescription>
        </CardHeader>

        <CardContent className="space-y-6">
          <Alert variant={outcome.variant}>
            <AlertTitle>
              {outcome.allocationPending
                ? "Allocation Status: Pending follow-up"
                : "Allocation Status: Assigned"}
            </AlertTitle>
            <AlertDescription>
              {outcome.allocationPending ? (
                <p>
                  No providers were assigned yet, and your enquiry remains saved
                  in our system for follow-up allocation.
                </p>
              ) : (
                <div className="space-y-2 pt-1">
                  <p>Assigned service providers:</p>
                  <div className="flex flex-wrap gap-2">
                    {outcome.assignedProviderNames.map((providerName) => (
                      <Badge key={providerName} variant="secondary">
                        {providerName}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </AlertDescription>
          </Alert>

          <dl className="grid gap-4 rounded-lg border bg-secondary/20 p-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium text-muted-foreground">
                Customer Name
              </dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {lead.customerName}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground">
                Mobile Number
              </dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {lead.mobileNumber}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground">
                City
              </dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {lead.city}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground">
                Service
              </dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {lead.service.name}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-muted-foreground">
                Requirement
              </dt>
              <dd className="mt-0.5 whitespace-pre-wrap text-foreground">
                {lead.description}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" onClick={handleReset}>
              Submit Another Enquiry
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Service Enquiry Details</CardTitle>
        <CardDescription>
          Share your contact details and requirement. Once submitted, we
          validate your request and automatically assign it to eligible service
          providers.
        </CardDescription>
      </CardHeader>

      <CardContent>
        {servicesError ? (
          <Alert variant="destructive" role="alert" className="mb-6">
            <AlertTitle className="flex items-center gap-2">
              <AlertCircle className="size-4" aria-hidden="true" />
              Failed to load services
            </AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span>{servicesError}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadServices()}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {formBanner ? (
          <Alert
            variant={formBanner.variant}
            role="alert"
            className="mb-6"
          >
            <AlertTitle>{formBanner.title}</AlertTitle>
            <AlertDescription>{formBanner.message}</AlertDescription>
          </Alert>
        ) : null}

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="customerName" required>
                Customer Name
              </Label>
              <Input
                id="customerName"
                name="customerName"
                autoComplete="name"
                placeholder="e.g., Asha Rao"
                maxLength={150}
                value={values.customerName}
                onChange={(e) =>
                  handleFieldChange("customerName", e.target.value)
                }
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.customerName)}
                aria-describedby={
                  fieldErrors.customerName ? "customerName-error" : undefined
                }
              />
              {fieldErrors.customerName ? (
                <p
                  id="customerName-error"
                  className="text-xs font-medium text-destructive"
                >
                  {fieldErrors.customerName}
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="mobileNumber" required>
                Mobile Number
              </Label>
              <Input
                id="mobileNumber"
                name="mobileNumber"
                type="tel"
                autoComplete="tel"
                placeholder="e.g., +91 98765 43210"
                maxLength={25}
                value={values.mobileNumber}
                onChange={(e) =>
                  handleFieldChange("mobileNumber", e.target.value)
                }
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.mobileNumber)}
                aria-describedby={
                  fieldErrors.mobileNumber
                    ? "mobileNumber-error"
                    : "mobileNumber-hint"
                }
              />
              {fieldErrors.mobileNumber ? (
                <p
                  id="mobileNumber-error"
                  className="text-xs font-medium text-destructive"
                >
                  {fieldErrors.mobileNumber}
                </p>
              ) : (
                <p
                  id="mobileNumber-hint"
                  className="text-xs text-muted-foreground"
                >
                  10 to 15 digits (optional leading +). Formatting is cleaned
                  automatically.
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="city" required>
                City
              </Label>
              <Input
                id="city"
                name="city"
                autoComplete="address-level2"
                placeholder="e.g., Bengaluru"
                maxLength={120}
                value={values.city}
                onChange={(e) => handleFieldChange("city", e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.city)}
                aria-describedby={fieldErrors.city ? "city-error" : undefined}
              />
              {fieldErrors.city ? (
                <p
                  id="city-error"
                  className="text-xs font-medium text-destructive"
                >
                  {fieldErrors.city}
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="serviceSlug" required>
                Service
              </Label>
              <Select
                id="serviceSlug"
                name="serviceSlug"
                value={values.serviceSlug}
                onChange={(e) =>
                  handleFieldChange("serviceSlug", e.target.value)
                }
                disabled={submitting || servicesLoading || services.length === 0}
                aria-invalid={Boolean(fieldErrors.serviceSlug)}
                aria-describedby={
                  fieldErrors.serviceSlug ? "serviceSlug-error" : undefined
                }
              >
                <option value="">
                  {servicesLoading
                    ? "Loading services..."
                    : services.length === 0
                      ? "No active services available"
                      : "Select a service"}
                </option>
                {services.map((service) => (
                  <option key={service.id} value={service.slug}>
                    {service.name}
                  </option>
                ))}
              </Select>
              {fieldErrors.serviceSlug ? (
                <p
                  id="serviceSlug-error"
                  className="text-xs font-medium text-destructive"
                >
                  {fieldErrors.serviceSlug}
                </p>
              ) : null}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="description" required>
                Requirement Description
              </Label>
              <span className="text-xs text-muted-foreground">
                {values.description.length}/2000
              </span>
            </div>
            <Textarea
              id="description"
              name="description"
              rows={4}
              maxLength={2000}
              placeholder="Briefly describe what you need help with..."
              value={values.description}
              onChange={(e) => handleFieldChange("description", e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.description)}
              aria-describedby={
                fieldErrors.description ? "description-error" : undefined
              }
            />
            {fieldErrors.description ? (
              <p
                id="description-error"
                className="text-xs font-medium text-destructive"
              >
                {fieldErrors.description}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Button
              type="submit"
              size="lg"
              disabled={submitting || servicesLoading || services.length === 0}
            >
              {submitting ? (
                <>
                  <Loader2
                    className="size-4 animate-spin"
                    aria-hidden="true"
                  />
                  Submitting...
                </>
              ) : (
                "Submit Enquiry"
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={handleReset}
              disabled={submitting}
            >
              Reset Form
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
