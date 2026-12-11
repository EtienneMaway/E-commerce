'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { branchTransfersApi, currencyApi, custodyApi, inventoryApi, quantityDiscountsApi } from '../../../lib/api';
import { Switch } from '../../../components/ui/Switch';
import { givePercent } from '../../../lib/give-discount';
import { useFormatCurrency } from '../../../lib/currency';
import { useCurrencyStore } from '../../../store/currency.store';
import GivenPriceField, { NO_GIVEN_EDIT, editedPieceUsd, type GivenPriceEdit } from './GivenPriceField';
import { QK } from '../../../lib/query-keys';
import { getErrorMessage } from '../../../lib/utils';
import { useToast } from '../../../components/ui/Toast';
import { useT } from '../../../lib/i18n';
import ProductPickerPopup from './ProductPickerPopup';
import {
  emptyPick,
  fromProductList,
  fromVolumeLines,
  hasCartons,
  looseCount,
  maxCartons,
  maxWholePieces,
  resolvePick,
  splitCartons,
  type PickIssue,
  type PickProduct,
  type PickState,
} from '../../../lib/transfer-pick';
import { Button } from '../../../components/ui/Button';
import { LoosePiecesPopup } from '../../../components/forms/LoosePiecesPopup';

interface Props {
  /** True for the owner (sends off the unassigned shelf); false for the custodian (their volume). */
  isOwner: boolean;
  onClose: () => void;
}

type T = ReturnType<typeof useT>;

function issueText(t: T, issue: PickIssue): string {
  const b = t.branchTransfers;
  switch (issue.kind) {
    case 'empty':
      return issue.size ? b.issueEmptySize(issue.size) : b.issueEmpty;
    case 'noSizes':
      return b.issueNoSizes;
    case 'tooManyPieces':
      return issue.size ? b.issueTooManyPiecesSize(issue.size, issue.max) : b.issueTooManyPieces(issue.max);
    case 'tooManyCartons':
      return b.issueTooManyCartons(issue.max);
    case 'tooManyCombined':
      return b.issueTooManyCombined(issue.size, issue.max);
  }
}

/** Just the cost fields of /inventory/products the given-price default needs. */
interface CostProduct {
  productName: string;
  latestUnitCost?: string;
  restockBase?: { unitCost: string } | null;
  variants?: { unitCost?: string; available: number }[];
}

/**
 * Buying price per piece a first send would default to (the server works out
 * the exact weighted figure from the lots it draws). Sized products: average
 * over sizes weighted by stock.
 */
function costEstimateOf(p: CostProduct | undefined): number | null {
  if (!p) return null;
  if (p.variants?.length) {
    let qty = 0;
    let cost = 0;
    for (const v of p.variants) {
      const c = parseFloat(v.unitCost ?? '');
      if (!Number.isFinite(c) || v.available <= 0) continue;
      qty += v.available;
      cost += c * v.available;
    }
    return qty > 0 ? cost / qty : null;
  }
  const c = parseFloat(p.restockBase?.unitCost ?? p.latestUnitCost ?? '');
  return Number.isFinite(c) && c > 0 ? c : null;
}


/** Digits only — quantity fields never take signs or decimals. */
const digits = (v: string): string => v.replace(/[^0-9]/g, '');

export default function SendTransferDialog({ isOwner, onClose }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [toShopId, setToShopId] = useState('');
  /** Ticked products in the order they were ticked, with their quantities. */
  const [picks, setPicks] = useState<{ key: string; state: PickState }[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** The product whose loose-pieces popup is open. */
  const [looseKey, setLooseKey] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  /** Empty-quantity errors only show once they tried to send; over-stock errors show at once. */
  const [tried, setTried] = useState(false);
  /** Per product: the owner's "change price" toggle and typed new given price. */
  const [priceEdits, setPriceEdits] = useState<Record<string, GivenPriceEdit>>({});
  const formatCurrency = useFormatCurrency();
  const isFC = useCurrencyStore((st) => st.displayCurrency) === 'FC';

  const { data: rateData } = useQuery({
    queryKey: QK.exchangeRate,
    queryFn: currencyApi.getRate,
    staleTime: 5 * 60_000,
  });
  // Branch-to-branch money converts at the System Rate (nothing is exchanged).
  const systemRate = parseFloat(rateData?.usdToFcRate ?? '') || 0;
  const entryFC = isFC && systemRate > 0;
  const toUsd = (typed: string): number => {
    const n = parseFloat(typed) || 0;
    return entryFC ? n / systemRate : n;
  };
  // FC keeps 2 decimals so a per-piece FC price isn't rounded to a whole franc.
  const toEntry = (usd: number): string => String(Number((entryFC ? usd * systemRate : usd).toFixed(entryFC ? 2 : 4)));

  const { data: givenPrices } = useQuery({
    queryKey: QK.branchGivenPrices(toShopId),
    queryFn: () => branchTransfersApi.givenPrices(toShopId),
    enabled: !!toShopId,
  });
  const rememberedOf = useMemo(
    () => new Map((givenPrices ?? []).map((g) => [g.productName, g.unitPrice])),
    [givenPrices],
  );

  const { data: destinations } = useQuery({
    queryKey: QK.branchDestinations,
    queryFn: branchTransfersApi.destinations,
  });

  // The owner sends off the branch's shelf; a custodian sends out of the
  // volume they are in charge of, which is exactly what the API draws from.
  const { data: products, isLoading: productsLoading } = useQuery({
    queryKey: QK.inventoryProducts,
    queryFn: inventoryApi.listProducts,
    enabled: isOwner,
  });
  const { data: mine, isLoading: mineLoading } = useQuery({
    queryKey: QK.custodyMine,
    queryFn: custodyApi.mine,
    enabled: !isOwner,
  });

  const catalog = useMemo(
    (): PickProduct[] => (isOwner ? fromProductList(products ?? []) : fromVolumeLines(mine?.lines ?? [])),
    [isOwner, mine, products],
  );
  const byKey = useMemo(() => new Map(catalog.map((p) => [p.key, p])), [catalog]);
  const costOf = useMemo(
    () => new Map(((products ?? []) as CostProduct[]).map((p) => [p.productName, costEstimateOf(p)])),
    [products],
  );
  /** USD per piece this product will be given at: typed, else remembered, else cost estimate. */
  const priceOf = (name: string): number | null => {
    const e = priceEdits[name];
    if (e?.on) return editedPieceUsd(e, costOf.get(name) ?? null, toUsd);
    const r = rememberedOf.get(name);
    return r != null ? parseFloat(r) : (costOf.get(name) ?? null);
  };

  // Products that left the stock list (sold meanwhile) drop out of the selection.
  const rows = picks
    .map((pk) => ({ ...pk, product: byKey.get(pk.key) }))
    .filter((r): r is typeof r & { product: PickProduct } => !!r.product)
    .map((r) => ({ ...r, resolved: resolvePick(r.product, r.state) }));
  const totalUnits = rows.reduce((n, r) => n + r.resolved.units, 0);
  const totalOwed = rows.every((r) => priceOf(r.product.productName) != null)
    ? rows.reduce((n, r) => n + (priceOf(r.product.productName) ?? 0) * r.resolved.units, 0)
    : null;
  // The owner's quantity discount: each line gets the tier its own quantity
  // reaches (preview of the API's rule; the remembered price stays undiscounted).
  const { data: discountTiers } = useQuery({
    queryKey: QK.quantityDiscounts,
    queryFn: quantityDiscountsApi.get,
    enabled: isOwner,
    staleTime: 60_000,
  });
  const [applyDiscount, setApplyDiscount] = useState(false);
  const discountOn = isOwner && applyDiscount && !!discountTiers?.enabled;
  const linePpc = (product: PickProduct, variantId?: string): number =>
    variantId ? product.sizes.find((z) => z.variantId === variantId)?.piecesPerCarton ?? 0 : product.piecesPerCarton;
  const totalDiscount =
    discountOn && totalOwed != null
      ? rows.reduce((n, r) => {
          const price = priceOf(r.product.productName) ?? 0;
          return (
            n +
            r.resolved.items.reduce(
              (m, it) =>
                m + (price * it.quantity * givePercent(it.quantity, linePpc(r.product, it.variantId), discountTiers)) / 100,
              0,
            )
          );
        }, 0)
      : 0;
  const toName = destinations?.find((d) => d.shopId === toShopId)?.name ?? '';
  const picked = new Set(picks.map((p) => p.key));

  /** Apply the popup's selection: keep typed quantities of products still picked. */
  const applyPicker = (keys: string[]): void => {
    setPicks((ps) => {
      const keep = ps.filter((p) => keys.includes(p.key));
      const added = keys.filter((k) => !ps.some((p) => p.key === k)).map((key) => ({ key, state: emptyPick() }));
      return [...keep, ...added];
    });
    setPickerOpen(false);
    if (error) setError('');
  };

  const toggle = (key: string): void => {
    setPicks((ps) => (ps.some((p) => p.key === key) ? ps.filter((p) => p.key !== key) : [...ps, { key, state: emptyPick() }]));
    if (error) setError('');
  };
  const patch = (key: string, next: Partial<PickState>): void => {
    setPicks((ps) => ps.map((p) => (p.key === key ? { ...p, state: { ...p.state, ...next } } : p)));
    if (error) setError('');
  };

  const send = useMutation({
    mutationFn: () =>
      branchTransfersApi.send({
        toShopId,
        items: rows.flatMap((r) => {
          const e = priceEdits[r.product.productName];
          // Untoggled → no price sent: the server gives at the remembered price
          // (or the buying price the first time) and remembers it again.
          const typed = e?.on ? editedPieceUsd(e, costOf.get(r.product.productName) ?? null, toUsd) : null;
          const givenPrice = typed != null && typed > 0 ? typed.toFixed(4) : undefined;
          return r.resolved.items.map((it) => (givenPrice ? { ...it, givenPrice } : it));
        }),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(discountOn ? { applyQuantityDiscount: true } : {}),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.branchTransfersAll });
      qc.invalidateQueries({ queryKey: QK.inventoryProducts });
      qc.invalidateQueries({ queryKey: QK.custodyMine });
      qc.invalidateQueries({ queryKey: ['inventory'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast({ variant: 'success', title: t.branchTransfers.toastSentTitle, description: t.branchTransfers.toastSentBody(toName) });
      onClose();
    },
    onError: (e) => setError(getErrorMessage(e)),
  });

  const submit = (): void => {
    setTried(true);
    if (!toShopId) return setError(t.branchTransfers.errDestination);
    if (rows.length === 0) return setError(t.branchTransfers.errLines);
    if (rows.some((r) => r.resolved.issue)) return setError(t.branchTransfers.errFix);
    if (rows.some((r) => {
      const e = priceEdits[r.product.productName];
      if (!e?.on) return false;
      const v = editedPieceUsd(e, costOf.get(r.product.productName) ?? null, toUsd);
      return v == null || v <= 0;
    })) {
      return setError(t.branchTransfers.errGivenPrice);
    }
    setError('');
    send.mutate();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full sm:max-w-2xl rounded-t-2xl sm:rounded-2xl p-6 shadow-xl overflow-y-auto border"
        style={{ background: 'var(--card)', borderColor: 'rgba(127,127,127,0.2)', maxHeight: '92vh' }}
      >
        <h2 className="text-base font-bold" style={{ color: 'var(--foreground)' }}>
          {t.branchTransfers.sendTitle}
        </h2>
        <p className="text-xs mt-1 mb-5" style={{ color: 'var(--muted)' }}>
          {t.branchTransfers.sendSub}
          {!isOwner && <> {t.branchTransfers.sendFromVolume}</>}
        </p>

        <div className="space-y-5">
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--foreground)' }}>
              {t.branchTransfers.destination}
            </label>
            {destinations && destinations.length === 0 ? (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>
                {t.branchTransfers.noDestinations}
              </p>
            ) : (
              <select
                className="input"
                value={toShopId}
                onChange={(e) => {
                  setToShopId(e.target.value);
                  // Prices are per destination — start over from that branch's defaults.
                  setPriceEdits({});
                  if (error) setError('');
                }}
              >
                <option value="">{t.branchTransfers.pickDestination}</option>
                {(destinations ?? []).map((d) => (
                  <option key={d.shopId} value={d.shopId}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* ── Product chooser: opens a searchable, paged popup ─────── */}
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--foreground)' }}>
              {t.branchTransfers.pickProducts}
            </label>
            <Button variant="plain"
              type="button"
              className="input w-full text-left flex items-center justify-between gap-2"
              style={picks.length ? { borderColor: 'var(--primary)' } : undefined}
              onClick={() => setPickerOpen(true)}
            >
              <span style={{ color: picks.length ? 'var(--foreground)' : 'var(--muted)' }}>
                {picks.length ? t.branchTransfers.changeSelection(picks.length) : t.branchTransfers.chooseProducts}
              </span>
              <span aria-hidden style={{ color: 'var(--muted)' }}>
                ▸
              </span>
            </Button>
            {tried && picks.length === 0 && (
              <p className="text-[11px] mt-1 font-semibold" style={{ color: 'var(--danger)' }}>
                {t.branchTransfers.errLines}
              </p>
            )}
          </div>

          {/* ── One card per ticked product ───────────────────────────── */}
          {rows.length > 0 && (
            <div className="space-y-3">
              {rows.map(({ key, product: p, state: s, resolved }) => {
                const issue = resolved.issue;
                // Over-stock shows at once; a missing quantity only after "Send".
                const show = issue && (tried || (issue.kind !== 'empty' && issue.kind !== 'noSizes'));
                return (
                  <div
                    key={key}
                    className="rounded-xl border p-4"
                    style={{ borderColor: show ? 'var(--danger)' : 'var(--border)', background: 'var(--background)' }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold capitalize" style={{ color: 'var(--foreground)' }}>
                          {p.productName}
                        </p>
                        <ProductHint t={t} p={p} />
                      </div>
                      <Button variant="ghost"
                        type="button"
                        className="text-xs"
                        onClick={() => toggle(key)}
                        aria-label={t.branchTransfers.removeLine}
                      >
                        ✕
                      </Button>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-3">
                      {hasCartons(p) && (
                        <div>
                          <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--foreground-secondary)' }}>
                            {t.branchTransfers.cartons}
                          </label>
                          <input
                            inputMode="numeric"
                            className="input tabular-nums"
                            placeholder="0"
                            value={s.cartons}
                            onChange={(e) => patch(key, { cartons: digits(e.target.value) })}
                          />
                          {p.kind === 'group' && (
                            <Button variant="link" type="button" className="text-xs mt-0.5" onClick={() => setLooseKey(key)}>
                              {looseCount(s) > 0 ? t.loosePieces.edit : `+ ${t.loosePieces.add.toLowerCase()}`}
                            </Button>
                          )}
                        </div>
                      )}
                      <div className={hasCartons(p) ? '' : 'col-span-2 sm:col-span-1'}>
                        <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--foreground-secondary)' }}>
                          {p.kind === 'group' ? t.branchTransfers.piecesEachSize : t.branchTransfers.pieces}
                        </label>
                        <input
                          inputMode="numeric"
                          className="input tabular-nums"
                          placeholder="0"
                          value={s.pieces}
                          onChange={(e) => patch(key, { pieces: digits(e.target.value) })}
                        />
                        {p.kind === 'group' && !hasCartons(p) && (
                          <Button variant="link" type="button" className="text-xs mt-0.5" onClick={() => setLooseKey(key)}>
                            {looseCount(s) > 0 ? t.loosePieces.edit : `+ ${t.loosePieces.add.toLowerCase()}`}
                          </Button>
                        )}
                      </div>
                    </div>

                    {/* Only the sizes chosen as loose pieces */}
                    {p.kind === 'group' && looseCount(s) > 0 && (
                      <div className="rounded-lg px-3 py-2 text-xs mt-2" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
                        <div className="font-semibold mb-0.5" style={{ color: 'var(--foreground)' }}>{t.loosePieces.summary}</div>
                        {p.sizes
                          .filter((z) => (s.loose[z.variantId] ?? 0) > 0)
                          .map((z) => (
                            <div key={z.variantId} className="flex justify-between py-0.5">
                              <span className="capitalize" style={{ color: 'var(--foreground)' }}>{z.label}</span>
                              <span className="tabular-nums" style={{ color: 'var(--muted)' }}>{s.loose[z.variantId]} pcs</span>
                            </div>
                          ))}
                        <div className="flex gap-3 pt-1 mt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                          <Button variant="link" className="text-xs" onClick={() => setLooseKey(key)}>{t.loosePieces.edit}</Button>
                          <Button variant="link" className="text-xs" onClick={() => patch(key, { loose: {} })}>{t.loosePieces.clear}</Button>
                        </div>
                      </div>
                    )}

                    {/* What will actually leave */}
                    {!issue && resolved.units > 0 && (
                      <p className="text-[11px] mt-2 tabular-nums" style={{ color: 'var(--primary)' }}>
                        {t.branchTransfers.willSend(resolved.units)}
                      </p>
                    )}
                    {show && issue && (
                      <p className="text-[11px] mt-2 font-semibold" style={{ color: 'var(--danger)' }}>
                        {issueText(t, issue)}
                      </p>
                    )}

                    <GivenPriceField
                      remembered={rememberedOf.get(p.productName) ?? null}
                      costEstimate={costOf.get(p.productName) ?? null}
                      piecesPerCarton={p.kind === 'simple' ? p.piecesPerCarton : 0}
                      units={issue ? 0 : resolved.units}
                      canChange={isOwner}
                      branchName={toShopId ? toName : ''}
                      edit={priceEdits[p.productName] ?? NO_GIVEN_EDIT}
                      onEdit={(next) => setPriceEdits((m) => ({ ...m, [p.productName]: next }))}
                      fmt={(usd) => formatCurrency(usd)}
                      isFC={entryFC}
                      toUsd={toUsd}
                      toEntry={toEntry}
                    />
                  </div>
                );
              })}
              {isOwner && discountTiers?.enabled && (
                <div className="rounded-xl border px-3 py-2.5 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
                  <div>
                    <div className="text-sm font-medium" style={{ color: 'var(--foreground)' }}>{t.giveDiscount.toggle}</div>
                    <div className="text-xs" style={{ color: 'var(--muted)' }}>
                      {t.giveDiscount.hint(
                        Number(discountTiers.halfDozenPercent),
                        Number(discountTiers.dozenPercent),
                        Number(discountTiers.cartonPercent),
                      )}
                    </div>
                  </div>
                  <Switch checked={applyDiscount} onChange={setApplyDiscount} />
                </div>
              )}
              {totalUnits > 0 && (
                <p className="text-xs text-right" style={{ color: 'var(--muted)' }}>
                  {t.branchTransfers.totalUnits(totalUnits)}
                  {totalDiscount > 0 && (
                    <>
                      {' · '}
                      <span style={{ color: 'var(--success)' }}>
                        {t.giveDiscount.discountLine} − {formatCurrency(totalDiscount)}
                      </span>
                    </>
                  )}
                  {toShopId && totalOwed != null && (
                    <> · {t.branchTransfers.givenTotalOwes(toName, formatCurrency(totalOwed - totalDiscount))}</>
                  )}
                </p>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--foreground)' }}>
              {t.branchTransfers.note}
            </label>
            <input
              className="input"
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t.branchTransfers.notePlaceholder}
            />
          </div>

          {error && (
            <p className="text-xs rounded-lg px-3 py-2" style={{ background: 'var(--danger-light)', color: 'var(--danger)' }}>
              {error}
            </p>
          )}

          <div className="flex gap-2 pt-1">
            <Button variant="secondary" onClick={onClose} className="flex-1">
              {t.common.cancel}
            </Button>
            <Button variant="primary" onClick={submit} disabled={send.isPending} className="flex-1">
              {send.isPending ? t.branchTransfers.sending : t.branchTransfers.sendSubmit}
            </Button>
          </div>
        </div>
      </div>
      {looseKey &&
        (() => {
          const row = rows.find((r) => r.key === looseKey);
          if (!row || row.product.kind !== 'group') return null;
          const st = row.state;
          const c = parseInt(st.cartons, 10) || 0;
          const n = parseInt(st.pieces, 10) || 0;
          const price = priceOf(row.product.productName);
          return (
            <LoosePiecesPopup
              productName={row.product.productName}
              sizes={row.product.sizes.map((z) => ({
                variantId: z.variantId,
                label: z.label,
                inStock: z.available,
                // What's left of the size after the cartons and "each size" pieces.
                left: Math.max(0, z.available - c * z.piecesPerCarton - n),
                price: price != null ? formatCurrency(price) : '—',
              }))}
              initial={st.loose}
              onDone={(loose) => {
                patch(looseKey, { loose });
                setLooseKey(null);
              }}
              onClose={() => setLooseKey(null)}
            />
          );
        })()}
      {pickerOpen && (
        <ProductPickerPopup
          catalog={catalog}
          loading={isOwner ? productsLoading : mineLoading}
          selected={picked}
          onDone={applyPicker}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}

/** The availability hint under a product's name. */
function ProductHint({ t, p }: { t: T; p: PickProduct }) {
  const b = t.branchTransfers;
  if (p.kind === 'simple') {
    const asCartons = splitCartons(p.available, p.piecesPerCarton);
    return (
      <p className="text-[11px] mt-0.5 tabular-nums" style={{ color: 'var(--muted)' }}>
        {b.availPieces(p.available)}
        {asCartons && ` ${b.availAsCartons(asCartons.cartons, asCartons.rest)} · ${b.perCarton(p.piecesPerCarton)}`}
      </p>
    );
  }
  const cartons = maxCartons(p);
  return (
    <div className="mt-1">
      <div className="flex flex-wrap gap-1">
        {p.sizes.map((z) => (
          <span
            key={z.variantId}
            className="text-[11px] px-1.5 py-0.5 rounded tabular-nums"
            style={{ background: 'var(--surface)', color: 'var(--foreground-secondary)' }}
          >
            {z.label} {z.available}
            {z.piecesPerCarton > 0 && <span style={{ color: 'var(--muted)' }}> ({z.piecesPerCarton}/ctn)</span>}
          </span>
        ))}
      </div>
      <p className="text-[11px] mt-1" style={{ color: 'var(--muted)' }}>
        {b.wholeHint(maxWholePieces(p))}
        {hasCartons(p) && ` · ${b.wholeCartonHint(cartons)}`}
      </p>
    </div>
  );
}
