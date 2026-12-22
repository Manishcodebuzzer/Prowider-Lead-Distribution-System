# Prowider – Lead Generation & Automatic Distribution System

A full-stack lead generation, automatic round-robin provider distribution, monthly quota enforcement, subscription/payment webhook processing, and notification failure recovery system built with Next.js App Router, TypeScript, PostgreSQL, and Prisma 7.

---

## Problem Statement

Service marketplaces must capture customer enquiries without losing leads, enforce per-provider monthly quotas accurately under concurrent traffic, distribute leads fairly across mandatory and rotating provider pools, prevent duplicate submissions, reset quotas safely upon verified subscription payments, and survive downstream notification failures without rolling back valid lead assignments.

---

## Key Features

- **Customer Enquiry Capture (`/request-service`):** Public form backed by `GET /api/services` and `POST /api/leads` with mobile-number normalization, duplicate detection (`409 DUPLICATE_LEAD`), field-level validation, and clear success or pending-allocation messaging.
- **Deterministic Automatic Lead Distribution:** Service-specific rules combine mandatory and round-robin rotating providers across three services and eight providers with persistent rotation indexes (`allocation_states`).
- **Concurrency-Safe Monthly Quotas:** UTC month-normalized quota records (`provider_monthly_quotas`) locked in ascending `provider_id` order (`FOR UPDATE`) and incremented in a single guarded batch SQL update.
- **Provider Management & Quotas:** Full REST API for creating/updating providers, toggling active status, managing service mappings (with protection for mandatory and rotating-pool mappings), and configuring monthly quotas.
- **Read-Only Provider Dashboard (`/dashboard`):** Live provider overview, quota progress indicators, provider-scoped lead search/filter/pagination, lead assignment and allocation-attempt details, latest subscription status, and visibility-aware 5-second polling.
- **Subscription & Secure Payment Webhooks:** Atomic pending subscription/payment creation (`POST /api/subscribe`) and HMAC-SHA256 verified webhook processing (`POST /api/webhook/payment-success`) with timing-safe verification, event idempotency, out-of-order protection, and single-time monthly quota reset.
- **Notification Outbox & Failure Recovery:** Durable `PENDING` notification creation inside the allocation transaction (`createMany({ skipDuplicates: true })`), post-commit delivery outside transactions via an injectable `NotificationSender` (simulated by default), exponential backoff, error redaction, lease-based concurrency protection, stale-worker fencing, and protected manual retry (`POST /api/notifications/[id]/retry`).
- **Protected Testing Panel (`/test-tools`):** Secret-gated (`TEST_TOOLS_SECRET`), production-disabled-by-default (`ALLOW_TEST_TOOLS=true` required) panel for 1/10/20 concurrent synthetic lead bursts, webhook simulations (`success`, `failed`, `duplicate`, `invalid_signature`), database inspection, protected retries, and safe synthetic-data cleanup.

---

## Technology Stack

| Layer | Technology |
| --- | --- |
| Framework | Next.js 16.5.3 (App Router, Turbopack) |
| UI & Styling | React 19.3.1, Tailwind CSS v4, shadcn/ui primitives (`@radix-ui/react-slot`, `class-variance-authority`, `clsx`, `tailwind-merge`), `lucide-react` |
| Language | TypeScript 5.9.3 (strict mode) |
| Validation | Zod 4.6.7 |
| Database | PostgreSQL (Neon supported with pooled + unpooled URLs) |
| ORM & Driver | Prisma 7.10.1 (`@prisma/client`, `@prisma/adapter-pg`), `pg` 8.23.1 |
| Testing | Vitest 4.1.12 (unit + isolated PostgreSQL integration suites) |
| Linting & Tooling | ESLint 9 (`eslint-config-next`), `dotenv`, `jiti` (Prisma seed runner) |

---

## System Architecture Overview

```text
Browser UI (/request-service, /dashboard, /test-tools)
   │
   ▼  fetch (src/lib/api-client.ts)
Next.js App Router API Routes (src/app/api/**)
   │  Zod validation + fail-closed auth guards + handleApiError()
   ▼
Domain Services (src/services/**)
   ├── allocation.service.ts       (atomic lead allocation & locking)
   ├── allocation-selector.ts      (pure round-robin provider selector)
   ├── lead.service.ts             (lead CRUD, filtering, retry orchestration)
   ├── provider.service.ts         (provider lifecycle, mappings, quotas)
   ├── service-catalog.service.ts  (active service listing)
   ├── subscription.service.ts     (subscriptions, HMAC webhooks, quota reset)
   ├── notification.service.ts     (outbox creation, post-commit dispatch, retry/lease)
   ├── notification-sender.ts      (injectable sender + simulated default)
   └── test-tools.service.ts       (synthetic bursts, webhook simulation, cleanup)
   │
   ▼  Prisma 7 + @prisma/adapter-pg
PostgreSQL Database (12 tables, 6 enums)
```

For full lifecycle diagrams, locking order, and error-handling flow, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Project Structure

```text
.
├── docs/
│   ├── API.md                  # Complete REST API reference
│   ├── ARCHITECTURE.md         # System architecture, locking, and diagrams
│   ├── DATABASE.md             # Prisma models, constraints, and indexes
│   ├── DEPLOYMENT.md           # Production deployment guide
│   ├── SETUP.md                # Local setup and troubleshooting
│   └── TESTING.md              # Unit/integration testing guide and current status
├── prisma/
│   ├── migrations/
│   │   ├── 20261222073249_init_schema/
│   │   │   └── migration.sql
│   │   └── migration_lock.toml
│   ├── schema.prisma           # 12 models, 6 enums (Prisma 7)
│   └── seed.ts                 # Idempotent initial seed (3 services, 8 providers)
├── prisma7.config.ts           # Prisma 7 CLI config (unpooled + shadow DB + seed)
├── src/
│   ├── app/
│   │   ├── api/                # 24 Route Handler files
│   │   ├── dashboard/page.tsx
│   │   ├── request-service/page.tsx
│   │   ├── test-tools/page.tsx
│   │   ├── error.tsx
│   │   ├── globals.css
│   │   ├── layout.tsx
│   │   ├── not-found.tsx
│   │   └── page.tsx
│   ├── components/
│   │   ├── dashboard/          # provider-dashboard.tsx, use-polling.ts, dashboard-utils.ts
│   │   ├── forms/              # service-enquiry-form.tsx
│   │   ├── layout/             # site-header.tsx, site-footer.tsx
│   │   ├── testing/            # testing-panel.tsx
│   │   └── ui/                 # alert, badge, button, card, input, label, select, textarea
│   ├── config/
│   │   ├── distribution-rules.ts
│   │   └── site.ts
│   ├── generated/prisma/       # Generated Prisma Client (output path in schema.prisma)
│   ├── lib/
│   │   ├── db/prisma.ts        # Lazy singleton PrismaClient with PrismaPg adapter
│   │   ├── validations/        # env, lead, notification, provider, subscription, test-tools
│   │   ├── api-client.ts
│   │   ├── date.ts
│   │   ├── enquiry-form.ts
│   │   ├── errors.ts
│   │   ├── notifications-auth.ts
│   │   ├── phone.ts
│   │   ├── test-tools-auth.ts
│   │   ├── utils.ts
│   │   └── webhook-signature.ts
│   ├── services/               # Domain business logic layer
│   └── types/                  # Shared DTOs and response types
├── tests/
│   ├── integration/            # 5 isolated-DB suites (42 tests) + db-isolation.ts
│   └── unit/                   # 14 unit test files (94 tests)
├── .env.example
├── components.json
├── eslint.config.mjs
├── next.config.ts
├── postcss.config.mjs
├── tsconfig.json
├── vitest.config.ts
└── vitest.integration.config.ts
```

---

## Prerequisites

- **Node.js:** `>= 20.19.0` (LTS recommended; verified locally with Node.js `v22`)
- **npm:** `>= 10`
- **PostgreSQL:** Local instance or hosted Neon project (separate database required for integration tests)

---

## Installation

```bash
npm install
```

---

## Environment Configuration

Copy `.env.example` to `.env` and populate values (never commit `.env`):

```bash
cp .env.example .env
```

| Variable | Required | Used By | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | Runtime app, `prisma/seed.ts` | Pooled PostgreSQL connection string |
| `DATABASE_URL_UNPOOLED` | For Prisma CLI | `prisma7.config.ts` | Direct PostgreSQL connection for migrations |
| `SHADOW_DATABASE_URL` | Optional (CLI) | `prisma7.config.ts` | Separate shadow database for `prisma migrate dev` |
| `NODE_ENV` | Optional | Runtime | `development`, `test`, or `production` (default `development`) |
| `NEXT_PUBLIC_APP_URL` | Optional | App config placeholder | Public base URL (e.g., `http://localhost:3000`) |
| `PAYMENT_WEBHOOK_SECRET` | For webhooks | `/api/webhook/payment-success`, test-tools simulation | Shared HMAC-SHA256 secret (min 16 chars) |
| `NOTIFICATIONS_ADMIN_SECRET` | For notification retry | `POST /api/notifications/[id]/retry` | Dedicated admin secret (min 16 chars) |
| `TEST_TOOLS_SECRET` | For `/test-tools` APIs | `/api/test-tools/**` | Dedicated test-tools secret (min 16 chars) |
| `ALLOW_TEST_TOOLS` | Production opt-in | `isTestToolsEnabled()`, mutation guard | Must be exactly `"true"` in production to enable test tools |
| `TEST_DATABASE_URL` | Integration tests & test-tool mutations | `tests/integration/db-isolation.ts`, `test-tools-auth.ts` | Isolated test database URL |
| `PRODUCTION_DATABASE_URL` | Optional safety guard | `test-tools-auth.ts` | If set, blocks test-tool mutations when matching `DATABASE_URL` |

See [docs/SETUP.md](docs/SETUP.md) for detailed configuration steps.

---

## Database Setup & Prisma Commands

```bash
# Validate schema against prisma7.config.ts
npm run db:validate

# Generate Prisma Client into src/generated/prisma/
npm run db:generate

# Apply existing migrations to the target database
npx prisma migrate deploy

# Seed initial 3 services, 8 providers, 16 mappings, 3 allocation states, 8 current-month quotas
npm run db:seed
```

---

## Running the Development Server

```bash
npm run dev
```

Open:
- Homepage: `http://localhost:3000`
- Customer Enquiry Form: `http://localhost:3000/request-service`
- Provider Dashboard: `http://localhost:3000/dashboard`
- Protected Testing Panel: `http://localhost:3000/test-tools`

---

## Available npm Scripts

| Script | Command | Description |
| --- | --- | --- |
| `dev` | `next dev` | Start Next.js development server |
| `build` | `next build` | Build production application |
| `start` | `next start` | Start production server |
| `lint` | `eslint` | Run ESLint across repository |
| `typecheck` | `tsc --noEmit` | Run strict TypeScript type check |
| `db:generate` | `prisma generate` | Generate Prisma Client |
| `db:validate` | `prisma validate` | Validate Prisma schema |
| `db:seed` | `prisma db seed` | Run idempotent seed script (`jiti prisma/seed.ts`) |
| `test` | `vitest run` | Run unit test suites |
| `test:watch` | `vitest` | Run unit tests in watch mode |
| `test:integration` | `vitest run --config vitest.integration.config.ts` | Run isolated-DB integration suites |

---

## API Documentation Reference

Full endpoint specifications, request schemas, responses, and error codes are documented in [docs/API.md](docs/API.md).

Summary of route groups:
- **System:** `GET /api/health`, `GET /api/services`
- **Leads:** `POST /api/leads`, `GET /api/leads`, `GET /api/leads/[id]`, `GET /api/leads/[id]/assignments`, `GET /api/leads/[id]/attempts`, `POST /api/leads/[id]/retry`
- **Providers & Quotas:** `POST/GET /api/providers`, `GET/PATCH /api/providers/[id]`, `PATCH /api/providers/[id]/status`, `GET/POST /api/providers/[id]/services`, `DELETE /api/providers/[id]/services/[serviceId]`, `GET /api/providers/[id]/quotas`, `PUT /api/providers/[id]/quotas/[month]`
- **Subscriptions & Payments:** `POST /api/subscribe`, `GET /api/providers/[id]/subscriptions`, `POST /api/webhook/payment-success`, `GET /api/payments/events`
- **Notifications (Protected):** `POST /api/notifications/[id]/retry`
- **Test Tools (Protected):** `GET /api/test-tools/overview`, `POST /api/test-tools/leads/burst`, `POST /api/test-tools/leads/[id]/retry`, `POST /api/test-tools/webhooks/simulate`, `POST /api/test-tools/clear`

---

## Testing Instructions

```bash
# Unit tests (no database required)
npm test

# Isolated PostgreSQL integration tests (requires TEST_DATABASE_URL)
npm run test:integration
```

**Latest recorded verification status:**
- Unit tests (`npm test`): **94/94 passed** (14 files)
- Typecheck (`npm run typecheck`), Lint (`npm run lint`), Prisma validation (`npx prisma validate`), Production build (`npm run build`): **passed**
- Integration tests (`npm run test:integration`): **not yet verified end-to-end after optimization** — the latest remote Neon run had **12/16 passed** in the allocation suite (4 failures under investigation). See [docs/TESTING.md](docs/TESTING.md) for full details and isolation rules.

---

## Allocation & Distribution Workflow

Configured in [src/config/distribution-rules.ts](src/config/distribution-rules.ts):

| Service | Mandatory Provider(s) | Rotating Pool | Rotating Picks | Total Assigned |
| --- | --- | --- | --- | --- |
| `service-1` | Provider 1 | Providers 2, 3, 4 | 2 | 3 |
| `service-2` | Provider 5 | Providers 6, 7, 8 | 2 | 3 |
| `service-3` | Providers 1, 4 | Providers 2, 3, 5, 6, 7, 8 | 1 | 3 |

Every provider starts with a default `monthlyQuota` of `10` per UTC calendar month. All-or-nothing allocation ensures a business failure (`AllocationRuleError`) marks the lead and attempt `FAILED`, creates zero assignments, consumes zero quota, and does not advance `rotation_index`.

---

## Notification Failure Recovery

- **Atomic outbox creation:** `ensureNotificationsForAssignments()` inserts one `PENDING` notification per assignment inside `allocateLeadAtomically()` using `createMany({ skipDuplicates: true })` (unique on `lead_assignment_id`).
- **Post-commit delivery:** `dispatchNotificationsForAssignments()` runs outside allocation transactions using an injectable `NotificationSender` (`simulatedNotificationSender` by default). Failures never roll back committed allocations.
- **Recoverable leases & fencing:** Single-query `UPDATE ... RETURNING` claim and finalization enforce active-lease rejection (`409 NOTIFICATION_DELIVERY_IN_PROGRESS`), expired-lease recovery (60s lease), exponential backoff (1m base, 60m cap), and stale-worker fencing (`409 NOTIFICATION_LEASE_LOST` on manual retry).
- **Protected manual retry:** `POST /api/notifications/[id]/retry` requires `x-notifications-admin-secret` matching `NOTIFICATIONS_ADMIN_SECRET` and bypasses `nextRetryAt` backoff.

---

## Security Considerations

- All secrets are compared in constant time using `crypto.timingSafeEqual()` (HMAC-SHA256 for payment webhooks; SHA-256 digest comparison for `TEST_TOOLS_SECRET` and `NOTIFICATIONS_ADMIN_SECRET`).
- All protected endpoints fail closed (`503` when misconfigured, `401` when unauthorized, `403` when disabled in production or against mismatched databases).
- `test-tools-auth.ts` and `tests/integration/db-isolation.ts` reject ambiguous PostgreSQL destination override parameters (`host`, `hostaddr`, `service`, `port`, `dbname`) case-insensitively and normalize Neon `-pooler` endpoints.
- Notification errors are sanitized (first line only, URLs/credentials/tokens redacted, max 500 chars) and catch blocks log only error class names.
- **Important limitation:** Provider mutation endpoints (`/api/providers/**`), `POST /api/subscribe`, and `POST /api/leads/[id]/retry` are currently unauthenticated. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) before exposing publicly.

---

## Deployment Overview

Build and start with:

```bash
npm run db:generate
npx prisma migrate deploy
npm run build
npm run start
```

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for environment requirements, security hardening checklist, and deployment verification steps.

---

## Future Improvements

- Add authentication/RBAC in front of provider management, lead listing/detail, subscription creation, and public lead retry endpoints.
- Integrate a real email/SMS provider implementing `NotificationSender` and add a background worker polling `notifications` on `(status, next_retry_at)`.
- Resolve the remaining 4 allocation integration test failures on remote Neon.
- Move distribution-rule roles (`MANDATORY` / `ROTATING`) from static config into the database if dynamic rule editing is required.
- Add request rate limiting and structured observability/metrics.
- Expose notification delivery summaries on lead detail endpoints and the provider dashboard.
