'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useT } from '../../lib/i18n';
import { Button } from './Button';

/**
 * Colour/icon of the confirmation: `default` neutral, `success` for receiving or
 * approving, `warning` for actions that need care, `danger` for removing,
 * refusing or anything that can't be undone.
 */
export type ConfirmVariant = 'default' | 'success' | 'warning' | 'danger';

/** One figure in the highlighted panel, e.g. { label: 'Amount', value: '$11.99', emphasis: true }. */
export interface ConfirmHighlight {
  label: string;
  value: string;
  /** Large, in the action colour — the figure the decision hangs on. */
  emphasis?: boolean;
}

export interface ConfirmOptions {
  title: string;
  /** One short lead sentence: what happens if they confirm. */
  description?: string;
  /** The figures that matter, shown in a highlighted panel instead of buried in the sentence. */
  highlights?: ConfirmHighlight[];
  /** The part that must not be missed (can't be undone, no partial receipt…), in a callout. */
  warning?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: ConfirmVariant;
}

type Resolver = (value: boolean) => void;

const ConfirmContext = createContext<((opts: ConfirmOptions) => Promise<boolean>) | null>(null);

export function useConfirm(): (opts: ConfirmOptions) => Promise<boolean> {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    throw new Error('useConfirm must be used inside <ConfirmProvider>');
  }
  return ctx;
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<Resolver | null>(null);

  const confirm = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setState(opts);
    });
  }, []);

  const handle = useCallback((result: boolean) => {
    const resolver = resolverRef.current;
    resolverRef.current = null;
    setState(null);
    if (resolver) resolver(result);
  }, []);

  const onCancel = useCallback(() => handle(false), [handle]);
  const onConfirm = useCallback(() => handle(true), [handle]);

  // Close on Escape, confirm on Enter
  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
      else if (e.key === 'Enter') onConfirm();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state, onCancel, onConfirm]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ConfirmDialog state={state} onCancel={onCancel} onConfirm={onConfirm} />
    </ConfirmContext.Provider>
  );
}

function ConfirmDialog({
  state,
  onCancel,
  onConfirm,
}: {
  state: ConfirmOptions | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const open = !!state;

  // Lock body scroll while open
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  const palette = useMemo(() => PALETTES[state?.variant ?? 'default'], [state?.variant]);

  if (!state) return null;

  const confirmLabel = state.confirmLabel ?? 'Confirm';
  const cancelLabel = state.cancelLabel ?? t.common.cancel;
  const warnDanger = state.variant === 'danger';

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 confirm-backdrop"
      style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      aria-describedby={state.description ? 'confirm-desc' : undefined}
    >
      <div
        className="w-full max-w-md rounded-2xl overflow-hidden confirm-panel"
        style={{
          background: 'var(--card)',
          border: '1px solid var(--border)',
          boxShadow: `0 24px 64px -12px rgba(0,0,0,0.55), 0 0 0 1px rgba(${palette.rgb}, 0.28)`,
        }}
      >
        {/* Accent strip so the kind of action reads before any word does */}
        <div style={{ height: 4, background: `linear-gradient(90deg, rgb(${palette.rgb}), rgba(${palette.rgb}, 0.35))` }} />

        <div className="p-6 space-y-4">
          <div className="flex items-start gap-4">
            <div
              className="flex-shrink-0 w-11 h-11 rounded-xl flex items-center justify-center"
              style={{ background: `rgba(${palette.rgb}, 0.14)`, color: `rgb(${palette.rgb})` }}
            >
              {palette.icon}
            </div>
            <div className="flex-1 min-w-0 pt-0.5">
              <h2 id="confirm-title" className="text-[17px] font-bold leading-snug" style={{ color: 'var(--foreground)' }}>
                {state.title}
              </h2>
              {state.description && (
                <p id="confirm-desc" className="text-sm mt-1.5 leading-relaxed" style={{ color: 'var(--muted)' }}>
                  {state.description}
                </p>
              )}
            </div>
          </div>

          {state.highlights && state.highlights.length > 0 && (
            <div
              className="rounded-xl px-4 py-3 space-y-2"
              style={{ background: `rgba(${palette.rgb}, 0.07)`, border: `1px solid rgba(${palette.rgb}, 0.22)` }}
            >
              {state.highlights.map((h, k) => (
                <div key={k} className="flex items-baseline justify-between gap-4">
                  <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
                    {h.label}
                  </span>
                  <span
                    className={`tabular-nums text-right ${h.emphasis ? 'text-xl font-bold' : 'text-sm font-semibold'}`}
                    style={{ color: h.emphasis ? `rgb(${palette.rgb})` : 'var(--foreground)' }}
                  >
                    {h.value}
                  </span>
                </div>
              ))}
            </div>
          )}

          {state.warning && (
            <div
              className="flex gap-2.5 items-start rounded-xl px-3.5 py-3 text-[13px] leading-relaxed"
              style={{
                background: warnDanger ? 'var(--danger-light)' : 'var(--warning-light)',
                border: `1px solid rgba(var(--${warnDanger ? 'danger' : 'warning'}-rgb), 0.35)`,
                color: 'var(--foreground)',
              }}
            >
              <span className="flex-shrink-0 mt-0.5" style={{ color: warnDanger ? 'var(--danger)' : 'var(--warning)' }}>
                {ICONS.alert}
              </span>
              <span className="font-medium">{state.warning}</span>
            </div>
          )}
        </div>

        <div
          className="px-6 py-3.5 flex justify-end gap-2"
          style={{ background: 'var(--surface)', borderTop: '1px solid var(--border)' }}
        >
          <Button variant="secondary" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            variant="plain"
            onClick={onConfirm}
            autoFocus
            className="btn-has-ripple px-4 py-2 rounded-[10px] text-sm font-semibold text-white"
            style={{
              background: `rgb(${palette.rgb})`,
              boxShadow: `0 4px 14px -3px rgba(${palette.rgb}, 0.55)`,
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

const svg = (children: React.ReactNode): React.ReactElement => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
    {children}
  </svg>
);

const ICONS = {
  info: svg(<><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></>),
  check: svg(<><circle cx="12" cy="12" r="10" /><path d="M8 12.5l2.5 2.5L16 9.5" /></>),
  alert: svg(<><path d="M10.29 3.86 1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></>),
  trash: svg(<><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" /></>),
};

/** Theme RGB triplets (CSS vars, so light/dark both work) + icon per variant. */
const PALETTES: Record<ConfirmVariant, { rgb: string; icon: React.ReactElement }> = {
  default: { rgb: 'var(--primary-rgb)', icon: ICONS.info },
  success: { rgb: 'var(--success-rgb)', icon: ICONS.check },
  warning: { rgb: 'var(--warning-rgb)', icon: ICONS.alert },
  danger: { rgb: 'var(--danger-rgb)', icon: ICONS.trash },
};
