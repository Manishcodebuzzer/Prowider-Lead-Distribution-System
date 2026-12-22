export interface ServiceDistributionRule {
  readonly serviceSlug: string;
  readonly mandatoryEmails: readonly string[];
  readonly rotatingPoolEmails: readonly string[];
  readonly rotatingCount: number;
}

/**
 * Canonical allocation rules for the initial three services.
 * Roles are kept in server configuration because provider_services currently
 * stores only membership. Every configured provider is still verified against
 * provider_services inside the allocation transaction.
 */
export const DISTRIBUTION_RULES: Readonly<
  Record<string, ServiceDistributionRule>
> = {
  "service-1": {
    serviceSlug: "service-1",
    mandatoryEmails: ["provider1@example.com"],
    rotatingPoolEmails: [
      "provider2@example.com",
      "provider3@example.com",
      "provider4@example.com",
    ],
    rotatingCount: 2,
  },
  "service-2": {
    serviceSlug: "service-2",
    mandatoryEmails: ["provider5@example.com"],
    rotatingPoolEmails: [
      "provider6@example.com",
      "provider7@example.com",
      "provider8@example.com",
    ],
    rotatingCount: 2,
  },
  "service-3": {
    serviceSlug: "service-3",
    mandatoryEmails: ["provider1@example.com", "provider4@example.com"],
    rotatingPoolEmails: [
      "provider2@example.com",
      "provider3@example.com",
      "provider5@example.com",
      "provider6@example.com",
      "provider7@example.com",
      "provider8@example.com",
    ],
    rotatingCount: 1,
  },
} as const;

/**
 * Interactive transaction timeouts tuned for remote PostgreSQL (Neon).
 * Prevents premature P2028 failures during cold starts or latency spikes.
 */
export const ALLOCATION_TRANSACTION_OPTIONS = {
  maxWait: 20_000,
  timeout: 30_000,
} as const;

export type ProviderRuleRole = "MANDATORY" | "ROTATING" | "UNASSIGNED";

export interface ProviderServiceRoleEntry {
  readonly serviceSlug: string;
  readonly role: Exclude<ProviderRuleRole, "UNASSIGNED">;
}

export function getDistributionRule(
  serviceSlug: string,
): ServiceDistributionRule | null {
  return DISTRIBUTION_RULES[serviceSlug] ?? null;
}

/**
 * Read-only lookup returning a provider's configured role for a specific service.
 * Email matching is exact after lowercasing to stay aligned with the Phase 4 allocation engine.
 */
export function getProviderRoleForService(
  email: string | null | undefined,
  serviceSlug: string,
): ProviderRuleRole {
  if (!email) {
    return "UNASSIGNED";
  }

  const rule = getDistributionRule(serviceSlug);
  if (!rule) {
    return "UNASSIGNED";
  }

  const normalized = email.trim().toLowerCase();
  if (rule.mandatoryEmails.includes(normalized)) {
    return "MANDATORY";
  }
  if (rule.rotatingPoolEmails.includes(normalized)) {
    return "ROTATING";
  }
  return "UNASSIGNED";
}

/**
 * Read-only lookup returning all distribution-rule roles referencing a provider email.
 */
export function getProviderRoles(
  email: string | null | undefined,
): ProviderServiceRoleEntry[] {
  if (!email) {
    return [];
  }

  const normalized = email.trim().toLowerCase();
  const roles: ProviderServiceRoleEntry[] = [];

  for (const rule of Object.values(DISTRIBUTION_RULES)) {
    if (rule.mandatoryEmails.includes(normalized)) {
      roles.push({ serviceSlug: rule.serviceSlug, role: "MANDATORY" });
    } else if (rule.rotatingPoolEmails.includes(normalized)) {
      roles.push({ serviceSlug: rule.serviceSlug, role: "ROTATING" });
    }
  }

  return roles;
}
