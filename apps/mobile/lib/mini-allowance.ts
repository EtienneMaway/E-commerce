import type {
  AllowanceSnapshot,
  CachedProduct,
  PendingExpense,
  PendingRejection,
  PendingSale,
} from '../store/offline.store';
import type { MiniExpenseAllowance } from './api';

/**
 * The mini's expense ceiling while offline.
 *
 * Mirrors `MiniSettlementsService.expenseAllowance` on the API: a percentage of
 * the mini's PROFIT this handover cycle (what they sold above the price agreed
 * with the employer), minus what they have already claimed. The difference is
 * the inputs — the frozen snapshot taken when going offline, plus the queue
 * that has built up since.
 *
 * Sales made offline count toward the budget straight away, which is the point:
 * a mini who keeps selling above the agreed price keeps earning room to spend, and an expense that
 * would break the ceiling is refused there and then instead of queueing up to be
 * rejected when the queue finally drains.
 *
 * Each sale converts at its own product's locked consignment rate, falling back
 * to the session rate — the same per-batch arithmetic the server does, so the
 * offline figure and the eventual server figure agree.
 */
export function computeOfflineAllowance(input: {
  snapshot: AllowanceSnapshot | null;
  cachedProducts: CachedProduct[];
  pendingSales: PendingSale[];
  /** Rejections of already-synced sales, queued offline. */
  pendingRejections?: PendingRejection[];
  pendingExpenses: PendingExpense[];
  /** Session rate frozen at go-offline; used when a product has no locked rate. */
  snapshotRate: string | null;
}): MiniExpenseAllowance | null {
  const {
    snapshot,
    cachedProducts,
    pendingSales,
    pendingRejections = [],
    pendingExpenses,
    snapshotRate,
  } = input;
  if (!snapshot) return null;

  const fallbackRate = parseFloat(snapshotRate ?? '') || 1;
  const byName = new Map(cachedProducts.map((p) => [p.productName, p]));

  // Agreed value of what sold offline. For a mini every cached product is
  // consigned-in stock, whose unitCost IS the price they owe their employer.
  // A sized product owes per size: a size sale at that size's agreed price, a
  // whole-carton sale at every carton size's price × its pieces per carton.
  const agreedFcOf = (
    productName: string,
    qty: number,
    sized?: { variantId?: string | null; cartonQty?: number },
  ): number => {
    const product = byName.get(productName);
    if (!product) return 0;
    const productRate = parseFloat(product.usdToFcRateSnapshot ?? '') || fallbackRate;
    const variants = product.variants ?? [];
    const sizeFc = (v: (typeof variants)[number], pieces: number): number =>
      (parseFloat(v.unitCost) || 0) * pieces * (parseFloat(v.usdToFcRateSnapshot ?? '') || productRate);
    if (sized?.cartonQty && variants.length > 0) {
      return variants.reduce((sum, v) => sum + sizeFc(v, v.piecesPerCarton * sized.cartonQty!), 0);
    }
    const variant = sized?.variantId ? variants.find((v) => v.variantId === sized.variantId) : undefined;
    if (variant) return sizeFc(variant, qty);
    return (parseFloat(product.unitCost) || 0) * qty * productRate;
  };

  // A sale rejected before it ever synced never earned any budget, so it is
  // simply not counted.
  const offlineSoldFc = pendingSales
    .filter((sale) => !sale.rejectedOffline)
    .reduce(
      (sum, sale) =>
        sum +
        agreedFcOf(sale.productName, sale.qtySold, {
          variantId: sale.variantId,
          cartonQty: sale.carton?.cartonQty,
        }),
      0,
    );

  // Rejections of sales the server already knows about: their value is baked
  // into the frozen `snapshot.soldFc`, so take it back out — otherwise the mini
  // keeps spending room they voided.
  const rejectedSoldFc = pendingRejections.reduce(
    (sum, r) => sum + agreedFcOf(r.productName, r.qtySold, { variantId: r.variantId }),
    0,
  );

  // Profit of what sold offline: what the buyer paid (FC, as the mini typed it
  // when present) minus the agreed value owed for those pieces.
  const rateOf = (productName: string): number =>
    parseFloat(byName.get(productName)?.usdToFcRateSnapshot ?? '') || fallbackRate;
  const offlineProfitFc = pendingSales
    .filter((sale) => !sale.rejectedOffline)
    .reduce((sum, sale) => {
      const paidFc = sale.salePriceFc
        ? (parseFloat(sale.salePriceFc) || 0) * (sale.carton ? sale.carton.cartonQty : sale.qtySold)
        : (parseFloat(sale.salePrice) || 0) * sale.qtySold * rateOf(sale.productName);
      const owedFc = agreedFcOf(sale.productName, sale.qtySold, {
        variantId: sale.variantId,
        cartonQty: sale.carton?.cartonQty,
      });
      return sum + (paidFc - owedFc);
    }, 0);
  // Rejections of already-synced sales give back the profit they had added.
  const rejectedProfitFc = pendingRejections.reduce(
    (sum, r) => sum + (parseFloat(r.profitUsd ?? '') || 0) * rateOf(r.productName),
    0,
  );

  const offlineSpentFc = pendingExpenses
    .filter((e) => e.kind === 'mini')
    .reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0);

  const soldFc = Math.max(
    0,
    (parseFloat(snapshot.soldFc) || 0) + offlineSoldFc - rejectedSoldFc,
  );
  const spentFc = (parseFloat(snapshot.spentFc) || 0) + offlineSpentFc;

  // A snapshot persisted by an older build may carry no percentage; without one
  // there is nothing to enforce, so leave the session uncapped rather than
  // inventing a figure.
  if (snapshot.pct === null) return null;

  const profitFc = Math.max(
    0,
    (parseFloat(snapshot.profitFc ?? '') || 0) + offlineProfitFc - rejectedProfitFc,
  );
  const allowanceFc = (profitFc * (parseFloat(snapshot.pct) || 0)) / 100;
  return {
    pct: snapshot.pct,
    basis: 'PROFIT',
    soldFc: soldFc.toFixed(4),
    profitFc: profitFc.toFixed(4),
    allowanceFc: allowanceFc.toFixed(4),
    spentFc: spentFc.toFixed(4),
    remainingFc: Math.max(0, allowanceFc - spentFc).toFixed(4),
  };
}
