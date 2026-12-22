# Local Setup Guide

## 1. Required Software

- **Node.js:** `>= 20.19.0` (LTS recommended; verified locally with Node.js `v22`)
- **npm:** `>= 10`
- **PostgreSQL:** Local PostgreSQL instance or a hosted Neon PostgreSQL project
- **Git**

---

## 2. Repository Installation

```bash
git clone <your-repo-url>
cd Prowider-Lead-Distribution-System
npm install
```

---

## 3. Environment Variables

Create `.env` from `.env.example` (never commit `.env` or paste real secrets into issues/docs):

```bash
cp .env.example .env
```

All environment variables referenced by the codebase:

| Variable | Required | Format / Constraints | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | `postgresql://...` or `postgres://...` | Pooled runtime connection used by `src/lib/db/prisma.ts` and `prisma/seed.ts` |
| `DATABASE_URL_UNPOOLED` | For Prisma CLI | Direct `postgresql://...` | Direct (unpooled) URL used by `prisma7.config.ts` for migrations |
| `SHADOW_DATABASE_URL` | Optional (CLI) | Separate empty PostgreSQL DB URL | Used by `prisma7.config.ts` for `prisma migrate dev` |
| `NODE_ENV` | Optional | `development` \| `test` \| `production` | Runtime mode (default `development`) |
| `NEXT_PUBLIC_APP_URL` | Optional | Base URL (e.g. `http://localhost:3000`) | Public base URL placeholder |
| `PAYMENT_WEBHOOK_SECRET` | For webhooks | String, min 16 chars | Shared secret for HMAC-SHA256 verification on `POST /api/webhook/payment-success` |
| `NOTIFICATIONS_ADMIN_SECRET` | For notification retry | String, min 16 chars | Dedicated secret for `POST /api/notifications/[id]/retry` |
| `TEST_TOOLS_SECRET` | For `/test-tools` | String, min 16 chars | Dedicated secret for `/api/test-tools/**` |
| `ALLOW_TEST_TOOLS` | Prod only | Exact string `"true"` to enable | Enables `/test-tools` when `NODE_ENV=production` |
| `TEST_DATABASE_URL` | For integration tests & test-tool mutations | Valid PostgreSQL URL | Must point to an **isolated** database for `npm run test:integration`; must match `DATABASE_URL` to allow `/api/test-tools/**` mutations |
| `PRODUCTION_DATABASE_URL` | Optional safety guard | Valid PostgreSQL URL | If set, blocks test-tool mutations if it matches `DATABASE_URL` |

Use distinct random values (minimum 16 characters, preferably 32+ bytes) for `PAYMENT_WEBHOOK_SECRET`, `NOTIFICATIONS_ADMIN_SECRET`, and `TEST_TOOLS_SECRET`.

---

## 4. PostgreSQL / Neon Configuration

1. **Pooled vs. direct connections:**
   - Set `DATABASE_URL` to the pooled Neon endpoint (hostname containing `-pooler`).
   - Set `DATABASE_URL_UNPOOLED` to the direct (non-pooler) Neon endpoint for Prisma CLI migrations.
2. **Shadow database (optional, only for generating new migrations with `prisma migrate dev`):**
   - Point `SHADOW_DATABASE_URL` at a separate empty database/branch.
3. **Remote latency note (macOS / Neon):**
   - If Prisma Schema Engine reports `P1001` during remote migrations despite Node.js `pg` connecting, include an appropriate `connect_timeout` query parameter (e.g., `connect_timeout=60`) on your unpooled URL.
4. **Neon CLI config:**
   - `neon.ts` sets `auth: false` and configures non-default branches to auto-expire with `ttl: "7d"`.

---

## 5. Prisma Generation, Migrations & Seeding

```bash
# 1. Validate schema
npm run db:validate

# 2. Generate Prisma Client into src/generated/prisma/
npm run db:generate

# 3. Apply committed migrations
npx prisma migrate deploy

# 4. Seed initial 3 services, 8 providers, 16 mappings, 3 allocation states, 8 current-month quotas
npm run db:seed

# Optional: inspect migration status
npx prisma migrate status
```

`prisma/seed.ts` uses `maxWait: 20_000` and `timeout: 30_000` and is safe to run multiple times without duplicating rows or resetting existing `rotation_index` / `used_count` values.

---

## 6. Start the Development Server

```bash
npm run dev
```

Available pages:
- `http://localhost:3000/` — Landing page
- `http://localhost:3000/request-service` — Customer enquiry form
- `http://localhost:3000/dashboard` — Read-only provider dashboard (polls every 5 seconds while visible)
- `http://localhost:3000/test-tools` — Protected testing panel

---

## 7. Common Setup Errors

| Error | Likely Cause & Fix |
| --- | --- |
| `Invalid server environment configuration: DATABASE_URL...` | `DATABASE_URL` is missing or doesn't start with `postgresql://` / `postgres://`. Check `.env`. |
| `P1001: Can't reach database server` | Database paused/unreachable or connection timeout too short on `DATABASE_URL_UNPOOLED`. Retry or increase `connect_timeout`. |
| `Transaction API error: Unable to start a transaction in the given time` (`P2028`) | Remote Neon cold start or transient latency spike. Re-run after database wakes. |
| `503 NOTIFICATIONS_NOT_CONFIGURED` | `NOTIFICATIONS_ADMIN_SECRET` is missing or shorter than 16 characters. |
| `503 TEST_TOOLS_NOT_CONFIGURED` | `TEST_TOOLS_SECRET` is missing or shorter than 16 characters. |
| `403 TEST_TOOLS_UNSAFE_DATABASE` | `DATABASE_URL` and `TEST_DATABASE_URL` are not both configured to the same isolated PostgreSQL identity, or contain override query params (`host`, `hostaddr`, `service`, `port`, `dbname`). |
| `500 WEBHOOK_NOT_CONFIGURED` | `PAYMENT_WEBHOOK_SECRET` is missing or shorter than 16 characters. |
| `TEST_DATABASE_URL is required for integration tests` | Integration tests refuse to run without an explicit isolated `TEST_DATABASE_URL`. See [TESTING.md](TESTING.md). |
