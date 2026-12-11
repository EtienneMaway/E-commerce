'use client';

import { useState } from 'react';
import { useT } from '../../lib/i18n';
import { Button } from '../ui/Button';

interface Size {
  variantId: string;
  label: string;
  /** Pieces of this size in stock. */
  inStock: number;
  /** What's left of it after the cartons on the row. */
  left: number;
  /** Formatted price per piece of this size. */
  price: string;
}

interface Props {
  productName: string;
  sizes: Size[];
  initial: Record<string, number>;
  onDone: (loose: Record<string, number>) => void;
  onClose: () => void;
}

/**
 * Pick loose pieces of chosen sizes to give on top of whole cartons. What's
 * typed is kept on the product's row when "Done" closes the popup.
 */
export function LoosePiecesPopup({ productName, sizes, initial, onDone, onClose }: Props) {
  const t = useT();
  const [qty, setQty] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, String(v)])),
  );
  const parsed = Object.fromEntries(
    Object.entries(qty)
      .map(([k, v]) => [k, parseInt(v, 10) || 0] as const)
      .filter(([, n]) => n > 0),
  );
  const over = sizes.filter((s) => (parsed[s.variantId] ?? 0) > s.left);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-5 shadow-xl"
        style={{ background: 'var(--card)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-base font-bold capitalize" style={{ color: 'var(--foreground)' }}>
          {t.loosePieces.title(productName)}
        </h3>
        <p className="text-xs mt-0.5 mb-4" style={{ color: 'var(--muted)' }}>{t.loosePieces.hint}</p>
        <div className="space-y-2 max-h-[50vh] overflow-y-auto">
          {sizes.map((s) => {
            const bad = (parsed[s.variantId] ?? 0) > s.left;
            return (
              <div key={s.variantId} className="flex items-center gap-3 py-1">
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium capitalize" style={{ color: 'var(--foreground)' }}>{s.label}</div>
                  <div className="text-xs" style={{ color: bad ? 'var(--danger)' : 'var(--muted)' }}>
                    <span className="font-semibold" style={{ color: bad ? 'var(--danger)' : 'var(--foreground)' }}>
                      {t.loosePieces.inStock(s.inStock)}
                    </span>
                    {s.left !== s.inStock ? ` · ${t.loosePieces.left(s.left)}` : ''} · {s.price}/{t.loosePieces.pc}
                  </div>
                </div>
                <input
                  type="number"
                  min="0"
                  max={s.left}
                  value={qty[s.variantId] ?? ''}
                  onChange={(e) => setQty((p) => ({ ...p, [s.variantId]: e.target.value.replace(/[^0-9]/g, '') }))}
                  placeholder="0"
                  className="input text-right"
                  // .input is full-width by default; the box only holds a number.
                  style={{ width: 84, flex: '0 0 84px', ...(bad ? { borderColor: 'var(--danger)' } : {}) }}
                />
              </div>
            );
          })}
        </div>
        {over.length > 0 && (
          <p className="text-xs mt-3" style={{ color: 'var(--danger)' }}>{t.loosePieces.overStock}</p>
        )}
        <div className="flex gap-2 mt-5">
          <Button variant="secondary" onClick={onClose} className="flex-1">{t.common.cancel}</Button>
          <Button variant="primary" onClick={() => onDone(parsed)} disabled={over.length > 0} className="flex-1">
            {t.loosePieces.done}
          </Button>
        </div>
      </div>
    </div>
  );
}
