# Quantity Discounts ("Group of Prices") — Implementation Plan

> Status: **Built (Phases A–D), 2026-07-08.** All phases implemented across API,
> dashboard, and mobile. Migration `…020` RUN; API suite 39/39 green; all three
> apps typecheck clean. Only deferred item: the optional receipt "You saved…"
> line (§9 / Phase D) — skipped to avoid destabilising the thermal + HTML print
> path, which can't be smoke-tested headless. Manual device QA still pending.
> Design record below; §13 logs what shipped.

## 1. Motivation

Give buyers a small discount for buying in larger quantities. The shop defines a
discount percentage for a few quantity **tiers** (½ dozen, dozen, carton). At checkout
the seller can **toggle the discount on** for that sale; the system reads the quantity,
picks the right tier, and applies its percentage. The seller can accept the default
percentage or **adjust it for that specific sale**.

## 2. Locked decisions

1. **One set of tiers per shop.** The owner configures three percentages once
   (½ dozen / dozen / carton). They apply to every product. Not per-product, not
   per-category.
2. **Carton tier = the product's pieces-per-carton.** The carton discount triggers when
   the quantity reaches a full carton for that product (`piecesPerCarton`). Products
   with no carton size only use the ½-dozen and dozen tiers.
3. **Applied per sale, at checkout.** The seller toggles it on for that sale/customer;
   the system auto-applies the tier %; the seller may override the % for that sale.
   Nothing is stored per customer.

## 3. Tier model & thresholds

| Tier | Threshold (min qty) | Example default % |
|------|---------------------|-------------------|
| Half dozen | **6** | 3% |
| Dozen | **12** | 5% |
| Carton | **`piecesPerCarton`** (per product; skipped if none) | 8% |

**Resolution rule (robust to any ordering):** the applied percentage is the **highest
percentage among all tiers whose threshold the quantity meets.**

```
applicablePct(qty, ppc, cfg):
  candidates = []
  if qty >= 6            → candidates.push(cfg.halfDozenPct)
  if qty >= 12           → candidates.push(cfg.dozenPct)
  if ppc && qty >= ppc   → candidates.push(cfg.cartonPct)
  return candidates.length ? max(candidates) : 0
```

This handles odd carton sizes (e.g. `ppc = 6` or `ppc = 30`) without special-casing:
whichever tier gives the biggest discount at that quantity wins.

**Applied price:** `discountedUnitPrice = sellingPrice × (1 − pct/100)`, per unit, over
the whole line.

## 4. Data model

New per-owner config — one row per owner (like a settings record).

### `QuantityDiscount` entity (`apps/api/src/entities/quantity-discount.entity.ts`)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `ownerId` → `owner_id` | uuid, **unique**, indexed | one config per owner; `owner` ManyToOne User onDelete CASCADE |
| `enabled` | boolean default false | master on/off for the shop |
| `halfDozenPercent` → `half_dozen_percent` | decimal(6,2) default `'0.00'` | e.g. 3.00 |
| `dozenPercent` → `dozen_percent` | decimal(6,2) default `'0.00'` | e.g. 5.00 |
| `cartonPercent` → `carton_percent` | decimal(6,2) default `'0.00'` | e.g. 8.00 |
| `createdAt` / `updatedAt` | timestamptz | |

Register in `app.module.ts` **and** `database/database.config.ts` (both entity lists).

### Migration `…020-AddQuantityDiscounts`
`CREATE TABLE IF NOT EXISTS quantity_discounts (…)` + unique on `owner_id` + FK. Idempotent
(`IF NOT EXISTS`, `DO $$ … duplicate_object` for the constraint). Run with
`pnpm build && pnpm migration:run`.

> **No new columns on `sale_transactions`.** A discounted sale is recorded using the
> existing `original_unit_price` (pre-discount price) + `discount_reason` (e.g.
> `"Quantity discount: dozen (5%)"`). See §6.

## 5. Backend — config module

New `quantity-discounts` feature module (`apps/api/src/quantity-discounts/`) — standard
layout (module / controller / service / dto).

| Method | Route | AllowedFor | Purpose |
|--------|-------|-----------|---------|
| `GET` | `/quantity-discounts` | OWNER, FULL, **MINI** | Read the shop's tiers (minis need it to compute at checkout). Returns a zeroed/disabled default if none set. |
| `PUT` | `/quantity-discounts` | OWNER | Upsert the config (enabled + the three percentages). |

- DTO `UpdateQuantityDiscountDto`: `enabled` (`@IsBoolean`), `halfDozenPercent`,
  `dozenPercent`, `cartonPercent` (`@IsNumber` `@Min(0)` `@Max(100)`).
- Service: `get(ownerId)` (returns config or a disabled default), `upsert(ownerId, dto)`.
- **Guard note:** the `GET` MUST list `MINI_EMPLOYEE` in `@AllowedFor` — a mini's app
  computes the discount at checkout, and the default allowlist (`OWNER`/`FULL_EMPLOYEE`)
  would 403 them (same lesson as `/inventory/products`, `/currency/rate`).

Export a **shared pure helper** for the resolution rule so both apps and the server agree:
`resolveQuantityDiscountPercent(qty, piecesPerCarton, cfg) → number`. Put it in
`apps/api/src/quantity-discounts/quantity-discount.util.ts` and mirror the logic in each
client (small enough to duplicate, or export from `@trading-app/types`).

## 6. Where the discount is applied (sales flow)

The client already computes the final `salePrice` (mobile converts FC↔USD, etc.) and
sends it to `POST /sales`. Keep that architecture:

1. The **sale modal** fetches the config, and when the toggle is on and a tier is met,
   computes `discountedUnitPrice` and shows it (with the tier + editable %).
2. On submit it sends the **discounted** `salePrice`, plus (new) an optional
   `originalUnitPrice` and a `discountReason` = `"Quantity discount: <tier> (<pct>%)"`.
3. `RecordSaleDto` gains an optional **`originalUnitPrice?: string`** so the pre-discount
   price is stored for the receipt/history (owner sales don't set it today). The server
   writes `originalUnitPrice` + `discountReason` onto the `SaleTransaction` rows.

**Interactions to respect (in `sales.service` + `pricing.service`):**
- **Employee discount rule** (`applyEmployeePriceRule`): a quantity discount is a
  below-standard price for an employee, so it already requires a `discountReason` — the
  tier label satisfies it. Owners pass through. No rule change needed; just make sure the
  client always sends the `discountReason` when a discount is applied.
- **Price guard** (422): unchanged — if the discounted price is at/under cost, the guard
  fires and the seller confirms with `confirmedOverride: true`.
- **Multi-lot sales:** the discount is a per-unit price; it applies uniformly to every
  deducted lot (the existing per-lot loop books each row at the effective price).

## 7. Dashboard changes

- **Settings** (`app/(main)/settings/`) — a "Quantity discounts" card: an **enable**
  toggle + three percentage inputs (½ dozen / dozen / carton) → `PUT /quantity-discounts`.
  Add `quantityDiscountsApi` (get/update) to `apps/dashboard/lib/api.ts` and a `QK`
  key. EN/FR i18n in `lib/i18n.ts`.
- If/when the dashboard grows a record-sale flow, mirror the mobile checkout behavior
  below. (Today the POS lives on mobile.)

## 8. Mobile changes

- **`lib/api.ts`** — `quantityDiscountsApi.get()`; `QK.quantityDiscounts`. Extend
  `salesApi.record` body with optional `originalUnitPrice`.
- **`RecordSaleModal`** (the main POS) — add an **"Apply quantity discount"** toggle per
  cart line (or per cart). When on:
  - Compute the tier from the line quantity + the product's `piecesPerCarton` via the
    shared helper, show the tier name + the default %, and an **editable % field**.
  - Apply `discountedUnitPrice` to the FC/USD price the customer pays; keep the existing
    price-guard 422 handling.
  - Send `salePrice` (discounted), `originalUnitPrice`, `discountReason`.
- **`SellSizedProductModal`** — the toggle applies to **whole-carton** sales only.
  Individual sizes sold by the piece are single products and get **no** quantity discount.
  The carton tier is resolved from the total pieces in the sale (`cartonQty × Σ pieces per
  size`), so a whole carton lands on the carton tier; the discount reduces the (editable)
  carton price, and the pre-discount carton price + reason ride along. (Corrected 2026-07-08
  per owner: composite discount is carton-level, see §10.1.)
- **Offline** (`store/offline.store`, `lib/sync.ts`) — thread `originalUnitPrice` +
  `discountReason` through `PendingSale` → `basePayload` so discounted sales replay
  correctly (the discounted `salePrice` is already stored).
- EN/FR i18n keys for the toggle + tier labels.

## 9. Receipts / reporting

- Receipts (`lib/receipt.ts`, `PrintDialog`, `ReprintReceiptModal`) — when a row has a
  `discountReason` starting with "Quantity discount", show a `You saved …` line
  (`originalUnitPrice − salePrice`) — optional polish.
- No change to profit math: profit is already `(salePrice − unitCost) × qty` on the
  discounted `salePrice`, so discounts flow through correctly.

## 10. Edge cases / decisions to confirm during build

1. **Composite products: discount is carton-level (decided 2026-07-08).** For a sized
   product the quantity discount applies to **whole-carton** sales only — individual sizes
   are single products, so a by-size sale gets no quantity discount. The discount reduces
   the editable carton price; server stores the pre-discount carton price + reason on the
   per-size rows (same shape the employee carton-discount path already used). Simple
   (non-composite) products still discount by piece quantity in `RecordSaleModal`.
2. **Rounding.** Discounted FC prices round to whole FC on mobile (existing convention);
   USD keeps 4dp. Decide round vs truncate for the discounted figure (match
   `formatMoney`).
3. **Cap the override.** Clamp the editable per-sale % to `0–100`; a % that pushes the
   price below cost still trips the price guard.
4. **Mini employees.** A mini can apply the discount to their own consigned sales; the
   floor is still what they owe (agreed price) — enforced by the price guard, so a
   discount that goes below the agreed price warns.
5. **Whether the tier % should be non-decreasing** (½ dozen ≤ dozen ≤ carton) — the
   `max`-of-met-tiers rule tolerates any values, but the Settings UI could warn if a
   bigger tier has a smaller %.

## 11. Phased rollout

**Phase A — Config + backend** ✅
- [x] `QuantityDiscount` entity + migration `…020` (RUN); registered in both entity lists.
- [x] `quantity-discounts` module: `GET` (OWNER/FULL/MINI) + `PUT` (OWNER); DTO; service.
- [x] Shared `resolveQuantityDiscountPercent` + `quantityTierLabel` helpers + unit tests (11 cases: tier boundaries 5/6/11/12/ppc-1/ppc; no-ppc product; max-of-met-tiers; blank %; tie-break).
- [x] Extended `RecordSaleDto` with optional `originalUnitPrice`; `sales.service.resolveDiscountCapture` stores it (+ reason) on the rows for owner/mini quantity discounts, employee rule still wins when it captures its own original.

**Phase B — Dashboard settings** ✅
- [x] Settings card `QuantityDiscountsCard`: enable toggle + three % inputs + live tier warning; `quantityDiscountsApi` (get/update); `QK.quantityDiscounts`; EN/FR.

**Phase C — Mobile checkout** ✅
- [x] `quantityDiscountsApi.get` + `QK.quantityDiscounts`; `salesApi.record` gains `originalUnitPrice`; shared `lib/quantity-discount.ts` mirror helper.
- [x] `RecordSaleModal`: per-line toggle + tier auto-apply + editable % override + discounted price everywhere (row total, below-cost check, receipt); metadata sent on submit + override + discount-reason resubmit paths.
- [x] `SellSizedProductModal`: same for by-size sales; carton mode intentionally does NOT stack (already discounted carton price).
- [x] Offline queue (`PendingSale` + `recordOfflineSale` + `sync.basePayload`) threads `originalUnitPrice`/`discountReason`.
- [x] EN/FR i18n.

**Phase D — Polish**
- [x] Settings warning if a larger tier has a smaller %.
- [ ] Receipt "You saved …" line — **deferred** (touches thermal ESC/POS + HTML renderers; not headless-testable).
- [ ] e2e / device smoke-test — pending (needs a device + API server).

## 12. Backward compatibility

- New table only; **no changes to existing rows.** With `enabled = false` (default) the
  feature is invisible and sales behave exactly as today.
- `RecordSaleDto.originalUnitPrice` is **optional**; existing callers are unaffected.
- Discounts reuse `sale_transactions.original_unit_price` + `discount_reason` — no new
  sale columns, so history/receipts/reporting keep working.

## 13. What shipped (2026-07-08)

Files added / changed:

- **API**: `entities/quantity-discount.entity.ts` (+ index/app.module/database.config
  registration); migration `1000000000020-AddQuantityDiscounts.ts` (**RUN**);
  `quantity-discounts/` module (module/controller/service + `dto/update-quantity-discount.dto.ts`);
  `quantity-discounts/quantity-discount.util.ts` (`resolveQuantityDiscountPercent`,
  `quantityTierLabel`) + `.util.spec.ts` (11 tests); `sales/dto/record-sale.dto.ts`
  (`originalUnitPrice?`); `sales/sales.service.ts` (`resolveDiscountCapture`, applied in
  both `recordSingleSale` + `recordCartonSale`).
- **Dashboard**: `lib/api.ts` (`quantityDiscountsApi` + `QuantityDiscountConfig`);
  `lib/query-keys.ts` (`quantityDiscounts`); `app/(main)/settings/page.tsx`
  (`QuantityDiscountsCard`); `lib/i18n.ts` (EN/FR `settings.qd*`).
- **Mobile**: `lib/api.ts` (`quantityDiscountsApi` + `salesApi.record.originalUnitPrice`);
  `lib/query-keys.ts`; `lib/quantity-discount.ts` (mirror helper — keep in sync with the
  API util); `components/forms/RecordSaleModal.tsx` + `SellSizedProductModal.tsx`;
  `store/offline.store.ts` + `lib/sync.ts` (offline threading); `lib/i18n.ts` (EN/FR
  `recordSaleModal.qd*`). `SellSizedProductModal` toggle lives in **carton mode** (by-size
  sales excluded); minis get the toggle in both modals via the employer-config `GET`.

**Mini-employee resolution (important):** a mini's `effectiveOwnerId` is their OWN id (they
sell consigned stock on their own books), so the `GET` handler resolves a `MINI_EMPLOYEE` to
`ctx.employment.employerId` — otherwise a mini reads an always-empty config and never sees the
shop's tiers. Full employees already resolve to the employer via `effectiveOwnerId`.

Verification: API `tsc` + `nest build` clean; **45/45** Jest tests (util 11 + service 4 +
sales capture 2 + existing 28); dashboard `tsc` **and full `next build`** clean (settings
page builds); mobile `tsc --noEmit` clean. Migration applied via `pnpm build && pnpm migration:run`.

Notes for a future editor:
- The mobile `lib/quantity-discount.ts` duplicates the server rule — change both together.
- Config is fetched online and React-Query-cached; a mini who never opened the sale modal
  while online has no tiers offline (discount simply unavailable, sale still works).
- Prettier is **not** configured for mobile/dashboard (single-quote, hand-formatted). Do
  not run bare `prettier --write` on those apps — it rewrites whole files to double quotes.
  The API has its own prettier config and is safe to format.
