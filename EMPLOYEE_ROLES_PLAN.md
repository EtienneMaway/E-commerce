# Employee Roles & Services — Plan

Give employers control over *which parts of the app* an employee can use. An
independent account keeps everything; the moment they are operating **as an
employee**, they only see the services the employer opened for them — on the
dashboard and on the mobile app.

Status: **All 10 phases complete**, plus a post-launch rule change (§12). Every route is annotated, both clients gate
their UI, docs are in `CLAUDE.md`, and the whole thing was verified against a live
API (dashboard also in a real browser). Migration 030 **run 2026-08-25**. 140 API
tests pass. The only outstanding item is **on-device QA for mobile** — it
typechecks but has never been run in Expo.

---

## 1. Model

```
EmployeeRole (owned by the employer)
  id, ownerId, name, description, services: string[]   ← catalog keys
        │
        └── Employment.roleId (nullable FK)
                  │
                  └── resolved per request into ActorContext.services
```

Three rules define the whole feature:

1. **The tier is the ceiling, the role is the narrowing.** Today `@AllowedFor`
   already decides what an `OWNER` / `FULL_EMPLOYEE` / `MINI_EMPLOYEE` may ever
   touch. A role can only *subtract* from that set — never add. Granting
   `withdrawals` to a mini still 403s, because `@AllowedFor('OWNER')` runs first.
   This makes the feature safe to ship: no role configuration can escalate.
2. **`roleId = null` means the tier's *default set*, not "everything".** Every
   existing employment keeps exactly the access it had. This is what makes the
   ceiling safe to widen: each service carries both `tiers` (what a role CAN
   grant) and `defaultTiers` (what you hold with no role). Widening `tiers` makes
   a capability delegatable; leaving it out of `defaultTiers` means nobody gets
   it until an employer actually grants it.
3. **Persona still wins for self.** A full employee who also runs their own
   business and switches to `X-Acting-As: self` is an `OWNER` on their own books
   and has *all* services. The role only binds while acting for the employer.
   (Minis cannot use the `self` escape hatch — already enforced in the guard.)

### Why a new entity name

`User.role` already exists as a free-text job title ("Sales associate"). The new
entity is therefore **`EmployeeRole`** / table `employee_roles`, API base path
`/employee-roles`. Do not overload `User.role`.

---

## 2. The service catalogue

Each key is one feature area, toggled on/off. Keys live in
`apps/api/src/common/services/service-catalog.ts` and are served to both clients
via `GET /employee-roles/catalog` (keys + group + applicable tiers + presets);
each app supplies its own EN/FR labels through `lib/i18n.ts`.

### SALES

| Key | Grants | API surface | UI it unlocks |
|---|---|---|---|
| `sales.record` | Record a sale / POS | `POST /sales` | Mobile record-sale FAB & modal, dashboard sale entry |
| `sales.history` | Browse sales, reprint receipts, edit client | `GET /sales`, `GET /sales/by-receipt/:receiptId`, `PATCH /sales/:id/client` | `/sales`, mobile **Sales** tab |
| `sales.analytics` | Profit & top-product analysis | `GET /sales/top-products`, `GET /sales/profit-summary`, `GET /dashboard/profit-by-product`, `GET /dashboard/profit-by-source` | `/sales/top-products`, profit widgets |

### STOCK

| Key | Grants | API surface | UI it unlocks |
|---|---|---|---|
| `inventory.view` | See stock and prices | `GET /inventory`, `GET /inventory/products`, `GET /product-groups`, `GET /product-groups/:id`, `GET /quantity-discounts` | `/inventory`, mobile **Inventory** tab |
| `inventory.receive` | Take stock from a supplier (creates supplier debt) | `POST /inventory/receive` | Receive-from-supplier dialog — *delegatable, off by default* |
| `inventory.add_personal` | Add stock bought with own cash | `POST /inventory/personal`, `POST /inventory/personal/bulk`, `POST /product-groups/:id/stock` | Add-personal-product dialog — *delegatable, off by default* |
| `inventory.adjust` | Damage / recount / returns | `POST /inventory/:entryId/adjust`, `POST /inventory/variant/:variantId/adjust` | Adjust-stock dialogs — *delegatable, off by default* |
| `inventory.price` | Change selling prices | `PATCH /inventory/:id/selling-price`, `PATCH /inventory/:id/mini-selling-price`, `PATCH /inventory/mini-carton-price` | Edit-selling-price dialogs — *delegatable to a full employee, off by default; on by default for a mini's own stock* |
| `products.manage` | Create/rename products, sized groups & variants | `PATCH /inventory/products/:name/rename`, `POST/PATCH/DELETE /product-groups…` | Sized-product dialogs, rename — *delegatable, off by default* |
| `pricing.catalog` | Price list & quantity discounts | `GET/POST/PATCH/DELETE /pricing`, `PUT /quantity-discounts` | `/pricing` — *delegatable, off by default* |
| `inventory.movements` | Stock movement log | `GET /inventory/movements`, `GET /inventory/entries/:entryId/movements` | `/inventory/movements` |

### NETWORK

| Key | Grants | API surface | UI it unlocks |
|---|---|---|---|
| `suppliers.view` | Suppliers and what is owed to them | `GET /dashboard/suppliers`, `GET /dashboard/suppliers/:supplierUserId` | `/suppliers`, mobile Network |
| `suppliers.pay` | Pay a supplier | `POST /payments/to-supplier` | Pay-supplier dialog |
| `debtors.view` | Debtors and outstanding credit | `GET /dashboard/debtors`, `GET /dashboard/debtors/:debtorUserId` | `/debtors`, mobile Network |
| `debtors.collect` | Take & approve debtor payments | `POST /payments/from-debtor`, `GET /payments/pending-from-debtors`, `PATCH /payments/:id/approve`, `PATCH /payments/:id/reject` | Collect-payment flows |
| `consignments.send` | Consign stock out, cancel a request | `POST /consignments`, `POST /inventory/consign`, `GET /consignments/outgoing`, `PATCH /consignments/:id/cancel` | `/consignments` → Outgoing |
| `consignments.receive` | Accept/reject incoming consignments | `GET /consignments/incoming`, `PATCH /consignments/:id/confirm`, `PATCH /consignments/:id/reject` | `/consignments` → Incoming, mobile "Receive products" |
| `external_contacts.view` | See off-platform contacts & their ledger | `GET /external-contacts`, `GET /external-contacts/:id`, `GET /external-contacts/:id/transactions` | `/external-contacts` |
| `external_contacts.manage` | Create/edit/delete contacts | `POST /external-contacts`, `PATCH /external-contacts/:id`, `DELETE /external-contacts/:id` | Contact CRUD |
| `external_contacts.give` | Move product to/from a contact | `POST /external-contacts/:id/product-out`, `/product-out-batch`, `/product-in`, `/product-in-batch`, `DELETE /external-contacts/:id/transactions/:txId` | Give-product flows |
| `external_contacts.payments` | Cash in/out with a contact | `POST /external-contacts/:id/payment-in`, `/payment-out` | Payment flows |

### MONEY

| Key | Grants | API surface | UI it unlocks |
|---|---|---|---|
| `cash.overview` | Business KPIs, cash position, alerts | `GET /dashboard/home`, `GET /dashboard`, `GET /dashboard/cash-position`, `GET /dashboard/profit-summary`, `GET /dashboard/alerts` | `/dashboard`, mobile Home KPI cards |
| `expenses.record` | Record an expense (still capped by the allowance %) | `POST /expenses`, `POST /mini-settlements/expenses` | Expense forms |
| `expenses.view` | Browse & delete expenses | `GET /expenses`, `DELETE /expenses/:id`, `GET /mini-settlements/expenses`, `DELETE /mini-settlements/expenses/:id` | `/expenses`, mobile Expenses |
| `withdrawals` | Owner cash withdrawals | `GET /withdrawals`, `GET /withdrawals/available`, `POST /withdrawals`, `DELETE /withdrawals/:id` | `/withdrawals` — *owner-only, never delegatable* |
| `currency.rates` | Edit system/market exchange rates | `PUT /currency/rate` | `/settings` → rates — *owner-only, never delegatable* |

### PEOPLE & OPS

| Key | Grants | API surface | UI it unlocks |
|---|---|---|---|
| `employees.manage` | Hire, configure salary/allowance/commission, edit profiles | `POST /employments`, `/mini-employee`, `/external-employee`, `PATCH /employments/:id/{salary,payroll-active,expense-allowance,commission,profile}`, `DELETE /employments/:id/external` | `/employees` |
| `payroll.pay` | Record & confirm salary payments for others | `POST /salary-payments`, `PATCH /salary-payments/:id/{confirm,reject}`, `DELETE /salary-payments/:id` | Payroll panel |
| `handovers.mini` | Mini's own handover cycle | `POST /mini-settlements`, `GET /mini-settlements/{outgoing,my-balance,stats,handover-preview,team,expense-allowance}` | Mobile handovers screen |
| `handovers.approve` | Supervise minis, approve handovers | `GET /mini-settlements/incoming`, `/mini/:miniUserId/{activity,team,unsold}`, `POST /mini-settlements/mini/:miniUserId/team`, `POST /mini-settlements/:id/team`, `DELETE /mini-settlements/team/:memberId`, `PATCH /mini-settlements/:id/{approve,reject}` | Mini oversight on `/employees/[id]` |
| `activity.log` | Who did what | `GET /activity-logs` | `/activity` |

### Always on — never grantable, never revocable

Identity and the employment relationship itself must not be lockable, or an
employee could be trapped in a job they cannot see or leave:

- `GET /auth/me`, `PATCH /auth/password`, `PATCH /users/me`, `PATCH /users/me/password`, `DELETE /users/me`, `GET /users/search`
- `GET /currency/rate` (read-only rate — every money screen needs it)
- All `/employments` self-actions: `GET /employments`, `GET /employments/:id`, `accept`, `reject`, `request-termination`, `approve-termination`, `cancel-termination`, `reject-termination`
- Own salary: `GET /salary-payments`, `/pending`, `/summary` scoped to self (`/my-salary`, mobile salary screen)
- `GET /sync/signal`

### Implied dependencies

Granting a write implies the reads it cannot function without. The catalog
declares these and the API expands them server-side, so a role saved as
`["sales.record"]` resolves to `["sales.record", "inventory.view"]`:

| Granted | Implies |
|---|---|
| `sales.record` | `inventory.view` |
| `suppliers.pay` | `suppliers.view` |
| `debtors.collect` | `debtors.view` |
| `external_contacts.manage` / `.payments` | `external_contacts.view` |
| `external_contacts.give` | `external_contacts.view`, `inventory.view` |
| `products.manage`, `inventory.price`, `inventory.adjust`, `inventory.add_personal`, `inventory.movements` | `inventory.view` |
| `inventory.receive` | `inventory.view`, `suppliers.view` |
| `consignments.send` | `inventory.view`, `debtors.view` |

`handovers.approve` deliberately does **not** imply `employees.manage` (as an
earlier draft of this doc had it): that would hand a supervisor hiring, salary
and commission writes just to let them approve a handover. The oversight reads it
needs are its own routes, and `GET /employments` is always-on core.

### Preset templates

Returned by the catalog endpoint; the UI offers "create role from template".

| Preset | Services |
|---|---|
| **Cashier** | `sales.record`, `sales.history`, `inventory.view`, `expenses.record`, `expenses.view` |
| **Shop assistant** | Cashier + `consignments.receive`, `external_contacts.view`, `external_contacts.give`, `debtors.view`, `debtors.collect` |
| **Stock keeper** | `inventory.view`, `inventory.receive`, `inventory.add_personal`, `inventory.adjust`, `inventory.movements`, `products.manage`, `suppliers.view` |
| **Manager** | everything the `FULL` tier permits |
| **Mini seller** | `sales.record`, `sales.history`, `inventory.view`, `consignments.receive`, `handovers.mini`, `expenses.record`, `expenses.view` |

---

## 3. Phases

### Phase 0 — Catalogue (API, no behaviour change) — ✅ DONE

- `apps/api/src/common/services/service-catalog.ts`
  - `export type ServiceKey = …` (union of the keys above)
  - `SERVICE_CATALOG: readonly { key, group, tiers: ActorTier[], implies: ServiceKey[] }[]`
  - `ROLE_PRESETS`
  - `expandServices(keys): Set<ServiceKey>` — applies `implies` transitively
- Pure data + a unit test asserting every key is unique and every `implies`
  target exists.

### Phase 1 — Schema — ✅ DONE

- `apps/api/src/entities/employee-role.entity.ts`
  - `id` uuid PK, `ownerId` uuid FK→users `ON DELETE CASCADE`
  - `name` varchar, `description` varchar null
  - `services` `text[]` (Postgres array; simple to query, easy to read in psql)
  - `createdAt` / `updatedAt`
  - unique index on `(owner_id, lower(name))`
- `Employment.roleId` uuid nullable, FK→`employee_roles` `ON DELETE RESTRICT`
  (deleting a role that is in use must fail loudly — silently dropping to `null`
  would *widen* access), plus `@ManyToOne` relation `role`.
- Migration `1000000000030-AddEmployeeRoles.ts`, idempotent
  (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`).
- Register `EmployeeRole` in **both** `entities/index.ts` + `app.module.ts`
  **and** `database/database.config.ts`.

### Phase 2 — Roles API — ✅ DONE

New module `apps/api/src/employee-roles/`:

| Route | Tier | Purpose |
|---|---|---|
| `GET /employee-roles/catalog` | any | keys, groups, tiers, defaultTiers, presets (for the config UI) |
| `GET /employee-roles` | `OWNER` | employer's roles + assigned-employee count |
| `POST /employee-roles` | `OWNER` | create (validates keys against the catalog) |
| `PATCH /employee-roles/:id` | `OWNER` | rename / re-scope |
| `DELETE /employee-roles/:id` | `OWNER` | 409 `ConflictException` while assigned |
| `PATCH /employments/:id/role` | `OWNER` | assign / clear (`roleId: null`) — lives in `employments.controller` next to the other employment settings |

DTOs validate `services` with `@IsArray()` + `@IsIn(ALL_SERVICE_KEYS, { each: true })`.
Service methods return typed entities and throw Nest exceptions per repo convention.

### Phase 3 — Enforcement — ✅ DONE

- `ActorContext` gains `services: ReadonlySet<ServiceKey>` — always populated, never
  null: no role resolves to the tier's `defaultTiers` set.
- `EmploymentsService.findActiveAsEmployee` adds `relations: { employer: true, role: true }`
  — the guard already runs this query every request, so no extra round-trip.
- `jwt-auth.guard.ts`, after the existing `@AllowedFor` check:
  ```ts
  const required = this.reflector.getAllAndOverride<ServiceKey[]>(REQUIRES_SERVICE_KEY, [...]);
  if (required?.length && !required.some((s) => ctx.services.has(s))) {
    throw new ForbiddenException('Your role does not include this feature — …');
  }
  ```
  Any-of semantics (a route reachable from two features passes with either).
  **All 107 gated routes are annotated.** What stays ungated is the always-on
  core, enforced by a test: `app`, `auth`, `users`, `sync`, `employee-roles`
  (owner-tier only anyway), plus `GET /currency/rate`, the 8 employment
  self-actions, and the 5 own-salary routes.
- New decorator `common/decorators/requires-service.decorator.ts`.
- Annotate every route in the tables above with `@RequiresService(...)`.
  Un-annotated routes are the always-on core.
- i18n: the 403 plus the two pre-existing tier refusals now have FR entries under
  a `Permissions` section in `common/i18n/messages.ts`.
- **Scoped reads stay scoped.** `handovers.mini` vs `handovers.approve` and
  own-salary vs `payroll.pay` are already separated by tier and by the
  `effectiveOwnerId` filtering in the services — the decorator does not replace
  those checks.

### Phase 4 — Expose to clients — ✅ DONE

- `ActiveEmploymentDto` gains
  `role: { id: string; name: string } | null` and
  `services: string[]` — always a concrete list (expanded via `implies`, trimmed to
  the tier). Clients just test membership; there is no null case to handle.
- Both builders (`auth.service.toPublic` and `users.service.ts:51`) were duplicating the
  same object and had already begun to drift, so they now share one exported mapper,
  `toActiveEmploymentDto`, in `auth/dto/auth-response.dto.ts`.
- Mobile `store/auth.store.ts` and dashboard `store/auth.store.ts` `UserProfile`
  types updated to match.

### Phase 5 — Dashboard — ✅ DONE

- `apps/dashboard/lib/permissions.ts`
  ```ts
  export function usePermissions() {
    const { user } = useAuthStore(); const persona = usePersonaStore();
    const services = persona.kind === 'employer' ? user?.activeEmployment?.services ?? null : null;
    return { can: (k: string) => services === null || services.includes(k) };
  }
  ```
- `app/(main)/layout.tsx` — the existing `NAV` array gets a `service` field per
  entry and is filtered through `can()`, layered on the current `isEmployee` logic.
- **Changed from the plan**: instead of wrapping ~20 pages in a `RequireService`
  component, the guard lives once in `(main)/layout.tsx` as `<RouteGuard>`. The
  layout already knows the pathname, so one implementation covers every route and
  picks up dynamic ones for free (`/suppliers/[id]` inherits `/suppliers` by
  longest-prefix match in `serviceForPath`). Two mechanisms would also have raced
  two redirects against each other.
- Hide/disable in-page actions: Receive, Add personal, Adjust, Rename, Edit price,
  Send consignment, Pay supplier, Collect payment, product-out/payment dialogs.
- **Role admin UI**: `/employees/roles` (list + create/edit with checkboxes grouped
  by catalog group, preset buttons, "N employees" badge) and a role `<select>` on
  `/employees/[id]` beside the existing salary / allowance / commission controls.

### Phase 6 — Mobile — ✅ DONE (typechecks; on-device QA pending)

- `apps/mobile/lib/permissions.ts` — same `usePermissions()` shape.
- `app/(tabs)/_layout.tsx` — hide tabs with `options={{ href: null }}`:
  Inventory ← `inventory.view`, Network ← `suppliers.view || debtors.view || external_contacts.view`,
  Sales ← `sales.history`. Home always present.
- `app/(tabs)/index.tsx` — gate the Expenses tile (`expenses.view`), the
  `MiniEmployeeHome` block (`handovers.mini` / `consignments.receive`), the KPI
  cards (`cash.overview`), Top Suppliers (`suppliers.view`). Salary tile stays
  always-on.
- Record-sale FAB/modal ← `sales.record`; `expenses.tsx`, `handovers.tsx`,
  `product/[name].tsx`, `supplier/[id].tsx` get a redirect guard on mount.
- Offline: services are cached in the auth store with the profile, so gating works
  offline; queued mutations are re-validated by the API on replay (a revoked
  service surfaces as a 403 in the sync queue — surface it in the existing
  sync-error path rather than silently dropping).

### Phase 7 — i18n — ✅ DONE (mobile needed no new strings: it bounces silently rather than toasting)

EN/FR for every service key + group label, the roles admin screens, and the
403 message, in `apps/dashboard/lib/i18n.ts`, `apps/mobile/lib/i18n.ts`,
`apps/api/src/common/i18n/messages.ts`.

### Phase 8 — Tests — ✅ DONE

- `jwt-auth.guard.spec.ts`: role narrows; tier ceiling still wins over a granted
  key; `roleId = null` ⇒ legacy behaviour; `X-Acting-As: self` ⇒ unrestricted;
  mini cannot escape via `self`.
- `employee-roles.service.spec.ts`: key validation, duplicate name, delete-while-assigned 409.
- Catalog integrity: every `@RequiresService` key used in a controller exists in
  the catalog (reflect over the controllers in a spec).

### Phase 9 — Docs — ✅ DONE

New "Employee Roles & Services" section in `CLAUDE.md` (rules 1–3 above +
"annotate new routes with `@RequiresService`"), and a note that existing
employments are unaffected until a role is assigned.

---

## 4. Decisions & edge cases

- **Existing employments**: unaffected — `roleId` is null, meaning tier defaults.
  No backfill, no forced migration of behaviour.
- **Role edits are immediate**: the guard reads the role on every request. No
  cache, no re-login needed. Clients refresh their copy on the next `GET /auth/me`
  (React Query `staleTime` 5 min) — so the *server* is instantly correct and the
  *UI* catches up within the window. Acceptable; the API is the authority.
- **Deleting an assigned role** is refused (409). Reassign first.
- **A mini's handover must not be lockable.** `handovers.mini` is how the employer
  gets their money back. Recommendation: treat it as always-on for
  `MINI_EMPLOYEE`, not a checkbox — otherwise a misconfigured role strands cash
  with the employee.
- **Expense allowance is unchanged.** `expenses.record` is a *visibility/permission*
  gate; the % ceiling from `expenseAllowancePct` still applies on top.
- **Empty role** (`services: []`) is legal and means "login + own salary + leave
  the job only" — useful for suspending someone without terminating.
- **Resolved — stock and pricing writes are now delegatable.** `inventory.receive`,
  `inventory.add_personal`, `inventory.adjust`, `inventory.price`,
  `products.manage` and `pricing.catalog` were `@AllowedFor('OWNER')`; their
  ceiling now includes `FULL_EMPLOYEE`, while their `defaultTiers` stays
  owner-only. Net effect: an employer *can* grant them through a role, and no
  existing employment gained anything. All six already write against
  `ctx.effectiveOwnerId`, so an employee running them books to the employer's
  ledger, not their own — verified before widening.
- **Still owner-only at the ceiling: `withdrawals` and `currency.rates`.** Pulling
  cash out of the business and moving the exchange rate are not delegations, they
  are ownership. No role can grant them.
- **Termination** clears nothing: once `TERMINATED`, there is no active
  employment, the user is an `OWNER` on their own books again, all services back.

## 5. Sequencing

Phases 0→4 are one backend PR (nothing user-visible until a role is assigned).
Phase 5 and Phase 6 are independent and can ship separately — the API enforces
regardless of which client is updated. Ship the dashboard first: the employer
needs the role-admin UI before any role can exist.

---

## 6. Files (implemented)

| File | What |
|---|---|
| `apps/api/src/common/services/service-catalog.ts` | `ServiceKey` union, `SERVICE_CATALOG`, `expandServices`, `resolveGrantedServices`, `ROLE_PRESETS` |
| `apps/api/src/common/services/service-catalog.spec.ts` | 21 tests — key uniqueness, `implies` integrity, `defaultTiers ⊆ tiers`, tier trimming, mini handover always granted |
| `apps/api/src/common/decorators/requires-service.decorator.ts` | `@RequiresService(...)`, any-of |
| `apps/api/src/common/guards/jwt-auth.guard.ts` | resolves `ctx.services`, enforces the gate after `@AllowedFor` |
| `apps/api/src/common/guards/jwt-auth.guard.spec.ts` | 16 tests — tier ceiling wins over role, role-less keeps pre-roles access, `X-Acting-As: self` |
| `apps/api/src/common/types/actor-context.ts` | `services: ReadonlySet<ServiceKey>` |
| `apps/api/src/employments/employments.service.ts` | `findActiveAsEmployee` joins `role` (no extra query) |
| `apps/api/src/common/i18n/messages.ts` | FR for the permission refusals |
| `inventory` / `product-groups` / `pricing` / `quantity-discounts` controllers | ceiling widened + `@RequiresService` |
| `apps/api/src/employee-roles/` | module, controller, service, 3 DTOs — the CRUD API |
| `apps/api/src/employee-roles/employee-roles.service.spec.ts` | 12 tests — expansion on save, name clash, delete-while-assigned |
| `apps/api/src/employments/{employments.service,employments.controller,employments.module}.ts` | `PATCH /employments/:id/role` |
| `apps/api/src/app.module.ts` | `EmployeeRolesModule` registered |
| `apps/api/src/auth/dto/auth-response.dto.ts` | `role` + `services` on `ActiveEmploymentDto`; shared `toActiveEmploymentDto` mapper |
| `apps/api/src/auth/dto/auth-response.dto.spec.ts` | 5 tests — expansion, tier fallback, mini resolution |
| `apps/api/src/{auth/auth.service,users/users.service}.ts` | both call the shared mapper |
| `apps/{dashboard,mobile}/store/auth.store.ts` | `role` + `services` on the client types |
| `apps/api/src/entities/employee-role.entity.ts` | `employee_roles` table |
| `apps/api/src/entities/employment.entity.ts` | `roleId` + `role` relation (`ON DELETE RESTRICT`) |
| `apps/api/src/database/migrations/1000000000030-AddEmployeeRoles.ts` | idempotent; **run 2026-08-25** |
| `apps/api/src/entities/index.ts`, `app.module.ts`, `database/database.config.ts` | entity registered in all three |

Applied with `pnpm build && pnpm migration:run`. Verified: `employee_roles` created
(unique index on `(owner_id, lower(name))`), `employments.role_id` added nullable with
`FK_employments_role … ON DELETE RESTRICT`, and all 7 existing employments left at
`role_id = NULL` — i.e. nobody's access changed.

---

## 7. Verified end to end (2026-08-25)

Booted the built API against the dev database and exercised every route with a
real token, then removed the probe rows (DB left at 7 employments, 0 roles):

| Check | Result |
|---|---|
| `GET /employee-roles/catalog` | 31 services, 5 groups, 5 presets; `inventory.receive` → tiers `[OWNER, FULL_EMPLOYEE]`, defaultTiers `[OWNER]` |
| Create with `["sales.record"]` | stored as `["inventory.view","sales.record"]` — implied read expanded on save |
| Duplicate name (`cashier` vs `Cashier`) | 409 |
| Unknown service key | 400 from the DTO allowlist |
| `PATCH /employments/:id/role` | assigns; list then reports `assignedCount: 1` |
| Delete while assigned | 409, role untouched |
| Clear role → delete | `roleId: null`, then 204 |
| Another employer's role id | 404 (scoped, not leaked) |

### Phase 4 verified live (2026-08-25)

Two throwaway accounts, employment accepted, then the probe rows removed
(DB back to 7 employments, 0 roles):

| Check | Result |
|---|---|
| `/auth/me`, employee with no role | `role: null`, **20** services — the `FULL_EMPLOYEE` defaults |
| After assigning "Cashier" (`sales.record`, `expenses.record`) | `role: {id, name}`, services `["expenses.record","inventory.view","sales.record"]` — implied read included |
| `POST /inventory/receive` as Cashier | 403 *"Your role does not include this feature"* |
| Employer adds `inventory.receive`, same token retried | request passes the guard (fails later on DTO validation) — **no re-login, no cache** |
| Same 403 under `Accept-Language: fr` | *"Votre rôle ne comprend pas cette fonctionnalité — demandez à votre employeur de l'activer"* |

That last pair is the feature working end to end: an employer opened a service and
the employee had it on their very next request.

### Phase 5 verified in the browser (2026-08-25)

Real Chrome session against the live API, employee holding a "Cashier" role
(`sales.record`, `sales.history`, `expenses.record`, `expenses.view`):

| Check | Result |
|---|---|
| Employee sidebar | Exactly **Inventory · Sales · Expenses · My salary** — dashboard, suppliers, debtors, consignments, contacts, movements, activity all gone |
| Typed `/suppliers` in the URL bar | Bounced to `/sales` with *"Not available on your role"* |
| Inventory page as employee | All three action buttons (add / receive / create sized) hidden |
| Owner sidebar | Full nav, unchanged |
| `/employees/roles` | Role card with feature list, count, and "1 employee" |
| Role editor | Presets, grouped checkboxes, per-feature hints |
| Ticking "Pay a supplier" | "See suppliers" auto-checks, locked, badged *Included automatically* |
| Withdrawals / Exchange rates | Dimmed, badged *Owner only*, with the reason |
| Employee page | Role panel with picker, current role, "Manage roles" link |

Two bugs found and fixed during this pass: the role editor was first written with
shadcn-style tokens (`bg-background`, `text-muted-foreground`) that do not exist
in this Tailwind v4 setup, so the modal rendered transparent — rewritten to the
codebase's `.btn` / `.card` / `.input` classes and inline `var(--card)`; and the
"Top Products" link on `/sales` was still shown without `sales.analytics`.

---

## 8. Dashboard in-page action gating (complete)

Beyond the nav and route guards, the write controls themselves are hidden:

| Page | Gated control → service |
|---|---|
| `/inventory` | Add product → `inventory.add_personal` · Receive → `inventory.receive` · Create sized → `products.manage` · per-row edit prices / adjust / add stock |
| `/inventory/[name]` | Rename → `products.manage` · Adjust → `inventory.adjust` · Edit price → `inventory.price` |
| `/suppliers` | Pay → `suppliers.pay` |
| `/debtors/[id]` | Approve / reject payment → `debtors.collect` |
| `/consignments` | Cancel → `consignments.send` · Confirm / reject → `consignments.receive` |
| `/external-contacts` | Add contact → `external_contacts.manage` |
| `/external-contacts/[id]` | Give / receive products + delete transaction → `external_contacts.give` · Payments → `external_contacts.payments` · Delete contact → `external_contacts.manage` |
| `/expenses` | The add form → `expenses.record` |
| `/sales` | Top Products → `sales.analytics` |
| `/settings` | Both exchange-rate cards → `currency.rates` · Quantity discounts → `pricing.catalog` |

`/employees/*`, `/pricing` and `/withdrawals` need no in-page gating — `RouteGuard`
gates the whole route. `/my-salary` is always-on by design.

## 9. Mobile (Phase 6)

- `lib/permissions.ts` — same `usePermissions()` contract as the dashboard; works
  offline because `services` is cached with the profile in the auth store.
- `app/(tabs)/_layout.tsx` — tabs hidden with `href: null`, which also makes the
  route unreachable by deep link, so those screens need no separate guard.
  Inventory ← `inventory.view`, Network ← `suppliers.view` (mobile's Network is
  suppliers-only), Sales ← `sales.history`/`sales.record`. Home always stays: it
  carries salary and the handover entry points.
- `hooks/use-require-service.ts` — bounce for the standalone pushed screens
  (`expenses`, `supplier/[id]`, `product/[name]`). It redirects in an effect
  rather than early-returning, because returning before the screen's other hooks
  would break the rules of hooks.
- `app/(tabs)/index.tsx` — the money block (net position, till cash, I-owe /
  owed-to-me, all-time profit) behind `cash.overview`; expenses tile behind
  `expenses.*`; top suppliers behind `suppliers.view`. Salary tile stays.
- `app/(tabs)/inventory.tsx` — the `+` FAB was persona-gated (`self` only); now
  also opens for a full employee whose role grants `inventory.add_personal` or
  `inventory.receive`, which is the delegation this feature added.
- **Offline queue needed no change.** `lib/sync.ts`'s `isRetryable` already
  treats 403 as terminal, so a service revoked while offline fails the queued
  item immediately and the translated message lands on the row and in the sync
  banner — instead of being retried pointlessly or silently dropped.

---

## 10. Route annotation (Phase 3 tail)

90 further routes annotated in one pass, bringing every controller to full
coverage:

| Controller | Gated | Controller | Gated |
|---|---|---|---|
| mini-settlements | 19/19 | consignments | 6/6 |
| external-contacts | 13/13 | sales | 6/6 |
| inventory | 12/12 | payments | 5/5 |
| dashboard | 11/11 | expenses | 4/4 |
| employments | 10/18 | withdrawals | 4/4 |
| product-groups | 9/9 | stock-movements | 2/2 |
| salary-payments | 2/7 | quantity-discounts | 2/2 |
| activity-logs | 1/1 | currency | 1/2 |

The partial ones are deliberate: `employments` leaves the 8 self-actions
(accept / reject / the four termination routes / the two reads) ungated,
`salary-payments` leaves the 5 own-salary routes, and `currency` leaves
`GET /rate` — every money screen needs it.

`src/common/services/route-annotations.spec.ts` locks this down with 4 tests:
every `@RequiresService` key exists in the catalogue (a typo would silently lock
everyone out, since an unknown key can never be in a resolved set); only the
intended controllers are ungated; and every catalogue key is used by at least one
route.

### Verified live (2026-08-25)

| Actor | Result |
|---|---|
| Owner, 10 representative routes | all 200 — nobody was locked out by the sweep |
| Employee with `sales.record` + `sales.history` | `/sales` 200; dashboard, suppliers, debtors, activity, contacts, expenses, movements, top-products, payments, consignments all **403** |
| …same employee, `/inventory` and `/quantity-discounts` | **200** — `sales.record` implies `inventory.view`, exactly as intended |
| …core routes (`auth/me`, `employments`, `salary-payments/pending`, `currency/rate`, `sync/signal`) | reachable |
| **Mini with an EMPTY role** | services resolve to `['handovers.mini']`; `my-balance`, `handover-preview`, `outgoing` all 200, `/sales` 403 |

That last row is the invariant that matters most: a suspended mini can always
hand the employer's cash back.

---

## 11. Docs (Phase 9)

- Root `CLAUDE.md` gains an **Employee Roles & Services** section: the three
  rules, `tiers` vs `defaultTiers`, how to add a route, how to add a service key,
  and the client-side contract. Placed before **Security**, since that is what it
  is.
- `employee-roles` added to the module list, `EmployeeRole` to the entity list,
  the roles endpoints to **Key endpoints worth knowing**, and this plan to the
  sibling-docs line.
- **Corrected a wrong claim**: the tech-stack table said the dashboard uses
  shadcn/ui. It does not — shadcn utility classes do not resolve, which is why
  the first draft of the role editor rendered transparent. Both that row and the
  dashboard **Components** section now describe the real system in
  `app/globals.css`, including the modal pattern and the `.page-header` flex trap.
- `apps/mobile/CLAUDE.md`: the persona gating rule said hiding the inventory `+`
  FAB was "the only persona-gated action so far". Rewritten to describe role
  gating, where it is applied, and why `lib/sync.ts` needed no change.

---

## 12. Rule change: no role means no access (2026-08-25)

Rule 2 originally read "`roleId = null` means the tier's default set", so an
employment that predated roles kept working untouched. The owner replaced that:
**an employee holds exactly what their role grants, and nothing by default —
including `/dashboard` — applied retroactively to existing employments.**

### What changed

- `resolveGrantedServices` now returns an empty set for an employee with no role,
  and the full owner set for `OWNER` (previously both went through the same
  `defaultTiers` path).
- **`defaultTiers` is gone.** Its only purpose was to stop a widened ceiling from
  granting anything by default; with "no role = nothing" that protection is
  inherent, so keeping it would have been a dead concept.
- **`MANDATORY_BY_TIER` stays**, keeping `handovers.mini` non-revocable for minis
  (removed briefly, then restored on the owner's instruction). A mini with no
  role, or an empty one, resolves to exactly `['handovers.mini']` — they can
  settle up and nothing else. Without it a forgotten checkbox would strand the
  employer's cash and unsold stock with an employee who had no way to hand them
  back.
- The **always-on core is unchanged** and is what keeps this humane: identity,
  own salary, and accepting/leaving the employment carry no `@RequiresService`,
  so a role-less employee can still sign in, see what they are owed, and quit.

### The no-access experience

- Dashboard `/no-access` — a real page, not a toast: closed padlock, who hasn't
  shared anything, what still works, and a note that the employee's own books are
  unaffected if they run their own business. Named the assigned-but-empty role
  case explicitly, because otherwise it reads as a failed assignment.
  `RouteGuard` sends zero-service employees here instead of cycling
  `FALLBACK_ORDER` and toasting on every navigation.
- The page **flips to a "You're all set" state** the moment access lands, with a
  Continue button pointing at the first route the new role actually permits.
  Two bugs caught in the browser doing this: it first kept claiming "nothing has
  been shared" alongside a populated sidebar, and Continue pointed at
  `/dashboard`, which a Cashier cannot open.
- Mobile `components/NoAccessNotice.tsx` on Home, which is otherwise nearly empty
  once every tab is hidden. `MiniEmployeeHome`'s receive / handover cards are now
  gated on `consignments.receive` and `handovers.mini`.
- `usePermissions().hasNoAccess` (both apps) distinguishes "restricted to
  nothing" from "restricted but has some access".

### Verified live (2026-08-25)

| Check | Result |
|---|---|
| Employee, no role, `/auth/me` | `role: null`, `services: []` |
| …7 gated endpoints (dashboard, sales, inventory, expenses, consignments, contacts, activity) | all **403** |
| …always-on core (`auth/me`, `employments`, `salary-payments/pending`, `currency/rate`, `sync/signal`) | all **200** — not trapped |
| Owner, 5 endpoints incl. withdrawals and pricing | all **200** — unaffected |
| Grant "Cashier" → same token, no re-login | `/sales` 200, `/dashboard` still 403 |
| Clear the role again | `/sales` back to 403 |
| Browser, role-less employee | sidebar shows only "My salary"; `/dashboard` redirects to `/no-access` |

---

## 13. Follow-up pass (2026-08-25)

### `handovers.mini` restored as mandatory
`MANDATORY_BY_TIER` is back. Verified live: a mini with no role **and** a mini
with an explicitly empty role both resolve to `['handovers.mini']` — handover
routes 200, everything else 403.

### Propagation, before and after assignment

Tested against a live API on one token, with no re-login and no reassignment:

| Step | `services` | `/sales` | `/expenses` | `/dashboard/home` |
|---|---|---|---|---|
| Before any role | `[]` | 403 | 403 | 403 |
| Assign role (`sales.history`) | `[sales.history]` | **200** | 403 | 403 |
| **Edit that same attached role**, add `expenses.view` | `[expenses.view, sales.history]` | 200 | **200** | 403 |
| Edit again: drop `sales.history`, add `cash.overview` | `[cash.overview, expenses.view]` | **403** | 200 | **200** |

Editing a role already attached to someone propagates in both directions on the
employee's very next request. Client-side pickup was tightened to match: the
dashboard's `/auth/me` query dropped from a 5-minute `staleTime` to 30s with
`refetchOnWindowFocus`, and mobile — which previously only read the profile at
boot — now re-reads it on Home pull-to-refresh via a new `setUser` store action.

### Surfaces that called services their page did not own

A page is gated on one service but often queries several. These fired 403s at a
restricted employee and are now skipped with `enabled:` or hidden outright:

| Surface | Reached outside its gate |
|---|---|
| `/dashboard` | `profitByProduct` → `sales.analytics`; `salesApi.list` → `sales.history` |
| `/sales` | `profitSummary` → `sales.analytics`; `listProducts` → `inventory.view` |
| `/expenses` | `cashPosition` → `cash.overview` |
| `/consignments` | both tabs queried regardless of grant; the tab strip and default tab now follow what is permitted |
| `/external-contacts/[id]` | `listProducts` → `inventory.view` |
| mobile Home | `EmployeeActivityStats` → `cash.overview` |
| mobile boot | `dashboardApi.alerts()` on every launch → `cash.overview` |
| mobile `app/handovers.tsx` | no screen guard at all → now `handovers.mini` |
| mobile `MiniEmployeeHome` | receive / handover cards → `consignments.receive`, `handovers.mini` |

`/employees` and `/withdrawals` also reach outside their gate, but both are
owner-only routes and an owner holds every service, so nothing can 403 there.

### Known gap — **closed in §15**

---

## 14. Role/tier fit check (2026-08-25)

An employer can build a role from owner- or staff-only features and attach it to
a mini, who then receives almost none of it. The ceiling is doing its job, but
finding that out from the employee is a bad way to find out.

- `ServiceDefinition` gains `mandatory: ActorTier[]`, exposed on
  `GET /employee-roles/catalog`. `MANDATORY_BY_TIER` was replaced by
  `mandatoryServicesForTier()` derived from that flag, so the rule lives in one
  place and clients can predict the resolved set exactly.
- `apps/dashboard/lib/role-fit.ts` — `computeRoleFit(services, tier, catalog)`
  mirrors the guard (expand `implies` → add mandatory → drop above-ceiling) and
  returns `{ granted, dropped, mandatory, addsNothing }`.
- **Role picker** (`/employees/[id]`), where the tier is known: an amber line
  when some features will be ignored, a red one when the role adds nothing the
  employee would not already have.
- **Role editor**, at build time: a "This role gives — Full employee: N ·
  Mini employee: N" readout, reddened for a tier that gets nothing.
- Mandatory services now render **checked and locked** with an "Always on" badge
  instead of an unchecked box implying the employer has a choice.

Verified in the browser by reproducing the owner's own `"Mini Employés role"`
(10 staff/owner-leaning features) on a probe mini: the picker warned *"8 of these
features don't apply to a mini employee and will be ignored. They'll get the
other 3"*, and the editor showed Full 10 · Mini 3. The mini's `/auth/me` returned
exactly `['handovers.mini', 'inventory.view', 'sales.history']` — matching the
prediction.

---

## 15. Supervisors can reach mini oversight (2026-08-25)

`handovers.approve` was grantable but unreachable: its UI lives under
`/employees`, gated on the owner-only `employees.manage`.

### Route and page gating
- `/employees` → any-of `['employees.manage', 'handovers.approve']`.
  `/employees/roles` stays `employees.manage` — longest-prefix match keeps role
  admin owner-side.
- `useOwnerOnlyPage` keyed off the **persona**, so it bounced anyone acting for an
  employer even when the employer had granted them the service. Replaced with
  `usePageAccess(...services)` on `/employees` and on `/pricing` — `pricing.catalog`
  had the same bug, delegatable yet unreachable. `/withdrawals` and `/settings`
  keep the old hook; they are genuinely owner-only.
- Sidebar: `/employees` and `/pricing` moved out of the "hide from employees"
  block and are filtered by `permitted()` like everything else.
- Inside `/employees/[id]`: Profile tab needs `employees.manage`, Salary needs
  `payroll.pay`, Activities needs only oversight — and the default tab follows
  what the viewer can actually open. Payroll queries are skipped without
  `payroll.pay`. "Give products" needs `consignments.send`; the expense-allowance
  editor needs `employees.manage`.
- The employees list: hiring buttons need `employees.manage`, and a supervised row
  is identified by the **employee** with only an "Activities" link — it previously
  rendered as "@employer (I am the employee)" with a *Request termination* button,
  because the row assumed the viewer was one of the two parties.

### The API half — this was the substantive part

`EmploymentsService.list`/`findOne` scoped strictly to the actor as employer or
employee, so the page would have rendered empty and 403'd on detail. Both now take
the `ActorContext` and widen that rule exactly once:

- A `FULL_EMPLOYEE` holding `handovers.approve` may also read their employer's
  **SALES_ONLY** employments.
- Those rows come back with `monthlyPay` and `commissionPct` **nulled**
  (`redactForSupervisor`). A supervisor may know who the minis are; they may not
  learn what colleagues are paid. Their own employment is untouched.
- Everything else still 403s: a full-employee peer's record, a mini of a different
  employer, and every write.

`supervisor-scope.spec.ts` (9 tests) pins each boundary.

### Verified live

| Check | Result |
|---|---|
| Supervisor `GET /employments` | sees the mini (`monthlyPay: null`) **and** their own row (`monthlyPay: 500.0000`) |
| Owner, same list | real figures for both |
| Supervisor `GET /employments/<mini>` | 200 |
| `GET /mini-settlements/incoming` | 200 |
| `PATCH /employments/<mini>/salary` | **403** |
| `POST /employee-roles` | **403** |
| `POST /salary-payments` | **403** |
| Browser | "Employés" in nav, no hire buttons, mini row reads "ZZ Live Mini (I supervise)" with only an Activities link, detail page shows only the Activities tab, no consign button, no allowance editor |
