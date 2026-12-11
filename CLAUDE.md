# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Monorepo for a mobile + web + API application for small traders/resellers to manage inventory, credit trading, and financial reconciliation.

## Monorepo Structure

```
e-commerce-app/
├── apps/
│   ├── api/          # NestJS backend
│   ├── mobile/       # Expo React Native (iOS + Android) — has its own CLAUDE.md
│   └── dashboard/    # Next.js web dashboard
├── packages/
│   └── types/        # Shared TypeScript interfaces (imported as @trading-app/types)
└── CLAUDE.md
```

Feature modules in `apps/api/src/`: `auth`, `users`, `inventory`, `sales`, `payments`, `dashboard`, `consignments`, `currency`, `external-contacts`, `stock-movements`, `expenses`, `withdrawals`, `activity-logs`, `employments`, `pricing`, `salary-payments`, `branch-transfers`

Sibling planning docs at repo root (`DEPLOYMENT.md`, `PLAN.md`, `POS_AND_RECEIPTS.md`, `PERSONA_SWITCHING_PLAN.md`, `app_requirements.md`) capture product decisions that don't live in code — consult them when motivation behind a feature is unclear.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Package manager | pnpm workspaces |
| Backend | NestJS + TypeORM + PostgreSQL |
| API docs | Swagger (@nestjs/swagger) |
| Mobile | React Native 0.83 + Expo 55 + Expo Router |
| Web dashboard | Next.js 16 (App Router) + React 19 |
| Styling (mobile) | NativeWind (Tailwind for RN) |
| Styling (dashboard) | Tailwind CSS v4 + shadcn/ui |
| Data fetching | TanStack React Query v5 |
| State management | Zustand |
| Validation (API) | class-validator + class-transformer |
| Auth | JWT (jsonwebtoken / @nestjs/jwt) |
| Charts | Recharts |
| Logging | Winston (nest-winston) |

## Dev Commands

```bash
# From repo root
pnpm dev:api        # Start NestJS API (port 3000)
pnpm dev:mobile     # Start Expo mobile app
pnpm dev:dashboard  # Start Next.js dashboard (port 3001)
pnpm build:api      # Build NestJS API
pnpm build:dashboard  # Build Next.js dashboard
pnpm lint           # Lint all apps
pnpm test           # Run API tests (Jest)

# Inside apps/api
pnpm test           # Run unit tests
pnpm test:watch     # Watch mode
pnpm test:cov       # Coverage report
pnpm test:e2e       # E2E tests (jest-e2e.json config)
pnpm test -- --testPathPattern=inventory  # Run tests matching a pattern

pnpm migration:generate src/database/migrations/MigrationName  # run inside apps/api
pnpm migration:run                                              # runs against compiled JS — `pnpm build` first
pnpm migration:revert

# Mobile production builds (EAS Build — requires eas.json)
eas build --platform ios
eas build --platform android
```

> **DB note**: `synchronize` is **off everywhere** (including dev) in `apps/api/src/app.module.ts` — all schema changes go through migrations so dev exercises the same path as production. After adding/altering an entity you must generate & run a migration; the schema will not auto-sync. Write migrations idempotently (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, `CREATE TYPE` wrapped in `DO $$ … EXCEPTION WHEN duplicate_object`, `CREATE INDEX IF NOT EXISTS`) so they can run cleanly on databases that pre-date them. Migrations live in `apps/api/src/database/migrations/` and the migration data source is `apps/api/src/database/database.config.ts`. That file maintains its own entity list separate from `app.module.ts`, so when adding a new entity that participates in migrations, register it in both places.

## General Conventions

### TypeScript
- Strict mode enabled everywhere (`"strict": true` in all tsconfigs)
- No `any` — use `unknown` when type is uncertain, then narrow
- Prefer `type` for unions/intersections, `interface` for object shapes
- Always type function return values explicitly
- Use `readonly` on properties that should not be mutated

### Naming
- Files: `kebab-case` everywhere (e.g., `inventory.service.ts`, `sale-transaction.entity.ts`)
- Classes: `PascalCase` (e.g., `InventoryService`, `SaleTransaction`)
- Variables/functions: `camelCase`
- Constants/enums: `UPPER_SNAKE_CASE` for values, `PascalCase` for enum names
- Database columns: `snake_case` (via TypeORM `@Column({ name: 'unit_cost' })`)
- API routes: `kebab-case` (e.g., `/inventory/top-sold`, `/payments/to-supplier`)

### No magic numbers
- Define constants for business rules (e.g., `LOW_STOCK_THRESHOLD = 5`, `OVERDUE_DAYS = 30`)
- Keep them in `apps/api/src/common/constants.ts`

## NestJS (Backend) Conventions

### Module structure
Each feature module follows this layout:
```
src/inventory/
├── inventory.module.ts
├── inventory.controller.ts     # Routes only, no logic
├── inventory.service.ts        # Business logic
├── dto/
│   ├── add-personal.dto.ts
│   └── ...
```

All entities live in `apps/api/src/entities/` (not inside modules).

Entities: `User`, `InventoryEntry`, `SupplierDebt`, `DebtorCredit`, `Payment`, `SaleTransaction`, `ConsignmentRequest`, `ConsignmentItem`, `ExchangeRate`, `ExternalContact`, `ExternalTransaction`, `StockMovement`, `Expense`, `Withdrawal`, `Employment`, `ProductPrice`, `SalaryPayment`, `BranchTransfer`, `BranchTransferItem`, `BranchTransferLotDraw`, `BranchBalance`, `BranchPayment`

### Controllers
- Thin controllers: only parse request, call service, return response
- Use `@ApiTags()`, `@ApiOperation()`, `@ApiResponse()` on every endpoint (Swagger)
- Use `@ApiBearerAuth()` on all protected controllers

### Services
- All business logic lives in services
- Services return typed results, never throw HTTP exceptions — let controllers/filters handle that
- Use `EntityManager` transactions for operations that touch multiple tables (e.g., receiving stock + updating debt)

### DTOs
- Every request body has a DTO with `class-validator` decorators
- Use `@IsUUID()`, `@IsDecimal()`, `@IsPositive()`, `@IsOptional()`, `@IsEnum()` appropriately
- Transform strings to numbers where needed with `@Type(() => Number)`
- Global `ValidationPipe` is configured with `whitelist: true, forbidNonWhitelisted: true` — unknown fields are rejected

### TypeORM Entities
- Use UUIDs: `@PrimaryGeneratedColumn('uuid')`
- Use `decimal` columns for all money: `@Column({ type: 'decimal', precision: 14, scale: 4 })` — **4 decimal places**, not 2 (see "Money precision" below)
- Always define `@CreateDateColumn()` and `@UpdateDateColumn()` where relevant
- Name database columns explicitly: `@Column({ name: 'unit_cost' })`
- All entity files in `apps/api/src/entities/`

### Error handling
- Use NestJS built-in exceptions: `NotFoundException`, `BadRequestException`, `ConflictException`, `UnprocessableEntityException`
- Price guard returns `UnprocessableEntityException` (HTTP 422) with structured body: `{ warning: true, costPrice, potentialLoss }`
- Two global exception filters in `apps/api/src/common/filters/`:
  - `AllExceptionsFilter` — catch-all fallback
  - `HttpExceptionFilter` — handles HTTP exceptions with EN/FR i18n translations

### i18n
- API reads `Accept-Language` header (default: `en`, supports `fr`)
- Error message translations defined in `apps/api/src/common/i18n/messages.ts`
- All API calls from dashboard and mobile must send the `Accept-Language` header
- Mobile and dashboard each have a `lib/i18n.ts` with full EN/FR translation objects and a `store/locale.store.ts` (Zustand) for persisting the user's language preference

### Rate limiting (Throttler)
- Global: 100 requests/minute
- Login endpoint (`POST /auth/login`): 10 requests/minute

### Swagger
- Swagger UI available at `http://localhost:3000/api/docs` in development
- All DTOs decorated with `@ApiProperty()` — include `example` values
- All endpoints documented with `@ApiOperation({ summary: '...' })`
- Response schemas use `@ApiResponse({ type: ResponseDto })`

## Mobile (Expo) Conventions

### File structure
```
apps/mobile/
├── app/                          # Expo Router (file = route)
│   ├── (auth)/                   # Unauthenticated routes
│   ├── (tabs)/                   # Bottom tab routes (home, inventory, network, sales)
│   ├── supplier/[id].tsx         # Dynamic detail screens
│   ├── debtor/[id].tsx
│   ├── product/[name].tsx
│   ├── external-contact/[id].tsx
│   ├── external-contacts.tsx     # External contacts list
│   └── consignments.tsx          # Consignments inbox
├── components/
│   ├── ui/                   # Primitive components (Button, Input, Card, Badge, StatCard, EmptyState)
│   ├── forms/                # Form modals (bottom sheets)
│   └── cards/                # Domain cards
├── lib/
│   ├── api.ts                # Axios instance with JWT interceptor + Accept-Language header
│   ├── query-keys.ts         # React Query key constants (QK.* factory)
│   ├── utils.ts              # formatCurrency, formatDate, getErrorMessage, isPriceGuardWarning, getPriceGuardWarning
│   ├── currency.ts           # USD/FC conversion utilities
│   ├── notifications.ts      # Push notification helpers
│   ├── receipt.ts            # Receipt generation
│   ├── sync.ts               # Offline sync logic
│   └── i18n.ts               # Full EN/FR translation strings
└── store/
    ├── auth.store.ts         # Zustand: token + currentUser (hydrate, login, logout)
    ├── locale.store.ts       # Zustand: language preference (en/fr)
    ├── theme.store.ts        # Zustand: theme preference (light/dark)
    └── offline.store.ts      # Zustand: offline sync queue
```

TypeScript path alias: `@/*` resolves to the mobile app root.

`RecordSaleModal.tsx` is the reference implementation for price guard 422 handling — use `isPriceGuardWarning(error)` / `getPriceGuardWarning(error)` from `lib/utils.ts` then re-submit with `{ confirmedOverride: true }` on user confirmation.

Metro is configured to watch the full monorepo and resolves singleton packages (react, react-native) from mobile's own node_modules to avoid dual-context issues.

### Components
- Functional components only, no class components
- Props typed with `interface`, never inline object types
- Use `NativeWind` className for all styling — no `StyleSheet.create`
- Shared UI primitives (`Button`, `Input`, `Badge`) in `components/ui/`

### Data fetching
- All server state via `@tanstack/react-query`
- Query keys defined as constants in `lib/query-keys.ts`
- Mutations invalidate relevant queries on success
- No direct API calls outside of `lib/api.ts` functions

### Navigation
- No `useNavigation()` — use typed Expo Router `router.push()` / `<Link>`
- Auth guard in root `_layout.tsx` — redirect to `/login` if no token in SecureStore

## Dashboard (Next.js) Conventions

### Important: type imports
- `@trading-app/types` is **not** imported in the dashboard (not in package.json). Define types inline per page/component.

### Data fetching
- Server Components for initial page data (fetch directly, no client bundle cost)
- `useQuery` (React Query) for interactive/real-time widgets
- All API calls through `lib/api.ts` (shared pattern with mobile, includes `Accept-Language` header)

### Route structure
```
app/
├── (main)/                  # Authenticated layout with sidebar
│   ├── dashboard/           # Financial overview + charts
│   ├── inventory/           # Inventory table + [name] product detail
│   ├── suppliers/           # List + [id] detail
│   ├── debtors/             # List + [id] detail
│   ├── sales/               # History table + top-products/
│   ├── consignments/        # Outgoing/Incoming tabs
│   ├── external-contacts/   # External contacts list
│   ├── expenses/            # Expense tracker
│   ├── withdrawals/         # Owner withdrawals
│   └── settings/            # User settings
├── login/
└── register/
```

TypeScript path alias: `@/*` resolves to the dashboard app root.

Dashboard also has `store/currency.store.ts` (Zustand) for the USD/FC display toggle.

### Components
- **Buttons: always `components/ui/Button.tsx`, never a raw `<button>`.** Variants `primary | secondary | ghost | danger | success | link | pill | icon | plain`, sizes `sm | md | lg`, plus `active` (selected pill/tab), `loading`/`loadingText`, `iconLeft`/`iconRight`, `fullWidth`, `tone="danger"` (red link/ghost/icon). It defaults to `type="button"` — pass `type="submit"` inside forms. `plain` adds no styling (menu items, nav links, input-looking pickers keep their own classes) but still gets the shared cursor/focus. Real buttons, pills and icon buttons get a soft click ripple (plain DOM span, transform/opacity only, skipped under reduced motion); `link` and `plain` don't. On/off switches use `components/ui/Switch.tsx`. Confirmations use `useConfirm()` (`components/ui/ConfirmDialog.tsx`): give a short `description` lead, put the figures the decision hangs on in `highlights` (one with `emphasis`), and anything that must not be missed in `warning`; `variant` is `default | success | warning | danger`. Styles live next to `.btn` in `app/globals.css`, which also gives every clickable control a pointer cursor and buttons a uniform hover/press effect. Dashboard only — mobile has its own `components/ui/Button.tsx`.
- shadcn/ui components for tables, dialogs, forms
- Recharts for all charts
- Keep page files thin — extract components to `components/`

## Business Logic Rules (NEVER skip these)

1. **Price Guard**: Selling at or below unit cost MUST return a `422` warning. Only proceed if client sends `confirmedOverride: true`.
2. **Stock Priority**: When the same product exists in both SUPPLIER and PERSONAL stock, always deduct SUPPLIER stock first.
3. **Debt Upsert**: `SupplierDebt` and `DebtorCredit` are upserted by `(ownerId, supplierUserId)` unique constraint — never create duplicates.
4. **Atomic operations**: Receiving stock + updating debt must be in a single DB transaction. Same for recording a sale + decrementing stock. Same for renaming a product (cascades across `inventory_entries`, `sale_transactions`, `external_transactions`, `product_prices` in one transaction — see `inventory.service.ts:renameProduct`).
5. **Decimal precision**: All monetary calculations use `decimal.js` or TypeORM `decimal` columns. Never use JavaScript `number` for money. API responses serialize decimal columns as **strings** — parse with `decimal.js` or `parseFloat` on the client, never coerce directly to `number`.
6. **Product name normalization**: Product names are stored and compared in lowercase. Normalize on write.
7. **Consignment escrow** (changed 2026-12-10): stock leaves the giver's shelf **when the give is created**, not at confirm, so the same pieces can't be sold or given twice. Each line records which lots it drew (`consignment_lot_draws`, migration 046) and the request gets `stock_held = true`. Confirm only books the goods to the recipient; reject/cancel put every draw back on its exact lot (`CONSIGN_ESCROW_RETURN_IN`). Confirm/reject/cancel lock the request and re-check PENDING inside the transaction. Gives created before migration 046 have `stock_held = false` and keep the old path (deducted at confirm). Renaming a product is blocked while a give of it is pending.
8. **Rename product**: Allowed only when no `CONSIGNED_IN`/`CONSIGNED_OUT` entries have `quantityRemaining > 0` for the product. Renames touch only owner-controlled tables — settled consignment rows keep the old name (counterparty's record).
9. **Currency**: The app supports dual-currency display (USD and FC — Congolese Franc). Exchange rates are stored in the `ExchangeRate` entity and managed via the `currency` module. The `currency.store.ts` in dashboard and `currency.ts` lib in both apps handle client-side conversion. The currency model is non-trivial — see "Currency & Cash Mental Model" below before touching expense, withdrawal, sale or pricing math.

## Money precision

- All money columns are `decimal(14, 4)` — 4 fractional digits. The most recent migration (`apps/api/src/database/migrations/1000000000006-BumpMoneyPrecisionTo4dp.ts`) bumped the previous `decimal(12, 2)` columns. Defaults are `'0.0000'`, not `'0.00'`.
- Services round/format money with `.toFixed(4)` (not `.toFixed(2)`). DTOs validate with `@IsDecimal({ decimal_digits: '1,4' })`.
- Display layers **truncate** rather than round when reducing precision — a stored `234.0099` rendered at 2dp shows as `234.00`, never `234.01`. Both `apps/dashboard/lib/currency.ts` and `apps/mobile/lib/utils.ts` use `Math.trunc(n * factor) / factor`. The underlying value is unchanged; only the rendered figure is truncated.

## Currency & Cash Mental Model

The most important conceptual rule in this codebase — read this carefully before changing anything that touches expenses, withdrawals, sales, or pricing.

**Two rates live in `exchange_rates`:**
- `usdToFcRate` — labelled in the UI as **"System Selling Rate"**. The canonical conversion rate. Used for the system-wide ledger: income booking, expense ledger value, withdrawal ledger value, all display conversions in `useFormatCurrency`.
- `sellingRate` (column name is historical; UI label is **"Current Market Rate"** — previously called "Buying Rate"). The less-favourable rate the merchant pays when exchanging FC for USD. Always ≥ `usdToFcRate` in a healthy configuration; the inverse triggers an `inverted_exchange_rates` alert in `dashboard.service.getAlerts`.

**Cash on hand is always FC.** Every cash inflow (direct sale, debtor payment, external `PAYMENT_IN`) sits in the till as FC. The system books these at the System Rate.

**Outflows in USD must be exchanged from FC at the Current Market Rate** — that's reality, since the merchant has no separate USD reserve. The flow on the API side:
- **FC outflow** (`amount` FC): `amountUsd = amount / systemRate`. Snapshots `usdToFcRateSnapshot = systemRate`.
- **USD outflow** (`amount` USD): if a Current Market Rate is set, `amountUsd = amount × buyingRate / systemRate` and snapshots `usdToFcRateSnapshot = buyingRate`. This `amountUsd` is the System-Rate USD value of the FC actually drained, so the ledger arithmetic stays consistent (income booked at System Rate ↔ outflow booked at System-Rate FC-reality).

`availableBusinessCash` (computed in `dashboard.service.getCashPosition`):
```
availableBusinessCash =
    directSalesCash + debtorPaymentsCash + externalPaymentInCash
  − totalExpenses
  − totalWithdrawn
```

The withdrawal and expense caps use this. Withdrawals are capped by `availableBusinessCash` only — the owner may take out everything in the till. Expenses are capped by **both** `availableProfitCash` and `availableBusinessCash`.

**`availableProfitCash` is the profit still inside the till** (`dashboard.service.profitStillInTill`, pure math in `dashboard/profit-in-till.ts`), capped by `availableBusinessCash`. Cash in the till is part stock money, part profit, and expenses may only use the profit part:
- A direct sale adds its margin. A debtor payment (incl. a mini's handover) or external `PAYMENT_IN` adds `amount × that counterparty's margin rate` (Σ margin ÷ Σ value of our `CONSIGNED_OUT` lots / `PRODUCT_OUT` rows) — paying 50% of a debt brings 50% of its profit. Profit counts when the cash arrives, not at consignment acceptance. A payment from another branch brings `amount × that pair's given-price margin rate` (see Branch transfers); under "All branches" the cash nets out but that margin is still added as profit.
- An expense removes its full ledger-USD value.
- A **take-out** (withdrawal, payment to another branch) removes the same *share* of profit as its share of cash: emptying the till empties the profit, and later sales refill it. A withdrawal is never a debt against future profit — the old `totalProfit − expenses − withdrawals` formula blocked every expense after an owner withdrew handover cash to restock.
- Order matters, so events are bucketed between take-outs (SQL count of take-outs at or before each row's `created_at`). `totalProfit` is still reported (accrual) but no longer drives the cap.
- Employee allowances (owner-set %, per employment) are separate caps:
  - **Full employee**: % of what they sold that calendar day (2% default), booked as the owner's expenses. Unchanged.
  - **Mini (changed 2026-12-10)**: % of the mini's **profit** this handover cycle — Σ (sale price − price agreed with the owner) — 30% default (`MINI_EXPENSE_ALLOWANCE_PCT_DEFAULT`). No profit ⇒ nothing to spend. The mini pays expenses from that profit and hands over the **full agreed value**; on approval nothing books as the owner's expense. Each handover seals `expense_allowance_pct` + `expense_allowance_basis` (migration 047): `PROFIT` = current rule, `SOLD` = older handovers, which still net the cash and book owner expenses. Clients key off `expensesDeducted === false` (preview/stats) or the basis (history/receipts). Offline mobile limit: `lib/mini-allowance.ts` (snapshot `profitFc` + offline sales' markup − rejected sales' profit).
- **"Left to spend" popup** (dashboard `SpendRemainingDialog` on `/expenses`; mobile `SpendRemainingButton` on the expenses screen and `MiniExpensesView`) shows the headroom in FC and USD. The math lives in `lib/spend-remaining.ts` — an identical copy in each app, tested in `apps/mobile/__tests__/spend-remaining.test.ts`; change both. It takes the smaller of every limit that applies (profit in the till, a full employee's daily allowance, a mini's round allowance); USD from the business limit is `× systemRate ÷ marketRate` because USD expenses buy dollars at the Current Market Rate. Mobile also subtracts expenses queued offline.

**Display vs ledger USD diverge on the expenses page only.** The `/expenses` page renders all USD figures (top KPI, totals, per-row, byCategory) at the **Current Market Rate** — what FC outflows are realistically worth in USD — via the dedicated `totalExpensesAtBuyingRate` field on `CashPosition` and a local `fmtExpenseUsdAtBuyingRate` helper. The ledger (`totalExpenses`, all caps, profit math) still uses the System Rate. Don't conflate the two.

## Display conventions

- **Default web display**: 4dp money everywhere via `useFormatCurrency()` (`apps/dashboard/lib/currency.ts`). Pass `dp` to override per call: `formatCurrency(value, 2)` for tight cards.
- **Responsive web FC**: on viewports below Tailwind's `sm` breakpoint (640px), FC display drops to 0dp automatically (FC cards stay readable on phones). USD keeps 4dp at every size. The hook is `apps/dashboard/hooks/use-is-small-screen.ts`.
- **Mobile**: `useFormatCurrency()` in `apps/mobile/lib/currency.ts` defaults to **0dp FC** (no sub-unit physically exists). USD via `formatCurrency` in `lib/utils.ts` keeps 4dp.
- **Print receipts** (`PrintDialog`): FC always prints as whole numbers (`dp = 0`); USD keeps 4dp. Mobile receipts already rounded FC to whole numbers (`apps/mobile/lib/receipt.ts`).
- **Customer sale receipts vs report slips** (2026-12-11):
  - **Sale receipts** print only what was bought: `N ctn × price` and/or `N pcs × price`. The carton price is piece price × carton size, so the lines add up to the total. They use `itemBlock`/`saleLines` in mobile `lib/receipt.ts` and dashboard `lib/thermal-receipt.ts`, and `saleBlocksHtml` for the dashboard sales-page print.
  - **Report slips** (handover, given, received goods, consignment/external prints) keep the full detail: ctn + pcs (total pcs), carton price, piece price. They use `productBlock` / `productBlocksHtml`.
  - The dashboard sales-history reprint derives cartons from the quantity, because a sale doesn't store how it was entered.
  - **Discounts on sale receipts:** a discounted line carries `discountFc`. It prints at the price BEFORE the discount, and the receipt adds `Subtotal / Discount − X / TOTAL` once (mobile `receipt.ts` + `escpos.ts`, dashboard `thermal-receipt.ts` + `escpos.ts` + `saleReceiptHtml`). Counted discounts: the checkout quantity discount, the carton discount, and on reprints any stored `originalUnitPrice` above the paid price (which also covers an employee's discount).
  - **Reprints regroup whole-carton sales** of multi-size products (rows sharing `cartonSaleId`) into one `N ctn × price` line. This uses `lib/receipt-lines.ts`, an identical copy in each app; change both. On those rows `originalUnitPrice` is the CARTON price.
- All `Intl.NumberFormat` for FC uses the `fr-CD` locale (thin-space thousand separators).

## Key endpoints worth knowing

Inventory and pricing endpoints frequently touched:
- `POST /inventory/personal` — add one product purchased with owner cash.
- `POST /inventory/personal/bulk` — add many products in a single atomic transaction. The Add Personal Product dialog uses this.
- `POST /inventory/restock` — "Restock" side of Add product (dashboard `RegisterChoiceDialog` → `RestockDialog`; mobile Add stock sheet → `RestockModal`). Without `priceChange` the server reuses the product's prices (`restockBaseOf`: my own bought PERSONAL lot, else newest own lot). With it (owner only) the new buying+selling price goes on my PERSONAL lot and the new selling price on every other own lot (supplier / branch-received keep their buying price). Lots remember `markup_percent`/`tax_percent`/`transport_percent` (migration 044); restock price math is in `lib/restock-pricing.ts` — identical copy in each app, tested in `apps/mobile/__tests__/restock-pricing.test.ts`; change both. The New product forms refuse a name already in stock and point to Restock.
- `PATCH /inventory/products/:name/rename` — atomic cascade rename across `inventory_entries` (PERSONAL+SUPPLIER only), `sale_transactions`, `external_transactions`, `product_prices`. Blocked when active consignment-linked stock exists.
- `PATCH /inventory/:id/selling-price` — change selling price on a single entry.
- `POST /inventory/:entryId/adjust` — typed stock adjustment (damage, recount, customer return, supplier return, etc.).
- `GET /consignments/last-prices?debtorUserId=` — last price each product (and size) was given to one recipient (mini or debtor) at, read from the give history (newest give, any status; this branch, or every branch under All branches). `SendConsignmentDialog` starts each row there (first give: the selling price; whole-carton rows rebuild the carton price from each size's last price) and hides the price editors behind a "Change price" toggle. Dashboard only — mobile has no give form.
- **Pending outgoing** (dashboard `/pending-out`, sidebar under Stock & Sales): every batch held in escrow — pending gives (`GET /consignments/outgoing?status=PENDING`) and branch sends in transit — with per-product lines, totals and Cancel. `GET /inventory/products` returns `pendingOut` (pieces held) per product; the Inventory list shows it as a chip.
- `GET /dashboard/alerts` — homepage alert feed. Alert types: `overdue_debtor`, `low_stock`, `pending_consignment`, `inverted_exchange_rates`, `amended_sale`, `incoming_branch_transfer`, `pending_branch_payment`.

## Remembered selling prices

Every selling-price edit, by the owner, a branch, a custodian, a mini or a merchant given goods, **moves all unsold stock of that product on the same books** and is **remembered** for the next arrival. Sales already made keep their price.
- **Own stock (PERSONAL/SUPPLIER):** remembered as the branch standard price. That is `product_prices` for a simple product and the size's `selling_price` for a sized one. Branch receipts already land at it. The pricing page and size edits move unsold stock too.
- **Given goods (CONSIGNED_IN):** remembered per person in `remembered_selling_prices` (migration 048). The key is `''` for a piece, `v:<variantId>` for a size and `g:<groupId>` for a mini's carton price, using the giver's ids. A give lands at it (`landingPrices`), else at the agreed price.
- Helpers live in `apps/api/src/inventory/remembered-prices.ts`.
- **Only the owner goes below cost** (changed 2026-12-11). Below the buying/agreed price, the owner can both **sell** (after the red price-guard confirm) and **set a price** (with a red warning). Anyone else (mini, full employee, custodian) is refused by the API (`Only the owner can sell/price below the buying or agreed price (X).`), with no override, offline included. **At exactly** cost:
  - minis sell with no prompt
  - full employees still get the price-guard confirm
  - everyone sees the amber note
  A merchant given goods is the owner of their own business, so the rule doesn't restrict them.
- **Remembered vs new agreed price:** an owner keeps their remembered price even when the new agreed/buying price is higher. A non-owner (mini) whose remembered price is below the new agreed price starts at the agreed price instead (`landingPrices(..., { floorAtAgreed })`). A mini's carton price is floored at `cartonCostOf` their held sizes. The owner's sized-product carton price may sit at or below cost; only > 0 is enforced.
- **Warnings:** amber at break-even, red below it, from `lib/price-margin.ts` (an identical copy in each app; change both). The owner's red shows the loss per piece; everyone else's says "not allowed", and the save/sale button is disabled. On the dashboard that's `components/ui/MarginNote.tsx`.

## Owner discount on goods given (2026-12-11)

- **Who and where:** the owner only (the API refuses anyone else) can turn on **"Apply quantity discount"**:
  - on a give to a mini or debtor (dashboard `SendConsignmentDialog`)
  - on a branch send (dashboard `SendTransferDialog`, mobile `SendBranchTransferModal`)
- **How it's applied:** each line gets the tier its own quantity reaches, from the branch's Settings tiers (`discountGivenPrice` in `quantity-discounts/quantity-discount.util.ts`). It is refused while discounts are switched off.
- **What's recorded:** the discounted price is what is owed. The price before it plus the % are kept:
  - gives: `consignment_items.original_unit_price` + `quantity_discount_pct`
  - branch sends: `branch_transfer_items.original_given_price` + `quantity_discount_pct` (migration 050)
- **Last price stays undiscounted:** the remembered last given price (`lastPrices`, `branch_given_prices`) keeps the price before the discount.
- **Where it shows:** the discount appears **once**, as a total ("Discount − X"), on the give print, the mini's received-goods slip (HTML + ESC/POS), transfer details and the pending outgoing page.
- **Shared helper:** client preview and recorded-discount math live in `lib/give-discount.ts`, an identical copy in each app; change both.

## Mini profits drawer (2026-12-11)

- **What goes in:** a mini hands over the agreed value **and** their profit after their expenses. That profit goes into its own drawer.
  - It is stamped as `mini_settlements.profit_handed_fc` at approval: Σ sold-line `profitFc` − claimed expenses, never below 0. Every approved handover counts. Migration 052 backfilled them from day one (sold-lines snapshot, else the cycle's live sales at their locked rate). An older SOLD-basis handover deducts no expenses, because the business paid them then.
  - It is NOT business cash: `availableBusinessCash`, the expense caps and the profit figures are unchanged.
- **Taking money out:** withdrawn separately (`mini_profit_withdrawals`), FC or USD. The drawer's dollars (listing and USD withdrawals) use the **Current Market Rate** (`sellingRate`), falling back to the System Selling Rate only when no market rate is set; the page shows which rate it used. The page can filter to one mini (by username) to show exactly what they brought in.
- **API:** `GET /mini-profits` (collected / withdrawn / balance, per mini + per handover) and `POST /mini-profits/withdraw`. Both are owner only and refuse overdrawing.
- **Dashboard:** `/mini-profits`, under Withdrawals.
- **Mobile:** the handover screen shows "Profit to hand over" and "Hand over in all". Commission pay is unchanged.

## Branch transfers (same business, branch A → branch B)

See `BRANCH_TRANSFER_PLAN.md`. Only the owner or the branch's OPEN custodian may send, receive, reject, cancel, pay or confirm. Guard: `@RequiresService('custody.manage', 'custody.hold')`, and the service re-checks that the custody is at *this* branch.
- **Escrow**: sending decrements A's lots at once and records each `branch_transfer_lot_draws` row. Nothing exists at B until receipt. Reject/cancel add each draw back onto the exact lot it left (`TRANSFER_RETURN_IN`).
- **All or nothing**: B receives every line or rejects the whole transfer. There is no partial receipt.
- **Given price (changed 2026-12-09 — was "cost carried, no internal profit")**: each product is sent at a *given price* per piece = what B owes A. Remembered per (A, B, product) in `branch_given_prices` (migration 045); every send overwrites it with the price used, so the next send to that branch defaults to it. First send: the buying price (weighted cost of the draws), i.e. the old behaviour. Only the owner may send a new `givenPrice`; a custodian gives at the remembered one. Sized products: one price for the whole product. `branch_transfer_items.given_price` (null on older lines = valued at `unit_cost`, which still holds A's cost); `total_value` = Σ qty × given price. At B each draw becomes a lot with `unit_cost` = given price and the same `source` (`supplier_debt_id` null, since A's supplier is still owed by A). B owes A `total_value` in `branch_balances`, which is NOT `supplier_debts`/`debtor_credits`.
- **Branch margin as profit**: A earns `given − cost` when B pays — `BranchTransfersService.marginRates` (Σ margin ÷ Σ given value over RECEIVED transfers per pair) × each confirmed payment. Feeds profit-in-till (`timedCashFlows().profitUsd`, and `timedPaymentProfits(org, null)` under "All branches") and `getProfitSummary.branchProfit` (whole-book view only: skipped with a product or actor filter). Send forms (`SendTransferDialog` + `GivenPriceField`, mobile `SendBranchTransferModal`) show the remembered price with an owner-only "Change price" toggle.
- **Payments** (`branch_payments`): the owner's payments confirm immediately, a custodian's wait for the other branch. Confirmed payments move `availableBusinessCash` (+in at A, −out at B; excluded under "All branches"), and count in a custodian's handover `cashExpectedFc`. FC payments convert at the System Rate with no market-rate spread, because nothing is exchanged.
- **Send form (dashboard `SendTransferDialog`, mobile `SendBranchTransferModal`)**: multi-select checklist, one card per product. Quantity rules live in `lib/transfer-pick.ts` — an identical copy in each app, tested in `apps/mobile/__tests__/transfer-pick.test.ts`; change both. Simple products take cartons and/or pieces. Sized products take, all added per size: N cartons (each size's own per-carton count × N), N pieces of every size (capped by the smallest size), and loose pieces of chosen sizes (dashboard `LoosePiecesPopup`, mobile in-card panel). The old "split" mode was folded into loose pieces (2026-12-11). The dashboard give form (`SendConsignmentDialog`) has the same cartons + loose pieces on a whole-carton row, with each loose piece priced at its size's share of the carton price. Everything resolves to pieces per size before `POST /branch-transfers`, so the API is unchanged. `/custody/mine` lines report the size's carton count from the variant.
- Guards elsewhere: rename blocked while the product is in transit; custody close and handover submit blocked while goods sent from the custody are in transit (and handover submit while the custodian's own payment is pending); branch archive blocked while transfers are in transit or a balance is outstanding.

## Lists, pagination and caching

- **Opt-in pagination** (`apps/api/src/common/pagination.ts`): list endpoints that used to return everything (`/consignments/incoming|outgoing`, `/branch-transfers`, `/custody/handovers`, `/salary-payments`) return the plain array when called WITHOUT `page` — mobile builds in the field parse arrays — and `{ data, pagination }` when sent `page` (+ optional `limit`, max 100). New list endpoints should follow `PageQueryDto` / `pageWindow` / `toPaginated`. `/custody/handovers?page=` also returns `custodians` (everyone who ever handed over) for the person filter.
- Lists that must stay whole: `/mini-settlements/incoming` (the employee page derives handover cycles from every approved handover) and salary history (monthly summary is computed client-side). Pending-only readers use `?status=PENDING` instead of the full list (e.g. `ReceiveFromSupplierDialog`).
- Dashboard paged lists use `PAGE_SIZE` + `Paged<T>` from `lib/api.ts`, `placeholderData: keepPreviousData`, and `useClampPage` from `components/ui/Pagination.tsx`. Keep paged query keys under the existing prefix (e.g. `[...QK.consignmentsIncoming, 'page', n]`) so prefix invalidations still hit them.
- **Saved query cache (dashboard)**: `lib/query-persist.ts` persists React Query to localStorage (`kmb_query_cache`, 24 h, buster = user id). `auth.store` clears it on login and logout. Bump `CACHE_VERSION` there when a response shape changes incompatibly. Mobile already persists via AsyncStorage.
- **Mobile infinite lists**: `apps/mobile/lib/paged-list.ts` (`usePagedList`, `MOBILE_PAGE_SIZE` 20) on sales history/rejected, Received consignments and branch transfers, with `components/ui/ListFooter.tsx`. Loaded pages persist with the AsyncStorage cache (readable offline as far as scrolled); spinners only on `isInitialLoading` (nothing cached), background refreshes stay silent. Infinite queries need their OWN keys (`QK.salesHistoryPages`, `consignmentsHistoryPages`, `branchTransferPages`) under the existing prefixes — never reuse a key an older build persisted with a different shape. `/sales?page=1` also returns `totals` (whole-filter revenue/profit) so totals don't depend on rows loaded. `hooks/use-offline-warmup.ts` pre-fetches the first page of the main lists while online (keys/params must match the screens' defaults).
- Query-key factories with an optional filter use `filters ?? {}`: `QK.x()` must match every filtered variant when invalidating (`['a', undefined]` matches nothing).
- Migration `1000000000043-AddListAndScopeIndexes` adds `(org_id, <date> DESC)` indexes for "All branches" and `(shop_id, <date> DESC)` for single-branch lists.

## Sales are listed by receipt (2026-12-11)

- **Receipt number:** every sale row of one checkout shares `receipt_id`, in the form `XXXX-XXXX`. It is random, with no 0/O/1/I/L. The phone makes it (`generateReceiptId`); the API makes one if a request has none (`common/receipt-number.ts`). Migration 049 gave every old sale without one its own number; old numbers stay as printed. The number prints on every sale receipt.
- **`GET /sales/receipts`:** one row per receipt, with number, products, client, seller, line/piece counts, total paid, profit and voided-line count. Same filters as `GET /sales`. `q` (or the older `clientQuery`/`productName`) selects whole receipts by product, client name/phone or receipt number. Page 1 also returns totals.
- **`GET /sales/receipts/:id`:** every line, live and voided, for the receipt popup.
- **`POST /sales/receipts/:id/reject`:** voids the whole receipt in **one transaction**, all or nothing. It uses the same rules as a single-line reject and skips lines already voided, so a replay is safe.
  - All lines share one `rejected_at`, so the activity log shows it as one `SALE_REJECTED` entry (single-line rejections are listed too).
  - Offline, the phone queues each line with `receiptId` (so the shelf and expense limit adjust) and sync replays the receipt endpoint.
- **Sales lists:**
  - **Mobile:** `ReceiptCard` + `components/sales/ReceiptDetailSheet`. Tap opens the sheet; long-press rejects the whole receipt; in the sheet, hold a product to reject only that one.
  - **Dashboard:** receipt table + `components/sales/ReceiptDetailDialog`. Click a row to open it; ⛔ rejects the whole receipt.
  - `GET /sales` (per sale) stays for older app builds.
- **Reprint without a connection (mobile):**
  - A pending (unsynced) receipt card reprints from the offline queue on tap (`lib/offline-receipt.ts`: a mini's FC price, carton sales as cartons, offline-rejected lines left out).
  - A synced receipt reprints offline from the copy saved when it was last opened.
  - A half-synced receipt combines both. With nothing saved, the reprint screen says to connect once.

## Consignment Status Lifecycle

```
create    → [PENDING]    (stock taken off the giver's shelf into escrow)
[PENDING] → debtor confirms  → [ACCEPTED]   (entries created, DebtorCredit upserted; no second deduction)
          → debtor rejects   → [REJECTED]   (escrowed goods back on their lots)
          → supplier cancels → [CANCELLED]  (escrowed goods back on their lots; only while PENDING)
```

On confirmation (atomic transaction):
- Escrowed gives: nothing to deduct (done at create, SUPPLIER-first). Older gives: deducts qty from supplier's stock (SUPPLIER-first priority)
- Creates `InventoryEntry (CONSIGNED_OUT)` on supplier's books
- Creates `InventoryEntry (CONSIGNED_IN)` on debtor's books
- Upserts `DebtorCredit` for supplier (owner) ↔ debtor pair

## Security

- Passwords hashed with `bcryptjs` (12 salt rounds)
- JWT secret from environment variable (`JWT_SECRET`) — never hardcoded
- All routes except `/auth/register` and `/auth/login` require `JwtAuthGuard`
- Input validation via `class-validator` on all DTOs — `ValidationPipe` applied globally with `whitelist: true`
- Parameterized queries only — TypeORM handles this; never raw string interpolation in queries

## Environment Variables

```bash
# apps/api/.env
DATABASE_URL=postgresql://user:password@localhost:5432/trading_app
JWT_SECRET=your-secret-here
JWT_EXPIRES_IN=30d
PORT=3000

# apps/mobile/.env
EXPO_PUBLIC_API_URL=http://localhost:3000

# apps/dashboard/.env.local
NEXT_PUBLIC_API_URL=http://localhost:3000
```

## Offline Support (Mobile)

The mobile app has an offline sync system:
- `store/offline.store.ts` — Zustand store that queues mutations when the device is offline
- `lib/sync.ts` — Processes the queue when connectivity is restored
- Mutations made offline are replayed in order against the API on reconnect

## Shared Types Package

`packages/types` is published as `@trading-app/types` and imported in the **mobile** app and **API**. The **dashboard** does NOT import this package — it defines types inline per page/component. Do not add `@trading-app/types` to the dashboard's dependencies.

## Git Conventions

- Branch names: `feat/step-X-description`, `fix/issue-description`
- Commit messages: imperative mood, e.g. `add inventory receive endpoint`, `fix price guard edge case`
- Never commit `.env` files
