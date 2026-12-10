# Sized / Multi-Price Carton Products — Implementation Plan

> Status: **Draft, not started.** This doc is the authoritative design record for the
> "carton with different sizes at different prices" feature. Update the checkboxes in
> §13 as work lands. Written 2026-07-07.

## 1. Motivation (the finding)

Some products ship in **cartons**, and the pieces inside a carton are **not the same
price**. Example: casseroles come in several **sizes** of the same product; each size
sells at a different price. The whole carton can *also* be sold as a unit, at a **carton
price that is lower than all the sizes' prices combined** (a bulk discount).

Today the app assumes one product name = one flat price per piece. The existing carton
support (`InventoryEntry.cartonPrice` + `piecesPerCarton`) only models a bundle of
**identical** pieces. This feature adds an **optional** alternate product shape — a
product with **sizes (variants)**, each with its own cost and price, plus a discounted
whole-carton price — and surfaces it to **mini-employees** so they can sell either the
whole carton or individual sizes.

## 2. Locked decisions

These were confirmed with the owner; do not re-litigate without a new decision.

1. **Stock model — pieces per size; carton = bundle.** We track stock as loose pieces
   **per size**. A "carton" is a saved **composition** (how many of each size make one
   carton) plus a discounted carton selling price. Selling a carton deducts one-of-each
   composition. This reuses the existing piece-based stock/sale engine.
2. **Cost model — explicit cost per size.** Each size carries its own `unitCost` and its
   own `sellingPrice`, entered by the owner. Profit and price-guard work per size.
3. **Mini-employees can sell both whole cartons and individual sizes.** Minis see the
   carton price and each size's price at their locked batch rate, and may break a carton
   to sell sizes or sell it whole.

## 3. Terminology

| Term | Meaning |
|------|---------|
| **Simple product** | Existing shape: one name, one flat piece price. Unchanged. |
| **Sized product / Product group** | A product (e.g. "casserole") that has multiple **sizes** and an optional whole-carton price. New. |
| **Size / Variant** | One priced size within a group (e.g. "large"), with its own `unitCost`, `sellingPrice`, and `piecesPerCarton` (how many of this size are in one carton). |
| **Carton composition** | The set of `{ size → piecesPerCarton }` that defines one carton. |
| **Carton selling price** | The single discounted price for buying one full carton (< Σ size price × pieces). |

## 4. Design principle: reuse the piece-level engine

The single most important architectural choice: **each size is backed by ordinary
`InventoryEntry` lots**, linked by a new nullable `variantId` FK. A simple product has
`variantId = NULL` and behaves exactly as today. A sized product's stock lives in
inventory entries that carry a `variantId` (and `groupId`).

This means every hard-won behavior already works **per size** with minimal change:

- SUPPLIER-first + CONSIGNED_IN + PERSONAL FIFO deduction (`sales.service.ts`)
- Price guard 422 (`sales.service.ts`, `pricing.service.ts`)
- Per-batch locked FC/USD rate snapshots (`usd_to_fc_rate_snapshot`)
- Consignment give → confirm → CONSIGNED_IN/OUT lots
- Mini settlement: returns, `DEBTOR_TO_OWNER` payment, debt reversal per lot

The **new** work is a thin group/variant layer on top plus one genuinely new operation:
the **atomic carton sale** (deduct the composition across sizes, book at the carton
price).

## 5. Data model

### 5.1 New entity — `ProductGroup` (`apps/api/src/entities/product-group.entity.ts`)

Owner-scoped definition of a sized product.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `ownerId` → `owner_id` | uuid, indexed | `owner` ManyToOne User, onDelete CASCADE |
| `name` → `name` | varchar | Stored **lowercase** (same rule as productName). Unique per owner. |
| `category` | varchar nullable | |
| `cartonSellingPrice` → `carton_selling_price` | decimal(14,4) nullable | Discounted whole-carton price. Null ⇒ carton-selling disabled, sizes only. |
| `archived` | boolean default false | Soft-hide without deleting history. |
| `createdAt` / `updatedAt` | timestamptz | |

- Unique constraint `UQ_product_groups_owner_name` on `(owner_id, name)`.
- No stored `cartonCost` — carton cost is derived: `Σ variant.unitCost × variant.piecesPerCarton`.

### 5.2 New entity — `ProductVariant` (`apps/api/src/entities/product-variant.entity.ts`)

One size within a group.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `groupId` → `group_id` | uuid, indexed | `group` ManyToOne ProductGroup, onDelete CASCADE |
| `ownerId` → `owner_id` | uuid, indexed | Denormalized for scoping/queries. |
| `label` → `label` | varchar | Size label, stored **lowercase** (e.g. "large", "40cm"). Unique per `(group_id, label)`. |
| `unitCost` → `unit_cost` | decimal(14,4) | Owner's purchase cost for one piece of this size. |
| `sellingPrice` → `selling_price` | decimal(14,4) | Standard per-piece selling price for this size. |
| `piecesPerCarton` → `pieces_per_carton` | int | How many of **this size** are in one carton (composition). ≥ 0. |
| `sortOrder` → `sort_order` | int default 0 | Display order. |
| `archived` | boolean default false | |
| `createdAt` / `updatedAt` | timestamptz | |

- Unique constraint `UQ_product_variants_group_label` on `(group_id, label)`.

### 5.3 Altered entity — `InventoryEntry` (add two nullable FKs)

| New column | Type | Notes |
|------------|------|-------|
| `groupId` → `group_id` | uuid nullable, indexed | ManyToOne ProductGroup nullable. Null for simple products. |
| `variantId` → `variant_id` | uuid nullable, indexed | ManyToOne ProductVariant nullable. Null for simple products. |

Behavior: for a sized product, each size's stock is one-or-more `InventoryEntry` rows
carrying `variantId` (and `groupId`). We keep `productName` populated on these rows =
the **group name** (so name-based display, receipts, and the rename cascade keep
working), and use `variantId` as the authoritative size key. The legacy
`piecesPerCarton`/`cartonPrice` columns on these rows stay **null** — the group/variant
tables are authoritative for sized products.

### 5.4 Altered entity — `SaleTransaction` (variant snapshot + carton grouping)

| New column | Type | Notes |
|------------|------|-------|
| `variantId` → `variant_id` | uuid nullable | Which size was sold (null for simple products / carton parent aggregation). |
| `variantLabel` → `variant_label` | varchar nullable | Snapshot of size label at sale time (receipts/history stability). |
| `cartonSaleId` → `carton_sale_id` | uuid nullable, indexed | Groups the per-size rows that make up one whole-carton sale. Null for piece sales. |

Reuse existing `receiptId` for the customer-facing receipt grouping; `cartonSaleId`
specifically ties the composition rows of one carton together for reporting.

### 5.5 Altered entity — `ConsignmentItem` (consign sizes to minis)

| New column | Type | Notes |
|------------|------|-------|
| `variantId` → `variant_id` | uuid nullable | Which size is being consigned (null = simple product, existing behavior). |
| `groupId` → `group_id` | uuid nullable | Convenience FK. |

`ConsignmentItem.piecesPerCarton` already exists and stays; for sized items it mirrors
the variant composition at give-time.

### 5.6 Altered entity — `MiniSettlementItem` (returns per size)

Add `variantId` (nullable) + `variantLabel` snapshot so per-size returns reverse debt
against the correct agreed price.

## 6. Migrations

`synchronize` is off everywhere → every schema change is a migration. Write them
idempotently (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`,
`CREATE INDEX IF NOT EXISTS`, unique constraints guarded with the
`DO $$ … EXCEPTION WHEN duplicate_object` pattern). Register both new entities in
**`app.module.ts`** *and* **`database/database.config.ts`**.

Planned migrations (next numbers after `…015`):

1. `…016-CreateProductGroupsAndVariants` — create `product_groups`, `product_variants`
   tables + unique constraints + indexes.
2. `…017-AddVariantRefsToInventoryAndSales` — add `group_id`/`variant_id` to
   `inventory_entries`; `variant_id`/`variant_label`/`carton_sale_id` to
   `sale_transactions`; `variant_id`/`group_id` to `consignment_items`;
   `variant_id`/`variant_label` to `mini_settlement_items`. All nullable → zero impact on
   existing rows.

Money columns are `decimal(14,4)`, defaults `'0.0000'`. Run with
`pnpm build && pnpm migration:run` inside `apps/api`.

## 7. API layer

### 7.1 New module — `product-groups`

`apps/api/src/product-groups/` following the standard layout (module / controller /
service / dto). Handles CRUD for groups + their variants, and the group-aware product
read model.

Endpoints (all `@ApiTags`, `@ApiBearerAuth`, Swagger-documented):

| Method | Route | AllowedFor | Purpose |
|--------|-------|-----------|---------|
| `POST` | `/product-groups` | OWNER | Create a group **with** its variants + carton price in one atomic tx. |
| `GET` | `/product-groups` | OWNER, FULL, **MINI** | List groups with variants (read model). |
| `GET` | `/product-groups/:id` | OWNER, FULL, MINI | One group + variants + per-size availability. |
| `PATCH` | `/product-groups/:id` | OWNER | Edit name / category / carton price / archive. |
| `POST` | `/product-groups/:id/variants` | OWNER | Add a size. |
| `PATCH` | `/product-groups/:id/variants/:variantId` | OWNER | Edit a size (cost, price, piecesPerCarton, label). |
| `DELETE` | `/product-groups/:id/variants/:variantId` | OWNER | Archive a size (block if active stock). |
| `POST` | `/product-groups/:id/stock` | OWNER | Add per-size stock (personal) — bulk, atomic. |

> **Guard note (recurring bug class):** `DEFAULT_ALLOWED = ['OWNER','FULL_EMPLOYEE']`, so
> any read endpoint a mini needs (`GET /product-groups`, `GET /product-groups/:id`) MUST
> explicitly list `'MINI_EMPLOYEE'` in `@AllowedFor`, or minis 403. Same lesson as
> `/inventory/products` and `/currency/rate` in the mini-employee work.

### 7.2 DTOs

- `create-product-group.dto.ts` — `name`, optional `category`, optional
  `cartonSellingPrice` (`@IsDecimal({ decimal_digits: '1,4' })`), `variants:
  CreateVariantDto[]` (`@ValidateNested`, `@ArrayMinSize(1)`).
- `CreateVariantDto` — `label` (MinLength 1), `unitCost`, `sellingPrice`,
  `piecesPerCarton` (`@IsInt` `@Min(0)`), optional `sortOrder`.
- `update-product-group.dto.ts`, `update-variant.dto.ts` — partial.
- `add-group-stock.dto.ts` — `items: { variantId, quantity }[]` (each `@IsUUID`,
  `@IsInt @IsPositive`).
- Extend `record-sale.dto.ts` (§8).

Global `ValidationPipe` is `whitelist: true, forbidNonWhitelisted: true` — every field
needs a decorator.

### 7.3 Service reuse strategy

- **Stock add** (`POST /product-groups/:id/stock`) reuses `inventory.service`'s personal
  add-in-tx path but stamps `groupId`/`variantId` and sets `productName = group.name`.
  Upsert by `(ownerId, source=PERSONAL, variantId)` instead of by name.
- **Product read model** (§9) lives in `product-groups.service` but reuses the same
  grouping style as `inventory.service.getProductList`.
- **Sales** stay in `sales.service` (§8) — sized products just add a variant/carton
  branch to lot lookup.

## 8. Sales — piece sale and carton sale

Extend `RecordSaleDto` with:
- `variantId?: string` — sell a single size (mutually exclusive with `carton`).
- `carton?: boolean` + `groupId?: string` — sell one-or-more whole cartons.
- `cartonQty?: number` — number of whole cartons (default 1).

### 8.1 Single-size sale
Identical to today, except lot lookup filters by `variantId` instead of `productName`
`ILike`. Price guard, price rule (`applyEmployeePriceRule`), FIFO priority
(SUPPLIER → CONSIGNED_IN → PERSONAL), per-lot rate snapshot — all unchanged, keyed on the
variant. `unitCost`/`sellingPrice` come from the variant's lots.

### 8.2 Whole-carton sale (the one genuinely new operation)
For a carton sale of `cartonQty` cartons of group G:

1. **Availability:** for each variant `v` in G, need `v.piecesPerCarton × cartonQty`
   pieces available across sellable lots. Carton availability =
   `min over v of floor(available_v / v.piecesPerCarton)`. Reject if `cartonQty` exceeds
   it (`BadRequestException`, structured, i18n).
2. **Revenue allocation:** carton book value = `group.cartonSellingPrice × cartonQty`.
   Allocate per piece **pro-rata by each size's normal selling price** so the split sums
   exactly to the carton price:
   `allocatedUnitPrice_v = cartonSellingPrice × v.sellingPrice / Σ_j (v_j.piecesPerCarton × v_j.sellingPrice)`.
3. **Price guard (carton-level, not per-size):** a discounted carton legitimately prices
   some sizes below their standalone price, so guard on the **total**: warn (422
   `PriceGuardWarningDto`) only if `cartonSellingPrice ≤ Σ_v (v.piecesPerCarton × v.unitCost)`
   (i.e. the whole carton is at/under total cost). Bypass with `confirmedOverride: true`.
4. **Atomic deduction:** in one transaction, for each variant deduct
   `piecesPerCarton × cartonQty` from its lots (same FIFO priority), create one
   `SaleTransaction` per lot with `salePrice = allocatedUnitPrice_v`,
   `profit = (allocatedUnitPrice_v − lot.unitCost) × qty`, `variantId`, `variantLabel`,
   and a shared `cartonSaleId` + `receiptId`. Per-lot FC via `usdToFcRateSnapshot` exactly
   as today.
5. Response returns the carton as one logical sale (`cartonSaleId`) with its component
   rows.

### 8.3 Employee price rule for sized products
`pricing.service.applyEmployeePriceRule` is name-based today. Extend the standard-price
lookup to be variant-aware: a mini selling a **size** is capped/floored to that size's
standard price (the variant `sellingPrice`); a mini selling a **carton** is guarded
against the group's `cartonSellingPrice`. Minis keep any markup above it; below requires
`discountReason` (existing 422 `DISCOUNT_REASON_REQUIRED`).

## 9. "Pull together when querying products"

Extend the product read model so simple and sized products come back **in one list**,
each pulled together:

- `inventory.service.getProductList` keeps returning simple products unchanged (those
  with `variantId = null`).
- `product-groups.service.getGroupList` returns sized products as grouped summaries.
- A merged endpoint (either `GET /inventory/products` augmented, or a new
  `GET /products/catalog` that composes both) returns a unified array. Prefer augmenting
  `GET /inventory/products` so existing mobile/dashboard callers get groups for free.

Extend `ProductSummary` (backward compatible — new optional fields):

```ts
interface ProductSummary {
  // …existing simple-product fields…
  kind: 'simple' | 'group';          // NEW — discriminator
  groupId?: string;                  // NEW
  cartonSellingPrice?: string;       // NEW — group carton price (decimal string)
  cartonsAvailable?: number;         // NEW — min over sizes of floor(qty / perCarton)
  variants?: Array<{                 // NEW — present when kind === 'group'
    variantId: string;
    label: string;
    unitCost: string;
    sellingPrice: string;
    piecesPerCarton: number;
    available: number;               // sellable pieces (personal + supplier + consignedIn)
    usdToFcRateSnapshot?: string;    // per-size locked rate for minis
  }>;
}
```

Existing consumers that ignore `variants` keep working (simple products render as before).

## 10. Consignment + mini-employee flow

Consignment already carries per-item quantities and locked FC rate — extend it per size:

1. **Give:** owner consigns a sized product by choosing per-size quantities (or by
   cartons, auto-expanded to the composition, mirroring the dashboard PO builder). Each
   `ConsignmentItem` gets `variantId`/`groupId` and snapshots `usd_to_fc_rate_snapshot`
   from `CurrencyService.getRate()` at give-time.
2. **Confirm:** creates CONSIGNED_IN (mini's books) + CONSIGNED_OUT (owner's books)
   `InventoryEntry` rows carrying `variantId`/`groupId`, each with the locked rate — same
   as today, now per size.
3. **Mini sells:** the mini's app shows the group with its carton price and each size's
   price at the **locked batch rate**. Mini can sell a size or a whole carton (§8). Mini
   re-pricing (`PATCH /inventory/:id/mini-selling-price`) floors at the variant's agreed
   `unitCost`; a carton's mini floor = `Σ_v (perCarton × agreed unitCost_v)`.
4. **Settle:** returns are per size (`MiniSettlementItem.variantId`); debt reverses at
   each lot's own agreed price; cash books once as `DEBTOR_TO_OWNER`. Reuse existing
   settlement logic, iterated per variant lot.

Known edge (inherited): with multiple consignment lots of the same size at different
rates and partial depletion, the client's per-size rate (newest sellable lot) can differ
from the FIFO (oldest) lot actually deducted → tiny `profitFc` drift. Same as today for
simple products; document, don't block.

## 11. Dashboard (Next.js) changes

- **Inventory page** — render sized products as an expandable group row: group name +
  carton price + carton-count available; expand to a per-size table (label, cost, price,
  pieces/carton, qty). Simple products render as today. Define types inline (dashboard
  does **not** import `@trading-app/types`).
- **New "Sized product" creator** — a dialog to create a group: name, category, carton
  price, and a repeatable size row list (label, cost, price, pieces/carton). Registering
  a sized product is an **optional** alternate to the existing Add-Personal dialog
  (satisfies "register this product as optional").
- **Add-stock** — per-size quantity entry for an existing group (`POST
  /product-groups/:id/stock`).
- **Product detail** — show composition, carton math (`Σ size price × pieces` vs carton
  price, and the implied discount).
- **Consignment / MiniOversight** — show per-size given/sold/returned when consigning
  sized products.
- Money display via `useFormatCurrency()`; carton/size prices at 4dp (2dp on tight
  cards); FC drops to 0dp below `sm`.

## 12. Mobile (Expo) changes — especially mini visibility

- **`ProductSummary` type** update in mobile `lib` (mobile **does** consume
  `@trading-app/types` — update the shared package if the type lives there, else the
  local type).
- **Inventory tab** — a sized product shows as a group card: carton price on top, tap to
  expand the size list (each size's price). For minis, prices render at the lot's
  **locked snapshot rate** (`item.usdToFcRateSnapshot`), exactly like simple products
  today.
- **`RecordSaleModal`** — add a "Sell carton" vs "Sell size" toggle. Carton mode sends
  `{ carton: true, groupId, cartonQty }`; size mode sends `{ variantId, qtySold }`. Reuse
  the existing price-guard 422 handling (`isPriceGuardWarning` / `getPriceGuardWarning` →
  resubmit with `confirmedOverride: true`) unchanged.
- **`EditMiniPriceModal`** — allow editing a size's price (floored at agreed size cost);
  optionally the carton price (floored at composition cost).
- **Receipts** (`lib/receipt.ts`, `PrintDialog`) — render a carton sale as one line
  ("1 carton — casserole") with an optional size breakdown; FC prints whole numbers.
- **Offline** — carton and size sales flow through the same `offline.store` queue; the
  payload already carries `variantId`/`cartonSaleId`, so replay is order-safe.

## 13. Phased rollout (check off as landed)

**Phase 1 — Backend foundation** ✅ DONE (2026-07-07)
- [x] Entities: `ProductGroup`, `ProductVariant`; registered in `entities/index.ts`,
      `app.module.ts` + `database.config.ts`.
- [x] Altered `InventoryEntry` (`groupId`,`variantId`), `SaleTransaction`
      (`variantId`,`variantLabel`,`cartonSaleId`), `ConsignmentItem` (`variantId`,`groupId`),
      `MiniSettlementItem` (`variantId`,`variantLabel`) — all nullable.
- [x] Migrations `…017` (create tables) + `…018` (add nullable columns), idempotent.
      **Not yet run** — owner must `pnpm build && pnpm migration:run` in `apps/api`.
- [x] `product-groups` module: group CRUD, variant CRUD, add-stock; `@AllowedFor` incl.
      `MINI_EMPLOYEE` on `GET` reads.
- [x] Extended `getProductList` with `kind` / `variants` / `cartonSellingPrice` /
      `cartonsAvailable`; simple products unchanged.
- [x] Unit tests: group CRUD validation, carton-availability math, add-stock upsert
      (8 tests). Build + prod-file lint clean; full suite 13/13.
- [ ] Allocation math tests deferred to Phase 2 (carton sale allocation lands there).

**Phase 2 — Sales** ✅ DONE (2026-07-07)
- [x] Extended `RecordSaleDto` (`variantId`, `carton`, `groupId`, `cartonQty`; `qtySold`
      now optional). Backward compatible — existing callers unchanged.
- [x] `recordSale` splits into a dispatcher → `recordSingleSale` (simple + single-size,
      lot lookup by `variantId`) / `recordCartonSale`. Simple-product path unchanged.
- [x] Whole-carton sale: per-size availability, pro-rata allocation
      (`allocateCartonUnitPrices`), carton-TOTAL price guard, atomic multi-size FIFO
      deduction, shared `cartonSaleId`.
- [x] `applyEmployeePriceRule` gained a `standardPrice` override — sized sales enforce the
      variant/group price; minis pass `null` (keep their markup).
- [x] Tests (8): allocation sums to carton price + preserves ratio, guard fires at total
      cost + `confirmedOverride` bypass, mixed-lot FIFO, insufficient-size + carton-disabled
      rejects. Build clean; full suite 21/21.
- Deferred to Phase 4/5: mini custom carton **FC markup** (Phase 2 carton sale prices in
  USD off `group.cartonSellingPrice`; single-size mini sales still use per-lot FC rate).

**Phase 3 — Dashboard** ✅ DONE (2026-07-07)
- [x] `CreateSizedProductDialog` — name, category, carton price, repeatable size rows
      (label/cost/price/pcs-per-carton) with live carton-saving preview. Posts
      `POST /product-groups`. Sits beside Add-Product / Receive as a third header button.
- [x] Grouped inventory rows — `SizedProductsSection` (hand-rolled expandable table,
      DataTable has no expand support) below the simple-product `DataTable`. Simple rows
      render exactly as before (`kind !== 'group'`); group rows expand to a per-size
      sub-table.
- [x] `AddGroupStockDialog` — per-size quantity entry, `POST /product-groups/:id/stock`.
- [x] Carton math shown inline in the expanded row (sizes combined vs carton price vs
      saving) — covers the "product detail carton math" item without a separate page.
- [x] `productGroupsApi` client + `QK.productGroups` keys; EN/FR `sizedProducts` i18n
      (parity enforced by `Translations` type). tsc clean; `next build` green (22 routes).
- Note: dashboard money entry is USD-only for now (no FC toggle in the creator) — parity
  with the FC entry toggle in Add-Personal is a later polish, not a blocker.

**Phase 4 — Mobile + mini-employee** ✅ DONE (2026-07-07)
- [x] Grouped product cards — `ProductCard` branches on `kind === 'group'`: shows carton
      price + per-size price list, each at the mini's locked rate (`variant.usdToFcRateSnapshot`).
      Simple cards unchanged.
- [x] Carton/size selling — built a **dedicated `SellSizedProductModal`** (carton-vs-size
      tab, quantity stepper, total, price-guard 422 → confirm-and-retry) rather than
      surgically modifying the 1115-line `RecordSaleModal` (left untouched for simple
      products — lower risk). Posts `{ carton, groupId, cartonQty }` or `{ variantId, qtySold }`.
- [x] `EditMiniPriceModal` is now variant-aware — one FC price input per size (each floored
      at that size's agreed price); simple products keep the single-input path.
- [x] Types: sized fields added to `ProductSummary` in **both** `packages/types` and mobile
      `api.ts`; `salesApi.record` body extended. EN/FR `sizedSale` i18n. Mobile `tsc` clean;
      API rebuild clean (shared-types change is additive).
- [x] Receipts — sized sales carry a `receiptId` (+ server `cartonSaleId`), so they record
      in history and are reprintable; each size prints as its own line.
- Deferred (documented): **sized sales are online-only** (offline queue not yet extended for
  variant/carton fields); mini **carton FC markup / carton-price editing** (Phase 2 note);
  richer **carton-grouped receipt** formatting (currently one line per size).

**Phase 5 — Consignment + settlement** ✅ DONE (2026-07-07)
- [x] `consignments.service` — `create()` resolves the size, derives the product name
      from the group, enforces the size's standard price, tags each `ConsignmentItem`
      with `variantId`/`groupId` + the size's pieces-per-carton; `confirm()` deducts owner
      stock by size and tags both CONSIGNED_OUT/IN lots with `variantId`/`groupId`. Locked
      FC rate still snapshots per consignment. (`consignment-item.dto` gained `variantId`.)
- [x] `mini-settlements.service` — `create()` (handover) validates returns by size + sets
      `variantId`/`variantLabel`; `handoverPreview()` keys sold/returns by size (no more
      collapsing) and emits `variantId`/`variantLabel`; `approve()` deducts the mini's
      CONSIGNED_IN, winds down owner CONSIGNED_OUT, and re-stocks the owner's lot **by size**
      (fresh lot carries `variantId`/`groupId`), reversing debt per lot. (`create-mini-settlement.dto`
      gained `variantId`.)
- [x] Dashboard `SendConsignmentDialog` — the product picker flattens sized groups into
      one option per size; the item carries `variantId`; a size chip shows the pick.
      MiniOversight handover-returns show the size label.
- [x] Mobile — `ReceiveConsignmentModal` and `HandoverModal` show the size label; the
      handover submit passes `variantId` per returned size. API clients (both apps) carry
      `variantId`/`variantLabel`.
- [x] Tests: `consignments.service.spec` (sized create tags variant/group + derives name +
      enforces size price; unknown-size reject). API build clean; **23/23** tests; dashboard
      `next build` green; mobile `tsc` clean.
- Deferred: MiniOversight **live-sales feed** shows the group name only (returns list shows
  the size) — `miniActivity` doesn't emit `variantLabel` on sale rows yet (minor polish).

**Phase 6 — Cross-cutting** ✅ DONE (2026-07-07)
- [x] i18n — API `messages.ts` FR translations for every new sized-product error (size not
      found, carton-selling disabled, no composition, name conflicts, insufficient size
      stock, group-rename guards, …). Dashboard `sizedProducts` + mobile `sizedSale`/`sizedSale`
      app strings already landed in Phases 3–4 (EN/FR parity enforced by the `Translations` type).
- [x] Group rename cascade — `PATCH /product-groups/:id/rename`: atomic, blocks while active
      CONSIGNED_IN/OUT stock for the group exists, cascades the new name across the owner's
      PERSONAL/SUPPLIER lots + their sale rows (by variant), with name-conflict checks. Mirrors
      `inventory.renameProduct`. Dashboard `productGroupsApi.rename` client added. Tested (3).
- [x] Activity-logs — sized sales/consignments were already captured by the generic
      SaleTransaction/ConsignmentItem loaders; the sale summary now appends the size label.
- [ ] **e2e + real-device testing — MANUAL** (needs a running Postgres + device/simulator;
      not runnable here). Owner action: `cd apps/api && pnpm build && pnpm migration:run`, then
      exercise create-sized-product → sell size/carton → consign to a mini → settle returns.

## Status summary

Phases **1–6 code-complete** (2026-07-07). Backend, dashboard, and mobile all build/typecheck
clean; API suite **26/26**. **Two owner actions remain before it's live:**
1. Run migrations `017` + `018` (`cd apps/api && pnpm build && pnpm migration:run`).
2. Manual e2e / device smoke-test of the full sized-product lifecycle.

Remaining optional polish (non-blocking, tracked above): sized sales offline queue (Phase 4),
mini carton FC markup (Phase 2/4), richer carton-grouped receipts (Phase 4), MiniOversight
live-sales size labels (Phase 5), a rename button in the dashboard sized section (Phase 6).

## 14. Open questions to resolve during build

1. **Merged endpoint vs new endpoint** for the unified catalog — augment
   `GET /inventory/products` (fewer client changes) vs new `GET /products/catalog`
   (cleaner separation). *Leaning: augment.*
2. **Partial-carton sale UX** — if a carton's composition isn't fully in stock, we sell
   remaining pieces as sizes only. Confirm no "sell partial carton at pro-rated price"
   requirement.
3. **Cross-size stock priority** — carton deduction uses each size's own
   SUPPLIER→CONSIGNED_IN→PERSONAL FIFO independently; confirm that's acceptable (a carton
   could draw some sizes from supplier stock and others from personal in one sale).
4. **Rename cascade scope** — group rename touches `inventory_entries`,
   `sale_transactions` (and `product_prices` if we mirror standard prices there). Confirm
   whether sized products also get `ProductPrice` rows or rely solely on
   `ProductVariant.sellingPrice` as the standard-price source. *Leaning: variant is the
   source of truth; skip `product_prices` for sized products.*
5. **Whole-carton availability display** — show `cartonsAvailable` plus leftover loose
   pieces per size, or just per-size counts? *Leaning: show both.*

## 15. Backward compatibility guarantees

- All new columns are **nullable**; existing rows and simple-product flows are untouched.
- `ProductSummary` gains **optional** fields; consumers that ignore them still work.
- No change to simple-product add/sale/consignment/settlement code paths — sized products
  are an additive branch keyed on `variantId != null` / `kind === 'group'`.

## 16. Post-launch refinements (2026-07-08)

Iterative fixes/UX after Phases 1–6. **Migrations 017–019 have been run** (verified via
`migration:show`). API tests **28/28**; dashboard `next build` + all three `tsc` clean.

**Cost model moved onto the carton (migration `019`)**
- `ProductGroup.cartonBuyingPrice` (nullable) = carton cost; `ProductVariant.unitCost` is now
  **nullable and hidden** from the create UI. Per-size cost is **derived** by splitting the
  carton buying price across sizes by selling-price share (`deriveSizeCost`), stored on each
  lot at add-stock time so profit + price-guard keep working.
- Rule enforced (client + server, EN/FR): **carton selling price must exceed carton buying price.**
- Dashboard inventory shows **Buying Price** + **Carton price** columns on each composite row.

**Create-sized-product dialog polish**
- Clearer labels (Cost/pc → Sell/pc, then cost removed); **carton buying price** field.
- **Cartons-in-stock** field seeds initial stock on create; **"Add whole cartons"** field on
  the Add-stock dialog (types N cartons → fills each size). **Pcs/carton removed** (always 1
  for now; backend keeps the column).
- **Category dropdown** (same fixed list as simple products).
- **Name autocomplete + restock detection**: typing an existing sized-product name routes to
  Add-stock instead of creating a duplicate.

**Composite editing on the dashboard**
- **Edit prices** dialog (carton buying, carton selling, per-size selling). A size selling-price
  edit **cascades to the owner's own live lots** (`updateVariant`) so it takes effect immediately.
- **Adjust stock** per size — new `POST /inventory/variant/:variantId/adjust` reuses the existing
  typed-adjustment engine (recount/damage/loss/etc.).
- **Group rename** endpoint (`PATCH /product-groups/:id/rename`) from Phase 6.
- Inventory list **paginated at 5/page** (both simple `DataTable` and the sized section).

**Consignment — give whole cartons**
- `SendConsignmentDialog`: sized products appear as a single **"whole carton"** option (accurate
  cartons-available). Enter cartons + the per-carton price the mini owes; on submit it expands to
  one item per size (`quantity = cartons × ppc`, agreed price split across sizes by value share).

**Name-collision guards (both directions)**
- Frontend: Add-Personal picker excludes composite products; sized creator excludes simple.
- Backend: `assertNotSizedName` blocks creating simple stock (add-personal / receive) under a
  name already used by a composite; `assertNameFree` already blocked the reverse.

**Mobile**
- **Receive Products**: composite lines (shared `groupId`) render as ONE product — carton count
  + per-size composition (`1/carton · N pcs`) + total owed — instead of "N cartons" per size.
  Size labels resolved server-side (transient `ConsignmentItem.variantLabel`, **no migration**).
- **Product detail page** is composite-aware: carton count + carton price + per-size breakdown
  at locked rate; Sell → `SellSizedProductModal`; mini gets an Edit-price entry. Simple unchanged.
- **Mini re-pricing, two areas** (`EditMiniPriceModal`): per-size (floored at agreed) **and** the
  **whole-carton price** (floored at owed). Carton price persists via
  `PATCH /inventory/mini-carton-price` (stored on the mini's consigned lots by reusing the unused
  `carton_price` column — **no migration**); the read model surfaces it (owner's carton price is
  the fallback) so the sell modal defaults to it. Carton price is also editable at sale time.

**Operational lesson**: adding an entity column that a hot path SELECTs (e.g. `carton_buying_price`)
breaks that endpoint until its migration runs — `GET /inventory/products` 500'd → empty inventory
list until `019` ran. `synchronize: false` means the migration must run before the new build serves.
