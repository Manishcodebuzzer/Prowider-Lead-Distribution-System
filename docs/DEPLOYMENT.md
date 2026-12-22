# Deployment Guide

This repository is a standard **Next.js 16 (App Router)** application backed by **PostgreSQL** (with Neon configuration in `neon.ts` and Prisma 7 CLI config in `prisma7.config.ts`). It does not include a `Dockerfile`, `vercel.json`, or CI/CD pipeline manifest.

---

## 1. Supported Build & Runtime Commands

```bash
# 1. Install dependencies (clean reproducible install)
npm ci

# 2. Generate Prisma Client into src/generated/prisma/
npm run db:generate

# 3. Apply committed Prisma migrations to the target database
npx prisma migrate deploy

# 4. (First-time setup only) Seed initial 3 services & 8 providers
npm run db:seed

# 5. Build production bundle
npm run build

# 6. Start production server
npm run start
```

`npm run build` runs `next build` (Turbopack) and serves both static pages (`/`, `/request-service`, `/dashboard`) and dynamic server routes (`/test-tools`, `/api/**`).

---

## 2. Required Production Environment Variables

Configure these securely in your hosting platform's environment settings (never commit `.env` files):

| Variable | Required in Production | Notes |
| --- | --- | --- |
| `DATABASE_URL` | **Yes** | Pooled PostgreSQL connection string (e.g., Neon `-pooler` endpoint) |
| `DATABASE_URL_UNPOOLED` | **Yes (for migrations)** | Direct PostgreSQL connection string used by `prisma migrate deploy` via `prisma7.config.ts` |
| `NODE_ENV` | **Yes** | Set to `production` |
| `NEXT_PUBLIC_APP_URL` | Optional | Public HTTPS origin of the deployment |
| `PAYMENT_WEBHOOK_SECRET` | **Yes (for webhooks)** | Unique random secret, minimum 16 characters |
| `NOTIFICATIONS_ADMIN_SECRET` | **Yes (for notification retries)** | Unique random secret, minimum 16 characters; must be distinct from other secrets |
| `ALLOW_TEST_TOOLS` | Recommended: unset / `"false"` | Test tools are **disabled by default** in production; only set `"true"` in isolated staging environments |
| `TEST_TOOLS_SECRET` | Only if test tools enabled | Unique random secret, minimum 16 characters |
| `TEST_DATABASE_URL` | Only if test-tool mutations enabled | Must match `DATABASE_URL` to allow `/api/test-tools/**` mutations |
| `PRODUCTION_DATABASE_URL` | Recommended safety guard | If set, blocks test-tool mutations whenever it matches `DATABASE_URL` |

---

## 3. Database Configuration Notes

- **Migrations:** Run `npx prisma migrate deploy` (never `prisma migrate dev` or `prisma db push`) against production databases using `DATABASE_URL_UNPOOLED`.
- **Seeding:** `prisma/seed.ts` is idempotent and preserves existing `rotation_index` and `used_count` values; run it only when initializing the 3 services and 8 providers.
- **Prisma Client:** `src/lib/db/prisma.ts` creates a lazy singleton backed by `@prisma/adapter-pg` and logs only `["error"]` in production.
- **Neon branch policy:** `neon.ts` sets `auth: false` and gives newly created non-default branches a `7d` TTL.

---

## 4. Production Security Considerations

- **Unauthenticated routes (important):** The following route groups currently have **no** authentication middleware and should be placed behind private network controls, a reverse proxy, or future auth/RBAC before public internet exposure:
  - `/api/providers/**` (including provider creation, updates, status toggles, service mappings, and quota updates)
  - `POST /api/leads/[id]/retry`
  - `GET /api/leads`, `GET /api/leads/[id]`, `GET /api/leads/[id]/assignments`, `GET /api/leads/[id]/attempts`
  - `POST /api/subscribe`
  - `GET /api/payments/events`
- **Test tools:** Leave `ALLOW_TEST_TOOLS` unset in production. Never point `TEST_DATABASE_URL` at a production database.
- **Secrets:** Rotate and keep `PAYMENT_WEBHOOK_SECRET`, `NOTIFICATIONS_ADMIN_SECRET`, and `TEST_TOOLS_SECRET` independent.
- **HTTPS:** Terminate TLS at your hosting provider or reverse proxy so secret headers (`x-webhook-signature`, `x-notifications-admin-secret`, `x-test-tools-secret`) are never sent over plaintext HTTP.
- **External notifications:** The default `simulatedNotificationSender` (`src/services/notification-sender.ts`) returns `{ ok: true }` without sending real emails or SMS. Integrate a real sender adapter before expecting external provider alerts.
- **Rate limiting:** No application-level rate limiting is configured; apply rate limiting at the CDN, WAF, or reverse proxy layer.

---

## 5. Deployment Verification Checklist

1. **Liveness check:** `GET /api/health` returns `200` with `{ "status": "ok", "service": "Prowider", "timestamp": "..." }`.
2. **Database & seed check:** `GET /api/services` returns `200` with the 3 active services (`service-1`, `service-2`, `service-3`), and `GET /api/providers` returns the 8 seeded providers.
3. **Frontend smoke check:**
   - `/request-service` loads the service dropdown cleanly.
   - `/dashboard` loads providers, quotas, and updates cleanly without console errors.
4. **Security checks:**
   - `GET /api/test-tools/overview` returns `403 TEST_TOOLS_DISABLED` when `ALLOW_TEST_TOOLS` is not `"true"`.
   - `POST /api/notifications/<uuid>/retry` without `x-notifications-admin-secret` returns `401 NOTIFICATIONS_UNAUTHORIZED` (or `503` if unconfigured).
   - `POST /api/webhook/payment-success` without a valid HMAC signature returns `401 INVALID_WEBHOOK_SIGNATURE`.
5. **Migration status:** `npx prisma migrate status` reports the schema is up to date.
6. **Build validation:** Confirm `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` pass before deploying. Note that `npm run test:integration` currently has 4/16 allocation failures under investigation on remote Neon (see [TESTING.md](TESTING.md)).
