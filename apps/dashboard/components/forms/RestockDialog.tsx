'use client';

import { useState, useMemo, useCallback, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { inventoryApi, currencyApi } from '../../lib/api';
import { QK } from '../../lib/query-keys';
import { useToast } from '../ui/Toast';
import { getErrorMessage } from '../../lib/utils';
import { useT } from '../../lib/i18n';
import { usePersonaStore } from '../../store/persona.store';
import { PercentSlider, ToggleSlider, Field } from './pricing-controls';
import {
  cartonCostOf,
  percentsOf,
  piecesFrom,
  sellingFor,
  totalPercent,
  type Percents,
  type RestockBase,
} from '../../lib/restock-pricing';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Switch';
import { ProductBrowsePopup } from '../ui/ProductBrowsePopup';

type EntryCurrency = 'USD' | 'FC';

interface Props {
  open: boolean;
  onClose: () => void;
}

interface RestockProduct {
  productName: string;
  category: string | null;
  totalAvailable: number;
  kind?: 'simple' | 'group';
  restockBase?: RestockBase | null;
}

interface Line {
  productName: string;
  cartons: string;
  pieces: string;
  changePrice: boolean;
  /** New buying price in the entry currency: per carton when the product has cartons, else per piece. */
  newCost: string;
  markup: number;
  taxEnabled: boolean;
  taxPercent: number;
  transportEnabled: boolean;
  transportPercent: number;
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function percentsOfLine(l: Line): Percents {
  return {
    markup: l.markup,
    tax: l.taxEnabled ? l.taxPercent : 0,
    transport: l.transportEnabled ? l.transportPercent : 0,
  };
}

export function RestockDialog({ open, onClose }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  // Changing your own prices is owner-only (the API enforces it too).
  const isOwner = usePersonaStore((s) => s.kind) !== 'employer';
  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState('');
  /** Highlighted suggestion (keyboard ↑/↓). */
  const [hover, setHover] = useState(0);
  /** The "Browse all products" popup on top of this one. */
  const [browseOpen, setBrowseOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [entryCurrency, setEntryCurrency] = useState<EntryCurrency>('USD');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');

  const { data: rateData } = useQuery({
    queryKey: QK.exchangeRate,
    queryFn: currencyApi.getRate,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const { data: productData } = useQuery<RestockProduct[]>({
    queryKey: QK.inventoryProducts,
    queryFn: () => inventoryApi.listProducts(),
    staleTime: 30_000,
    enabled: open,
  });

  // Same entry rate as the Add product form.
  const sellingRate = rateData?.sellingRate ? parseFloat(rateData.sellingRate) : null;
  const isFC = entryCurrency === 'FC';
  const canUseFC = sellingRate !== null && sellingRate > 0;
  const rate = isFC && sellingRate ? sellingRate : 1;

  const restockable = useMemo(
    () => (productData ?? []).filter((p) => p.kind !== 'group' && p.restockBase),
    [productData],
  );
  const byName = useMemo(() => new Map(restockable.map((p) => [p.productName, p])), [restockable]);

  // Products not yet on this restock.
  const available = useMemo(() => {
    const taken = new Set(lines.map((l) => l.productName));
    return restockable.filter((p) => !taken.has(p.productName));
  }, [restockable, lines]);
  // Suggestions only once something is typed — a long catalogue never shows as a wall.
  const query = search.trim().toLowerCase();
  const matches = useMemo(
    () => (query ? available.filter((p) => p.productName.includes(query)).slice(0, 8) : []),
    [available, query],
  );

  /** A USD amount in the entry currency, as a number. */
  const inEntry = useCallback((usd: number): number => usd * rate, [rate]);
  const fmt = useCallback(
    (usd: number): string => {
      const v = usd * rate;
      return isFC
        ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(v) + 'fc'
        : '$' + new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(v);
    },
    [isFC, rate],
  );

  const resetForm = useCallback(() => {
    setLines([]);
    setSearch('');
    setEntryCurrency('USD');
    setConfirming(false);
    setError('');
  }, []);

  const addLine = (p: RestockProduct) => {
    setLines((prev) => [
      ...prev,
      {
        productName: p.productName,
        cartons: '',
        pieces: '',
        changePrice: false,
        newCost: '',
        markup: 0,
        taxEnabled: false,
        taxPercent: 0,
        transportEnabled: false,
        transportPercent: 0,
      },
    ]);
    setSearch('');
    setHover(0);
    setConfirming(false);
  };

  const updateLine = (i: number, patch: Partial<Line>) => {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
    setConfirming(false);
  };

  const removeLine = (i: number) => {
    setLines((prev) => prev.filter((_, idx) => idx !== i));
    setConfirming(false);
  };

  /** Turning "Change price" on starts from the current prices and percentages. */
  const togglePrice = (i: number, on: boolean) => {
    const base = byName.get(lines[i].productName)?.restockBase;
    if (!on || !base) return updateLine(i, { changePrice: on });
    const { percents } = percentsOf(base);
    const cost = cartonCostOf(base) ?? parseFloat(base.unitCost);
    updateLine(i, {
      changePrice: true,
      newCost: String(Number(inEntry(cost).toFixed(isFC ? 2 : 4))),
      markup: percents.markup,
      taxEnabled: percents.tax > 0,
      taxPercent: percents.tax,
      transportEnabled: percents.transport > 0,
      transportPercent: percents.transport,
    });
  };

  /** Switching currency converts typed new prices so they keep their value. */
  const switchCurrency = (c: EntryCurrency) => {
    if (c === entryCurrency || !canUseFC || !sellingRate) return;
    const factor = c === 'FC' ? sellingRate : 1 / sellingRate;
    setLines((prev) =>
      prev.map((l) =>
        l.changePrice && l.newCost
          ? { ...l, newCost: String(Number((parseFloat(l.newCost) * factor).toFixed(c === 'FC' ? 2 : 4))) }
          : l,
      ),
    );
    setEntryCurrency(c);
  };

  /** Everything the line resolves to in USD, or null when its product vanished. */
  const resolve = useCallback(
    (l: Line) => {
      const base = byName.get(l.productName)?.restockBase;
      if (!base) return null;
      const ppc = base.piecesPerCarton;
      const qty = piecesFrom(l.cartons, l.pieces, ppc);
      const old = {
        pieceCost: parseFloat(base.unitCost),
        cartonCost: cartonCostOf(base),
        pieceSelling: parseFloat(base.sellingPrice),
        ...percentsOf(base),
      };
      let next: { pieceCost: number; cartonCost: number | null; pieceSelling: number; percents: Percents } | null = null;
      if (l.changePrice) {
        const typed = (parseFloat(l.newCost) || 0) / rate;
        const pieceCost = ppc ? typed / ppc : typed;
        const percents = percentsOfLine(l);
        next = { pieceCost, cartonCost: ppc ? typed : null, pieceSelling: sellingFor(pieceCost, percents), percents };
      }
      return { base, ppc, qty, old, next };
    },
    [byName, rate],
  );

  const resolved = lines.map(resolve);
  const changing = lines.filter((l) => l.changePrice);
  const canSubmit =
    lines.length > 0 &&
    (!isFC || canUseFC) &&
    resolved.every((r) => r !== null && r.qty > 0 && (!r.next || r.next.pieceCost > 0));

  const mutation = useMutation({
    mutationFn: () =>
      inventoryApi.restock({
        items: lines.map((l, i) => {
          const r = resolved[i]!;
          if (!r.next) return { productName: l.productName, quantity: r.qty };
          const p = r.next.percents;
          return {
            productName: l.productName,
            quantity: r.qty,
            priceChange: {
              unitCost: r.next.pieceCost.toFixed(4),
              sellingPrice: r.next.pieceSelling.toFixed(4),
              ...(r.next.cartonCost !== null ? { cartonPrice: r.next.cartonCost.toFixed(4) } : {}),
              markupPercent: p.markup,
              taxPercent: p.tax,
              transportPercent: p.transport,
            },
          };
        }),
      }),
    onSuccess: () => {
      const count = lines.length;
      qc.invalidateQueries({ queryKey: QK.inventoryProducts });
      qc.invalidateQueries({ queryKey: ['inventory'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      resetForm();
      onClose();
      toast({ variant: 'success', title: t.restock.done, description: t.restock.doneBody(count) });
    },
    onError: (err) => {
      const message = getErrorMessage(err);
      setError(message);
      setConfirming(false);
      toast({ variant: 'error', title: t.toasts.errorTitle, description: message });
    },
  });

  const submit = () => {
    // New prices change remaining stock too — show what will change before applying.
    if (changing.length > 0 && !confirming) {
      setConfirming(true);
      return;
    }
    mutation.mutate();
  };

  if (!open) return null;

  const browsePopup = browseOpen ? (
    <ProductBrowsePopup
      title={t.restock.browseTitle}
      emptyText={t.restock.noProducts}
      items={available.map((p) => ({
        key: p.productName,
        label: p.productName,
        meta: `${t.restock.inStock(p.totalAvailable)} · ${fmt(parseFloat(p.restockBase!.sellingPrice))}`,
      }))}
      onPick={(key) => {
        const p = byName.get(key);
        if (p) addLine(p);
        setBrowseOpen(false);
      }}
      onClose={() => setBrowseOpen(false)}
    />
  ) : null;

  const close = () => { resetForm(); onClose(); };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.4)' }}>
      <div className="w-full max-w-lg rounded-2xl shadow-xl flex flex-col" style={{ background: 'var(--card)', maxHeight: '90vh' }}>
        <div className="flex items-center justify-between px-6 py-5 border-b" style={{ borderColor: 'var(--border)' }}>
          <h2 className="text-lg font-bold" style={{ color: 'var(--foreground)' }}>{t.restock.title}</h2>
          <Button variant="icon" onClick={close} aria-label={t.common.cancel}>✕</Button>
        </div>

        <div className="overflow-y-auto flex-1 px-6 py-4">
          {/* Currency toggle — only matters when changing prices */}
          <div className="flex items-center gap-3 mb-4">
            <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
              {t.addProduct.enterIn}
            </span>
            <div className="flex rounded-lg overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
              {(['USD', 'FC'] as const).map((c) => (
                <Button variant="pill" active={entryCurrency === c}
                  key={c}
                  type="button"
                  onClick={() => switchCurrency(c)}
                >
                  {c === 'USD' ? '$ USD' : 'FC'}
                </Button>
              ))}
            </div>
            {isFC && sellingRate && (
              <span className="text-xs tabular-nums" style={{ color: 'var(--warning)' }}>
                1$ = {new Intl.NumberFormat('en-US').format(sellingRate)}fc
              </span>
            )}
          </div>

          {/* Product picker: type to search; or browse everything in a popup on top */}
          <Field label={t.restock.pickProduct}>
            <div className="relative">
              <input
                ref={searchRef}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setHover(0);
                }}
                onKeyDown={(e) => {
                  if (!matches.length) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setHover((h) => (h + 1) % matches.length);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setHover((h) => (h - 1 + matches.length) % matches.length);
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    addLine(matches[Math.min(hover, matches.length - 1)]);
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setSearch('');
                  }
                }}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                placeholder={restockable.length === 0 ? t.restock.noProducts : t.restock.searchPlaceholder}
                disabled={restockable.length === 0}
                className="input"
                autoComplete="off"
                role="combobox"
                aria-expanded={query.length > 0 && searchFocused}
                aria-controls="restock-suggestions"
              />
              {query && searchFocused && (
                <div
                  id="restock-suggestions"
                  role="listbox"
                  className="mt-1 rounded-lg border overflow-hidden"
                  style={{ background: 'var(--card)', borderColor: 'var(--border)' }}
                >
                  {matches.length === 0 ? (
                    <p className="px-3 py-2 text-xs" style={{ color: 'var(--muted)' }}>{t.restock.noMatch}</p>
                  ) : (
                    matches.map((p, k) => (
                      <Button variant="plain"
                        key={p.productName}
                        role="option"
                        aria-selected={k === hover}
                        onMouseEnter={() => setHover(k)}
                        // Keep focus in the search box so the click lands before blur hides the list.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          addLine(p);
                          searchRef.current?.focus();
                        }}
                        className="w-full text-left px-3 py-2 text-sm flex justify-between gap-2 transition-colors"
                        style={{ color: 'var(--foreground)', background: k === hover ? 'var(--surface)' : undefined }}
                      >
                        <span className="font-medium">{cap(p.productName)}</span>
                        <span className="text-xs tabular-nums" style={{ color: 'var(--muted)' }}>
                          {t.restock.inStock(p.totalAvailable)} · {fmt(parseFloat(p.restockBase!.sellingPrice))}
                        </span>
                      </Button>
                    ))
                  )}
                </div>
              )}
            </div>
          </Field>
          {restockable.length > 0 && (
            <label className="mt-2 flex items-center gap-2 cursor-pointer select-none">
              <Switch checked={browseOpen} onChange={setBrowseOpen} />
              <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
                {t.restock.browseAll}
              </span>
            </label>
          )}

          {/* Lines */}
          <div className="space-y-4 mt-4">
            {lines.map((l, i) => {
              const r = resolved[i];
              const product = byName.get(l.productName);
              if (!r || !product) return null;
              const loss = r.next !== null && r.next.pieceSelling <= r.next.pieceCost;
              return (
                <div key={l.productName} className="rounded-xl border p-3 space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold" style={{ color: 'var(--foreground)' }}>{cap(l.productName)}</div>
                      <div className="text-xs" style={{ color: 'var(--muted)' }}>
                        {product.category ?? '—'} · {t.restock.inStock(product.totalAvailable)}
                        {r.ppc ? ` · ${t.restock.perCarton(r.ppc)}` : ''}
                      </div>
                    </div>
                    <Button variant="link" type="button" onClick={() => removeLine(i)} className="text-xs" tone="danger">
                      ✕ {t.addProduct.removeItem}
                    </Button>
                  </div>

                  {/* Current prices */}
                  <div className="rounded-lg p-2.5 text-xs space-y-1" style={{ background: 'var(--card)' }}>
                    <div className="font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{t.restock.currentPrices}</div>
                    {r.old.cartonCost !== null && <Row label={t.restock.buyingCarton} value={fmt(r.old.cartonCost)} />}
                    <Row label={t.restock.buyingPiece} value={fmt(r.old.pieceCost)} />
                    <Row label={t.restock.sellingPiece} value={fmt(r.old.pieceSelling)} strong />
                    <Row
                      label={r.old.derived ? t.restock.marginEstimated : t.restock.percents}
                      value={percentLabel(r.old.percents, t)}
                    />
                  </div>

                  {/* Quantity */}
                  <div className={`grid gap-3 ${r.ppc ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    {r.ppc ? (
                      <Field label={t.restock.cartons}>
                        <input value={l.cartons} onChange={(e) => updateLine(i, { cartons: e.target.value })} type="number" min="0" placeholder="0" className="input" />
                      </Field>
                    ) : null}
                    <Field label={r.ppc ? t.restock.extraPieces : t.restock.pieces}>
                      <input value={l.pieces} onChange={(e) => updateLine(i, { pieces: e.target.value })} type="number" min="0" placeholder="0" className="input" />
                    </Field>
                  </div>
                  <div className="text-xs flex justify-between" style={{ color: 'var(--muted)' }}>
                    <span>{t.restock.totalPieces}</span>
                    <span className="font-semibold tabular-nums" style={{ color: 'var(--foreground)' }}>{r.qty}</span>
                  </div>

                  {/* Change price toggle — owner only */}
                  {isOwner && (
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <Switch checked={l.changePrice} onChange={(v) => togglePrice(i, v)} />
                      <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
                        {t.restock.changePrice}
                      </span>
                    </label>
                  )}
                  {!l.changePrice && (
                    <p className="text-xs" style={{ color: 'var(--muted)' }}>{t.restock.keepPricesHint}</p>
                  )}

                  {l.changePrice && r.next && (
                    <div className="space-y-3">
                      <Field label={r.ppc ? t.restock.newBuyingCarton : t.restock.newBuyingPiece}>
                        <div className="relative">
                          <input
                            value={l.newCost}
                            onChange={(e) => updateLine(i, { newCost: e.target.value })}
                            type="number"
                            min="0"
                            step="0.01"
                            className="input"
                            style={{ paddingRight: '36px' }}
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold" style={{ color: isFC ? 'var(--warning)' : 'var(--primary)' }}>
                            {isFC ? 'fc' : '$'}
                          </span>
                        </div>
                      </Field>
                      <PercentSlider mode="manual" label={t.addProduct.markup} value={l.markup} onChange={(v) => updateLine(i, { markup: v })} />
                      <ToggleSlider
                        mode="manual"
                        label={t.addProduct.tax}
                        toggleLabel={t.addProduct.includeTax}
                        enabled={l.taxEnabled}
                        onToggle={(v) => updateLine(i, { taxEnabled: v })}
                        value={l.taxPercent}
                        onChange={(v) => updateLine(i, { taxPercent: v })}
                      />
                      <ToggleSlider
                        mode="manual"
                        label={t.addProduct.transport}
                        toggleLabel={t.addProduct.includeTransport}
                        enabled={l.transportEnabled}
                        onToggle={(v) => updateLine(i, { transportEnabled: v })}
                        value={l.transportPercent}
                        onChange={(v) => updateLine(i, { transportPercent: v })}
                      />

                      {/* Old vs new */}
                      <table className="w-full text-xs tabular-nums">
                        <thead>
                          <tr style={{ color: 'var(--muted)' }}>
                            <th className="text-left font-semibold pb-1" />
                            <th className="text-right font-semibold pb-1">{t.restock.old}</th>
                            <th className="text-right font-semibold pb-1">{t.restock.new}</th>
                          </tr>
                        </thead>
                        <tbody style={{ color: 'var(--foreground)' }}>
                          {r.old.cartonCost !== null && r.next.cartonCost !== null && (
                            <CompareRow label={t.restock.buyingCarton} old={fmt(r.old.cartonCost)} next={fmt(r.next.cartonCost)} />
                          )}
                          <CompareRow label={t.restock.buyingPiece} old={fmt(r.old.pieceCost)} next={fmt(r.next.pieceCost)} />
                          <CompareRow label={t.restock.sellingPiece} old={fmt(r.old.pieceSelling)} next={fmt(r.next.pieceSelling)} strong />
                          <CompareRow label={t.restock.totalPercent} old={`${totalPercent(r.old.percents)}%`} next={`${totalPercent(r.next.percents)}%`} />
                        </tbody>
                      </table>
                      {loss && (
                        <p className="text-xs font-medium" style={{ color: 'var(--danger)' }}>{t.restock.lossWarning}</p>
                      )}
                      <p className="text-xs" style={{ color: 'var(--muted)' }}>{t.restock.appliesToOldStock}</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {confirming && (
            <div className="mt-4 rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--warning)', background: 'var(--warning-light)', color: 'var(--foreground)' }}>
              <p className="font-semibold mb-1">{t.restock.confirmTitle}</p>
              <p>{t.restock.confirmBody(changing.map((l) => cap(l.productName)).join(', '))}</p>
            </div>
          )}
          {error && <p className="mt-3 text-sm" style={{ color: 'var(--danger)' }}>{error}</p>}
        </div>

        <div className="px-6 py-4 border-t flex gap-2" style={{ borderColor: 'var(--border)' }}>
          <Button variant="secondary" onClick={close} className="flex-1">{t.common.cancel}</Button>
          <Button variant="primary" onClick={submit} disabled={mutation.isPending || !canSubmit} className="flex-1">
            {mutation.isPending
              ? t.restock.submitting
              : confirming
                ? t.restock.confirmApply
                : changing.length > 0
                  ? t.restock.submitWithPrices
                  : t.restock.submit(lines.length)}
          </Button>
        </div>
      </div>
      {browsePopup}
    </div>
  );
}

function percentLabel(p: Percents, t: ReturnType<typeof useT>): string {
  const parts = [`${t.addProduct.markup} ${p.markup}%`];
  if (p.tax > 0) parts.push(`${t.addProduct.tax} ${p.tax}%`);
  if (p.transport > 0) parts.push(`${t.addProduct.transport} ${p.transport}%`);
  return parts.join(' · ');
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-2">
      <span style={{ color: 'var(--muted)' }}>{label}</span>
      <span className="tabular-nums text-right" style={{ color: 'var(--foreground)', fontWeight: strong ? 600 : 400 }}>{value}</span>
    </div>
  );
}

function CompareRow({ label, old, next, strong }: { label: string; old: string; next: string; strong?: boolean }) {
  const changed = old !== next;
  return (
    <tr>
      <td className="py-0.5" style={{ color: 'var(--muted)' }}>{label}</td>
      <td className="py-0.5 text-right" style={{ color: 'var(--muted)', textDecoration: changed ? 'line-through' : undefined }}>{old}</td>
      <td className="py-0.5 text-right" style={{ fontWeight: strong || changed ? 600 : 400, color: changed ? 'var(--primary)' : 'var(--foreground)' }}>{next}</td>
    </tr>
  );
}
