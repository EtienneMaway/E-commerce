'use client';

import { useT } from '../../lib/i18n';
import { Button } from '../ui/Button';

interface Props {
  open: boolean;
  onClose: () => void;
  onNewProduct: () => void;
  onRestock: () => void;
}

/** First step of "Add product": a brand-new product, or more of one already in stock. */
export function RegisterChoiceDialog({ open, onClose, onNewProduct, onRestock }: Props) {
  const t = useT();
  if (!open) return null;

  const options = [
    { key: 'new', icon: '＋', title: t.registerChoice.newTitle, body: t.registerChoice.newBody, onClick: onNewProduct },
    { key: 'restock', icon: '↻', title: t.registerChoice.restockTitle, body: t.registerChoice.restockBody, onClick: onRestock },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.4)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl shadow-xl"
        style={{ background: 'var(--card)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-5 border-b" style={{ borderColor: 'var(--border)' }}>
          <h2 className="text-lg font-bold" style={{ color: 'var(--foreground)' }}>{t.registerChoice.title}</h2>
          <Button variant="icon" onClick={onClose} aria-label={t.common.cancel}>✕</Button>
        </div>
        <div className="p-4 space-y-3">
          {options.map((o) => (
            <Button variant="plain"
              key={o.key}
              type="button"
              onClick={o.onClick}
              className="w-full text-left rounded-xl border p-4 flex gap-3 items-start transition-colors hover:border-[var(--primary)]"
              style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}
            >
              <span className="text-xl leading-none mt-0.5" style={{ color: 'var(--primary)' }}>{o.icon}</span>
              <span>
                <span className="block font-semibold" style={{ color: 'var(--foreground)' }}>{o.title}</span>
                <span className="block text-sm mt-0.5" style={{ color: 'var(--muted)' }}>{o.body}</span>
              </span>
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
