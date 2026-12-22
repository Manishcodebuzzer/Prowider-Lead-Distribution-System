import type { Metadata } from "next";

import { ProviderDashboard } from "@/components/dashboard/provider-dashboard";
import { Badge } from "@/components/ui/badge";

export const metadata: Metadata = {
  title: "Provider Dashboard",
  description:
    "Read-only live overview of service providers, monthly quotas, subscription status, and assigned leads.",
};

export default function DashboardPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
      <div className="mb-8 space-y-3">
        <Badge variant="secondary">Live Read-Only Overview</Badge>
        <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
          Provider Dashboard
        </h1>
        <p className="max-w-2xl text-base text-muted-foreground">
          Monitor all service providers, mandatory and rotating roles, monthly
          quota usage, subscription status, and lead assignments with automatic
          live updates.
        </p>
      </div>

      <ProviderDashboard />
    </div>
  );
}
