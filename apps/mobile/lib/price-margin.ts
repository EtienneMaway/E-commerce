/**
 * Where a selling price sits against what the goods cost the seller (their
 * buying price, or the price agreed with whoever gave them the goods).
 *
 * - 'profit' — above it.
 * - 'even'   — the same price: no profit (amber warning).
 * - 'loss'   — below it (red warning; still allowed — sometimes a loss is
 *              agreed to save something rather than lose it all).
 *
 * Identical copy in apps/dashboard/lib/price-margin.ts; change both.
 */
export type MarginState = 'profit' | 'even' | 'loss';

/** Prices closer than this (in the unit compared) count as the same price. */
const SAME_PRICE_TOLERANCE = 0.00005;

export function marginState(sellingPrice: number, cost: number): MarginState {
  if (!(cost > 0) || !Number.isFinite(sellingPrice)) return 'profit';
  const diff = sellingPrice - cost;
  if (Math.abs(diff) <= SAME_PRICE_TOLERANCE * Math.max(1, cost)) return 'even';
  return diff < 0 ? 'loss' : 'profit';
}
