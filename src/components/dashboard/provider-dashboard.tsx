"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Inbox,
  Loader2,
  Lock,
  PauseCircle,
  RefreshCw,
  Search,
  Unlock,
  Users,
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
import type { LeadStatus } from "@/generated/prisma/client";
import {
  ApiClientError,
  apiGet,
  apiGetPaginated,
  isAbortError,
} from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type {
  LeadDetailDto,
  LeadDto,
  PaginatedResponse,
} from "@/types/lead";
import type {
  ProviderDetailDto,
  ProviderDto,
  ProviderQuotaDto,
} from "@/types/provider";
import type { SubscriptionDto } from "@/types/subscription";

import {
  calculateQuotaPercent,
  formatCurrencyAmount,
  formatDateTime,
  getAttemptStatusBadgeClass,
  getLeadStatusBadgeClass,
  getLeadStatusLabel,
  getPaymentStatusBadgeClass,
  getQuotaBarColorClass,
  getSubscriptionStatusBadgeClass,
} from "./dashboard-utils";
import { usePolling } from "./use-polling";

const POLL_INTERVAL_MS = 5_000;
const LEADS_PAGE_SIZE = 10;
const ADMIN_SECRET_HEADER = "x-admin-secret";

type StatusFilterValue = "ALL" | LeadStatus;

export function ProviderDashboard() {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Admin secret stays strictly in React memory — never persisted in storage, cookies, or URLs.
  const [secretInput, setSecretInput] = useState("");
  const [activeSecret, setActiveSecret] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Overview state (all providers)
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  // Selected provider state
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(
    null,
  );
  const [selectedProviderDetail, setSelectedProviderDetail] =
    useState<ProviderDetailDto | null>(null);
  const [quotas, setQuotas] = useState<ProviderQuotaDto[]>([]);
  const [latestSubscription, setLatestSubscription] =
    useState<SubscriptionDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Provider leads state
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>("ALL");
  const [page, setPage] = useState(1);
  const [leadsResponse, setLeadsResponse] =
    useState<PaginatedResponse<LeadDto> | null>(null);
  const [leadsLoading, setLeadsLoading] = useState(false);
  const [leadsError, setLeadsError] = useState<string | null>(null);

  // Selected lead detail state
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [selectedLeadDetail, setSelectedLeadDetail] =
    useState<LeadDetailDto | null>(null);
  const [leadDetailLoading, setLeadDetailLoading] = useState(false);
  const [leadDetailError, setLeadDetailError] = useState<string | null>(null);

  // Debounce search text cleanly and reset to page 1 on filter change.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Keep refs to current selection/filters so polling callback always sees latest values.
  const activeSecretRef = useRef(activeSecret);
  const selectedProviderIdRef = useRef(selectedProviderId);
  const selectedLeadIdRef = useRef(selectedLeadId);
  const filterRef = useRef({ debouncedSearch, statusFilter, page });

  useEffect(() => {
    activeSecretRef.current = activeSecret;
  }, [activeSecret]);

  useEffect(() => {
    selectedProviderIdRef.current = selectedProviderId;
  }, [selectedProviderId]);

  useEffect(() => {
    selectedLeadIdRef.current = selectedLeadId;
  }, [selectedLeadId]);

  useEffect(() => {
    filterRef.current = { debouncedSearch, statusFilter, page };
  }, [debouncedSearch, statusFilter, page]);

  const handleLock = useCallback((message?: string) => {
    setActiveSecret(null);
    activeSecretRef.current = null;
    setSecretInput("");
    setProviders([]);
    setProvidersLoading(false);
    setProvidersError(null);
    setLastUpdatedAt(null);
    setSelectedProviderId(null);
    setSelectedProviderDetail(null);
    setQuotas([]);
    setLatestSubscription(null);
    setDetailLoading(false);
    setDetailError(null);
    setSearchInput("");
    setDebouncedSearch("");
    setStatusFilter("ALL");
    setPage(1);
    setLeadsResponse(null);
    setLeadsLoading(false);
    setLeadsError(null);
    setSelectedLeadId(null);
    setSelectedLeadDetail(null);
    setLeadDetailLoading(false);
    setLeadDetailError(null);
    setAuthError(message ?? null);
  }, []);

  const fetchProviders = useCallback(async (secret: string, signal: AbortSignal) => {
    const result = await apiGetPaginated<PaginatedResponse<ProviderDto>>(
      "/api/providers?page=1&limit=50&sortBy=name&sortOrder=asc",
      {
        signal,
        headers: { [ADMIN_SECRET_HEADER]: secret },
      },
    );
    if (!mountedRef.current || signal.aborted) {
      return;
    }
    setProviders(result.data);
    setProvidersError(null);
    setLastUpdatedAt(new Date().toISOString());

    setSelectedProviderId((prev) => {
      if (prev && result.data.some((p) => p.id === prev)) {
        return prev;
      }
      return result.data[0]?.id ?? null;
    });
  }, []);

  const fetchProviderContext = useCallback(
    async (
      secret: string,
      providerId: string,
      filters: { debouncedSearch: string; statusFilter: StatusFilterValue; page: number },
      signal: AbortSignal,
    ) => {
      const leadParams = new URLSearchParams({
        providerId,
        page: String(filters.page),
        limit: String(LEADS_PAGE_SIZE),
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      if (filters.statusFilter !== "ALL") {
        leadParams.set("status", filters.statusFilter);
      }
      if (filters.debouncedSearch) {
        leadParams.set("search", filters.debouncedSearch);
      }

      const requestOptions = {
        signal,
        headers: { [ADMIN_SECRET_HEADER]: secret },
      };

      const [detail, quotaList, subscriptions, leads] = await Promise.all([
        apiGet<ProviderDetailDto>(`/api/providers/${providerId}`, requestOptions),
        apiGet<ProviderQuotaDto[]>(
          `/api/providers/${providerId}/quotas?limit=6`,
          requestOptions,
        ),
        apiGetPaginated<PaginatedResponse<SubscriptionDto>>(
          `/api/providers/${providerId}/subscriptions?page=1&limit=1`,
          requestOptions,
        ),
        apiGetPaginated<PaginatedResponse<LeadDto>>(
          `/api/leads?${leadParams.toString()}`,
          requestOptions,
        ),
      ]);

      if (!mountedRef.current || signal.aborted) {
        return;
      }

      setSelectedProviderDetail(detail);
      setQuotas(quotaList);
      setLatestSubscription(subscriptions.data[0] ?? null);
      setLeadsResponse(leads);
      setDetailError(null);
      setLeadsError(null);
    },
    [],
  );

  const fetchLeadDetail = useCallback(
    async (secret: string, leadId: string, signal: AbortSignal) => {
      const lead = await apiGet<LeadDetailDto>(`/api/leads/${leadId}`, {
        signal,
        headers: { [ADMIN_SECRET_HEADER]: secret },
      });
      if (!mountedRef.current || signal.aborted) {
        return;
      }
      setSelectedLeadDetail(lead);
      setLeadDetailError(null);
    },
    [],
  );

  const handleUnlock = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidate = secretInput.trim();
    if (!candidate) {
      setAuthError("Enter the admin secret to unlock the dashboard.");
      return;
    }

    setUnlocking(true);
    setAuthError(null);
    try {
      const controller = new AbortController();
      const result = await apiGetPaginated<PaginatedResponse<ProviderDto>>(
        "/api/providers?page=1&limit=50&sortBy=name&sortOrder=asc",
        {
          signal: controller.signal,
          headers: { [ADMIN_SECRET_HEADER]: candidate },
        },
      );
      if (!mountedRef.current) {
        return;
      }
      activeSecretRef.current = candidate;
      setActiveSecret(candidate);
      setSecretInput("");
      setProviders(result.data);
      setProvidersLoading(false);
      setProvidersError(null);
      setLastUpdatedAt(new Date().toISOString());
      setSelectedProviderId(result.data[0]?.id ?? null);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setAuthError(
        error instanceof ApiClientError
          ? error.message
          : "Unable to verify admin secret.",
      );
    } finally {
      if (mountedRef.current) {
        setUnlocking(false);
      }
    }
  };

  // Unified polling task: refreshes overview + currently selected provider/lead.
  // Never erases previously loaded data when a transient poll fails, and locks on 401.
  const runDashboardPoll = useCallback(
    async (signal: AbortSignal) => {
      const secret = activeSecretRef.current;
      if (!secret) {
        return;
      }

      try {
        await fetchProviders(secret, signal);
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 401) {
          handleLock("Invalid admin secret. Dashboard has been locked.");
          return;
        }
        if (!isAbortError(error) && mountedRef.current) {
          setProvidersError(
            error instanceof ApiClientError
              ? error.message
              : "Failed to refresh providers.",
          );
        }
      } finally {
        if (mountedRef.current && !signal.aborted) {
          setProvidersLoading(false);
        }
      }

      const providerId = selectedProviderIdRef.current;
      if (providerId && !signal.aborted) {
        try {
          await fetchProviderContext(secret, providerId, filterRef.current, signal);
        } catch (error) {
          if (error instanceof ApiClientError && error.status === 401) {
            handleLock("Invalid admin secret. Dashboard has been locked.");
            return;
          }
          if (!isAbortError(error) && mountedRef.current) {
            setDetailError(
              error instanceof ApiClientError
                ? error.message
                : "Failed to refresh provider details.",
            );
          }
        }
      }

      const leadId = selectedLeadIdRef.current;
      if (leadId && !signal.aborted) {
        try {
          await fetchLeadDetail(secret, leadId, signal);
        } catch (error) {
          if (error instanceof ApiClientError && error.status === 401) {
            handleLock("Invalid admin secret. Dashboard has been locked.");
            return;
          }
          if (!isAbortError(error) && mountedRef.current) {
            setLeadDetailError(
              error instanceof ApiClientError
                ? error.message
                : "Failed to refresh lead details.",
            );
          }
        }
      }
    },
    [fetchProviders, fetchProviderContext, fetchLeadDetail, handleLock],
  );

  const { isRefreshing, isPausedByVisibility, refresh } = usePolling({
    intervalMs: POLL_INTERVAL_MS,
    enabled: activeSecret !== null,
    onPoll: runDashboardPoll,
  });

  // Immediately fetch selected provider context when provider or lead filters change.
  useEffect(() => {
    if (!activeSecret || !selectedProviderId) {
      return;
    }

    const controller = new AbortController();

    fetchProviderContext(
      activeSecret,
      selectedProviderId,
      { debouncedSearch, statusFilter, page },
      controller.signal,
    )
      .catch((error) => {
        if (error instanceof ApiClientError && error.status === 401) {
          handleLock("Invalid admin secret. Dashboard has been locked.");
          return;
        }
        if (!isAbortError(error) && mountedRef.current) {
          const message =
            error instanceof ApiClientError
              ? error.message
              : "Unable to load provider details.";
          setDetailError(message);
          setLeadsError(message);
        }
      })
      .finally(() => {
        if (mountedRef.current && !controller.signal.aborted) {
          setDetailLoading(false);
          setLeadsLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    activeSecret,
    selectedProviderId,
    debouncedSearch,
    statusFilter,
    page,
    fetchProviderContext,
    handleLock,
  ]);

  // Immediately fetch lead details when a lead is selected.
  useEffect(() => {
    if (!activeSecret || !selectedLeadId) {
      return;
    }

    const controller = new AbortController();

    fetchLeadDetail(activeSecret, selectedLeadId, controller.signal)
      .catch((error) => {
        if (error instanceof ApiClientError && error.status === 401) {
          handleLock("Invalid admin secret. Dashboard has been locked.");
          return;
        }
        if (!isAbortError(error) && mountedRef.current) {
          setLeadDetailError(
            error instanceof ApiClientError
              ? error.message
              : "Unable to load lead details.",
          );
        }
      })
      .finally(() => {
        if (mountedRef.current && !controller.signal.aborted) {
          setLeadDetailLoading(false);
        }
      });

    return () => controller.abort();
  }, [activeSecret, selectedLeadId, fetchLeadDetail, handleLock]);

  const handleSelectLead = (leadId: string) => {
    if (leadId === selectedLeadId) {
      return;
    }
    setSelectedLeadId(leadId);
    setLeadDetailLoading(true);
    setLeadDetailError(null);
  };

  const handleCloseLeadDetail = () => {
    setSelectedLeadId(null);
    setSelectedLeadDetail(null);
    setLeadDetailError(null);
    setLeadDetailLoading(false);
  };

  const handleSelectProvider = (providerId: string) => {
    if (providerId === selectedProviderId) {
      return;
    }
    setSelectedProviderId(providerId);
    setDetailLoading(true);
    setLeadsLoading(true);
    setSelectedProviderDetail(null);
    setQuotas([]);
    setLatestSubscription(null);
    setLeadsResponse(null);
    setDetailError(null);
    setLeadsError(null);
    setSearchInput("");
    setDebouncedSearch("");
    setStatusFilter("ALL");
    setPage(1);
    handleCloseLeadDetail();
  };

  const activeCount = providers.filter((p) => p.isActive).length;
  const totalQuotaUsed = providers.reduce(
    (sum, p) => sum + p.currentMonthQuota.usedCount,
    0,
  );
  const totalQuotaLimit = providers.reduce(
    (sum, p) => sum + p.currentMonthQuota.quotaLimit,
    0,
  );

  const selectedProviderSummary =
    providers.find((p) => p.id === selectedProviderId) ?? null;
  const displayedProvider = selectedProviderDetail ?? selectedProviderSummary;
  const leads = leadsResponse?.data ?? [];
  const pagination = leadsResponse?.pagination ?? {
    page,
    limit: LEADS_PAGE_SIZE,
    total: 0,
    totalPages: 0,
  };

  if (!activeSecret) {
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
            Unlock Provider Dashboard
          </CardTitle>
          <CardDescription>
            Enter the server-configured <code>ADMIN_API_SECRET</code> to view
            providers, quotas, subscriptions, and assigned leads. The secret is
            kept only in React memory and is never saved to browser storage,
            cookies, or URLs.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleUnlock} className="space-y-4">
            {authError ? (
              <Alert variant="destructive">
                <AlertTitle>Authentication Failed</AlertTitle>
                <AlertDescription>{authError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="dashboard-admin-secret">Admin Secret</Label>
              <Input
                id="dashboard-admin-secret"
                type="password"
                autoComplete="off"
                placeholder="Enter ADMIN_API_SECRET"
                value={secretInput}
                onChange={(event) => setSecretInput(event.target.value)}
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
                  Unlock Dashboard
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-8">
      {/* Live status & manual refresh bar */}
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <Badge variant="outline" className="gap-1.5 font-normal">
            {isPausedByVisibility ? (
              <>
                <PauseCircle className="size-3.5 text-amber-600" aria-hidden="true" />
                Auto-refresh paused (tab hidden)
              </>
            ) : (
              <>
                <span
                  className="size-2 rounded-full bg-emerald-500"
                  aria-hidden="true"
                />
                Live polling every 5s
              </>
            )}
          </Badge>
          {lastUpdatedAt ? (
            <span className="text-xs">
              Last updated: {formatDateTime(lastUpdatedAt)}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refresh()}
            disabled={isRefreshing}
          >
            <RefreshCw
              className={cn("size-3.5", isRefreshing && "animate-spin")}
              aria-hidden="true"
            />
            {isRefreshing ? "Refreshing..." : "Refresh Now"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleLock()}
          >
            <Lock className="size-3.5" aria-hidden="true" />
            Lock Dashboard
          </Button>
        </div>
      </div>

      {/* Summary metrics */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="gap-1 p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Active Providers
          </p>
          <p className="text-2xl font-semibold tracking-tight text-foreground">
            {providersLoading ? "—" : `${activeCount} / ${providers.length}`}
          </p>
        </Card>
        <Card className="gap-1 p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Current Month Leads Used
          </p>
          <p className="text-2xl font-semibold tracking-tight text-foreground">
            {providersLoading ? "—" : `${totalQuotaUsed} / ${totalQuotaLimit}`}
          </p>
        </Card>
        <Card className="gap-1 p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Remaining Capacity
          </p>
          <p className="text-2xl font-semibold tracking-tight text-foreground">
            {providersLoading
              ? "—"
              : Math.max(0, totalQuotaLimit - totalQuotaUsed)}
          </p>
        </Card>
      </div>

      {providersError ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle className="flex items-center gap-2">
            <AlertCircle className="size-4" aria-hidden="true" />
            Unable to refresh provider overview
          </AlertTitle>
          <AlertDescription>
            {providersError}
            {providers.length > 0
              ? " Showing last successfully loaded data."
              : ""}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Provider Overview Grid */}
      <section aria-labelledby="providers-overview-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2
            id="providers-overview-heading"
            className="flex items-center gap-2 text-lg font-semibold tracking-tight text-foreground"
          >
            <Users className="size-4" aria-hidden="true" />
            Service Providers
          </h2>
          <span className="text-xs text-muted-foreground">
            Select a provider to inspect quotas, subscription status, and leads
          </span>
        </div>

        {providersLoading && providers.length === 0 ? (
          <Card className="flex-row items-center justify-center gap-2 py-12 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            <span>Loading providers...</span>
          </Card>
        ) : providers.length === 0 ? (
          <Card className="items-center justify-center gap-2 py-12 text-center">
            <Inbox className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">
              No providers found
            </p>
            <p className="text-xs text-muted-foreground">
              Seeded providers will appear here once available in the database.
            </p>
          </Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {providers.map((provider) => {
              const isSelected = provider.id === selectedProviderId;
              const quota = provider.currentMonthQuota;
              const percent = calculateQuotaPercent(
                quota.usedCount,
                quota.quotaLimit,
              );

              return (
                <button
                  key={provider.id}
                  type="button"
                  onClick={() => handleSelectProvider(provider.id)}
                  aria-pressed={isSelected}
                  className={cn(
                    "flex flex-col gap-3 rounded-xl border bg-card p-4 text-left shadow-xs transition-all hover:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isSelected && "border-primary ring-1 ring-primary",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-foreground">
                        {provider.name}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {provider.email ?? "No email"}
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn(
                        "shrink-0",
                        provider.isActive
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : "border-border bg-muted text-muted-foreground",
                      )}
                    >
                      {provider.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </div>

                  {/* Services & Roles */}
                  <div className="flex flex-wrap gap-1.5">
                    {provider.services.length === 0 ? (
                      <span className="text-xs text-muted-foreground">
                        No services mapped
                      </span>
                    ) : (
                      provider.services.map((service) => (
                        <Badge
                          key={service.serviceId}
                          variant="secondary"
                          className="text-[11px] font-normal"
                        >
                          {service.serviceName}: {service.role}
                        </Badge>
                      ))
                    )}
                  </div>

                  {/* Monthly Quota Progress */}
                  <div className="mt-auto space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">
                        Quota ({quota.month})
                      </span>
                      <span className="font-medium text-foreground">
                        {quota.usedCount} / {quota.quotaLimit}
                      </span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full bg-secondary"
                      role="progressbar"
                      aria-valuenow={quota.usedCount}
                      aria-valuemin={0}
                      aria-valuemax={quota.quotaLimit}
                      aria-label={`${provider.name} monthly quota usage`}
                    >
                      <div
                        className={cn(
                          "h-full rounded-full transition-all",
                          getQuotaBarColorClass(percent),
                        )}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {quota.remaining} remaining
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Selected Provider Detail + Leads */}
      {displayedProvider ? (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left: Provider Details & Subscription */}
          <div className="space-y-6 lg:col-span-4">
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle>{displayedProvider.name}</CardTitle>
                    <CardDescription>
                      {displayedProvider.email ?? "No email configured"}
                    </CardDescription>
                  </div>
                  <Badge
                    variant="outline"
                    className={
                      displayedProvider.isActive
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-border bg-muted text-muted-foreground"
                    }
                  >
                    {displayedProvider.isActive ? "Active" : "Inactive"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {detailError ? (
                  <Alert variant="destructive" role="alert">
                    <AlertDescription>{detailError}</AlertDescription>
                  </Alert>
                ) : null}

                <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-secondary/20 p-3 text-xs">
                  <div>
                    <dt className="text-muted-foreground">Current Limit</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-foreground">
                      {displayedProvider.currentMonthQuota.quotaLimit}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Used / Remaining</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-foreground">
                      {displayedProvider.currentMonthQuota.usedCount} /{" "}
                      {displayedProvider.currentMonthQuota.remaining}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Default Quota</dt>
                    <dd className="mt-0.5 font-medium text-foreground">
                      {displayedProvider.monthlyQuota} / month
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Quota Month (UTC)</dt>
                    <dd className="mt-0.5 font-medium text-foreground">
                      {displayedProvider.currentMonthQuota.month}
                    </dd>
                  </div>
                </dl>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">
                    Service Assignments &amp; Roles
                  </p>
                  <div className="space-y-2">
                    {displayedProvider.services.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        No services assigned.
                      </p>
                    ) : (
                      displayedProvider.services.map((service) => (
                        <div
                          key={service.serviceId}
                          className="flex items-center justify-between rounded-md border px-3 py-2 text-xs"
                        >
                          <span className="font-medium text-foreground">
                            {service.serviceName}
                          </span>
                          <Badge variant="outline">{service.role}</Badge>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {quotas.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-muted-foreground">
                      Recent Quota History
                    </p>
                    <div className="space-y-1.5">
                      {quotas.map((q) => (
                        <div
                          key={q.id}
                          className="flex items-center justify-between rounded-md bg-secondary/40 px-3 py-1.5 text-xs"
                        >
                          <span className="font-medium text-foreground">
                            {q.month}
                          </span>
                          <span className="text-muted-foreground">
                            {q.usedCount} / {q.quotaLimit} used ({q.remaining}{" "}
                            left)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </CardContent>
            </Card>

            {/* Subscription Summary (Read-Only) */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <CreditCard className="size-4" aria-hidden="true" />
                  Latest Subscription
                </CardTitle>
                <CardDescription>
                  Read-only subscription and payment status overview.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {detailLoading && !latestSubscription ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    Loading subscription...
                  </div>
                ) : !latestSubscription ? (
                  <p className="text-sm text-muted-foreground">
                    No subscription records found for this provider.
                  </p>
                ) : (
                  <div className="space-y-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">
                        Subscription Status
                      </span>
                      <Badge
                        variant="outline"
                        className={getSubscriptionStatusBadgeClass(
                          latestSubscription.status,
                        )}
                      >
                        {latestSubscription.status}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Period Start</span>
                      <span className="font-medium text-foreground">
                        {formatDateTime(latestSubscription.startDate)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Period End</span>
                      <span className="font-medium text-foreground">
                        {formatDateTime(latestSubscription.endDate)}
                      </span>
                    </div>

                    {latestSubscription.payments[0] ? (
                      <div className="space-y-2 border-t pt-3">
                        <div className="flex items-center justify-between">
                          <span className="text-muted-foreground">
                            Latest Payment
                          </span>
                          <Badge
                            variant="outline"
                            className={getPaymentStatusBadgeClass(
                              latestSubscription.payments[0].status,
                            )}
                          >
                            {latestSubscription.payments[0].status}
                          </Badge>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-muted-foreground">Amount</span>
                          <span className="font-medium text-foreground">
                            {formatCurrencyAmount(
                              latestSubscription.payments[0].amount,
                              latestSubscription.payments[0].currency,
                            )}
                          </span>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Right: Provider-Scoped Leads Table + Lead Details */}
          <div className="space-y-6 lg:col-span-8">
            <Card>
              <CardHeader className="gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle>
                      Assigned Leads &mdash; {displayedProvider.name}
                    </CardTitle>
                    <CardDescription>
                      {pagination.total} total lead
                      {pagination.total === 1 ? "" : "s"} assigned to this
                      provider
                    </CardDescription>
                  </div>
                </div>

                {/* Search & status filters */}
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="lead-search" className="sr-only">
                      Search leads
                    </Label>
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <Input
                        id="lead-search"
                        placeholder="Search by customer, mobile, or city..."
                        className="pl-9"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="lead-status-filter" className="sr-only">
                      Filter by lead status
                    </Label>
                    <Select
                      id="lead-status-filter"
                      value={statusFilter}
                      onChange={(e) => {
                        setStatusFilter(e.target.value as StatusFilterValue);
                        setLeadsLoading(true);
                        setPage(1);
                      }}
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="ALLOCATED">Allocated</option>
                      <option value="PENDING_ALLOCATION">
                        Pending Allocation
                      </option>
                      <option value="FAILED">Failed</option>
                    </Select>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                {leadsError ? (
                  <Alert variant="destructive" role="alert">
                    <AlertDescription>{leadsError}</AlertDescription>
                  </Alert>
                ) : null}

                {leadsLoading && leads.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    <span>Loading assigned leads...</span>
                  </div>
                ) : leads.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-10 text-center">
                    <Inbox
                      className="size-6 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <p className="text-sm font-medium text-foreground">
                      No leads match your filters
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Try clearing the search query or selecting a different
                      provider.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-lg border">
                    <table className="w-full min-w-[600px] text-left text-sm">
                      <thead className="border-b bg-secondary/40 text-xs font-medium text-muted-foreground">
                        <tr>
                          <th className="px-4 py-3">Customer</th>
                          <th className="px-4 py-3">City</th>
                          <th className="px-4 py-3">Service</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3 text-right">Assigned</th>
                          <th className="px-4 py-3">Created</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {leads.map((lead) => {
                          const isSelected = lead.id === selectedLeadId;
                          return (
                            <tr
                              key={lead.id}
                              onClick={() => handleSelectLead(lead.id)}
                              className={cn(
                                "cursor-pointer transition-colors hover:bg-accent/50",
                                isSelected && "bg-accent",
                              )}
                            >
                              <td className="px-4 py-3">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleSelectLead(lead.id);
                                  }}
                                  className="text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:underline"
                                >
                                  {lead.customerName}
                                </button>
                              </td>
                              <td className="px-4 py-3 text-muted-foreground">
                                {lead.city}
                              </td>
                              <td className="px-4 py-3 text-muted-foreground">
                                {lead.service.name}
                              </td>
                              <td className="px-4 py-3">
                                <Badge
                                  variant="outline"
                                  className={getLeadStatusBadgeClass(
                                    lead.status,
                                  )}
                                >
                                  {getLeadStatusLabel(lead.status)}
                                </Badge>
                              </td>
                              <td className="px-4 py-3 text-right font-medium text-foreground">
                                {lead.assignmentCount}
                              </td>
                              <td className="px-4 py-3 text-xs text-muted-foreground">
                                {formatDateTime(lead.createdAt)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Pagination */}
                {pagination.totalPages > 1 ? (
                  <div className="flex items-center justify-between border-t pt-4 text-xs text-muted-foreground">
                    <span>
                      Page {pagination.page} of {pagination.totalPages} (
                      {pagination.total} total)
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pagination.page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                      >
                        <ChevronLeft className="size-3.5" aria-hidden="true" />
                        Previous
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pagination.page >= pagination.totalPages}
                        onClick={() =>
                          setPage((p) => Math.min(pagination.totalPages, p + 1))
                        }
                      >
                        Next
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                ) : null}
              </CardContent>
            </Card>

            {/* Selected Lead Detail Panel */}
            {selectedLeadId ? (
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <CardTitle>Lead Details</CardTitle>
                      <CardDescription>
                        Assignments, timestamps, and allocation attempt history.
                      </CardDescription>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleCloseLeadDetail}
                    >
                      Close
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-5">
                  {leadDetailError ? (
                    <Alert variant="destructive" role="alert">
                      <AlertDescription>{leadDetailError}</AlertDescription>
                    </Alert>
                  ) : null}

                  {leadDetailLoading && !selectedLeadDetail ? (
                    <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                      <Loader2
                        className="size-4 animate-spin"
                        aria-hidden="true"
                      />
                      Loading lead details...
                    </div>
                  ) : selectedLeadDetail ? (
                    <>
                      <dl className="grid gap-4 rounded-lg border bg-secondary/20 p-4 text-sm sm:grid-cols-2">
                        <div>
                          <dt className="text-xs font-medium text-muted-foreground">
                            Customer
                          </dt>
                          <dd className="mt-0.5 font-medium text-foreground">
                            {selectedLeadDetail.customerName}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs font-medium text-muted-foreground">
                            Mobile Number
                          </dt>
                          <dd className="mt-0.5 font-medium text-foreground">
                            {selectedLeadDetail.mobileNumber}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs font-medium text-muted-foreground">
                            City
                          </dt>
                          <dd className="mt-0.5 text-foreground">
                            {selectedLeadDetail.city}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs font-medium text-muted-foreground">
                            Service &amp; Status
                          </dt>
                          <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                            <span className="text-foreground">
                              {selectedLeadDetail.service.name}
                            </span>
                            <Badge
                              variant="outline"
                              className={getLeadStatusBadgeClass(
                                selectedLeadDetail.status,
                              )}
                            >
                              {getLeadStatusLabel(selectedLeadDetail.status)}
                            </Badge>
                          </dd>
                        </div>
                        <div className="sm:col-span-2">
                          <dt className="text-xs font-medium text-muted-foreground">
                            Description
                          </dt>
                          <dd className="mt-0.5 whitespace-pre-wrap text-foreground">
                            {selectedLeadDetail.description}
                          </dd>
                        </div>
                        {selectedLeadDetail.allocationFailureReason ? (
                          <div className="sm:col-span-2">
                            <Alert variant="warning">
                              <AlertTitle>Allocation Failure Reason</AlertTitle>
                              <AlertDescription>
                                {selectedLeadDetail.allocationFailureReason}
                              </AlertDescription>
                            </Alert>
                          </div>
                        ) : null}
                      </dl>

                      {/* Assignments */}
                      <div className="space-y-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          Assigned Providers (
                          {selectedLeadDetail.assignments.length})
                        </h3>
                        {selectedLeadDetail.assignments.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            No providers assigned to this lead.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {selectedLeadDetail.assignments.map((assignment) => (
                              <div
                                key={assignment.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
                              >
                                <div className="flex items-center gap-2">
                                  <span className="font-medium text-foreground">
                                    {assignment.providerName}
                                  </span>
                                  <Badge variant="outline">
                                    {assignment.providerIsActive
                                      ? "Active"
                                      : "Inactive"}
                                  </Badge>
                                </div>
                                <span className="flex items-center gap-1 text-muted-foreground">
                                  <Clock className="size-3" aria-hidden="true" />
                                  {formatDateTime(assignment.assignedAt)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Allocation Attempts */}
                      <div className="space-y-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          Allocation Attempts (
                          {selectedLeadDetail.allocationAttempts.length})
                        </h3>
                        {selectedLeadDetail.allocationAttempts.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            No allocation attempts recorded.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {selectedLeadDetail.allocationAttempts.map(
                              (attempt) => (
                                <div
                                  key={attempt.id}
                                  className="space-y-1 rounded-md border px-3 py-2 text-xs"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <Badge
                                      variant="outline"
                                      className={getAttemptStatusBadgeClass(
                                        attempt.status,
                                      )}
                                    >
                                      {attempt.status}
                                    </Badge>
                                    <span className="text-muted-foreground">
                                      Attempted:{" "}
                                      {formatDateTime(attempt.attemptedAt)}
                                      {attempt.completedAt
                                        ? ` · Completed: ${formatDateTime(attempt.completedAt)}`
                                        : ""}
                                    </span>
                                  </div>
                                  {attempt.failureReason ? (
                                    <p className="text-destructive">
                                      {attempt.failureReason}
                                    </p>
                                  ) : null}
                                </div>
                              ),
                            )}
                          </div>
                        )}
                      </div>
                    </>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
