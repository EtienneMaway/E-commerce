'use client';

import { useT } from '../../../lib/i18n';
import { Button } from '../../../components/ui/Button';
import { Switch } from '../../../components/ui/Switch';

export interface GivenPriceEdit {
  on: boolean;
  /** Same two ways to set a price as the give-to-mini form. */
  mode: 'manual' | 'pct';
  /** Typed price per piece, entry currency (manual mode). */
  piece: string;
  /** Typed price per carton, entry currency (manual mode, products with cartons). */
  carton: string;
  /** Markup over the buying price, % (pct mode). */
  markup: string;
}

export const NO_GIVEN_EDIT: GivenPriceEdit = { on: false, mode: 'manual', piece: '', carton: '', markup: '' };

/**
 * USD per piece an open edit resolves to: the typed piece price, or the buying
 * price + markup %. Null when it can't be worked out (no buying price for %).
 */
export function editedPieceUsd(
  edit: GivenPriceEdit,
  costUsd: number | null,
  toUsd: (typed: string) => number,
): number | null {
  if (edit.mode === 'pct') {
    if (costUsd == null) return null;
    return costUsd * (1 + (parseFloat(edit.markup) || 0) / 100);
  }
  return toUsd(edit.piece);
}

interface Props {
  /** Last price given to the chosen branch, USD per piece; null = never sent there. */
  remembered: string | null;
  /** Buying-price estimate, USD per piece (the first-send default); null when unknown. */
  costEstimate: number | null;
  /** Pieces in one carton; 0 = the product has no carton size. */
  piecesPerCarton: number;
  /** Pieces this card sends — for the "branch will owe" figure. */
  units: number;
  /** Only the owner may set a new price; a custodian gives at the remembered one. */
  canChange: boolean;
  /** The chosen branch's name; empty = none chosen yet (prices are per branch). */
  branchName: string;
  edit: GivenPriceEdit;
  onEdit: (next: GivenPriceEdit) => void;
  /** USD → display string. */
  fmt: (usd: number) => string;
  /** Entry currency for typed prices. */
  isFC: boolean;
  /** Typed value (entry currency) → USD. */
  toUsd: (typed: string) => number;
  /** USD → entry-currency string for pre-filling an input. */
  toEntry: (usd: number) => string;
}

/**
 * The price the receiving branch will owe for one product, per carton and per
 * piece. Defaults to the last price given to that branch — the first time, to
 * the buying price, called out so it isn't missed. "Change price" (owner only)
 * works like the give-to-mini form: type a carton or piece price, or a markup
 * over the buying price. Whatever is used becomes the next default.
 */
export default function GivenPriceField({
  remembered,
  costEstimate,
  piecesPerCarton,
  units,
  canChange,
  branchName,
  edit,
  onEdit,
  fmt,
  isFC,
  toUsd,
  toEntry,
}: Props) {
  const t = useT();
  const b = t.branchTransfers;
  if (!branchName) {
    return (
      <p className="text-[11px] mt-3" style={{ color: 'var(--muted)' }}>
        {b.givenPickBranchFirst}
      </p>
    );
  }

  const ppc = piecesPerCarton > 0 ? piecesPerCarton : 0;
  const firstTime = remembered == null;
  const current = remembered != null ? parseFloat(remembered) : costEstimate;
  const next = edit.on ? editedPieceUsd(edit, costEstimate, toUsd) : current;
  const changed = edit.on && current != null && next != null && Math.abs(next - current) > 0.00005;
  const belowCost = edit.on && next != null && costEstimate != null && next < costEstimate - 0.00005;
  const valid = (n: number | null): n is number => n != null && n > 0;

  const open = (): void => {
    const start = current ?? 0;
    const markup = costEstimate && costEstimate > 0 && current != null ? ((current / costEstimate - 1) * 100) : 0;
    onEdit({
      on: true,
      mode: 'manual',
      piece: start > 0 ? toEntry(start) : '',
      carton: start > 0 && ppc ? toEntry(start * ppc) : '',
      markup: String(Math.max(0, Math.round(markup * 100) / 100)),
    });
  };
  const setPiece = (v: string): void => {
    const n = parseFloat(v);
    onEdit({ ...edit, piece: v, carton: ppc && n > 0 ? toEntry(toUsd(v) * ppc) : edit.carton });
  };
  const setCarton = (v: string): void => {
    const n = parseFloat(v);
    onEdit({ ...edit, carton: v, piece: ppc && n > 0 ? toEntry(toUsd(v) / ppc) : edit.piece });
  };
  const num = (v: string): string => v.replace(/[^0-9.]/g, '');
  const unitTag = isFC ? 'fc' : '$';

  return (
    <div
      className="mt-3 rounded-lg p-3 space-y-2.5 border"
      style={{
        background: 'var(--surface)',
        borderColor: firstTime ? 'var(--warning)' : 'var(--border)',
      }}
    >
      {/* Where the price comes from — a first send is called out. */}
      {firstTime ? (
        <div className="rounded-md px-2.5 py-2" style={{ background: 'var(--warning-light)' }}>
          <span
            className="inline-block text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded"
            style={{ background: 'var(--warning)', color: '#fff' }}
          >
            {b.givenFirstBadge}
          </span>
          <p className="text-xs mt-1.5 font-medium" style={{ color: 'var(--foreground)' }}>
            {b.givenFirstExplain(branchName)}
          </p>
        </div>
      ) : (
        <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
          {b.givenLastTo(branchName)}
        </p>
      )}

      {/* Current price, per carton and per piece */}
      <div className="space-y-1 text-xs tabular-nums">
        {ppc > 0 && (
          <div className="flex justify-between gap-2">
            <span style={{ color: 'var(--muted)' }}>{b.givenPerCarton(ppc)}</span>
            <span className="font-semibold" style={{ color: 'var(--foreground)' }}>
              {current != null ? fmt(current * ppc) : b.givenAtCost}
            </span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span style={{ color: 'var(--muted)' }}>{b.givenPerPiece}</span>
          <span className="font-semibold" style={{ color: 'var(--foreground)' }}>
            {current != null ? fmt(current) : b.givenAtCost}
          </span>
        </div>
      </div>

      {canChange && (
        <label className="flex items-center gap-2 cursor-pointer select-none">
          <Switch checked={edit.on} onChange={(on) => (on ? open() : onEdit(NO_GIVEN_EDIT))} />
          <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
            {b.givenChange}
          </span>
        </label>
      )}

      {edit.on && (
        <div className="space-y-2.5">
          {/* Manual / markup — the same two modes as giving to a mini */}
          <div className="flex gap-1">
            {(['manual', 'pct'] as const).map((m) => {
              const disabled = m === 'pct' && costEstimate == null;
              return (
                <Button variant="pill" active={edit.mode === m}
                  key={m}
                  type="button"
                  disabled={disabled}
                  onClick={() => onEdit({ ...edit, mode: m })}
                  title={disabled ? b.givenPctNeedsCost : undefined}
                >
                  {m === 'manual' ? b.givenModeManual : b.givenModePct}
                </Button>
              );
            })}
          </div>

          {edit.mode === 'manual' ? (
            <div className={`grid gap-2 ${ppc ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {ppc > 0 && (
                <PriceInput label={b.givenNewCarton(ppc)} value={edit.carton} onChange={(v) => setCarton(num(v))} unit={unitTag} isFC={isFC} />
              )}
              <PriceInput label={b.givenNewPiece} value={edit.piece} onChange={(v) => setPiece(num(v))} unit={unitTag} isFC={isFC} />
            </div>
          ) : (
            <div>
              <div className="flex justify-between items-center mb-1">
                <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                  {b.givenMarkupOverCost(costEstimate != null ? fmt(costEstimate) : '—')}
                </span>
                <span className="text-xs font-bold" style={{ color: 'var(--primary)' }}>
                  {parseFloat(edit.markup) || 0}%
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="300"
                step="1"
                value={parseFloat(edit.markup) || 0}
                onChange={(e) => onEdit({ ...edit, markup: e.target.value })}
                className="w-full"
                style={{ accentColor: 'var(--primary)' }}
                aria-label={b.givenModePct}
              />
              <div className="flex justify-between text-[10px] mt-0.5" style={{ color: 'var(--muted)' }}>
                <span>0%</span>
                <span>300%</span>
              </div>
            </div>
          )}

          {/* Old vs new */}
          <table className="w-full text-[11px] tabular-nums">
            <thead>
              <tr style={{ color: 'var(--muted)' }}>
                <th />
                <th className="text-right font-semibold">{b.givenOld}</th>
                <th className="text-right font-semibold">{b.givenNewCol}</th>
              </tr>
            </thead>
            <tbody>
              {ppc > 0 && (
                <CompareRow
                  label={b.givenPerCarton(ppc)}
                  old={current != null ? fmt(current * ppc) : '—'}
                  next={valid(next) ? fmt(next * ppc) : '—'}
                  changed={changed}
                />
              )}
              <CompareRow
                label={b.givenPerPiece}
                old={current != null ? fmt(current) : '—'}
                next={valid(next) ? fmt(next) : '—'}
                changed={changed}
              />
              {units > 0 && (
                <CompareRow
                  label={b.givenOwes(units)}
                  old={current != null ? fmt(current * units) : '—'}
                  next={valid(next) ? fmt(next * units) : '—'}
                  changed={changed}
                />
              )}
            </tbody>
          </table>
          {belowCost && (
            <p className="text-[11px] font-semibold" style={{ color: 'var(--danger)' }}>
              {b.givenBelowCost(fmt(costEstimate!))}
            </p>
          )}
          <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
            {b.givenNextDefault}
          </p>
        </div>
      )}
    </div>
  );
}

function PriceInput({
  label,
  value,
  onChange,
  unit,
  isFC,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  unit: string;
  isFC: boolean;
}) {
  return (
    <label className="block">
      <span className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>{label}</span>
      <span className="relative block">
        <input
          inputMode="decimal"
          className="input tabular-nums"
          style={{ paddingRight: '36px' }}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="0"
        />
        <span
          className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold"
          style={{ color: isFC ? 'var(--warning)' : 'var(--primary)' }}
        >
          {unit}
        </span>
      </span>
    </label>
  );
}

function CompareRow({ label, old, next, changed }: { label: string; old: string; next: string; changed: boolean }) {
  return (
    <tr>
      <td style={{ color: 'var(--muted)' }}>{label}</td>
      <td className="text-right" style={{ color: 'var(--muted)', textDecoration: changed ? 'line-through' : undefined }}>
        {old}
      </td>
      <td className="text-right font-semibold" style={{ color: changed ? 'var(--primary)' : 'var(--foreground)' }}>
        {next}
      </td>
    </tr>
  );
}
