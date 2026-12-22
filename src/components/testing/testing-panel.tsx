"use client";

import { useCallback, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Unlock,
  Webhook,
} from "lucide-react";

import {
  formatCurrencyAmount,
  formatDateTime,
  getAttemptStatusBadgeClass,
  getLeadStatusBadgeClass,
  getPaymentStatusBadgeClass,
  getSubscriptionStatusBadgeClass,
} from "@/components/dashboard/dashboard-utils";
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
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";
import {
  CLEAR_TEST_DATA_CONFIRMATION,
  TEST_TOOL_BURST_COUNTS,
  TEST_TOOL_SERVICE_SLUGS,
  type WebhookSimulationMode,
} from "@/lib/validations/test-tools";
import type { CreateLeadResultDto } from "@/types/lead";
import type {
  ClearTestDataResultDto,
  LeadBurstResultDto,
  TestToolsOverviewDto,
  WebhookSimulateResultDto,
} from "@/types/test-tools";

const SECRET_HEADER = "x-test-tools-secret";

export function TestingPanel() {
  // Secret stays strictly in React component memory — never persisted or logged.
  const [secretInput, setSecretInput] = useState("");
  const [activeSecret, setActiveSecret] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [overview, setOverview] = useState<TestToolsOverviewDto | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Lead burst controls
  const [burstServiceSlug, setBurstServiceSlug] = useState<
    (typeof TEST_TOOL_SERVICE_SLUGS)[number]
  >("service-1");
  const [burstRunningCount, setBurstRunningCount] = useState<number | null>(
    null,
  );
  const [lastBurstResult, setLastBurstResult] =
    useState<LeadBurstResultDto | null>(null);

  // Webhook simulator controls
  const [webhookProviderId, setWebhookProviderId] = useState<string>("");
  const [lastTestEventId, setLastTestEventId] = useState<string>("");
  const [webhookRunningMode, setWebhookRunningMode] =
    useState<WebhookSimulationMode | null>(null);
  const [lastWebhookResult, setLastWebhookResult] =
    useState<WebhookSimulateResultDto | null>(null);

  // Retry control
  const [retryingLeadId, setRetryingLeadId] = useState<string | null>(null);
  const [lastRetryMessage, setLastRetryMessage] = useState<string | null>(null);

  // Safe cleanup controls
  const [confirmClearText, setConfirmClearText] = useState("");
  const [clearing, setClearing] = useState(false);
  const [lastClearResult, setLastClearResult] =
    useState<ClearTestDataResultDto | null>(null);

  const loadOverview = useCallback(async (secret: string) => {
    setLoadingOverview(true);
    setActionError(null);
    try {
      const data = await apiGet<TestToolsOverviewDto>(
        "/api/test-tools/overview",
        {
          headers: { [SECRET_HEADER]: secret },
        },
      );
      setOverview(data);
      setWebhookProviderId((prev) =>
        prev && data.providers.some((p) => p.id === prev)
          ? prev
          : (data.providers[0]?.id ?? ""),
      );
      return true;
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 401) {
        setAuthError("Invalid test tools secret.");
        setActiveSecret(null);
        setOverview(null);
      } else {
        setActionError(
          error instanceof ApiClientError
            ? error.message
            : "Unable to load test tools overview.",
        );
      }
      return false;
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  const handleUnlock = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidate = secretInput.trim();
    if (!candidate) {
      setAuthError("Enter your TEST_TOOLS_SECRET to unlock.");
      return;
    }

    setUnlocking(true);
    setAuthError(null);
    try {
      const data = await apiGet<TestToolsOverviewDto>(
        "/api/test-tools/overview",
        {
          headers: { [SECRET_HEADER]: candidate },
        },
      );
      setActiveSecret(candidate);
      setSecretInput("");
      setOverview(data);
      setWebhookProviderId(data.providers[0]?.id ?? "");
      setActionError(null);
    } catch (error) {
      setAuthError(
        error instanceof ApiClientError
          ? error.message
          : "Unable to verify test tools secret.",
      );
    } finally {
      setUnlocking(false);
    }
  };

  const handleLock = () => {
    setActiveSecret(null);
    setSecretInput("");
    setOverview(null);
    setAuthError(null);
    setActionError(null);
    setLastBurstResult(null);
    setLastWebhookResult(null);
    setLastRetryMessage(null);
    setLastClearResult(null);
    setLastTestEventId("");
    setConfirmClearText("");
  };

  const handleRunBurst = async (count: 1 | 10 | 20) => {
    if (!activeSecret) {
      return;
    }
    setBurstRunningCount(count);
    setActionError(null);
    setLastBurstResult(null);
    try {
      const result = await apiPost<
        LeadBurstResultDto,
        { count: 1 | 10 | 20; serviceSlug: string }
      >(
        "/api/test-tools/leads/burst",
        { count, serviceSlug: burstServiceSlug },
        { headers: { [SECRET_HEADER]: activeSecret } },
      );
      setLastBurstResult(result);
      await loadOverview(activeSecret);
    } catch (error) {
      setActionError(
        error instanceof ApiClientError
          ? error.message
          : "Lead burst failed unexpectedly.",
      );
    } finally {
      setBurstRunningCount(null);
    }
  };

  const handleSimulateWebhook = async (mode: WebhookSimulationMode) => {
    if (!activeSecret) {
      return;
    }
    setWebhookRunningMode(mode);
    setActionError(null);
    setLastWebhookResult(null);
    try {
      const payload: {
        mode: WebhookSimulationMode;
        providerId?: string;
        eventId?: string;
      } = { mode };

      if (mode === "success" || mode === "failed") {
        payload.providerId = webhookProviderId;
      } else if (mode === "duplicate" && lastTestEventId) {
        payload.eventId = lastTestEventId;
      }

      const result = await apiPost<WebhookSimulateResultDto, typeof payload>(
        "/api/test-tools/webhooks/simulate",
        payload,
        { headers: { [SECRET_HEADER]: activeSecret } },
      );
      setLastWebhookResult(result);
      if (mode === "success" || mode === "failed") {
        setLastTestEventId(result.eventId);
      }
      await loadOverview(activeSecret);
    } catch (error) {
      setActionError(
        error instanceof ApiClientError
          ? error.message
          : "Webhook simulation failed.",
      );
    } finally {
      setWebhookRunningMode(null);
    }
  };

  const handleRetryLead = async (leadId: string) => {
    if (!activeSecret) {
      return;
    }
    setRetryingLeadId(leadId);
    setActionError(null);
    setLastRetryMessage(null);
    try {
      const result = await apiPost<CreateLeadResultDto, Record<string, never>>(
        `/api/test-tools/leads/${leadId}/retry`,
        {},
        { headers: { [SECRET_HEADER]: activeSecret } },
      );
      setLastRetryMessage(
        result.lead.status === "ALLOCATED"
          ? `Lead ${leadId.slice(0, 8)} allocated to ${result.assignments.map((a) => a.providerName).join(", ")}.`
          : `Lead ${leadId.slice(0, 8)} retry finished with status ${result.lead.status}.`,
      );
      await loadOverview(activeSecret);
    } catch (error) {
      setActionError(
        error instanceof ApiClientError
          ? error.message
          : "Failed to retry lead allocation.",
      );
    } finally {
      setRetryingLeadId(null);
    }
  };

  const handleClearTestData = async () => {
    if (!activeSecret || confirmClearText !== CLEAR_TEST_DATA_CONFIRMATION) {
      return;
    }
    setClearing(true);
    setActionError(null);
    setLastClearResult(null);
    try {
      const result = await apiPost<
        ClearTestDataResultDto,
        { confirm: string }
      >(
        "/api/test-tools/clear",
        { confirm: CLEAR_TEST_DATA_CONFIRMATION },
        { headers: { [SECRET_HEADER]: activeSecret } },
      );
      setLastClearResult(result);
      setConfirmClearText("");
      setLastTestEventId("");
      await loadOverview(activeSecret);
    } catch (error) {
      setActionError(
        error instanceof ApiClientError
          ? error.message
          : "Failed to clear synthetic test data.",
      );
    } finally {
      setClearing(false);
    }
  };

  if (!activeSecret || !overview) {
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xl">
            <Lock className="size-5" aria-hidden="true" />
            Protected Testing Panel
          </CardTitle>
          <CardDescription>
            Enter the server-configured <code>TEST_TOOLS_SECRET</code> to access
            testing controls. The secret is kept strictly in memory and cleared
            when you lock or leave this page.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {authError ? (
            <Alert variant="destructive" role="alert" className="mb-4">
              <AlertDescription>{authError}</AlertDescription>
            </Alert>
          ) : null}

          <form onSubmit={handleUnlock} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="test-tools-secret" required>
                Access Secret
              </Label>
              <Input
                id="test-tools-secret"
                type="password"
                autoComplete="off"
                placeholder="Enter TEST_TOOLS_SECRET"
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
                disabled={unlocking}
              />
            </div>

            <Button type="submit" disabled={unlocking} className="w-full">
              {unlocking ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Verifying...
                </>
              ) : (
                <>
                  <Unlock className="size-4" aria-hidden="true" />
                  Unlock Testing Panel
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>
    );
  }

  const mutationsAllowed = overview.mutationSafety.allowed;

  return (
    <div className="space-y-8">
      {/* Control bar */}
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-800">
            Unlocked (in memory)
          </Badge>
          <span>Last snapshot: {formatDateTime(overview.generatedAt)}</span>
          <span>
            Synthetic records: {overview.syntheticCounts.leads} lead(s),{" "}
            {overview.syntheticCounts.paymentEvents} event(s)
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadOverview(activeSecret)}
            disabled={loadingOverview}
          >
            <RefreshCw
              className={`size-3.5 ${loadingOverview ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleLock}
          >
            <Lock className="size-3.5" aria-hidden="true" />
            Lock Panel
          </Button>
        </div>
      </div>

      {/* Database safety banner */}
      {!mutationsAllowed ? (
        <Alert variant="warning" role="alert">
          <AlertTitle className="flex items-center gap-2">
            <ShieldAlert className="size-4" aria-hidden="true" />
            Read-only mode — database mutations blocked
          </AlertTitle>
          <AlertDescription>
            {overview.mutationSafety.reason ??
              "Mutating test actions are blocked for safety."}
          </AlertDescription>
        </Alert>
      ) : (
        <Alert variant="warning">
          <AlertTitle className="flex items-center gap-2">
            <AlertTriangle className="size-4" aria-hidden="true" />
            Real allocation engine warning
          </AlertTitle>
          <AlertDescription>
            Lead bursts execute through the real <code>createAndAllocateLead()</code>{" "}
            pipeline. They consume provider monthly quotas and advance persistent
            service <code>rotation_index</code> values.
          </AlertDescription>
        </Alert>
      )}

      {actionError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}

      {/* Actions row: Lead bursts + Webhook simulations */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Play className="size-4" aria-hidden="true" />
              Concurrent Lead Burst
            </CardTitle>
            <CardDescription>
              Generate 1, 10, or 20 synthetic <code>[TEST-TOOL]</code> leads
              simultaneously with reserved <code>+99</code> numbers.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="burst-service">Target Service</Label>
              <Select
                id="burst-service"
                value={burstServiceSlug}
                onChange={(e) =>
                  setBurstServiceSlug(
                    e.target.value as (typeof TEST_TOOL_SERVICE_SLUGS)[number],
                  )
                }
                disabled={burstRunningCount !== null || !mutationsAllowed}
              >
                <option value="service-1">Service 1</option>
                <option value="service-2">Service 2</option>
                <option value="service-3">Service 3</option>
              </Select>
            </div>

            <div className="flex flex-wrap gap-2">
              {TEST_TOOL_BURST_COUNTS.map((count) => (
                <Button
                  key={count}
                  type="button"
                  disabled={burstRunningCount !== null || !mutationsAllowed}
                  onClick={() => void handleRunBurst(count)}
                >
                  {burstRunningCount === count ? (
                    <>
                      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                      Running {count}...
                    </>
                  ) : (
                    `Generate ${count} Lead${count === 1 ? "" : "s"}`
                  )}
                </Button>
              ))}
            </div>

            {lastBurstResult ? (
              <div className="space-y-2 rounded-lg border bg-secondary/20 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-foreground">
                  <span>
                    Run <code>{lastBurstResult.runId}</code> ({lastBurstResult.serviceSlug})
                  </span>
                  <span>{lastBurstResult.durationMs}ms</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-800">
                    Allocated: {lastBurstResult.allocatedCount}
                  </Badge>
                  <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-900">
                    Business Failed: {lastBurstResult.failedBusinessCount}
                  </Badge>
                  <Badge variant="outline">
                    Conflicts: {lastBurstResult.conflictCount}
                  </Badge>
                  <Badge variant="outline">
                    Infra Errors: {lastBurstResult.infraErrorCount}
                  </Badge>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Webhook className="size-4" aria-hidden="true" />
              Payment Webhook Simulator
            </CardTitle>
            <CardDescription>
              Signs and dispatches events server-side through the real webhook
              verification handler. Secrets and signatures are never returned.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="webhook-provider">Provider</Label>
              <Select
                id="webhook-provider"
                value={webhookProviderId}
                onChange={(e) => setWebhookProviderId(e.target.value)}
                disabled={webhookRunningMode !== null || !mutationsAllowed}
              >
                {overview.providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.currentMonthQuota.usedCount}/
                    {p.currentMonthQuota.quotaLimit})
                  </option>
                ))}
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                disabled={
                  webhookRunningMode !== null ||
                  !mutationsAllowed ||
                  !webhookProviderId
                }
                onClick={() => void handleSimulateWebhook("success")}
              >
                {webhookRunningMode === "success" ? "Sending..." : "Success"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={
                  webhookRunningMode !== null ||
                  !mutationsAllowed ||
                  !webhookProviderId
                }
                onClick={() => void handleSimulateWebhook("failed")}
              >
                {webhookRunningMode === "failed" ? "Sending..." : "Failed"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={webhookRunningMode !== null || !mutationsAllowed}
                onClick={() => void handleSimulateWebhook("duplicate")}
              >
                {webhookRunningMode === "duplicate"
                  ? "Replaying..."
                  : "Duplicate Replay"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={webhookRunningMode !== null || !mutationsAllowed}
                onClick={() => void handleSimulateWebhook("invalid_signature")}
              >
                {webhookRunningMode === "invalid_signature"
                  ? "Testing..."
                  : "Invalid Signature"}
              </Button>
            </div>

            {lastWebhookResult ? (
              <div className="space-y-1.5 rounded-lg border bg-secondary/20 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {lastWebhookResult.mode} &rarr; HTTP {lastWebhookResult.httpStatus}
                  </span>
                  <Badge variant="outline">{lastWebhookResult.outcome}</Badge>
                </div>
                <p className="text-muted-foreground">{lastWebhookResult.message}</p>
                <p className="text-muted-foreground">
                  Event: <code>{lastWebhookResult.eventId}</code>
                  {lastWebhookResult.quotaReset ? " · Quota reset to 0" : ""}
                </p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {/* Quotas + Allocation States */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Provider Quotas</CardTitle>
            <CardDescription>Current UTC month usage and limits.</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full min-w-[460px] text-left text-xs">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">Provider</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Month</th>
                  <th className="py-2 pr-3 text-right">Used</th>
                  <th className="py-2 pr-3 text-right">Limit</th>
                  <th className="py-2 text-right">Remaining</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {overview.providers.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 pr-3 font-medium text-foreground">
                      {p.name}
                    </td>
                    <td className="py-2 pr-3">
                      <Badge variant="outline">
                        {p.isActive ? "Active" : "Inactive"}
                      </Badge>
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground">
                      {p.currentMonthQuota.month}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {p.currentMonthQuota.usedCount}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {p.currentMonthQuota.quotaLimit}
                    </td>
                    <td className="py-2 text-right font-medium">
                      {p.currentMonthQuota.remaining}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Allocation States</CardTitle>
            <CardDescription>Persistent round-robin rotation indexes.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {overview.allocationStates.map((state) => (
              <div
                key={state.id}
                className="flex items-center justify-between rounded-md border px-3 py-2 text-xs"
              >
                <div>
                  <p className="font-medium text-foreground">
                    {state.serviceName}
                  </p>
                  <p className="text-muted-foreground">
                    <code>{state.serviceSlug}</code>
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-base font-semibold text-foreground">
                    {state.rotationIndex}
                  </p>
                  <p className="text-[11px] text-muted-foreground">index</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Pending / Failed Leads with Protected Retry */}
      <Card>
        <CardHeader>
          <CardTitle>
            Pending &amp; Failed Leads ({overview.pendingOrFailedLeads.length})
          </CardTitle>
          <CardDescription>
            Protected retry executes the existing <code>retryLeadAllocation()</code>{" "}
            engine.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {lastRetryMessage ? (
            <Alert variant="success">
              <AlertDescription className="flex items-center gap-2">
                <CheckCircle2 className="size-4" aria-hidden="true" />
                {lastRetryMessage}
              </AlertDescription>
            </Alert>
          ) : null}

          {overview.pendingOrFailedLeads.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No pending or failed leads.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead className="border-b bg-secondary/40 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Service</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Failure Reason</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {overview.pendingOrFailedLeads.map((lead) => (
                    <tr key={lead.id}>
                      <td className="px-3 py-2">
                        <p className="font-medium text-foreground">
                          {lead.customerName}
                        </p>
                        <p className="text-muted-foreground">
                          {lead.mobileNumber}
                          {lead.isSyntheticTestLead ? " · synthetic" : ""}
                        </p>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {lead.serviceName}
                      </td>
                      <td className="px-3 py-2">
                        <Badge
                          variant="outline"
                          className={getLeadStatusBadgeClass(lead.status)}
                        >
                          {lead.status}
                        </Badge>
                      </td>
                      <td className="max-w-xs truncate px-3 py-2 text-muted-foreground">
                        {lead.allocationFailureReason ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={
                            !mutationsAllowed || retryingLeadId === lead.id
                          }
                          onClick={() => void handleRetryLead(lead.id)}
                        >
                          <RotateCcw className="size-3.5" aria-hidden="true" />
                          {retryingLeadId === lead.id ? "Retrying..." : "Retry"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Attempts + Payment Events */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Recent Allocation Attempts</CardTitle>
            <CardDescription>Latest 25 attempts across all leads.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {overview.recentAttempts.length === 0 ? (
              <p className="text-xs text-muted-foreground">No attempts yet.</p>
            ) : (
              overview.recentAttempts.map((attempt) => (
                <div
                  key={attempt.id}
                  className="space-y-1 rounded-md border px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">
                      {attempt.customerName} ({attempt.serviceSlug})
                    </span>
                    <Badge
                      variant="outline"
                      className={getAttemptStatusBadgeClass(attempt.status)}
                    >
                      {attempt.status}
                    </Badge>
                  </div>
                  <p className="text-muted-foreground">
                    {formatDateTime(attempt.attemptedAt)}
                  </p>
                  {attempt.failureReason ? (
                    <p className="text-destructive">{attempt.failureReason}</p>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent Payment Events</CardTitle>
            <CardDescription>Sanitized webhook event history.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {overview.recentPaymentEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground">No payment events yet.</p>
            ) : (
              overview.recentPaymentEvents.map((event) => (
                <div
                  key={event.id}
                  className="space-y-1 rounded-md border px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code className="truncate text-[11px] font-medium text-foreground">
                      {event.eventId}
                    </code>
                    <Badge variant="outline">{event.processingStatus}</Badge>
                  </div>
                  <p className="text-muted-foreground">
                    {event.eventType}
                    {event.amount && event.currency
                      ? ` · ${formatCurrencyAmount(event.amount, event.currency)}`
                      : ""}
                    {event.isSyntheticEvent ? " · synthetic" : ""}
                  </p>
                  {event.errorMessage ? (
                    <p className="text-destructive">{event.errorMessage}</p>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Subscriptions */}
      <Card>
        <CardHeader>
          <CardTitle>Recent Subscriptions</CardTitle>
          <CardDescription>Latest 20 provider subscription records.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {overview.recentSubscriptions.length === 0 ? (
            <p className="text-xs text-muted-foreground">No subscriptions yet.</p>
          ) : (
            <table className="w-full min-w-[540px] text-left text-xs">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">Provider</th>
                  <th className="py-2 pr-3">Subscription</th>
                  <th className="py-2 pr-3">Payment</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {overview.recentSubscriptions.map((sub) => (
                  <tr key={sub.id}>
                    <td className="py-2 pr-3 font-medium text-foreground">
                      {sub.providerName}
                    </td>
                    <td className="py-2 pr-3">
                      <Badge
                        variant="outline"
                        className={getSubscriptionStatusBadgeClass(sub.status)}
                      >
                        {sub.status}
                      </Badge>
                    </td>
                    <td className="py-2 pr-3">
                      {sub.latestPaymentStatus ? (
                        <Badge
                          variant="outline"
                          className={getPaymentStatusBadgeClass(
                            sub.latestPaymentStatus,
                          )}
                        >
                          {sub.latestPaymentStatus}
                        </Badge>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground">
                      {sub.latestPaymentAmount && sub.latestPaymentCurrency
                        ? formatCurrencyAmount(
                            sub.latestPaymentAmount,
                            sub.latestPaymentCurrency,
                          )
                        : "—"}
                    </td>
                    <td className="py-2 text-muted-foreground">
                      {formatDateTime(sub.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* Safe Cleanup */}
      <Card className="border-destructive/30">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <Trash2 className="size-4" aria-hidden="true" />
            Safe Synthetic Test Cleanup
          </CardTitle>
          <CardDescription>
            Deletes only leads matching all three synthetic markers (
            <code>[TEST-TOOL] </code> name, <code>+99</code> phone prefix,{" "}
            <code>[TEST-TOOL] </code> description) and isolated{" "}
            <code>evt_testtool_*</code> events. Real customer data, providers,
            services, allocation states, subscriptions, and payments are never
            deleted.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-2">
              <Label htmlFor="clear-confirm">
                Type <code>{CLEAR_TEST_DATA_CONFIRMATION}</code> to confirm
              </Label>
              <Input
                id="clear-confirm"
                placeholder={CLEAR_TEST_DATA_CONFIRMATION}
                value={confirmClearText}
                onChange={(e) => setConfirmClearText(e.target.value)}
                disabled={clearing || !mutationsAllowed}
              />
            </div>
            <Button
              type="button"
              variant="destructive"
              disabled={
                clearing ||
                !mutationsAllowed ||
                confirmClearText !== CLEAR_TEST_DATA_CONFIRMATION
              }
              onClick={() => void handleClearTestData()}
            >
              {clearing ? "Clearing..." : "Clear Synthetic Data"}
            </Button>
          </div>

          {lastClearResult ? (
            <div className="space-y-2 rounded-lg border bg-secondary/20 p-3 text-xs">
              <p className="font-semibold text-foreground">
                Cleanup completed: {lastClearResult.deleted.leads} lead(s),{" "}
                {lastClearResult.deleted.leadAssignments} assignment(s),{" "}
                {lastClearResult.deleted.allocationAttempts} attempt(s),{" "}
                {lastClearResult.deleted.notifications} notification(s),{" "}
                {lastClearResult.deleted.paymentEvents} payment event(s) deleted.
              </p>
              <p className="text-muted-foreground">
                Quotas adjusted: {lastClearResult.quotasAdjusted.length} ·
                Skipped (possible reset): {lastClearResult.quotasSkipped.length}
              </p>
              <p className="text-muted-foreground">{lastClearResult.note}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
