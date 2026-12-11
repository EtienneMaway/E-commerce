'use client';

import { marginState } from '../../lib/price-margin';
import { useFormatCurrency } from '../../lib/currency';
import { useT } from '../../lib/i18n';
import { useAuthStore } from '../../store/auth.store';

interface Props {
  /** New selling price and what the goods cost the seller, same unit (USD). */
  sell: number;
  cost: number;
  /** Shows the "remembered for next time" line under the warning. */
  remembered?: boolean;
}

/**
 * Amber when the selling price equals the buying/agreed price (no profit), red
 * when it is below: for the owner, the loss per piece (allowed — a loss is
 * sometimes agreed); for anyone else, "not allowed" (the API refuses it).
 */
export function MarginNote({ sell, cost, remembered }: Props) {
  const t = useT();
  const formatCurrency = useFormatCurrency();
  const isOwner = !useAuthStore((s) => s.user?.activeEmployment);
  const state = sell > 0 ? marginState(sell, cost) : 'profit';
  return (
    <>
      {state === 'even' && (
        <p className="text-xs mt-1 font-medium" style={{ color: 'var(--warning)' }}>
          ⚠️ {t.priceMargin.even}
        </p>
      )}
      {state === 'loss' && (
        <p
          className="text-xs mt-1 font-semibold rounded-lg px-2.5 py-1.5"
          style={{ background: 'var(--danger-light)', color: 'var(--danger)' }}
        >
          ⛔{' '}
          {isOwner
            ? t.priceMargin.loss(formatCurrency((cost - sell).toFixed(4)))
            : t.priceMargin.notAllowed(formatCurrency(cost.toFixed(4)))}
        </p>
      )}
      {remembered && (
        <p className="text-[11px] mt-1" style={{ color: 'var(--muted)' }}>
          {t.priceMargin.remembered}
        </p>
      )}
    </>
  );
}
