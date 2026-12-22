# Testing Guide

The project uses **Vitest 4.1.12** with two separate configurations:
- **Unit tests:** `vitest.config.ts` (`npm test`) — no database connection required.
- **Integration tests:** `vitest.integration.config.ts` (`npm run test:integration`) — requires a strictly isolated PostgreSQL database (`testTimeout: 60_000`, `hookTimeout: 60_000`, `fileParallelism: false`).

---

## 1. Unit Tests

Run all unit test suites:

```bash
npm test
```

Watch mode:

```bash
npm run test:watch
```

### Unit Test Coverage by File (14 files, 94 tests)

| File | Tests | Scope |
| --- | --- | --- |
| `tests/unit/allocation-selector.test.ts` | 11 | Pure round-robin provider selection for Services 1–3, quota/inactive skips, failures |
| `tests/unit/api-client.test.ts` | 5 | `api-client.ts` GET/POST parsing, errors, invalid JSON, abort handling |
| `tests/unit/dashboard-utils.test.ts` | 2 | Dashboard formatting and helper utilities |
| `tests/unit/db-isolation.test.ts` | 10 | Isolation guard URL normalization, placeholder handling, override param rejection, redaction |
| `tests/unit/enquiry-form.test.ts` | 4 | Customer enquiry form validation and payload shaping |
| `tests/unit/error-handling.test.ts` | 3 | `handleApiError()` mapping and safe 500 error behavior |
| `tests/unit/notification-service.test.ts` | 12 | Backoff, sanitization (URLs/Basic/Bearer/tokens), simulated sender, UUID & admin secret auth, route handler auth-before-validation, stale-worker `count === 0` fencing, safe error-name logging |
| `tests/unit/provider-validation.test.ts` | 9 | Provider, status, mapping, and quota Zod schemas |
| `tests/unit/subscription-validation.test.ts` | 4 | Subscription, webhook, and query Zod schemas |
| `tests/unit/test-tools-auth.test.ts` | 14 | Constant-time secret check, prod disable, fail-closed errors, mutation safety checks, override query param rejection |
| `tests/unit/test-tools-validation.test.ts` | 4 | Burst, webhook simulation, and cleanup confirmation schemas |
| `tests/unit/use-polling.test.ts` | 3 | Visibility pause/resume, overlap prevention, `AbortController` cleanup |
| `tests/unit/validation-and-utils.test.ts` | 9 | Lead validation, UTC month helpers, phone normalization |
| `tests/unit/webhook-signature.test.ts` | 4 | HMAC-SHA256 signing and constant-time verification |

---

## 2. Integration Tests (Isolated PostgreSQL)

### Required Environment Variable

Export a **separate, dedicated empty/test PostgreSQL database URL** (never your development or production DB):

```bash
export TEST_DATABASE_URL="postgresql://USERNAME:PASSWORD@ISOLATED_TEST_HOST/TEST_DB?sslmode=require"
npm run test:integration
```

First-time schema migration on the isolated test database (using its direct unpooled URL):

```bash
DATABASE_URL_UNPOOLED="postgresql://USERNAME:PASSWORD@ISOLATED_TEST_DIRECT_HOST/TEST_DB?sslmode=require" npx prisma migrate deploy
```

### Database Isolation Guard (`tests/integration/db-isolation.ts`)

Every integration suite calls `assertIsolatedTestDatabaseUrl()` inside `beforeAll()` **before** instantiating `PrismaClient` or running any `TRUNCATE`:
- Fails immediately if `TEST_DATABASE_URL` is missing or not a valid `postgresql://` / `postgres://` URL.
- Rejects ambiguous destination override query parameters (`host`, `hostaddr`, `service`, `port`, `dbname`) case-insensitively.
- Compares normalized identity (hostname with Neon `-pooler` suffix stripped, port, percent-decoded database name, Neon endpoint ID) against `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, and `SHADOW_DATABASE_URL` from both `process.env` and `.env`.
- Fails closed if any non-placeholder protected URL is malformed.
- Never prints connection strings, usernames, passwords, or query values in errors.

### Integration Test Coverage by Suite (5 suites, 42 tests)

| File | Tests | Scope |
| --- | --- | --- |
| `tests/integration/allocation.integration.test.ts` | 16 | All 3 services, round-robin cycles, inactive/exhausted mandatory & rotating providers, mid-tx rollback, high-contention same-service & overlapping-service concurrency, duplicate burst, formatted phone dedup, service active recheck, infra failure preservation, UTC month rollover |
| `tests/integration/notification.integration.test.ts` | 8 | Durable creation & idempotency, partial/complete sender failure durability, retry allocation dispatch, manual retry bypassing `nextRetryAt`, `409 SENT`, `404` unknown, active lease rejection & expired lease recovery, stale-worker `NOTIFICATION_LEASE_LOST` & superseded auto-dispatch fencing, error-name-only logging |
| `tests/integration/provider.integration.test.ts` | 7 | Provider CRUD & duplicate email protection, `applyToCurrentMonth` opt-in, rule-protected email lock, active status toggle + allocation integration, mandatory/rotating mapping delete protection, UTC quota management, concurrent quota updates |
| `tests/integration/subscription.integration.test.ts` | 6 | Pending subscription/payment creation, webhook success/failure/mismatch/duplicate/out-of-order events, single-time quota reset, `providerId` lead filtering, safe lead retry & concurrent retry protection |
| `tests/integration/test-tools.integration.test.ts` | 5 | 10-lead concurrent burst, all 4 webhook simulation modes, safe synthetic cleanup, quota-reset skip protection, mixed `evt_testtool_*` + non-test payment event preservation |

---

## 3. Latest Recorded Verification Results

| Check | Status | Details |
| --- | --- | --- |
| `npm test` | **PASS** | **94/94** unit tests passed (14 test files) |
| `npm run typecheck` | **PASS** | 0 TypeScript errors |
| `npm run lint` | **PASS** | 0 ESLint errors or warnings |
| `npx prisma validate` | **PASS** | Schema valid |
| `npm run build` | **PASS** | Next.js 16.5.3 production build succeeded |
| `tests/integration/allocation.integration.test.ts` | **PARTIAL / FAILING** | **12/16 passed** in the latest remote Neon run (4 failures **under investigation**) |
| Full `npm run test:integration` | **NOT YET VERIFIED** | Not yet verified successfully after the Phase 7C allocation/notification optimizations |

---

## 4. Known Integration-Test Limitations

- **Remote Neon latency & contention:** The allocation integration suite executes high-contention bursts (12 and 15 concurrent allocations) and a 9-lead sequential round-robin cycle against a remote Neon database using the default `pg.Pool` size of 10.
- **4 allocation failures under investigation:** Recent optimizations batched quota `UPDATE`s, switched assignment creation to `createManyAndReturn`, converted notification claim/finalize to single-query `UPDATE ... RETURNING`, and changed burst tests from `Promise.all` to `Promise.allSettled`. However, **4/16 tests in `allocation.integration.test.ts` still failed** in the latest remote Neon run and remain under active investigation.
- **No automated DOM/E2E tests:** Frontend components are covered indirectly through pure utility and polling controller tests in Node; there is no Playwright/jsdom suite yet.
- **Manual shell requirement:** `TEST_DATABASE_URL` must be explicitly exported in the shell running `npm run test:integration` (it is intentionally not committed in `.env.example`).
