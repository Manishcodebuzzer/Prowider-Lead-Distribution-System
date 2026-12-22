import { NextResponse } from "next/server";

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  maxKeys?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

export interface RateLimiter {
  check(key: string, now?: number): RateLimitResult;
  reset(): void;
}

/**
 * Best-effort, bounded in-memory fixed-window rate limiter for public endpoints.
 * Suitable for single-instance/assessment deployments; use a distributed store
 * (e.g., Upstash Redis or Vercel Firewall) for strict multi-instance enforcement.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { windowMs, maxRequests, maxKeys = 5_000 } = options;
  const buckets = new Map<string, BucketEntry>();

  function prune(now: number) {
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
    while (buckets.size >= maxKeys) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      buckets.delete(oldestKey);
    }
  }

  return {
    check(key: string, now = Date.now()): RateLimitResult {
      const existing = buckets.get(key);
      if (!existing || existing.resetAt <= now) {
        if (buckets.size >= maxKeys) {
          prune(now);
        }
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return {
          allowed: true,
          retryAfterSeconds: 0,
          remaining: Math.max(0, maxRequests - 1),
        };
      }

      if (existing.count >= maxRequests) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((existing.resetAt - now) / 1000),
        );
        return {
          allowed: false,
          retryAfterSeconds,
          remaining: 0,
        };
      }

      existing.count += 1;
      return {
        allowed: true,
        retryAfterSeconds: 0,
        remaining: Math.max(0, maxRequests - existing.count),
      };
    },
    reset() {
      buckets.clear();
    },
  };
}

/**
 * Extracts a best-effort client identifier from standard proxy headers without
 * throwing on missing or malformed headers.
 */
export function getClientRateLimitKey(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const firstHop = forwardedFor.split(",", 1)[0]?.trim();
    if (firstHop) {
      return firstHop;
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  return "unknown";
}

export const publicLeadSubmitLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  maxKeys: 5_000,
});

export function assertPublicLeadRateLimit(
  request: Request,
): NextResponse | null {
  const key = getClientRateLimitKey(request);
  const result = publicLeadSubmitLimiter.check(key);

  if (!result.allowed) {
    return NextResponse.json(
      {
        error: "Too many lead submissions. Please wait a minute and try again.",
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(result.retryAfterSeconds),
        },
      },
    );
  }

  return null;
}
