const UTC_MONTH_PARAM_PATTERN = /^(\d{4})-(\d{2})$/;

/**
 * Returns the first day of the calendar month normalized to UTC midnight.
 * Matches PostgreSQL DATE storage in provider_monthly_quotas without timezone drift.
 */
export function getUtcMonthStart(date: Date = new Date()): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/**
 * Parses a strict "YYYY-MM" string into the corresponding UTC month-start Date.
 * Returns null if the format or calendar month (01..12) is invalid.
 */
export function parseUtcMonthParam(value: string): Date | null {
  const match = UTC_MONTH_PARAM_PATTERN.exec(value.trim());
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return null;
  }

  return new Date(Date.UTC(year, month - 1, 1));
}

/**
 * Formats a Date into "YYYY-MM" using UTC calendar fields.
 */
export function formatUtcMonth(date: Date): string {
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}
