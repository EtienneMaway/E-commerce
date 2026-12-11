/**
 * The owner's quantity discount on goods GIVEN (to a mini, a debtor or another
 * branch) — the preview of what the API applies (`discountGivenPrice` in
 * apps/api/src/quantity-discounts/quantity-discount.util.ts). Each product gets
 * the highest tier its own quantity reaches. Identical copy in
 * apps/dashboard/lib/give-discount.ts; change both.
 */
export const HALF_DOZEN_THRESHOLD = 6;
export const DOZEN_THRESHOLD = 12;

export interface DiscountTiers {
  enabled: boolean;
  halfDozenPercent: string | number;
  dozenPercent: string | number;
  cartonPercent: string | number;
}

/** The % a quantity earns (0 when no tier, or discounts are off). */
export function givePercent(qty: number, piecesPerCarton: number | null | undefined, cfg: DiscountTiers | null | undefined): number {
  if (!cfg?.enabled) return 0;
  const c: number[] = [];
  if (qty >= HALF_DOZEN_THRESHOLD) c.push(Number(cfg.halfDozenPercent) || 0);
  if (qty >= DOZEN_THRESHOLD) c.push(Number(cfg.dozenPercent) || 0);
  if (piecesPerCarton && piecesPerCarton > 0 && qty >= piecesPerCarton) c.push(Number(cfg.cartonPercent) || 0);
  return c.length ? Math.max(...c) : 0;
}

/** Price per piece after the discount (4 dp, like the API). */
export function discountedPrice(price: number, pct: number): number {
  return pct > 0 ? Number((price * (1 - pct / 100)).toFixed(4)) : price;
}

/** Total saved across lines given as { price, qty, ppc }. */
export function totalGiveDiscount(
  lines: { price: number; qty: number; piecesPerCarton?: number | null }[],
  cfg: DiscountTiers | null | undefined,
): number {
  return lines.reduce((s, l) => {
    const pct = givePercent(l.qty, l.piecesPerCarton, cfg);
    return s + (l.price - discountedPrice(l.price, pct)) * l.qty;
  }, 0);
}

/** What a recorded give saved: Σ (price before − price owed) × qty over discounted lines. */
export function recordedDiscount(
  lines: { quantity: number; price: string | number; originalPrice?: string | number | null }[],
): number {
  return lines.reduce(
    (s, l) => (l.originalPrice != null ? s + (Number(l.originalPrice) - Number(l.price)) * l.quantity : s),
    0,
  );
}
