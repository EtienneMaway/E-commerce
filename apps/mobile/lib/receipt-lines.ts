/**
 * Stored sale rows → the lines a customer receipt prints (reprints). Identical
 * copy in apps/dashboard/lib/receipt-lines.ts; change both.
 *
 * - A whole-carton sale of a multi-size product is stored as one row per size
 *   (sharing `cartonSaleId`); it prints back as ONE carton line, "N ctn × price".
 *   Its `originalUnitPrice` is the CARTON price before any discount.
 * - Any other row prints as it was sold; its `originalUnitPrice` (when higher
 *   than what was paid) is the price per piece before a discount.
 * - A discount is carried as `discountFc` on the line; the receipt prints the
 *   line at the price before the discount and subtracts the total once.
 *
 * Amounts are multiplied by `rate` (USD → FC; pass 1 to stay in USD).
 */
export interface SaleRowForReceipt {
  readonly productName: string;
  readonly variantLabel?: string | null;
  readonly qtySold: number;
  /** Paid per piece, USD. */
  readonly salePrice: string;
  readonly originalUnitPrice?: string | null;
  readonly cartonSaleId?: string | null;
}

export interface ReceiptLineOut {
  productName: string;
  qty: number;
  unitPriceFc: number;
  totalFc: number;
  piecesPerCarton: number | null;
  cartons?: number;
  extraPieces?: number;
  cartonPriceFc?: number;
  discountFc?: number;
}

export function saleRowsToReceiptLines(
  rows: readonly SaleRowForReceipt[],
  rate: number,
  ppc: {
    /** Carton size of a simple product. */
    product: (productName: string) => number | null;
    /** Pieces of one size in a carton of a multi-size product. */
    size: (productName: string, sizeLabel: string) => number | null;
  },
): ReceiptLineOut[] {
  const out: ReceiptLineOut[] = [];
  const cartonGroups = new Map<string, SaleRowForReceipt[]>();
  for (const r of rows) {
    if (r.cartonSaleId) {
      cartonGroups.set(r.cartonSaleId, [...(cartonGroups.get(r.cartonSaleId) ?? []), r]);
      continue;
    }
    out.push(single(r, rate, ppc));
  }
  for (const group of cartonGroups.values()) {
    const first = group[0];
    const sizePpc = first.variantLabel ? ppc.size(first.productName, first.variantLabel) : null;
    const cartons = sizePpc && sizePpc > 0 ? Math.round(first.qtySold / sizePpc) : 0;
    if (cartons <= 0) {
      // Carton size unknown (renamed / removed since): list the sizes instead.
      for (const r of group) out.push(single(r, rate, ppc));
      continue;
    }
    const pieces = group.reduce((n, r) => n + r.qtySold, 0);
    const paid = group.reduce((s, r) => s + Number(r.salePrice) * r.qtySold, 0) * rate;
    const cartonBefore = Number(first.originalUnitPrice ?? 0) * rate;
    const discount = cartonBefore > 0 ? Math.max(0, cartonBefore * cartons - paid) : 0;
    out.push({
      productName: first.productName,
      qty: pieces,
      unitPriceFc: paid / pieces,
      totalFc: paid,
      piecesPerCarton: Math.round(pieces / cartons),
      cartons,
      extraPieces: 0,
      cartonPriceFc: paid / cartons,
      ...(discount > 0.0001 ? { discountFc: discount } : {}),
    });
  }
  return out;
}

function single(
  r: SaleRowForReceipt,
  rate: number,
  ppc: { product: (productName: string) => number | null },
): ReceiptLineOut {
  const unit = Number(r.salePrice) * rate;
  const before = Number(r.originalUnitPrice ?? 0) * rate;
  const discount = before > unit ? (before - unit) * r.qtySold : 0;
  return {
    productName: r.variantLabel ? `${r.productName} · ${r.variantLabel}` : r.productName,
    qty: r.qtySold,
    unitPriceFc: unit,
    totalFc: unit * r.qtySold,
    piecesPerCarton: r.variantLabel ? null : ppc.product(r.productName),
    ...(discount > 0.0001 ? { discountFc: discount } : {}),
  };
}
