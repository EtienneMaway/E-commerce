/**
 * Restock price math — an identical copy lives in apps/dashboard/lib/restock-pricing.ts
 * (tested in apps/mobile/__tests__/restock-pricing.test.ts); change both.
 *
 * Selling price = buying price × (1 + (markup + tax + transport) / 100), the
 * same formula the Add product form uses on the carton price.
 */

/** The prices a restock reuses when not changing them — `restockBase` on /inventory/products. */
export interface RestockBase {
  unitCost: string;
  sellingPrice: string;
  cartonPrice: string | null;
  piecesPerCarton: number | null;
  markupPercent: string | null;
  taxPercent: string | null;
  transportPercent: string | null;
}

export interface Percents {
  markup: number;
  tax: number;
  transport: number;
}

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;

/**
 * The remembered percentages, or — for products priced before they were stored —
 * the whole margin as markup, derived from cost vs selling price. `derived`
 * tells the UI to label it as an estimate.
 */
export function percentsOf(base: RestockBase): { percents: Percents; derived: boolean } {
  if (base.markupPercent != null || base.taxPercent != null || base.transportPercent != null) {
    return {
      percents: {
        markup: parseFloat(base.markupPercent ?? '0') || 0,
        tax: parseFloat(base.taxPercent ?? '0') || 0,
        transport: parseFloat(base.transportPercent ?? '0') || 0,
      },
      derived: false,
    };
  }
  const cost = parseFloat(base.unitCost);
  const sell = parseFloat(base.sellingPrice);
  const markup = cost > 0 ? Math.max(0, round4((sell / cost - 1) * 100)) : 0;
  return { percents: { markup, tax: 0, transport: 0 }, derived: true };
}

export function totalPercent(p: Percents): number {
  return round4(p.markup + p.tax + p.transport);
}

/** Selling price for a buying price under the given percentages. */
export function sellingFor(cost: number, p: Percents): number {
  return cost * (1 + totalPercent(p) / 100);
}

/** Buying price of one carton: the stored one, else piece cost × pieces per carton. */
export function cartonCostOf(base: RestockBase): number | null {
  if (!base.piecesPerCarton) return null;
  if (base.cartonPrice != null) return parseFloat(base.cartonPrice);
  return parseFloat(base.unitCost) * base.piecesPerCarton;
}

/** Cartons + loose pieces → pieces. Blank or invalid fields count as 0. */
export function piecesFrom(cartons: string, pieces: string, piecesPerCarton: number | null): number {
  const c = Math.max(0, parseInt(cartons, 10) || 0);
  const p = Math.max(0, parseInt(pieces, 10) || 0);
  return (piecesPerCarton ? c * piecesPerCarton : 0) + p;
}
