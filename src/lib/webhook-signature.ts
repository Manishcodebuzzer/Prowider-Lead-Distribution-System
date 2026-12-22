import crypto from "node:crypto";

export const WEBHOOK_SIGNATURE_HEADER = "x-webhook-signature";
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;

/**
 * Computes a lowercase hex HMAC-SHA256 signature over the raw request body.
 */
export function signWebhookPayload(rawBody: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex");
}

/**
 * Verifies an incoming HMAC-SHA256 webhook signature using constant-time comparison.
 * Accepts either a raw 64-char hex digest or a "sha256=<hex>" prefixed value.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) {
    return false;
  }

  const trimmed = signatureHeader.trim();
  const providedHex = trimmed.toLowerCase().startsWith("sha256=")
    ? trimmed.slice(7).trim()
    : trimmed;

  if (!HEX_SHA256_PATTERN.test(providedHex)) {
    return false;
  }

  const expectedHex = signWebhookPayload(rawBody, secret);
  const providedBuffer = Buffer.from(providedHex, "hex");
  const expectedBuffer = Buffer.from(expectedHex, "hex");

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}
