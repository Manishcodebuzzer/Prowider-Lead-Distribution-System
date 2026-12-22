import { describe, expect, it } from "vitest";

import {
  calculateQuotaPercent,
  formatCurrencyAmount,
  formatDateTime,
  getLeadStatusLabel,
  getQuotaBarColorClass,
} from "@/components/dashboard/dashboard-utils";

describe("dashboard-utils", () => {
  it("clamps quota percentages and selects appropriate bar color thresholds", () => {
    expect(calculateQuotaPercent(0, 10)).toBe(0);
    expect(calculateQuotaPercent(5, 10)).toBe(50);
    expect(calculateQuotaPercent(15, 10)).toBe(100);
    expect(calculateQuotaPercent(3, 0)).toBe(0);

    expect(getQuotaBarColorClass(50)).toContain("emerald");
    expect(getQuotaBarColorClass(80)).toContain("amber");
    expect(getQuotaBarColorClass(100)).toContain("destructive");
  });

  it("formats lead statuses, dates, and currencies safely", () => {
    expect(getLeadStatusLabel("ALLOCATED")).toBe("Allocated");
    expect(getLeadStatusLabel("PENDING_ALLOCATION")).toBe("Pending Allocation");
    expect(getLeadStatusLabel("FAILED")).toBe("Allocation Failed");

    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("not-a-date")).toBe("—");
    expect(formatDateTime("2026-12-22T10:00:00.000Z")).not.toBe("—");

    expect(formatCurrencyAmount("999.00", "INR")).toContain("999");
    expect(formatCurrencyAmount("bad", "INR")).toBe("INR bad");
  });
});
