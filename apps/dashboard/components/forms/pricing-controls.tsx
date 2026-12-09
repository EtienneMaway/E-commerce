'use client';

import { Switch } from '../ui/Switch';

/**
 * Pricing inputs shared by the Add product and Restock dialogs: the markup /
 * tax / transport percentage controls and the small label + value rows.
 */

/* ─── Percent slider ──────────────────────────────────────────────────────── */

export function PercentSlider({
  label,
  value,
  onChange,
  mode = 'drag',
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  mode?: 'drag' | 'manual';
}) {
  const handleManualChange = (raw: string) => {
    if (raw === '') {
      onChange(0);
      return;
    }
    const n = Math.max(0, Math.min(100, Number(raw)));
    if (!Number.isNaN(n)) onChange(n);
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{label}</span>
        {mode === 'drag' && (
          <span className="text-sm font-bold tabular-nums" style={{ color: 'var(--primary)' }}>{value}%</span>
        )}
      </div>
      {mode === 'drag' ? (
        <input
          type="range"
          min={0}
          max={100}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="percent-slider"
        />
      ) : (
        <div className="relative">
          <input
            type="number"
            min={0}
            max={100}
            step="0.01"
            value={value === 0 ? '' : value}
            placeholder="0"
            onChange={(e) => handleManualChange(e.target.value)}
            className="w-full px-3 py-2 pr-8 rounded-lg text-sm border outline-none tabular-nums"
            style={{
              background: 'var(--input)',
              borderColor: 'var(--border)',
              color: 'var(--foreground)',
            }}
          />
          <span
            className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold pointer-events-none"
            style={{ color: 'var(--muted)' }}
          >
            %
          </span>
        </div>
      )}
    </div>
  );
}

/* ─── Toggle + slider combo ───────────────────────────────────────────────── */

export interface ToggleSliderProps {
  label: string;
  toggleLabel: string;
  enabled: boolean;
  onToggle: (v: boolean) => void;
  value: number;
  onChange: (v: number) => void;
  mode?: 'drag' | 'manual';
}

export function ToggleSlider({ label, toggleLabel, enabled, onToggle, value, onChange, mode = 'drag' }: ToggleSliderProps) {
  return (
    <div
      className="rounded-xl p-3 border transition-colors"
      style={{
        borderColor: enabled ? 'var(--primary)' : 'var(--border)',
        background: enabled ? 'rgba(var(--primary-rgb), 0.04)' : 'transparent',
      }}
    >
      <label className="flex items-center gap-2 cursor-pointer select-none">
        <Switch checked={enabled} onChange={(v) => onToggle(v)} />
        <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{toggleLabel}</span>
      </label>
      {enabled && (
        <div className="mt-3">
          <PercentSlider label={label} value={value} onChange={onChange} mode={mode} />
        </div>
      )}
    </div>
  );
}

/* ─── Helpers ──────────────────────────────────────────────────────────────── */

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-semibold mb-1 uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{label}</label>
      {children}
    </div>
  );
}

export function ComputedRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex justify-between text-sm">
      <span style={{ color: 'var(--muted)' }}>{label}</span>
      <span style={{ color: highlight ? 'var(--foreground)' : 'var(--muted)', fontWeight: highlight ? 600 : 400 }}>{value}</span>
    </div>
  );
}
