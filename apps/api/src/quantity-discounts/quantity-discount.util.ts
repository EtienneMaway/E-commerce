/**
 * Shared, pure resolution rule for quantity ("group of prices") discounts.
 * Mirrored on the mobile client so both agree on the applied percentage.
 */

/** Minimum quantity for the half-dozen tier. */
export const HALF_DOZEN_THRESHOLD = 6;
/** Minimum quantity for the dozen tier. */
export const DOZEN_THRESHOLD = 12;

export interface QuantityDiscountTiers {
  halfDozenPercent: string;
  dozenPercent: string;
  cartonPercent: string;
}

/**
 * Resolve the discount percentage for a sale of `qty` pieces: the HIGHEST
 * percentage among every tier whose threshold the quantity meets. Robust to any
 * ordering of the configured percentages, so odd carton sizes (e.g. ppc = 6 or
 * 30) need no special-casing. Returns 0 when no tier applies.
 *
 * @param qty              pieces being sold
 * @param piecesPerCarton  the product's carton size, or null/0 if it has none
 * @param cfg              the shop's configured tier percentages
 */
export function resolveQuantityDiscountPercent(
  qty: number,
  piecesPerCarton: number | null | undefined,
  cfg: QuantityDiscountTiers,
): number {
  const candidates: number[] = [];
  if (qty >= HALF_DOZEN_THRESHOLD) {
    candidates.push(Number(cfg.halfDozenPercent) || 0);
  }
  if (qty >= DOZEN_THRESHOLD) {
    candidates.push(Number(cfg.dozenPercent) || 0);
  }
  if (piecesPerCarton && piecesPerCarton > 0 && qty >= piecesPerCarton) {
    candidates.push(Number(cfg.cartonPercent) || 0);
  }
  if (candidates.length === 0) return 0;
  return Math.max(...candidates);
}

/** Human tier label for the applied percentage (for the discount reason). */
export function quantityTierLabel(
  qty: number,
  piecesPerCarton: number | null | undefined,
  cfg: QuantityDiscountTiers,
): 'half_dozen' | 'dozen' | 'carton' | null {
  const pct = resolveQuantityDiscountPercent(qty, piecesPerCarton, cfg);
  if (pct <= 0) return null;
  // Return the tier that produced the winning percentage, preferring the
  // largest threshold met when percentages tie.
  const met: { tier: 'half_dozen' | 'dozen' | 'carton'; pct: number }[] = [];
  if (qty >= HALF_DOZEN_THRESHOLD) {
    met.push({ tier: 'half_dozen', pct: Number(cfg.halfDozenPercent) || 0 });
  }
  if (qty >= DOZEN_THRESHOLD) {
    met.push({ tier: 'dozen', pct: Number(cfg.dozenPercent) || 0 });
  }
  if (piecesPerCarton && piecesPerCarton > 0 && qty >= piecesPerCarton) {
    met.push({ tier: 'carton', pct: Number(cfg.cartonPercent) || 0 });
  }
  const winner = met
    .filter((m) => m.pct === pct)
    .sort((a, b) => order(b.tier) - order(a.tier))[0];
  return winner ? winner.tier : null;
}

function order(tier: 'half_dozen' | 'dozen' | 'carton'): number {
  return tier === 'carton' ? 3 : tier === 'dozen' ? 2 : 1;
}

/** Labels written into the discount reason (also read back by the apps). */
const TIER_REASON: Record<'half_dozen' | 'dozen' | 'carton', string> = {
  half_dozen: 'half dozen',
  dozen: 'dozen',
  carton: 'carton',
};

export interface GiveDiscount {
  /** What the recipient owes per piece, after the discount. */
  price: string;
  /** The price before the discount, or null when no tier applies. */
  originalPrice: string | null;
  /** Percentage applied (0 when none). */
  pct: number;
  reason: string | null;
}

/**
 * The owner's quantity discount on goods GIVEN (to a mini, a debtor or another
 * branch): the same tiers as at checkout, resolved per product from its own
 * quantity and carton size. No tier reached → the price is unchanged.
 */
export function discountGivenPrice(
  price: string,
  qty: number,
  piecesPerCarton: number | null | undefined,
  cfg: QuantityDiscountTiers,
): GiveDiscount {
  const pct = resolveQuantityDiscountPercent(qty, piecesPerCarton, cfg);
  if (pct <= 0) return { price, originalPrice: null, pct: 0, reason: null };
  const tier = quantityTierLabel(qty, piecesPerCarton, cfg);
  const discounted = (Number(price) * (1 - pct / 100)).toFixed(4);
  return {
    price: discounted,
    originalPrice: Number(price).toFixed(4),
    pct,
    reason: `Quantity discount: ${tier ? TIER_REASON[tier] : 'quantity'} (${pct}%)`,
  };
}

/**
 * The branch's quantity-discount tiers for an owner's give, or an error message
 * when they can't be used (switched off in Settings).
 */
export function tiersForGive(
  row: { enabled: boolean; halfDozenPercent: string; dozenPercent: string; cartonPercent: string } | null,
): QuantityDiscountTiers | null {
  if (!row || !row.enabled) return null;
  return { halfDozenPercent: row.halfDozenPercent, dozenPercent: row.dozenPercent, cartonPercent: row.cartonPercent };
}
