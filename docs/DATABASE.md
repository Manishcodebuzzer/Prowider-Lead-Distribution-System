# Database Schema Documentation

Source of truth: [prisma/schema.prisma](../prisma/schema.prisma) and initial migration `prisma/migrations/20261222073249_init_schema/migration.sql`.

- **Database:** PostgreSQL
- **ORM:** Prisma 7.10.1 with `@prisma/adapter-pg`
- **Generated client output:** `src/generated/prisma/`
- **CLI configuration:** `prisma7.config.ts` (`DATABASE_URL_UNPOOLED`, `SHADOW_DATABASE_URL`, seed `jiti prisma/seed.ts`)

---

## 1. Entity Relationship Diagram

```mermaid
erDiagram
    Service ||--o{ ProviderService : offers
    Provider ||--o{ ProviderService : provides
    Service ||--o| AllocationState : rotates
    Service ||--o{ Lead : categorizes
    Lead ||--o{ LeadAssignment : assigned_via
    Provider ||--o{ LeadAssignment : receives
    Lead ||--o{ AllocationAttempt : tracks
    LeadAssignment ||--o| Notification : triggers
    Provider ||--o{ ProviderMonthlyQuota : enforces
    Provider ||--o{ Subscription : holds
    Provider ||--o{ Payment : makes
    Subscription ||--o{ Payment : billed_by
    Payment ||--o{ PaymentEvent : logs
```

---

## 2. Enums

| Enum | Values |
| --- | --- |
| `LeadStatus` | `PENDING_ALLOCATION`, `ALLOCATED`, `FAILED` |
| `SubscriptionStatus` | `PENDING`, `ACTIVE`, `FAILED`, `EXPIRED` |
| `PaymentStatus` | `PENDING`, `SUCCESS`, `FAILED` |
| `PaymentEventProcessingStatus` | `RECEIVED`, `PROCESSED`, `IGNORED`, `FAILED` |
| `NotificationStatus` | `PENDING`, `SENT`, `FAILED` |
| `AllocationAttemptStatus` | `PENDING`, `SUCCEEDED`, `FAILED` |

---

## 3. Models (12 Tables)

### `Service` (`services`)
| Field | Type | Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `name` | `VarChar(120)` | `@unique` |
| `slug` | `VarChar(80)` | `@unique` |
| `description` | `Text` | Required |
| `isActive` (`is_active`) | `Boolean` | Default `true`; indexed |
| `createdAt`, `updatedAt` | `Timestamptz(3)` | Timestamps |

### `Provider` (`providers`)
| Field | Type | Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `name` | `VarChar(150)` | Required |
| `email` | `VarChar(255)?` | `@unique` (nullable) |
| `phone` | `VarChar(32)?` | Nullable |
| `isActive` (`is_active`) | `Boolean` | Default `true`; indexed |
| `monthlyQuota` (`monthly_quota`) | `Int` | Default `10` (future-month default) |
| `createdAt`, `updatedAt` | `Timestamptz(3)` | Timestamps |

### `ProviderService` (`provider_services`)
Many-to-many join between `Provider` and `Service`.
- PK `id` (`UUID`), `providerId` (`provider_id`), `serviceId` (`service_id`), `createdAt`.
- Unique: `@@unique([providerId, serviceId])`.
- Index: `@@index([serviceId])`.
- Referential integrity: `onDelete: Cascade` from both `Provider` and `Service`.

### `Lead` (`leads`)
| Field | Type | Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `customerName` (`customer_name`) | `VarChar(150)` | Required |
| `mobileNumber` (`mobile_number`) | `VarChar(20)` | Normalized before save |
| `city` | `VarChar(120)` | Required |
| `description` | `Text` | Required |
| `serviceId` (`service_id`) | `UUID` | FK → `services.id` (`onDelete: Restrict`) |
| `status` | `LeadStatus` | Default `PENDING_ALLOCATION` |
| `allocationFailureReason` (`allocation_failure_reason`) | `Text?` | Populated on business failures |
| `createdAt`, `updatedAt` | `Timestamptz(3)` | Timestamps |

- **Unique:** `@@unique([mobileNumber, serviceId])` (same mobile can submit different services, not the same service twice).
- **Indexes:** `[serviceId, status]`, `[status, createdAt]`, `[createdAt]`.

### `LeadAssignment` (`lead_assignments`)
- PK `id` (`UUID`), `leadId` (`lead_id`), `providerId` (`provider_id`), `assignedAt` (`assigned_at`).
- Unique: `@@unique([leadId, providerId])`.
- Index: `@@index([providerId, assignedAt])`.
- Referential integrity: `onDelete: Restrict` from both `Lead` and `Provider`.

### `ProviderMonthlyQuota` (`provider_monthly_quotas`)
- PK `id` (`UUID`), `providerId` (`provider_id`), `month` (`@db.Date`, normalized to 1st of UTC month), `quotaLimit` (`quota_limit`, default `10`), `usedCount` (`used_count`, default `0`), timestamps.
- Unique: `@@unique([providerId, month])`.
- Index: `@@index([month])`.
- Referential integrity: `onDelete: Restrict` from `Provider`.

### `AllocationState` (`allocation_states`)
- PK `id` (`UUID`), `serviceId` (`service_id`, `@unique`), `rotationIndex` (`rotation_index`, default `0`), timestamps.
- Referential integrity: `onDelete: Restrict` from `Service`.

### `AllocationAttempt` (`allocation_attempts`)
- PK `id` (`UUID`), `leadId` (`lead_id`), `status` (`AllocationAttemptStatus`, default `PENDING`), `failureReason` (`failure_reason`, `Text?`), `attemptedAt` (`attempted_at`), `completedAt` (`completed_at`).
- Indexes: `[leadId, attemptedAt]`, `[status, attemptedAt]`.
- Referential integrity: `onDelete: Restrict` from `Lead`.

### `Subscription` (`subscriptions`)
- PK `id` (`UUID`), `providerId` (`provider_id`), `status` (`SubscriptionStatus`, default `PENDING`), `startDate` (`start_date`), `endDate` (`end_date`), timestamps.
- Indexes: `[providerId, status]`, `[status, endDate]`.
- Referential integrity: `onDelete: Restrict` from `Provider`.

### `Payment` (`payments`)
- PK `id` (`UUID`), `providerId` (`provider_id`), `subscriptionId` (`subscription_id`), `amount` (`Decimal(12, 2)`), `currency` (`VarChar(3)`), `status` (`PaymentStatus`, default `PENDING`), `externalReference` (`external_reference`, `VarChar(255)`, `@unique`), timestamps.
- Indexes: `[providerId, status]`, `[subscriptionId]`, `[status, createdAt]`.
- Referential integrity: `onDelete: Restrict` from both `Provider` and `Subscription`.

### `PaymentEvent` (`payment_events`)
- PK `id` (`UUID`), `eventId` (`event_id`, `VarChar(255)`, `@unique`), `paymentId` (`payment_id`), `eventType` (`event_type`, `VarChar(120)`), `signatureValid` (`signature_valid`, `Boolean`), `processingStatus` (`processing_status`, default `RECEIVED`), `payload` (`JsonB`), `errorMessage` (`error_message`, `Text?`), `processedAt` (`processed_at`), `createdAt`.
- Indexes: `[paymentId, createdAt]`, `[processingStatus, createdAt]`.
- Referential integrity: `onDelete: Restrict` from `Payment`.

### `Notification` (`notifications`)
- PK `id` (`UUID`), `leadAssignmentId` (`lead_assignment_id`, `@unique`), `status` (`NotificationStatus`, default `PENDING`), `attempts` (`Int`, default `0`), `lastError` (`last_error`, `Text?`), `nextRetryAt` (`next_retry_at`, `Timestamptz(3)?`), `sentAt` (`sent_at`, `Timestamptz(3)?`), timestamps.
- Index: `@@index([status, nextRetryAt])`.
- Referential integrity: `onDelete: Restrict` from `LeadAssignment`.

---

## 4. Referential Integrity Summary

- Only `provider_services` uses `onDelete: Cascade`.
- All transactional and audit tables (`leads`, `lead_assignments`, `allocation_attempts`, `allocation_states`, `provider_monthly_quotas`, `subscriptions`, `payments`, `payment_events`, `notifications`) use `onDelete: Restrict` to prevent accidental loss of historical records.
- Accordingly, synthetic cleanup in `clearSyntheticTestData()` deletes rows in strict child-to-parent order: `notifications` → `lead_assignments` → `allocation_attempts` → `leads`.

---

## 5. Seed Data (`prisma/seed.ts`)

Running `npm run db:seed` (`jiti prisma/seed.ts`) is idempotent and creates:
- **3 services:** `service-1`, `service-2`, `service-3`
- **8 providers:** `Provider 1`–`Provider 8` (`provider1@example.com`–`provider8@example.com`, `monthlyQuota = 10`, `isActive = true`)
- **16 `provider_services` mappings:** Providers 1–4 → Services 1 & 3; Providers 5–8 → Services 2 & 3
- **3 `allocation_states`:** `rotationIndex = 0` on initial creation (never overwritten on re-seed)
- **8 `provider_monthly_quotas`:** current UTC month, `quotaLimit = 10`, `usedCount = 0` on initial creation (never overwritten on re-seed)

---

## 6. How Schema Supports Allocation, Quotas & Recovery

- **Exact duplicate prevention:** `@@unique([mobileNumber, serviceId])` on `leads` and `@@unique([leadId, providerId])` on `lead_assignments`.
- **Quota independence:** Each `(provider_id, month)` row is independently lockable (`FOR UPDATE`) and updated atomically with `used_count < quota_limit`.
- **Persistent rotation:** `allocation_states.rotation_index` persists per service across restarts and is locked (`FOR UPDATE`) during allocation.
- **Webhook idempotency:** `payment_events.event_id` (`@unique`) prevents duplicate processing and double quota resets.
- **Notification outbox & lease recovery:** `notifications.lead_assignment_id` (`@unique`) enforces one notification per assignment. `next_retry_at` doubles as both the exponential backoff timestamp (when `status = FAILED`) and the active-lease expiry timestamp (when `status = PENDING` and `attempts > 0`), enabling crash recovery without schema changes.
- **Business-rule caveat:** Schema constraints alone do not enforce "exactly 3 assignments" or `used_count <= quota_limit`; those invariants are enforced by transactional backend logic in `src/services/allocation.service.ts`.
