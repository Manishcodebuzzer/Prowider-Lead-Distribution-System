# API Reference

All endpoints are served from Next.js App Router Route Handlers under `src/app/api/**`.

## Common Conventions

- **Content type:** `application/json`
- **Success envelopes:**
  - Single resource / action: `{ "data": <payload> }`
  - Paginated list: `{ "data": [...], "pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 } }`
- **Error envelope** (`src/lib/errors.ts`):
  ```json
  {
    "error": "Human-readable message",
    "code": "ERROR_CODE",
    "details": []
  }
  ```
  `details` is omitted when not applicable. Zod validation failures return `400` with `code: "VALIDATION_ERROR"` and `details: [{ "path": "...", "message": "..." }]`.

---

## 1. System & Catalog

### `GET /api/health`
- **Auth:** None
- **Purpose:** Liveness endpoint.
- **Response (`200`):**
  ```json
  { "status": "ok", "service": "Prowider", "timestamp": "2026-12-22T12:00:00.000Z" }
  ```

### `GET /api/services`
- **Auth:** None
- **Purpose:** Lists active services available for customer enquiries.
- **Response (`200`):** `{ "data": ServiceSummaryDto[] }` (`id`, `name`, `slug`, `description`).
- **Errors:** `500 INTERNAL_ERROR`.

---

## 2. Leads

### `POST /api/leads`
- **Auth:** None
- **Purpose:** Validates and persists a new lead, synchronously runs atomic allocation, and dispatches notifications post-commit.
- **Request body (`createLeadSchema`):**
  - `customerName`: string, trimmed, 2–150 chars
  - `mobileNumber`: string, normalized via `normalizeMobileNumber()`, 10–15 digits (optional leading `+`)
  - `city`: string, trimmed, 2–120 chars
  - `description`: string, trimmed, 1–2000 chars
  - `serviceSlug`: string, trimmed, 1–80 chars
- **Response (`201`):**
  `{ "data": { "lead": LeadDto (without assignmentCount), "assignments": LeadAssignmentDto[], "attempt": AllocationAttemptDto } }`
  Returns `201` for both `ALLOCATED` and business-failed (`FAILED`, `assignments: []`) leads because the enquiry is durably saved.
- **Errors:**
  - `400 VALIDATION_ERROR` (invalid JSON or schema mismatch)
  - `404 SERVICE_NOT_FOUND` (service missing or inactive)
  - `409 DUPLICATE_LEAD` (duplicate `(mobileNumber, serviceId)`, includes `details: { existingLeadId, existingStatus }`)
  - `503 TRANSACTION_TIMEOUT` / `TRANSACTION_CONFLICT`
  - `500 INTERNAL_ERROR` (unexpected infra failure; lead remains `PENDING_ALLOCATION`)

### `GET /api/leads`
- **Auth:** None
- **Purpose:** Paginated, filterable lead listing.
- **Query params (`leadListQuerySchema`):**
  - `page`: int ≥ 1 (default `1`)
  - `limit`: int 1–100 (default `20`)
  - `status`: `PENDING_ALLOCATION | ALLOCATED | FAILED` (optional)
  - `serviceSlug`: string, 1–80 chars (optional)
  - `providerId`: UUID (optional; filters leads assigned to that provider)
  - `search`: string, 1–150 chars (case-insensitive match on `customerName`, `mobileNumber`, `city`)
  - `sortBy`: `createdAt | updatedAt` (default `createdAt`)
  - `sortOrder`: `asc | desc` (default `desc`)
- **Response (`200`):** `PaginatedResponse<LeadDto>`.
- **Errors:** `400 VALIDATION_ERROR`, `500 INTERNAL_ERROR`.

### `GET /api/leads/[id]`
- **Auth:** None
- **Purpose:** Retrieves full lead details including assignments and allocation attempts.
- **Path params:** `id` (UUID)
- **Response (`200`):** `{ "data": LeadDetailDto }` (includes `assignments: LeadAssignmentDto[]` and `allocationAttempts: AllocationAttemptDto[]`).
- **Errors:** `400 VALIDATION_ERROR`, `404 LEAD_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `GET /api/leads/[id]/assignments`
- **Auth:** None
- **Purpose:** Lists assignments for a lead ordered by `assignedAt ASC`.
- **Path params:** `id` (UUID)
- **Response (`200`):** `{ "data": LeadAssignmentDto[] }`.
- **Errors:** `400 VALIDATION_ERROR`, `404 LEAD_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `GET /api/leads/[id]/attempts`
- **Auth:** None
- **Purpose:** Lists allocation attempts for a lead ordered by `attemptedAt DESC`.
- **Path params:** `id` (UUID)
- **Response (`200`):** `{ "data": AllocationAttemptDto[] }`.
- **Errors:** `400 VALIDATION_ERROR`, `404 LEAD_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `POST /api/leads/[id]/retry`
- **Auth:** None (unauthenticated; see security notes in [DEPLOYMENT.md](DEPLOYMENT.md))
- **Purpose:** Retries allocation for a `PENDING_ALLOCATION` or `FAILED` lead using `allocateLeadAtomically()` and records a new `AllocationAttempt`.
- **Path params:** `id` (UUID)
- **Response (`200`):** `{ "data": CreateLeadResultDto }`.
- **Errors:** `400 VALIDATION_ERROR`, `404 LEAD_NOT_FOUND`, `409 LEAD_ALREADY_ALLOCATED`, `503`, `500`.

---

## 3. Providers & Quotas

> Note: All `/api/providers/**` routes are currently unauthenticated.

### `POST /api/providers`
- **Request body (`createProviderSchema`):**
  - `name`: string, trimmed, 2–150 chars
  - `email`: optional/nullable valid email (lowercased, max 255 chars)
  - `phone`: optional/nullable normalized mobile (10–15 digits, optional leading `+`)
  - `isActive`: boolean (default `true`)
  - `monthlyQuota`: int 1–10000 (default `10`)
- **Response (`201`):** `{ "data": ProviderDto }`.
- **Errors:** `400 VALIDATION_ERROR`, `409` (duplicate email), `500 INTERNAL_ERROR`.

### `GET /api/providers`
- **Query params (`providerListQuerySchema`):**
  - `page` (default `1`), `limit` (1–100, default `20`)
  - `isActive`: `"true" | "false"` (optional)
  - `serviceSlug`: string, 1–80 chars (optional)
  - `search`: string, 1–150 chars (optional)
  - `sortBy`: `name | createdAt | updatedAt` (default `name`)
  - `sortOrder`: `asc | desc` (default `asc`)
- **Response (`200`):** `PaginatedResponse<ProviderDto>` (includes `services` with rule roles and `currentMonthQuota`).
- **Errors:** `400 VALIDATION_ERROR`, `500 INTERNAL_ERROR`.

### `GET /api/providers/[id]`
- **Path params:** `id` (UUID)
- **Response (`200`):** `{ "data": ProviderDetailDto }` (adds `ruleImpacts`).
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `PATCH /api/providers/[id]`
- **Path params:** `id` (UUID)
- **Request body (`updateProviderSchema`):** at least one of `name`, `email`, `phone`, `isActive`, `monthlyQuota` required.
  - `applyToCurrentMonth`: boolean (default `false`; requires `monthlyQuota` when `true`).
  - Changing or clearing `email` for providers referenced by `DISTRIBUTION_RULES` is rejected (`409`).
  - Setting current-month `quotaLimit` below `usedCount` is rejected.
- **Response (`200`):** `{ "data": ProviderDetailDto }`.
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND`, `409` (duplicate email, rule-protected email, quota below `usedCount`), `500 INTERNAL_ERROR`.

### `PATCH /api/providers/[id]/status`
- **Path params:** `id` (UUID)
- **Request body (`updateProviderStatusSchema`):** `{ "isActive": boolean }`.
- **Response (`200`):** `{ "data": ProviderStatusResultDto }` (`provider`, `ruleImpacts`).
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `GET /api/providers/[id]/services`
- **Path params:** `id` (UUID)
- **Response (`200`):** `{ "data": ProviderServiceSummaryDto[] }`.
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `POST /api/providers/[id]/services`
- **Path params:** `id` (UUID)
- **Request body (`addProviderServiceSchema`):** `{ "serviceSlug": string }` (1–80 chars).
- **Response (`201`):** `{ "data": ProviderServiceSummaryDto }`.
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND` / `SERVICE_NOT_FOUND`, `409` (duplicate mapping), `500 INTERNAL_ERROR`.

### `DELETE /api/providers/[id]/services/[serviceId]`
- **Path params:** `id` (UUID), `serviceId` (UUID)
- **Behavior:** Allows deletion of `UNASSIGNED` mappings; blocks rule-referenced mappings.
- **Response (`200`):** `{ "data": { ... } }`.
- **Errors:** `400 VALIDATION_ERROR`, `404`, `409 MANDATORY_MAPPING_PROTECTED`, `409 ROTATING_MAPPING_PROTECTED`, `500 INTERNAL_ERROR`.

### `GET /api/providers/[id]/quotas`
- **Path params:** `id` (UUID)
- **Query params (`providerQuotaQuerySchema`):**
  - `month`: `YYYY-MM` (optional, valid UTC month 01–12)
  - `limit`: int 1–60 (default `12`)
- **Response (`200`):** `{ "data": ProviderQuotaDto[] }`.
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `PUT /api/providers/[id]/quotas/[month]`
- **Path params:** `id` (UUID), `month` (`YYYY-MM`)
- **Request body (`updateProviderQuotaSchema`):** `{ "quotaLimit": int (1..10000) }`.
- **Behavior:** Upserts quota for the UTC month without altering `usedCount`; rejects `quotaLimit < usedCount`.
- **Response (`200`):** `{ "data": ProviderQuotaDto }`.
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND`, `409` (quota below `usedCount`), `500 INTERNAL_ERROR`.

---

## 4. Subscriptions & Payments

### `POST /api/subscribe`
- **Auth:** None
- **Purpose:** Atomically creates a `PENDING` `Subscription` and a `PENDING` `Payment` with a unique `externalReference` (`sub_<uuid>`). Never activates the subscription prior to webhook verification.
- **Request body (`createSubscriptionSchema`):**
  - `providerId`: UUID
  - `amount`: positive number/string with ≤ 2 decimals, max `9999999999.99` (formatted to 2 decimals)
  - `currency`: 3-letter ISO code (uppercased, default `"INR"`)
- **Response (`201`):** `{ "data": SubscribeResultDto }` (`subscription`, `payment`).
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `GET /api/providers/[id]/subscriptions`
- **Auth:** None
- **Path params:** `id` (UUID)
- **Query params (`subscriptionListQuerySchema`):** `page` (default `1`), `limit` (1–100, default `20`).
- **Response (`200`):** `PaginatedResponse<SubscriptionDto>` (includes `payments: PaymentSummaryDto[]`).
- **Errors:** `400 VALIDATION_ERROR`, `404 PROVIDER_NOT_FOUND`, `500 INTERNAL_ERROR`.

### `POST /api/webhook/payment-success`
- **Auth:** HMAC-SHA256 signature in `x-webhook-signature` header (`<hex>` or `sha256=<hex>`) computed over the **exact raw request body** using `PAYMENT_WEBHOOK_SECRET` (min 16 chars), verified via `crypto.timingSafeEqual()`.
- **Request body (`paymentWebhookSchema`):**
  - `eventId`: string, 1–255 chars
  - `eventType`: `"payment.succeeded" | "payment.failed"`
  - `externalReference`: string, 1–255 chars
  - `amount`: positive decimal (≤ 2 decimal places)
  - `currency`: 3-letter ISO code
  - `occurredAt`: ISO datetime with offset (optional)
- **Behavior:** Locks `payments` → `subscriptions` → `provider_monthly_quotas` (only on genuine transition to `SUCCESS`). Records `payment_events` idempotently; prevents stale/out-of-order events from reverting a `SUCCESS` payment; resets current UTC month `used_count` to `0` once while preserving `quota_limit`.
- **Response:**
  - `200`: `{ "data": WebhookProcessingResultDto }` for `outcome` in `processed | duplicate_ignored | ignored`
  - `400`: `{ "data": WebhookProcessingResultDto }` for `outcome: "rejected"` (e.g., amount/currency mismatch)
- **Errors:** `400 VALIDATION_ERROR`, `401 INVALID_WEBHOOK_SIGNATURE`, `404` (unknown `externalReference`), `500 WEBHOOK_NOT_CONFIGURED` / `INTERNAL_ERROR`.

### `GET /api/payments/events`
- **Auth:** None
- **Query params (`paymentEventListQuerySchema`):**
  - `page` (default `1`), `limit` (1–100, default `20`)
  - `paymentId`: UUID (optional)
  - `processingStatus`: `RECEIVED | PROCESSED | IGNORED | FAILED` (optional)
  - `eventType`: string, 1–120 chars (optional)
- **Response (`200`):** `PaginatedResponse<PaymentEventSummaryDto>` (does not return raw `payload` JSON).
- **Errors:** `400 VALIDATION_ERROR`, `500 INTERNAL_ERROR`.

---

## 5. Notifications (Protected)

### `POST /api/notifications/[id]/retry`
- **Auth:** Required header `x-notifications-admin-secret` matching `NOTIFICATIONS_ADMIN_SECRET` (min 16 chars; constant-time SHA-256 digest comparison). Does not accept `TEST_TOOLS_SECRET`.
- **Path params:** `id` (UUID)
- **Behavior:** Bypasses `nextRetryAt` backoff for authorized manual recovery. Claims with a 60s lease via single-query `UPDATE ... RETURNING`, invokes `NotificationSender` outside any DB transaction, and finalizes via fenced `UPDATE ... RETURNING`.
- **Response (`200`):** `{ "data": NotificationRetryResultDto }` (`id`, `leadAssignmentId`, `status`, `attempts`, `lastError`, `nextRetryAt`, `sentAt`, `createdAt`, `updatedAt`, `delivered`). Returned for both succeeded and failed delivery attempts.
- **Errors:**
  - `400 VALIDATION_ERROR` (invalid UUID)
  - `401 NOTIFICATIONS_UNAUTHORIZED` (missing or wrong secret)
  - `404 NOTIFICATION_NOT_FOUND`
  - `409 NOTIFICATION_ALREADY_SENT`
  - `409 NOTIFICATION_DELIVERY_IN_PROGRESS`
  - `409 NOTIFICATION_LEASE_LOST` (lease expired and was reclaimed before finalization)
  - `503 NOTIFICATIONS_NOT_CONFIGURED` (env var missing or `< 16` chars)
  - `500 INTERNAL_ERROR`

---

## 6. Test Tools (Protected)

All five routes enforce `assertTestToolsAccess(request)` using header `x-test-tools-secret` (`TEST_TOOLS_SECRET`, min 16 chars). In production (`NODE_ENV === "production"`), all routes return `403 TEST_TOOLS_DISABLED` unless `ALLOW_TEST_TOOLS === "true"`.

All four `POST` routes additionally enforce `assertTestToolsMutationAllowed()`, requiring in **all** environments that `DATABASE_URL` and `TEST_DATABASE_URL` are both valid PostgreSQL URLs (no destination override query params) matching the same normalized database identity and not matching `PRODUCTION_DATABASE_URL`.

### `GET /api/test-tools/overview`
- **Auth:** `assertTestToolsAccess`
- **Response (`200`):** `{ "data": TestToolsOverviewDto }` (`generatedAt`, `mutationSafety`, `providers`, `allocationStates`, `pendingOrFailedLeads`, `recentAttempts`, `recentPaymentEvents`, `recentSubscriptions`, `syntheticCounts`).

### `POST /api/test-tools/leads/burst`
- **Auth:** `assertTestToolsAccess` + `assertTestToolsMutationAllowed`
- **Request body (`leadBurstSchema`):**
  - `count`: `1 | 10 | 20`
  - `serviceSlug`: `"service-1" | "service-2" | "service-3"`
- **Behavior:** Runs `count` concurrent calls to `createAndAllocateLead()` via `Promise.allSettled()` with synthetic `[TEST-TOOL] ` markers and reserved `+99` mobile numbers. Consumes real quota and advances rotation state on the configured test database.
- **Response (`200`):** `{ "data": LeadBurstResultDto }`.

### `POST /api/test-tools/leads/[id]/retry`
- **Auth:** `assertTestToolsAccess` + `assertTestToolsMutationAllowed`
- **Path params:** `id` (UUID)
- **Behavior:** Delegates directly to `retryLeadAllocation(id)`.
- **Response (`200`):** `{ "data": CreateLeadResultDto }`.
- **Errors:** `400`, `401`, `403`, `404 LEAD_NOT_FOUND`, `409 LEAD_ALREADY_ALLOCATED`, `503`.

### `POST /api/test-tools/webhooks/simulate`
- **Auth:** `assertTestToolsAccess` + `assertTestToolsMutationAllowed`
- **Request body (`webhookSimulateSchema`):**
  - `mode`: `"success" | "failed" | "duplicate" | "invalid_signature"`
  - `providerId`: UUID (optional; used for `success` / `failed`)
  - `eventId`: string starting with `"evt_testtool_"` (optional; used for `duplicate`)
- **Behavior:** Signs server-side with `PAYMENT_WEBHOOK_SECRET` and dispatches through the real webhook handler. Never returns signature or secret. Rejects replaying non-test events.
- **Response (`200`):** `{ "data": WebhookSimulateResultDto }`.

### `POST /api/test-tools/clear`
- **Auth:** `assertTestToolsAccess` + `assertTestToolsMutationAllowed`
- **Request body (`clearTestDataSchema`):** `{ "confirm": "CLEAR_TEST_DATA" }` (exact match).
- **Behavior:** Never uses `TRUNCATE`. Deletes only leads matching **all three** synthetic markers (`customerName` starts with `"[TEST-TOOL] "`, `mobileNumber` starts with `"+99"`, `description` starts with `"[TEST-TOOL] "`) in FK-safe order (`notifications` → `lead_assignments` → `allocation_attempts` → `leads`). Adjusts quotas cautiously (skips if a `PROCESSED` `payment.succeeded` event occurred at/after the earliest deleted synthetic assignment; clamps with `GREATEST(0, ...)`). Deletes only `evt_testtool_*` payment events (literal `starts_with()`) whose payment has no non-test events. Preserves providers, services, `provider_services`, `allocation_states`, subscriptions, payments, and real customer leads.
- **Response (`200`):** `{ "data": ClearTestDataResultDto }`.
