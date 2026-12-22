import type {
  AllocationAttemptStatus,
  LeadStatus,
  PaymentStatus,
  SubscriptionStatus,
} from "@/generated/prisma/client";

export function calculateQuotaPercent(
  usedCount: number,
  quotaLimit: number,
): number {
  if (quotaLimit <= 0) {
    return 0;
  }
  const ratio = Math.min(1, Math.max(0, usedCount / quotaLimit));
  return Math.round(ratio * 100);
}

export function getQuotaBarColorClass(percent: number): string {
  if (percent >= 100) {
    return "bg-destructive";
  }
  if (percent >= 80) {
    return "bg-amber-500";
  }
  return "bg-emerald-600";
}

export function getLeadStatusLabel(status: LeadStatus): string {
  switch (status) {
    case "ALLOCATED":
      return "Allocated";
    case "PENDING_ALLOCATION":
      return "Pending Allocation";
    case "FAILED":
      return "Allocation Failed";
    default:
      return status;
  }
}

export function getLeadStatusBadgeClass(status: LeadStatus): string {
  switch (status) {
    case "ALLOCATED":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "PENDING_ALLOCATION":
      return "border-sky-200 bg-sky-50 text-sky-800";
    case "FAILED":
      return "border-amber-200 bg-amber-50 text-amber-900";
    default:
      return "border-border bg-secondary text-secondary-foreground";
  }
}

export function getAttemptStatusBadgeClass(
  status: AllocationAttemptStatus,
): string {
  switch (status) {
    case "SUCCEEDED":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "PENDING":
      return "border-sky-200 bg-sky-50 text-sky-800";
    case "FAILED":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    default:
      return "border-border bg-secondary text-secondary-foreground";
  }
}

export function getSubscriptionStatusBadgeClass(
  status: SubscriptionStatus,
): string {
  switch (status) {
    case "ACTIVE":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "PENDING":
      return "border-sky-200 bg-sky-50 text-sky-800";
    case "FAILED":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    case "EXPIRED":
      return "border-border bg-muted text-muted-foreground";
    default:
      return "border-border bg-secondary text-secondary-foreground";
  }
}

export function getPaymentStatusBadgeClass(status: PaymentStatus): string {
  switch (status) {
    case "SUCCESS":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "PENDING":
      return "border-sky-200 bg-sky-50 text-sky-800";
    case "FAILED":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    default:
      return "border-border bg-secondary text-secondary-foreground";
  }
}

export function formatDateTime(isoString: string | null | undefined): string {
  if (!isoString) {
    return "—";
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function formatCurrencyAmount(amount: string, currency: string): string {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) {
    return `${currency} ${amount}`;
  }
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(numeric);
  } catch {
    return `${currency} ${amount}`;
  }
}
