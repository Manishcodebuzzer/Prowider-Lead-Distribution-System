const STRIPPABLE_SEPARATORS = /[\s().-]+/g;
const NORMALIZED_MOBILE_PATTERN = /^\+?\d{10,15}$/;

/**
 * Strips common formatting characters while preserving an optional leading "+".
 */
export function normalizeMobileNumber(input: string): string {
  return input.trim().replace(STRIPPABLE_SEPARATORS, "");
}

export function isValidNormalizedMobile(value: string): boolean {
  return NORMALIZED_MOBILE_PATTERN.test(value);
}
