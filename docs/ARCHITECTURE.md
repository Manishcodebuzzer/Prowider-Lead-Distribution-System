# Architecture Overview

This document describes the actual implemented architecture of the **Prowider – Lead Generation & Automatic Distribution System**.

---

## 1. High-Level Architecture

The application follows a layered Next.js App Router architecture with strict separation between presentation, HTTP transport, validation, business logic, and persistence:

```mermaid
flowchart TD
    Browser["Browser Client<br/>/request-service, /dashboard, /test-tools"]
    ApiClient["API Client<br/>src/lib/api-client.ts"]
    Routes["App Router Route Handlers<br/>src/app/api/**/route.ts"]
    Auth["Security Guards<br/>webhook-signature.ts, test-tools-auth.ts, notifications-auth.ts"]
    Validation["Zod Validation<br/>src/lib/validations/**"]
    Services["Domain Services<br/>src/services/**"]
    Selector["Pure Round-Robin Selector<br/>allocation-selector.ts"]
    Prisma["Prisma 7 Client (@prisma/adapter-pg)<br/>src/lib/db/prisma.ts"]
    DB[("PostgreSQL / Neon<br/>12 tables, 6 enums")]
    Sender["NotificationSender<br/>(simulated default)"]

    Browser --> ApiClient
    ApiClient --> Routes
    Routes --> Auth
    Routes --> Validation
    Validation --> Services
    Services --> Selector
    Services --> Prisma
    Prisma --> DB
    Services --> Sender
```

---

## 2. Frontend and Backend Responsibilities

### Frontend (`src/app/**`, `src/components/**`)
- **`/request-service`** (`service-enquiry-form.tsx`): Fetches active services from `GET /api/services`, performs client-side validation via `src/lib/enquiry-form.ts`, submits via `POST /api/leads`, prevents duplicate in-flight submissions, handles `409 DUPLICATE_LEAD`, and clearly reports both `ALLOCATED` and saved-but-unallocated (`FAILED`) outcomes.
- **`/dashboard`** (`provider-dashboard.tsx`): Read-only provider dashboard displaying all providers, service roles (`MANDATORY` / `ROTATING` / `UNASSIGNED`), monthly quota usage, provider-filtered leads with search/status filter/pagination, lead assignment and attempt details, and latest subscription status. Uses `usePolling()` (`src/components/dashboard/use-polling.ts`) for 5-second visibility-aware refresh with `AbortController` cancellation and overlap prevention.
- **`/test-tools`** (`testing-panel.tsx`): Protected operator UI holding `TEST_TOOLS_SECRET` strictly in React state (never in `localStorage`, `sessionStorage`, cookies, or URLs). Supports 1/10/20 lead bursts, webhook simulations, overview inspection, protected lead retry, and confirmed synthetic-data cleanup.
- **No database access or secrets** exist in client components.

### Backend (`src/app/api/**`, `src/services/**`, `src/lib/**`)
- **Route handlers** stay thin: check auth guard (where applicable), parse JSON safely, validate input with Zod, call a domain service, and map errors through `handleApiError()`.
- **Domain services** own transactions, row-level locking, business rules, DTO mapping, and idempotency invariants.
- **Configuration** (`src/config/distribution-rules.ts`) defines canonical service rules and shared Prisma interactive transaction options (`maxWait: 20_000`, `timeout: 30_000`).

---

## 3. Request Lifecycle

1. Request arrives at a Next.js App Router route handler (`src/app/api/**/route.ts`).
2. Protected endpoints run their guard **before** parsing body or querying PostgreSQL:
   - `POST /api/webhook/payment-success`: reads raw body text first, validates `x-webhook-signature` via HMAC-SHA256 + `crypto.timingSafeEqual()`.
   - `/api/test-tools/**`: runs `assertTestToolsAccess()`; the four mutating `POST` routes also run `assertTestToolsMutationAllowed()`.
   - `POST /api/notifications/[id]/retry`: runs `assertNotificationsAdminAccess()`.
3. Request JSON, route params, and query strings are validated with Zod schemas in `src/lib/validations/**`.
4. Route delegates to a service in `src/services/**` (which lazily calls `getPrismaClient()` unless a test injects `options.prisma`).
5. Responses return JSON `{ data }` (single resource), `{ data, pagination }` (paginated lists), or `{ error, code, details? }` (errors via `handleApiError()`).

---

## 4. Authentication and Security Flow

The project does **not** implement end-user login or session auth. Instead, it uses three independent shared-secret mechanisms:

| Mechanism | Header | Env Var | Validation | Fail-Closed Behavior |
| --- | --- | --- | --- | --- |
| Payment webhook HMAC | `x-webhook-signature` | `PAYMENT_WEBHOOK_SECRET` (min 16) | HMAC-SHA256 over raw body, accepts `<hex>` or `sha256=<hex>`, `crypto.timingSafeEqual` | `500 WEBHOOK_NOT_CONFIGURED`, `401 INVALID_WEBHOOK_SIGNATURE` |
| Notification admin | `x-notifications-admin-secret` | `NOTIFICATIONS_ADMIN_SECRET` (min 16) | SHA-256 digest of both values + `crypto.timingSafeEqual` | `503 NOTIFICATIONS_NOT_CONFIGURED`, `401 NOTIFICATIONS_UNAUTHORIZED` |
| Test tools | `x-test-tools-secret` | `TEST_TOOLS_SECRET` (min 16) + `ALLOW_TEST_TOOLS` | SHA-256 digest + `crypto.timingSafeEqual`, plus DB identity check on mutations | `403 TEST_TOOLS_DISABLED` (prod default), `503 TEST_TOOLS_NOT_CONFIGURED`, `401 TEST_TOOLS_UNAUTHORIZED`, `403 TEST_TOOLS_UNSAFE_DATABASE` |

`evaluateTestToolsMutationSafety()` requires in **all** environments that `DATABASE_URL` and `TEST_DATABASE_URL` are both valid PostgreSQL URLs resolving to the same normalized database identity (including Neon `-pooler` stripping), blocks any URL with destination override params (`host`, `hostaddr`, `service`, `port`, `dbname`), and rejects matches against `PRODUCTION_DATABASE_URL`.

> **Current gap:** Provider management endpoints (`/api/providers/**`), `POST /api/subscribe`, `GET /api/payments/events`, lead read endpoints, and `POST /api/leads/[id]/retry` do not currently enforce authentication. The public `/dashboard` intentionally exposes read-only controls only.

---

## 5. Lead Submission and Allocation Lifecycle

`createAndAllocateLead()` (`src/services/lead.service.ts`) separates capture, atomic allocation, business-failure recording, and notification delivery:

```mermaid
sequenceDiagram
    participant C as Client
    participant API as POST /api/leads
    participant LS as lead.service.ts
    participant AS as allocation.service.ts
    participant DB as PostgreSQL
    participant NS as notification.service.ts
    participant S as NotificationSender

    C->>API: JSON lead enquiry
    API->>LS: createAndAllocateLead(input)
    LS->>DB: Find active service by slug
    LS->>DB: Tx 1: Insert Lead (PENDING_ALLOCATION) + AllocationAttempt (PENDING)
    alt Duplicate (mobileNumber, serviceId)
        DB-->>LS: P2002
        LS-->>C: 409 DUPLICATE_LEAD
    end
    LS->>AS: allocateLeadAtomically()
    AS->>DB: Tx 2: Lock service (FOR SHARE), allocation_state (FOR UPDATE), lead (FOR UPDATE)
    AS->>DB: Ensure & lock provider_monthly_quotas ORDER BY provider_id ASC FOR UPDATE
    AS->>AS: selectProvidersForService() (pure round-robin)
    alt AllocationRuleError
        DB-->>AS: Rollback Tx 2 (zero quota/rotation change)
        LS->>DB: Tx 3: Mark Lead & Attempt FAILED
        LS-->>C: 201 { lead: FAILED, assignments: [] }
    else Unexpected DB/Infra error
        DB-->>AS: Rollback Tx 2 (Lead stays PENDING_ALLOCATION, Attempt PENDING)
        LS-->>C: 500 / 503 error
    else Success
        AS->>DB: Batch UPDATE quotas, createManyAndReturn assignments, update rotation_index, finalize Lead/Attempt
        AS->>DB: ensureNotificationsForAssignments() (PENDING outbox rows, skipDuplicates)
        DB-->>AS: Commit Tx 2
        LS->>NS: dispatchNotificationsForAssignments() (post-commit, non-throwing)
        NS->>DB: Single-query claim (UPDATE ... RETURNING + JOIN)
        NS->>S: send(payload)
        NS->>DB: Single-query fenced finalize (UPDATE ... RETURNING)
        LS-->>C: 201 { lead: ALLOCATED, assignments: [3] }
    end
```

`retryLeadAllocation()` reuses the exact same `allocateLeadAtomically()` transaction after locking the lead row `FOR UPDATE` and rejecting already-`ALLOCATED` leads with `409 LEAD_ALREADY_ALLOCATED`.

---

## 6. Provider Selection and Rotation

Implemented as a pure function in `src/services/allocation-selector.ts`, driven by `DISTRIBUTION_RULES` in `src/config/distribution-rules.ts`:

| Service Slug | Mandatory Providers | Rotating Pool | Rotating Picks |
| --- | --- | --- | --- |
| `service-1` | `provider1@example.com` | Providers 2, 3, 4 | 2 |
| `service-2` | `provider5@example.com` | Providers 6, 7, 8 | 2 |
| `service-3` | `provider1@example.com`, `provider4@example.com` | Providers 2, 3, 5, 6, 7, 8 | 1 |

Selection rules:
1. Every mandatory provider must exist, be mapped in `provider_services`, be active (`is_active = true`), and have remaining monthly quota (`used_count < quota_limit`). Otherwise throws `MANDATORY_PROVIDER_UNAVAILABLE` or `MANDATORY_PROVIDER_QUOTA_EXHAUSTED`.
2. Rotating providers are scanned starting from `allocation_states.rotation_index` modulo pool length, skipping inactive or quota-exhausted providers.
3. If fewer than `rotatingCount` eligible rotating providers exist, throws `INSUFFICIENT_ROTATING_PROVIDERS`.
4. `nextRotationIndex` advances persistently in PostgreSQL only when allocation commits.

---

## 7. Monthly Quota Enforcement

- Quota rows are keyed by `(provider_id, month)` where `month` is normalized to UTC midnight on the 1st of the calendar month (`getUtcMonthStart()` in `src/lib/date.ts`).
- `allocateLeadAtomically()` lazily creates missing current-month quota rows with `createMany({ skipDuplicates: true })` using each provider's default `monthly_quota`.
- Candidate rows are fetched with `ORDER BY p."id" ASC` and quota rows are locked with `ORDER BY "provider_id" ASC FOR UPDATE`.
- Quota increments execute in a single guarded batch statement:
  `UPDATE "provider_monthly_quotas" SET "used_count" = "used_count" + 1, "updated_at" = NOW() WHERE "month" = $1::date AND "used_count" < "quota_limit" AND "provider_id" IN (...)`
  and verify `affected === selectedIdsSorted.length`.
- Updating `provider.monthlyQuota` via `PATCH /api/providers/[id]` changes future months by default; current-month changes require explicit `applyToCurrentMonth: true` and cannot lower `quotaLimit` below `usedCount`.
- A verified `payment.succeeded` webhook resets the current UTC month's `used_count` to `0` while preserving `quota_limit`, strictly once on genuine transition to `PaymentStatus.SUCCESS`.

---

## 8. Database Transactions and Concurrency Handling

All interactive transactions pass `ALLOCATION_TRANSACTION_OPTIONS` (`maxWait: 20_000`, `timeout: 30_000`).

### Deadlock-Free Lock Orders
- **`allocateLeadAtomically()`:** `services` (`FOR SHARE`) → `allocation_states` (`FOR UPDATE`) → `leads` (`FOR UPDATE`) → `provider_monthly_quotas` (`ORDER BY provider_id ASC FOR UPDATE`) → `lead_assignments` / `notifications` (newly inserted rows only).
- **`processVerifiedPaymentWebhook()`:** `payments` (`FOR UPDATE`) → `subscriptions` (`FOR UPDATE`) → `provider_monthly_quotas` (`FOR UPDATE`, only when transitioning to `SUCCESS`).
- **`updateProvider()` / `upsertProviderQuotaForMonth()`:** `providers` (`FOR UPDATE`) → `provider_monthly_quotas` (`FOR UPDATE`).
- **`clearSyntheticTestData()`:** deletes child rows in FK-safe order (`notifications` → `lead_assignments` → `allocation_attempts` → `leads`), locks `provider_monthly_quotas` sorted by `providerId:month`, skips decrementing if a `PROCESSED` `payment.succeeded` event occurred at/after the earliest deleted synthetic assignment, and deletes only `evt_testtool_*` events (using literal `starts_with()`) whose payment has no non-test events.

---

## 9. Notification Outbox, Delivery, and Lease Recovery

```mermaid
stateDiagram-v2
    [*] --> PENDING: Created inside allocateLeadAtomically() (attempts=0)
    PENDING --> PENDING: Claimed (attempts+1, nextRetryAt=now+60s)
    PENDING --> SENT: Sender ok=true (fenced by status=PENDING & attempts)
    PENDING --> FAILED: Sender ok=false or throws (fenced, nextRetryAt=backoff)
    FAILED --> PENDING: Manual retry or due retry (attempts+1, lease set)
    PENDING --> PENDING: Expired lease reclaimed (nextRetryAt <= now)
    SENT --> [*]: Rejects further retries (409 NOTIFICATION_ALREADY_SENT)
```

- **Outbox durability:** `ensureNotificationsForAssignments()` runs inside `allocateLeadAtomically()` using `createMany({ skipDuplicates: true })` (enforced by `@unique lead_assignment_id`).
- **Single-query atomic claim:** `WITH claimed AS (UPDATE "notifications" ... RETURNING ...) SELECT ... INNER JOIN ...` avoids holding an interactive transaction during claim and returns `404`/`409` on rejection via a follow-up read.
- **Single-query fenced finalization:** `UPDATE "notifications" ... WHERE id = $1 AND status = 'PENDING' AND attempts = $2 RETURNING ...` prevents a stale worker from overwriting a newer attempt.
  - On 0 rows: manual retry throws `409 NOTIFICATION_LEASE_LOST`; automatic dispatch returns `delivered: false` without overwriting state.
- **Backoff:** Exponential `1m, 2m, 4m, 8m, ...` capped at `60m` (`NOTIFICATION_BACKOFF_BASE_MS = 60_000`, `NOTIFICATION_BACKOFF_CAP_MS = 3_600_000`). Manual authorized retries bypass `nextRetryAt` backoff but still reject `SENT` and active leases (`60s`).
- **Error hygiene:** `sanitizeNotificationError()` keeps only the first line (stripping stacks), redacts database/mail/cache/queue/HTTP URLs, `Bearer`/`Basic` auth headers, and credential key-value pairs (including `access_token`, `client_secret`, `refresh_token`, and underscore-prefixed variants), and truncates to 500 characters. Post-commit dispatch catches log only the error class name.

---

## 10. Error Handling

Centralized in `src/lib/errors.ts`:

| Error Type | HTTP Status | Error Code |
| --- | --- | --- |
| `ValidationError` / `ZodError` | `400` | `VALIDATION_ERROR` |
| `NotFoundError` | `404` | Domain code (e.g., `LEAD_NOT_FOUND`, `PROVIDER_NOT_FOUND`, `NOTIFICATION_NOT_FOUND`) |
| `ConflictError` | `409` | Domain code (e.g., `DUPLICATE_LEAD`, `LEAD_ALREADY_ALLOCATED`, `NOTIFICATION_ALREADY_SENT`, `NOTIFICATION_DELIVERY_IN_PROGRESS`, `NOTIFICATION_LEASE_LOST`, `MANDATORY_MAPPING_PROTECTED`, `ROTATING_MAPPING_PROTECTED`) |
| Prisma `P2002` | `409` | `CONFLICT` |
| Prisma `P2025` | `404` | `NOT_FOUND` |
| Prisma `P2028` / `P2034` | `503` | `TRANSACTION_TIMEOUT` / `TRANSACTION_CONFLICT` |
| Unhandled errors | `500` | `INTERNAL_ERROR` (logs only `error.name`; never exposes SQL, credentials, or stack traces) |
