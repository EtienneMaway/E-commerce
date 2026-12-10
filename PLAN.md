# Employees Feature — Implementation Plan

## Overview

Add employer/employee relationships so a trader (employer) can hire others to perform sales-related actions on their books. Two employee tiers, contract-style termination, per-transaction discount reasons with audit logs, and per-page logs in the dashboard.

**Scope of this document:** backend (`apps/api`) and dashboard (`apps/dashboard`) only.
**Deferred:** mobile (`apps/mobile`) — see [`.task/mobile-employees-feature.md`](.task/mobile-employees-feature.md).

---

## Employee tiers

| Tier | Auth | Permitted actions | Surface |
|------|------|-------------------|---------|
| `FULL` | Login on dashboard + mobile | direct sales, send consignments, give to external contacts, accept debtor payments, register external-contact payments, register expenses | dashboard + mobile |
| `SALES_ONLY` (mini) | Mobile only — paired via code, no dashboard login | direct sales only | mobile only |

**Hard rules**
- Employees never own inventory, debts, or revenue. All mutations go to the employer's books.
- The employee's own account is unaffected for historical data, but new mutations of the listed action types route to the employer.
- Mini employees cannot login to the dashboard. Auth service blocks with `403`.

---

## Termination — contract-style state machine

```
PENDING ─accept→ ACTIVE ─request-termination→ TERMINATION_REQUESTED ─approve→ TERMINATED
   │                │                                  │
   ├─reject→ REJECTED                                  └─cancel→ ACTIVE  (initiator can withdraw)
                                                       └─reject→ ACTIVE  (counterparty refuses)
```

Either party may initiate termination; the **other party must approve** before status moves to `TERMINATED`. Initiator can cancel their own request while it's pending. While in `TERMINATION_REQUESTED`, the employee continues to operate normally on the employer's books.

---

## Pricing rules (employee actions)

For every employee action that records a unit price (direct sales, consignments, external give):

1. **Standard price source:** owner's `ProductPrice (owner_id, product_name)` row.
2. **If employee submits unit_price > standard_price:** server silently **caps to standard**, returns `{ priceCapped: true, standardPrice }` info on response. Recorded at standard.
3. **If employee submits unit_price < standard_price:** server **requires `discountReason`** in DTO, otherwise rejects with `422`. The transaction is recorded with `unit_price = submitted`, `original_unit_price = standard`, `discount_reason = reason`.
4. **Owner-performed actions are not capped** — the owner sets their own price.
5. **Standard price is per-transaction, never auto-updated by sales.** Only employer can change it via the pricing endpoints.

---

## Open questions

1. **"Current price" definition** — no `Product` entity exists today; products are referenced by lowercased `name` in `inventory_entries`. Plan introduces a small `ProductPrice (owner_id, product_name, unit_price)` table. Confirm.
2. **Mini employee identification** — plan assumes employer creates a `User` row with `is_mini_employee=true` and the mobile app pairs to it via a one-time pairing code returned at creation. Confirm.
3. **Standard price unset** — if owner hasn't set a `ProductPrice` for a product, should employee sales be (a) blocked, (b) allowed without cap, or (c) allowed with a warning flag? Plan defaults to (b) with a `priceUnset: true` info flag, but (a) is safer if employers will use this strictly.
4. **Expense ceiling** — should employees be capped at a max amount per expense? Plan: no cap, but logged. Add later if needed.
5. **Suspension** — pause an employment without terminating? Out of scope unless asked.

---

## Data model

### New entity: `Employment`

```ts
@Entity('employments')
class Employment {
  @PrimaryGeneratedColumn('uuid') id: string;
  @ManyToOne(() => User) @JoinColumn({ name: 'employer_id' }) employer: User;
  @Column({ name: 'employer_id' }) employerId: string;
  @ManyToOne(() => User) @JoinColumn({ name: 'employee_id' }) employee: User;
  @Column({ name: 'employee_id' }) employeeId: string;
  @Column({ type: 'enum', enum: EmploymentTier }) tier: 'FULL' | 'SALES_ONLY';
  @Column({ type: 'enum', enum: EmploymentStatus }) status:
    | 'PENDING' | 'ACTIVE' | 'REJECTED' | 'TERMINATION_REQUESTED' | 'TERMINATED';
  @Column({ name: 'termination_requested_by', nullable: true }) terminationRequestedBy?: string;
  @CreateDateColumn() createdAt: Date;
  @Column({ name: 'accepted_at', nullable: true }) acceptedAt?: Date;
  @Column({ name: 'terminated_at', nullable: true }) terminatedAt?: Date;
  @UpdateDateColumn() updatedAt: Date;
}
```

**Constraint:** partial unique index on `employee_id` where `status IN ('PENDING','ACTIVE','TERMINATION_REQUESTED')` — prevents juggling.

### New entity: `ProductPrice`

```ts
@Entity('product_prices')
@Unique(['ownerId', 'productName'])
class ProductPrice {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'owner_id' }) ownerId: string;
  @Column({ name: 'product_name' }) productName: string; // lowercased
  @Column({ type: 'decimal', precision: 12, scale: 2, name: 'unit_price' }) unitPrice: string;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}
```

### `User` — flag

Add `is_mini_employee` boolean (default `false`). Mini employees skip password (or use a server-generated pairing code stored as bcrypt hash). Auth login blocks them on the dashboard.

### Existing tables — add audit + pricing-override columns

Apply to: `sale_transactions`, `consignment_items`, `external_transactions`, `payments`, `expenses`, `inventory_entries`.

| Column | Type | Notes |
|--------|------|-------|
| `actor_id` | uuid nullable, FK → users | null = self-performed (legacy + non-employee rows) |
| `original_unit_price` | decimal(12,2) nullable | only on outgoing-product tables; captures owner's standard price at action time when employee gave a discount |
| `discount_reason` | text nullable | only on outgoing-product tables; required when employee discounted |

Migration: 2 new tables + 1 user column + audit columns across 6 tables. Single migration file `AddEmployeesAndAuditFields`.

**Reminder:** update both `apps/api/src/app.module.ts` *and* `apps/api/src/database/database.config.ts` entity lists.

---

## Backend phases

### Phase 1 — Foundation (no behavior change)
- Add entities: `Employment`, `ProductPrice`, plus columns above.
- Create migration `AddEmployeesAndAuditFields`.
- Register entities in both module files.
- Skeleton modules: `employments`, `pricing` (controllers exist but only stubs).
- **Verify:** existing endpoints unchanged. New columns null on all rows.

### Phase 2 — Employment lifecycle
Module: `employments`.

| Method | Route | Who | Effect |
|--------|-------|-----|--------|
| POST | `/employments` | employer | create PENDING for an existing user (lookup by phone/email) |
| POST | `/employments/mini-employee` | employer | create User w/ `is_mini_employee=true` + Employment ACTIVE; return pairing code |
| GET | `/employments` | either | list mine, filter by `role=employer\|employee&status=...` |
| GET | `/employments/:id` | either party | detail |
| PATCH | `/employments/:id/accept` | employee | PENDING → ACTIVE |
| PATCH | `/employments/:id/reject` | employee | PENDING → REJECTED |
| PATCH | `/employments/:id/request-termination` | either | ACTIVE → TERMINATION_REQUESTED, set `termination_requested_by` |
| PATCH | `/employments/:id/approve-termination` | counterparty | TERMINATION_REQUESTED → TERMINATED |
| PATCH | `/employments/:id/cancel-termination` | initiator | TERMINATION_REQUESTED → ACTIVE |
| PATCH | `/employments/:id/reject-termination` | counterparty | TERMINATION_REQUESTED → ACTIVE |

DTOs validated, Swagger docs, EN/FR i18n messages.

### Phase 3 — Request context + permissions
- New `EmploymentContextInterceptor` on every authenticated request:
  - `req.actor = jwtUser`
  - `req.activeEmployment = Employment WHERE employee=actor AND status IN ('ACTIVE','TERMINATION_REQUESTED')` (one row max)
  - `req.effectiveOwnerId = activeEmployment ? employer.id : actor.id`
  - `req.tier = 'OWNER' | 'FULL_EMPLOYEE' | 'MINI_EMPLOYEE'`
- Decorator `@AllowedFor('OWNER','FULL_EMPLOYEE','MINI_EMPLOYEE')` per controller method.
  - `MINI_EMPLOYEE` allowed on: `POST /sales` only.
  - `FULL_EMPLOYEE` allowed on: sales, consignments (create + list), external-transactions (create + list), debtor payments (incoming), expenses (create + list), and read-only access to debtors/external-contacts/inventory it needs to fulfil those.
  - All other write routes reject employee tiers with `ForbiddenException`.
- `AuthService.login` blocks `is_mini_employee=true` users on the dashboard endpoint with `ForbiddenException`. Mobile login still permitted (or use a separate `POST /auth/pair-mini-employee` with pairing code).

### Phase 4 — Service updates (load-bearing)
For each affected service (`sales`, `consignments`, `external-contacts` transactions, `payments`, `expenses`):
- Replace ownership lookups: `currentUser.id` → `req.effectiveOwnerId`.
- Stamp `actor_id = req.actor.id` on every created row.
- For outgoing-product flows (`sales`, `consignments`, `external-give`):
  - Look up `ProductPrice` for `(effectiveOwnerId, productName)`.
  - If `submittedPrice > standard`: cap silently, return `priceCapped: true, standardPrice`.
  - If `submittedPrice < standard` and `actor !== owner`: require `discountReason` in DTO; persist `original_unit_price = standard, discount_reason`.
  - If `actor === owner` (no employment): no cap, no discount-reason requirement.
- **Existing rules unchanged:** SUPPLIER-first stock priority, debt upsert by `(ownerId, supplierUserId)`, atomic transactions, price guard at unit cost. All these key on owner, which is now `effectiveOwnerId` — no change to the rule itself.
- Tests: add cases where `actor !== owner` for each existing rule.

### Phase 5 — Read endpoints / logs
- Existing list endpoints: enrich rows with `actor: { id, name } | null`. Single LEFT JOIN on `users`.
- New per-resource logs endpoints (paginated, filterable):
  - `GET /sales/logs?actorId=&from=&to=`
  - `GET /consignments/logs?actorId=&from=&to=`
  - `GET /external-transactions/logs?actorId=&from=&to=`
  - `GET /payments/logs?actorId=&from=&to=`
  - `GET /expenses/logs?actorId=&from=&to=`
- All scoped to `req.effectiveOwnerId` (employer sees their own books — including their employees' actions; employee sees their own actions on the employer's books).

### Phase 6 — Pricing module
Module: `pricing`.

| Method | Route | Who | Effect |
|--------|-------|-----|--------|
| GET | `/pricing` | owner only | list `ProductPrice` for owner |
| POST | `/pricing` | owner only | create/upsert `(productName, unitPrice)` |
| PATCH | `/pricing/:id` | owner only | update unit price |
| DELETE | `/pricing/:id` | owner only | remove |

`@AllowedFor('OWNER')` on all — employees cannot edit pricing.

### Phase 7 — Notifications
- Hook into existing notification infra (or create rows in a `notifications` table — confirm what exists):
  - Employment request → notify employee
  - Accept/reject/terminate-request/approve/cancel → notify counterparty
- Failure to send notification must NOT roll back the employment state change.

---

## Dashboard phases

### Phase A — Employees page
- Route: `(main)/employees/`
- Tabs: **My Employees** (active + termination-requested), **Pending Sent** (PENDING I sent), **Pending Received** (someone hired me), **Archive** (REJECTED + TERMINATED).
- Hire request modal: search user by phone/email + tier picker.
- "Add Mini Employee" modal: name + phone (optional) → creates user + employment, displays pairing code (one-time, with copy button).
- Detail page `(main)/employees/[id]`: status, tier, actions per state (accept/reject/request-termination/approve-termination/cancel/reject-termination), employment history.

### Phase B — Pricing page
- Route: `(main)/pricing/` (or settings sub-tab — confirm).
- Table: product name, standard unit price, last updated, action (edit/delete).
- Inline edit + add row. Uses `/pricing` endpoints.

### Phase C — Per-page Logs tab
For each affected page: sales, consignments, debtors, external-contacts, expenses.
- Convert page into tabbed layout: **List** (existing) / **Logs** (new).
- Logs tab columns: actor, action summary, amount/details, timestamp, link to underlying row.
- Filters: actor (dropdown — owner + all current/past employees), date range, action type (where applicable).
- Wire to `/<resource>/logs` endpoints.

### Phase D — Actor column on existing list pages
- Add small "By" subtitle/cell on every row, shows `actor.name` or "Self" when null.
- Already-shown discount badges (Phase E) appear next to price.

### Phase E — Discount surfacing
- On row detail or hover: if `original_unit_price` is set and effective price < it, show a "Discount" badge with the delta and the reason.

---

## Acceptance criteria

- [ ] Employer sends FULL request → employee accepts → employee performs all 6 action types successfully on employer's books.
- [ ] Employer creates SALES_ONLY (mini) employment → mini employee logs in via mobile pairing → creates a direct sale → no other action type accepted.
- [ ] Employee sells below standard without `discountReason` → `422` with field error.
- [ ] Employee submits unit_price > standard → response carries `priceCapped: true, standardPrice`, sale recorded at standard.
- [ ] Employer requests termination → counterparty must approve before status moves to `TERMINATED`. Initiator can cancel their own request.
- [ ] Logs tab on each affected dashboard page shows filterable history with actor, time, summary, link to row.
- [ ] Mini employee cannot login to dashboard (`403`).
- [ ] Existing flows produce identical results when no employment exists (`actor_id` null, no price cap).
- [ ] Migration runs cleanly forward and backward.

---

## Risks / edge cases

- **Stock priority** — sale by employee on employer's books must still drain SUPPLIER stock first. Add tests where `actor !== owner`.
- **Price guard re-submit + discount** — `confirmedOverride: true` and `discountReason` may both be required on the same submit. DTO must accept both. The 422 response from price guard takes precedence, but the second submit must also pass the discount check.
- **Consignment lifecycle** — employee creates outgoing consignment, debtor confirms → `DebtorCredit` upserts to **employer** (not employee); `actor_id` on the inventory entries = employee. Verify the `(ownerId, supplierUserId)` upsert key works here unchanged.
- **Termination during in-flight request** — if counterparty terminates between the employee's request submission and processing, the operation should fail with `ForbiddenException` mid-transaction; no partial writes.
- **Mini-employee scope** — guard rejects all write routes except `POST /sales`. Verify this includes attempts to access debtors, consignments, etc.
- **Pricing race** — owner changes standard price while employee submits a sale: the sale uses the price at the moment the service reads it (no locking needed; the discount/cap check is single-statement).
- **Backwards compat** — every existing endpoint behaves identically when `actor_id` is null, no employment row, no `ProductPrice` row.
- **Database config drift** — `database.config.ts` already has its own entity list separate from `app.module.ts`. Adding new entities means updating both — automated test or pre-migration check welcome.

---

## Migration strategy

- Single migration: `AddEmployeesAndAuditFields`.
- All new columns nullable / defaulted — no backfill required.
- No feature flag; rollout is purely additive at the API surface. Dashboard UI gates visibility (no Employees nav item until phase A is in).
- Seed: none. Owners create their own pricing and employments.

---

## Rough effort estimate

| Phase | Effort |
|-------|--------|
| Backend Phases 1–2 | ~1 day |
| Backend Phases 3–4 | ~2 days (most subtle work — auth context + service rewrites) |
| Backend Phases 5–7 | ~1.5 days |
| Dashboard Phases A–E | ~2 days |
| Tests + polish | ~1 day |
| **Total** | **~7.5 days** |

---

## File touch map (preview)

```
apps/api/src/
├── entities/
│   ├── employment.entity.ts                    (new)
│   ├── product-price.entity.ts                 (new)
│   ├── user.entity.ts                          (modify — is_mini_employee)
│   ├── sale-transaction.entity.ts              (modify — actor/discount cols)
│   ├── consignment-item.entity.ts              (modify)
│   ├── external-transaction.entity.ts          (modify)
│   ├── payment.entity.ts                       (modify)
│   ├── expense.entity.ts                       (modify)
│   └── inventory-entry.entity.ts               (modify — actor_id only)
├── employments/                                (new module)
├── pricing/                                    (new module)
├── common/
│   ├── interceptors/employment-context.interceptor.ts   (new)
│   ├── decorators/allowed-for.decorator.ts              (new)
│   └── guards/allowed-for.guard.ts                      (new)
├── auth/auth.service.ts                        (modify — block mini on dashboard)
├── sales/sales.service.ts                      (modify — actor + price cap)
├── consignments/consignments.service.ts        (modify — same)
├── external-contacts/...                       (modify — same)
├── payments/payments.service.ts                (modify — actor)
├── expenses/expenses.service.ts                (modify — actor)
├── database/migrations/
│   └── ...AddEmployeesAndAuditFields.ts        (new)
├── database/database.config.ts                 (modify — entity list)
└── app.module.ts                               (modify — entities + new modules)

apps/dashboard/app/(main)/
├── employees/                                  (new — list + [id])
├── pricing/                                    (new)
├── sales/                                      (modify — Logs tab + By column)
├── consignments/                               (modify — same)
├── debtors/                                    (modify — same)
├── external-contacts/                          (modify — same)
└── expenses/                                   (modify — same)
```
