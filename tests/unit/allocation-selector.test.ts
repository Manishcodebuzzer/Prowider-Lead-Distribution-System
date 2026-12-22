import { describe, expect, it } from "vitest";

import { DISTRIBUTION_RULES } from "@/config/distribution-rules";
import { AllocationRuleError } from "@/lib/errors";
import {
  selectProvidersForService,
  type AllocationCandidate,
} from "@/services/allocation-selector";

function createProviders(
  overrides: Partial<Record<number, Partial<AllocationCandidate>>> = {},
): AllocationCandidate[] {
  return Array.from({ length: 8 }, (_, index) => {
    const num = index + 1;
    return {
      id: `00000000-0000-0000-0000-00000000000${num}`,
      name: `Provider ${num}`,
      email: `provider${num}@example.com`,
      isActive: true,
      quotaLimit: 10,
      usedCount: 0,
      ...overrides[num],
    };
  });
}

function forService(
  serviceSlug: "service-1" | "service-2" | "service-3",
  providers: AllocationCandidate[],
): AllocationCandidate[] {
  const allowed =
    serviceSlug === "service-1"
      ? [1, 2, 3, 4]
      : serviceSlug === "service-2"
        ? [5, 6, 7, 8]
        : [1, 2, 3, 4, 5, 6, 7, 8];
  const allowedEmails = new Set(allowed.map((n) => `provider${n}@example.com`));
  return providers.filter((p) => allowedEmails.has(p.email));
}

describe("selectProvidersForService", () => {
  it("selects mandatory Provider 1 + 2 rotating providers for Service 1", () => {
    const rule = DISTRIBUTION_RULES["service-1"]!;
    const candidates = forService("service-1", createProviders());

    const result = selectProvidersForService(rule, candidates, 0);

    expect(result.mandatoryProviders.map((p) => p.name)).toEqual(["Provider 1"]);
    expect(result.rotatingProviders.map((p) => p.name)).toEqual([
      "Provider 2",
      "Provider 3",
    ]);
    expect(result.selectedProviders).toHaveLength(3);
    expect(result.nextRotationIndex).toBe(2);
  });

  it("selects mandatory Provider 5 + 2 rotating providers for Service 2", () => {
    const rule = DISTRIBUTION_RULES["service-2"]!;
    const candidates = forService("service-2", createProviders());

    const result = selectProvidersForService(rule, candidates, 0);

    expect(result.mandatoryProviders.map((p) => p.name)).toEqual(["Provider 5"]);
    expect(result.rotatingProviders.map((p) => p.name)).toEqual([
      "Provider 6",
      "Provider 7",
    ]);
    expect(result.nextRotationIndex).toBe(2);
  });

  it("selects mandatory Providers 1 & 4 + 1 rotating provider for Service 3", () => {
    const rule = DISTRIBUTION_RULES["service-3"]!;
    const candidates = forService("service-3", createProviders());

    const result = selectProvidersForService(rule, candidates, 0);

    expect(result.mandatoryProviders.map((p) => p.name)).toEqual([
      "Provider 1",
      "Provider 4",
    ]);
    expect(result.rotatingProviders.map((p) => p.name)).toEqual(["Provider 2"]);
    expect(result.nextRotationIndex).toBe(1);
  });

  it("distributes Service 1 rotating slots fairly across 3 consecutive leads", () => {
    const rule = DISTRIBUTION_RULES["service-1"]!;
    const providers = forService("service-1", createProviders());
    const counts = new Map<string, number>();
    let rotationIndex = 0;

    const picks: string[][] = [];
    for (let i = 0; i < 3; i += 1) {
      const result = selectProvidersForService(rule, providers, rotationIndex);
      picks.push(result.rotatingProviders.map((p) => p.name));
      for (const p of result.rotatingProviders) {
        counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
      }
      rotationIndex = result.nextRotationIndex;
    }

    expect(picks).toEqual([
      ["Provider 2", "Provider 3"],
      ["Provider 4", "Provider 2"],
      ["Provider 3", "Provider 4"],
    ]);
    expect(counts.get("Provider 2")).toBe(2);
    expect(counts.get("Provider 3")).toBe(2);
    expect(counts.get("Provider 4")).toBe(2);
    expect(rotationIndex).toBe(0);
  });

  it("cycles Service 3 through all 6 rotating providers exactly once", () => {
    const rule = DISTRIBUTION_RULES["service-3"]!;
    const providers = forService("service-3", createProviders());
    const rotatingOrder: string[] = [];
    let rotationIndex = 0;

    for (let i = 0; i < 6; i += 1) {
      const result = selectProvidersForService(rule, providers, rotationIndex);
      rotatingOrder.push(result.rotatingProviders[0]!.name);
      rotationIndex = result.nextRotationIndex;
    }

    expect(rotatingOrder).toEqual([
      "Provider 2",
      "Provider 3",
      "Provider 5",
      "Provider 6",
      "Provider 7",
      "Provider 8",
    ]);
    expect(rotationIndex).toBe(0);
  });

  it("throws MANDATORY_PROVIDER_UNAVAILABLE when mandatory provider is inactive", () => {
    const rule = DISTRIBUTION_RULES["service-1"]!;
    const providers = forService(
      "service-1",
      createProviders({ 1: { isActive: false } }),
    );

    expect(() => selectProvidersForService(rule, providers, 0)).toThrowError(
      AllocationRuleError,
    );
    try {
      selectProvidersForService(rule, providers, 0);
    } catch (error) {
      expect(error).toBeInstanceOf(AllocationRuleError);
      expect((error as AllocationRuleError).code).toBe(
        "MANDATORY_PROVIDER_UNAVAILABLE",
      );
    }
  });

  it("throws MANDATORY_PROVIDER_UNAVAILABLE when a mandatory provider is not mapped", () => {
    const rule = DISTRIBUTION_RULES["service-3"]!;
    const providers = forService("service-3", createProviders()).filter(
      (p) => p.email !== "provider4@example.com",
    );

    try {
      selectProvidersForService(rule, providers, 0);
      expect.unreachable("Should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(AllocationRuleError);
      expect((error as AllocationRuleError).code).toBe(
        "MANDATORY_PROVIDER_UNAVAILABLE",
      );
    }
  });

  it("throws MANDATORY_PROVIDER_QUOTA_EXHAUSTED when mandatory provider hits quota limit", () => {
    const rule = DISTRIBUTION_RULES["service-2"]!;
    const providers = forService(
      "service-2",
      createProviders({ 5: { usedCount: 10, quotaLimit: 10 } }),
    );

    try {
      selectProvidersForService(rule, providers, 0);
      expect.unreachable("Should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(AllocationRuleError);
      expect((error as AllocationRuleError).code).toBe(
        "MANDATORY_PROVIDER_QUOTA_EXHAUSTED",
      );
    }
  });

  it("skips inactive and exhausted rotating providers while advancing rotationIndex past picked provider", () => {
    const rule = DISTRIBUTION_RULES["service-1"]!;
    const providers = forService(
      "service-1",
      createProviders({
        3: { isActive: false },
      }),
    );

    const result = selectProvidersForService(rule, providers, 0);
    expect(result.rotatingProviders.map((p) => p.name)).toEqual([
      "Provider 2",
      "Provider 4",
    ]);
    // start=0, last picked Provider 4 at offset=2 -> next=(0+2+1)%3=0
    expect(result.nextRotationIndex).toBe(0);
  });

  it("throws INSUFFICIENT_ROTATING_PROVIDERS when only 1 rotating provider has quota on Service 1", () => {
    const rule = DISTRIBUTION_RULES["service-1"]!;
    const providers = forService(
      "service-1",
      createProviders({
        2: { usedCount: 10 },
        3: { isActive: false },
      }),
    );

    try {
      selectProvidersForService(rule, providers, 0);
      expect.unreachable("Should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(AllocationRuleError);
      expect((error as AllocationRuleError).code).toBe(
        "INSUFFICIENT_ROTATING_PROVIDERS",
      );
    }
  });

  it("normalizes out-of-range and negative rotationIndex values safely", () => {
    const rule = DISTRIBUTION_RULES["service-3"]!;
    const providers = forService("service-3", createProviders());

    const wrapped = selectProvidersForService(rule, providers, 6);
    expect(wrapped.rotatingProviders.map((p) => p.name)).toEqual(["Provider 2"]);

    const negative = selectProvidersForService(rule, providers, -1);
    expect(negative.rotatingProviders.map((p) => p.name)).toEqual(["Provider 8"]);
    expect(negative.nextRotationIndex).toBe(0);
  });
});
