import type { ServiceDistributionRule } from "@/config/distribution-rules";
import { AllocationRuleError } from "@/lib/errors";

export interface AllocationCandidate {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  quotaLimit: number;
  usedCount: number;
}

export interface AllocationSelectionResult {
  mandatoryProviders: AllocationCandidate[];
  rotatingProviders: AllocationCandidate[];
  selectedProviders: AllocationCandidate[];
  nextRotationIndex: number;
}

/**
 * Pure, deterministic provider selection logic for a service.
 * Enforces mandatory providers, active status, remaining monthly quota, and
 * fair circular round-robin selection for rotating slots.
 *
 * Throws AllocationRuleError (a business failure) without side effects when
 * the required provider count cannot be fulfilled.
 */
export function selectProvidersForService(
  rule: ServiceDistributionRule,
  mappedCandidates: readonly AllocationCandidate[],
  rotationIndex: number,
): AllocationSelectionResult {
  const candidateByEmail = new Map<string, AllocationCandidate>();
  for (const candidate of mappedCandidates) {
    candidateByEmail.set(candidate.email, candidate);
  }

  // 1. Validate and collect all mandatory providers.
  const mandatoryProviders: AllocationCandidate[] = [];
  const selectedIds = new Set<string>();

  for (const email of rule.mandatoryEmails) {
    const candidate = candidateByEmail.get(email);
    if (!candidate) {
      throw new AllocationRuleError(
        "MANDATORY_PROVIDER_UNAVAILABLE",
        `Mandatory provider (${email}) is missing or not mapped to ${rule.serviceSlug}.`,
      );
    }
    if (!candidate.isActive) {
      throw new AllocationRuleError(
        "MANDATORY_PROVIDER_UNAVAILABLE",
        `Mandatory provider ${candidate.name} is inactive.`,
      );
    }
    if (candidate.usedCount >= candidate.quotaLimit) {
      throw new AllocationRuleError(
        "MANDATORY_PROVIDER_QUOTA_EXHAUSTED",
        `Mandatory provider ${candidate.name} has exhausted its monthly quota.`,
      );
    }

    mandatoryProviders.push(candidate);
    selectedIds.add(candidate.id);
  }

  // 2. Scan the rotating pool circularly starting from rotationIndex.
  const pool = rule.rotatingPoolEmails;
  if (pool.length < rule.rotatingCount) {
    throw new AllocationRuleError(
      "INSUFFICIENT_ROTATING_PROVIDERS",
      `Service ${rule.serviceSlug} requires ${rule.rotatingCount} rotating providers, but only ${pool.length} are configured.`,
    );
  }

  const startIndex =
    pool.length === 0 ? 0 : ((rotationIndex % pool.length) + pool.length) % pool.length;

  const rotatingProviders: AllocationCandidate[] = [];
  let lastPickedOffset = -1;

  for (let offset = 0; offset < pool.length; offset += 1) {
    if (rotatingProviders.length === rule.rotatingCount) {
      break;
    }

    const email = pool[(startIndex + offset) % pool.length];
    if (!email) {
      continue;
    }

    const candidate = candidateByEmail.get(email);
    if (!candidate || selectedIds.has(candidate.id)) {
      continue;
    }
    if (!candidate.isActive) {
      continue;
    }
    if (candidate.usedCount >= candidate.quotaLimit) {
      continue;
    }

    rotatingProviders.push(candidate);
    selectedIds.add(candidate.id);
    lastPickedOffset = offset;
  }

  if (rotatingProviders.length < rule.rotatingCount) {
    throw new AllocationRuleError(
      "INSUFFICIENT_ROTATING_PROVIDERS",
      `Service ${rule.serviceSlug} requires ${rule.rotatingCount} eligible rotating provider(s), but only ${rotatingProviders.length} are available.`,
    );
  }

  const nextRotationIndex =
    pool.length === 0 ? 0 : (startIndex + lastPickedOffset + 1) % pool.length;

  return {
    mandatoryProviders,
    rotatingProviders,
    selectedProviders: [...mandatoryProviders, ...rotatingProviders],
    nextRotationIndex,
  };
}
