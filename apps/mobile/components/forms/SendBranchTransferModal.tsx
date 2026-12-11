import { useMemo, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, TextInput, Pressable } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { branchTransfersApi, custodyApi, inventoryApi, quantityDiscountsApi, type ProductSummary } from '../../lib/api';
import { givePercent } from '../../lib/give-discount';
import { useExchangeRate, useFormatCurrency } from '../../lib/currency';
import { QK } from '../../lib/query-keys';
import { Button } from '../ui/Button';
import { getErrorMessage } from '../../lib/utils';
import { useT } from '../../lib/i18n';
import { useBrand } from '../../lib/theme';
import { showAlert } from '../../lib/alert';
import { FormModal } from '../ui/FormModal';
import { Icon } from '../ui/Icon';
import { Toggle } from '../ui/Toggle';
import { ProductPickerSheet } from './ProductPickerSheet';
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
} from '../../lib/transfer-pick';

interface Props {
  visible: boolean;
  /** Owner sends off the unassigned shelf; a custodian sends out of their own volume. */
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

const digits = (v: string): string => v.replace(/[^0-9]/g, '');

/**
 * Owner's "Change price" state for one product — the same two ways to set a
 * price as the give-to-mini form. Typed amounts are FC.
 */
interface GivenEdit {
  on: boolean;
  mode: 'manual' | 'pct';
  /** FC per piece (manual). */
  piece: string;
  /** FC per carton (manual, products with cartons). */
  carton: string;
  /** Markup over the buying price, % (pct). */
  markup: string;
}
const NO_EDIT: GivenEdit = { on: false, mode: 'manual', piece: '', carton: '', markup: '' };

/** Decimal input → number; accepts a comma, which some Android keyboards type. */
const decimal = (v: string): number => parseFloat(v.replace(',', '.')) || 0;

/** USD per piece an open edit resolves to; null when % has no buying price to work from. */
function editedPieceUsd(edit: GivenEdit, costUsd: number | null, rate: number): number | null {
  if (edit.mode === 'pct') return costUsd == null ? null : costUsd * (1 + decimal(edit.markup) / 100);
  return decimal(edit.piece) / rate;
}

/**
 * Buying price per piece a first send would default to (the server works out
 * the exact weighted figure from the lots it draws). Sized: average over sizes
 * weighted by stock.
 */
function costEstimateOf(p: ProductSummary | undefined): number | null {
  if (!p) return null;
  if (p.variants?.length) {
    let qty = 0;
    let cost = 0;
    for (const v of p.variants) {
      const c = parseFloat(v.unitCost);
      if (!Number.isFinite(c) || v.available <= 0) continue;
      qty += v.available;
      cost += c * v.available;
    }
    return qty > 0 ? cost / qty : null;
  }
  const c = parseFloat(p.restockBase?.unitCost ?? p.latestUnitCost);
  return Number.isFinite(c) && c > 0 ? c : null;
}

export function SendBranchTransferModal({ visible, isOwner, onClose }: Props) {
  const t = useT();
  const brand = useBrand();
  const qc = useQueryClient();
  const [toShopId, setToShopId] = useState('');
  const [picks, setPicks] = useState<{ key: string; state: PickState }[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** The product whose loose-pieces panel is open. */
  const [looseKey, setLooseKey] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [priceEdits, setPriceEdits] = useState<Record<string, GivenEdit>>({});
  const fmt = useFormatCurrency();
  // Branch-to-branch money converts at the System Rate (nothing is exchanged).
  const rate = parseFloat(useExchangeRate()) || 1;

  const { data: givenPrices } = useQuery({
    queryKey: QK.branchGivenPrices(toShopId),
    queryFn: () => branchTransfersApi.givenPrices(toShopId),
    enabled: visible && !!toShopId,
  });
  const rememberedOf = useMemo(
    () => new Map((givenPrices ?? []).map((g) => [g.productName, parseFloat(g.unitPrice)])),
    [givenPrices],
  );

  const { data: destinations } = useQuery({
    queryKey: QK.branchDestinations,
    queryFn: branchTransfersApi.destinations,
    enabled: visible,
  });
  const { data: products, isLoading: productsLoading } = useQuery({
    queryKey: QK.inventoryProducts,
    queryFn: inventoryApi.listProducts,
    enabled: visible && isOwner,
  });
  const { data: mine, isLoading: mineLoading } = useQuery({
    queryKey: QK.custodyMine,
    queryFn: custodyApi.mine,
    enabled: visible && !isOwner,
  });

  const catalog = useMemo(
    (): PickProduct[] => (isOwner ? fromProductList(products ?? []) : fromVolumeLines(mine?.lines ?? [])),
    [isOwner, mine, products],
  );
  const byKey = useMemo(() => new Map(catalog.map((p) => [p.key, p])), [catalog]);
  const costOf = useMemo(
    () => new Map((products ?? []).map((p) => [p.productName, costEstimateOf(p)])),
    [products],
  );
  /** USD per piece this product will be given at: typed, else remembered, else cost estimate. */
  const priceOf = (name: string): number | null => {
    const e = priceEdits[name];
    if (e?.on) return editedPieceUsd(e, costOf.get(name) ?? null, rate);
    return rememberedOf.get(name) ?? costOf.get(name) ?? null;
  };
  const rows = picks
    .map((pk) => ({ ...pk, product: byKey.get(pk.key) }))
    .filter((r): r is typeof r & { product: PickProduct } => !!r.product)
    .map((r) => ({ ...r, resolved: resolvePick(r.product, r.state) }));
  const totalUnits = rows.reduce((n, r) => n + r.resolved.units, 0);
  const picked = new Set(picks.map((p) => p.key));

  // The owner's quantity discount: each line gets the tier its own quantity
  // reaches (preview of the API's rule; the remembered price stays undiscounted).
  const { data: discountTiers } = useQuery({
    queryKey: QK.quantityDiscounts,
    queryFn: quantityDiscountsApi.get,
    enabled: visible && isOwner,
    staleTime: 60_000,
  });
  const [applyDiscount, setApplyDiscount] = useState(false);
  const discountOn = isOwner && applyDiscount && !!discountTiers?.enabled;
  const linePpc = (product: PickProduct, variantId?: string): number =>
    variantId ? product.sizes.find((z) => z.variantId === variantId)?.piecesPerCarton ?? 0 : product.piecesPerCarton;
  const totalDiscount = discountOn
    ? rows.reduce((n, r) => {
        const price = priceOf(r.product.productName) ?? 0;
        return (
          n +
          r.resolved.items.reduce(
            (m, it) => m + (price * it.quantity * givePercent(it.quantity, linePpc(r.product, it.variantId), discountTiers)) / 100,
            0,
          )
        );
      }, 0)
    : 0;

  /** Apply the sheet's selection: keep typed quantities of products still picked. */
  const applyPicker = (keys: string[]): void => {
    setPicks((ps) => {
      const keep = ps.filter((p) => keys.includes(p.key));
      const added = keys.filter((k) => !ps.some((p) => p.key === k)).map((key) => ({ key, state: emptyPick() }));
      return [...keep, ...added];
    });
    setPickerOpen(false);
  };
  const toName = destinations?.find((d) => d.shopId === toShopId)?.name ?? '';

  const toggle = (key: string): void =>
    setPicks((ps) => (ps.some((p) => p.key === key) ? ps.filter((p) => p.key !== key) : [...ps, { key, state: emptyPick() }]));
  const patch = (key: string, next: Partial<PickState>): void =>
    setPicks((ps) => ps.map((p) => (p.key === key ? { ...p, state: { ...p.state, ...next } } : p)));

  const reset = (): void => {
    setToShopId('');
    setPicks([]);
    setPickerOpen(false);
    setNote('');
    setTried(false);
    setPriceEdits({});
  };

  const send = useMutation({
    mutationFn: () =>
      branchTransfersApi.send({
        toShopId,
        items: rows.flatMap((r) => {
          const e = priceEdits[r.product.productName];
          // Untoggled → no price sent: the server gives at the remembered price
          // (or the buying price the first time) and remembers it again.
          const typed = e?.on ? editedPieceUsd(e, costOf.get(r.product.productName) ?? null, rate) : null;
          const givenPrice = typed != null && typed > 0 ? typed.toFixed(4) : undefined;
          return r.resolved.items.map((it) => (givenPrice ? { ...it, givenPrice } : it));
        }),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(discountOn ? { applyQuantityDiscount: true } : {}),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.branchTransfersAll });
      qc.invalidateQueries({ queryKey: ['inventory'] });
      qc.invalidateQueries({ queryKey: ['custody'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      showAlert(t.branchTransfers.sentTitle, t.branchTransfers.sentBody(toName));
      reset();
      onClose();
    },
    onError: (e) => showAlert(t.branchTransfers.actionFailed, getErrorMessage(e)),
  });

  const submit = (): void => {
    setTried(true);
    if (!toShopId) return showAlert(t.branchTransfers.sendTitle, t.branchTransfers.errDestination);
    if (rows.length === 0) return showAlert(t.branchTransfers.sendTitle, t.branchTransfers.errLines);
    if (rows.some((r) => r.resolved.issue)) return showAlert(t.branchTransfers.sendTitle, t.branchTransfers.errFix);
    if (rows.some((r) => {
      const e = priceEdits[r.product.productName];
      if (!e?.on) return false;
      const v = editedPieceUsd(e, costOf.get(r.product.productName) ?? null, rate);
      return v == null || v <= 0;
    })) {
      return showAlert(t.branchTransfers.sendTitle, t.branchTransfers.errGivenPrice);
    }
    send.mutate();
  };

  const field = 'border rounded-xl px-3 py-2.5 text-text bg-background border-border';

  return (
    <FormModal visible={visible} onRequestClose={onClose}>
      <ScrollView className="flex-1 bg-background" contentContainerClassName="px-6 py-8" keyboardShouldPersistTaps="handled">
        <View className="flex-row justify-between items-center mb-2">
          <Text className="font-bold text-2xl text-text">{t.branchTransfers.sendTitle}</Text>
          <TouchableOpacity onPress={onClose}>
            <Text className="text-primary font-medium">{t.common.cancel}</Text>
          </TouchableOpacity>
        </View>
        <Text className="text-muted text-xs mb-5">{t.branchTransfers.sendSub}</Text>

        <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-2">{t.branchTransfers.destination}</Text>
        {destinations && destinations.length === 0 ? (
          <Text className="text-muted text-sm mb-5">{t.branchTransfers.noDestinations}</Text>
        ) : (
          <View className="flex-row flex-wrap gap-2 mb-5">
            {(destinations ?? []).map((d) => (
              <Pressable
                key={d.shopId}
                onPress={() => {
                  setToShopId(d.shopId);
                  // Prices are per destination — start over from that branch's defaults.
                  setPriceEdits({});
                }}
                className={`px-4 py-2 rounded-full border ${
                  toShopId === d.shopId ? 'bg-primary border-primary' : 'bg-card border-border'
                }`}
              >
                <Text className={toShopId === d.shopId ? 'text-white text-sm' : 'text-text text-sm'}>{d.name}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {/* Product chooser: opens a searchable, paged sheet */}
        <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-2">{t.branchTransfers.pickProducts}</Text>
        <Pressable
          onPress={() => setPickerOpen(true)}
          className={`flex-row items-center justify-between border rounded-2xl px-4 py-3.5 bg-card mb-1 ${picks.length ? 'border-primary' : 'border-border'}`}
        >
          <Text className={picks.length ? 'text-text' : 'text-muted'}>
            {picks.length ? t.branchTransfers.changeSelection(picks.length) : t.branchTransfers.chooseProducts}
          </Text>
          <Icon name="chevron-right" size={18} tone="muted" />
        </Pressable>
        {tried && picks.length === 0 ? (
          <Text className="text-danger text-[12px] font-semibold mb-3">{t.branchTransfers.errLines}</Text>
        ) : (
          <View className="mb-3" />
        )}

        {rows.map(({ key, product: p, state: s, resolved }) => {
          const issue = resolved.issue;
          const show = issue && (tried || (issue.kind !== 'empty' && issue.kind !== 'noSizes'));
          const editingLoose = looseKey === key;
          const c0 = parseInt(s.cartons, 10) || 0;
          const n0 = parseInt(s.pieces, 10) || 0;
          return (
            <View key={key} className={`bg-card border rounded-2xl p-4 mb-3 ${show ? 'border-danger' : 'border-border'}`}>
              <View className="flex-row justify-between items-start">
                <View className="flex-1 pr-2">
                  <Text className="font-bold text-[17px] text-text capitalize">{p.productName}</Text>
                  <Hint t={t} p={p} />
                </View>
                <TouchableOpacity onPress={() => toggle(key)} hitSlop={10}>
                  <Icon name="x" size={18} tone="muted" />
                </TouchableOpacity>
              </View>

              <View className="flex-row gap-3 mt-3">
                {hasCartons(p) && (
                  <View className="flex-1">
                    <Text className="text-muted text-[11px] mb-1">{t.branchTransfers.cartons}</Text>
                    <TextInput value={s.cartons} onChangeText={(v) => patch(key, { cartons: digits(v) })} keyboardType="number-pad" placeholder="0" placeholderTextColor={brand.mutedSubtle} className={field} />
                  </View>
                )}
                <View className="flex-1">
                  <Text className="text-muted text-[11px] mb-1">
                    {p.kind === 'group' ? t.branchTransfers.piecesEachSize : t.branchTransfers.pieces}
                  </Text>
                  <TextInput value={s.pieces} onChangeText={(v) => patch(key, { pieces: digits(v) })} keyboardType="number-pad" placeholder="0" placeholderTextColor={brand.mutedSubtle} className={field} />
                </View>
              </View>

              {/* Loose pieces of chosen sizes, on top of the cartons */}
              {p.kind === 'group' && !editingLoose && (
                <TouchableOpacity onPress={() => setLooseKey(key)} className="mt-2 self-start" hitSlop={6}>
                  <Text className="text-primary text-[13px] font-semibold">
                    {looseCount(s) > 0 ? t.loosePieces.edit : `+ ${t.loosePieces.add.toLowerCase()}`}
                  </Text>
                </TouchableOpacity>
              )}
              {p.kind === 'group' && editingLoose && (
                <View className="mt-3 bg-surface rounded-xl p-3">
                  <Text className="text-text text-sm font-semibold">{t.loosePieces.add}</Text>
                  <Text className="text-muted text-[11px] mb-2">{t.loosePieces.hintBranch}</Text>
                  {p.sizes.map((z) => {
                    const left = Math.max(0, z.available - c0 * z.piecesPerCarton - n0);
                    const q = s.loose[z.variantId] ?? 0;
                    const bad = q > left;
                    return (
                      <View key={z.variantId} className="flex-row items-center mb-2">
                        <View className="flex-1 mr-3">
                          <Text className="text-text text-sm capitalize">{z.label}</Text>
                          <Text className={`text-[11px] ${bad ? 'text-danger' : 'text-muted'}`}>
                            {t.loosePieces.inStock(z.available)}
                            {left !== z.available ? ` · ${t.loosePieces.left(left)}` : ''}
                          </Text>
                        </View>
                        <TextInput
                          value={q > 0 ? String(q) : ''}
                          onChangeText={(v) => patch(key, { loose: { ...s.loose, [z.variantId]: parseInt(digits(v), 10) || 0 } })}
                          keyboardType="number-pad"
                          placeholder="0"
                          placeholderTextColor={brand.mutedSubtle}
                          className={`${field} w-20 ${bad ? 'border-danger' : ''}`}
                        />
                      </View>
                    );
                  })}
                  <TouchableOpacity onPress={() => setLooseKey(null)} className="self-end mt-1 bg-primary rounded-full px-4 py-2">
                    <Text className="text-white text-[13px] font-semibold">{t.loosePieces.done}</Text>
                  </TouchableOpacity>
                </View>
              )}
              {p.kind === 'group' && !editingLoose && looseCount(s) > 0 && (
                <View className="mt-2 bg-surface rounded-xl px-3 py-2">
                  {p.sizes
                    .filter((z) => (s.loose[z.variantId] ?? 0) > 0)
                    .map((z) => (
                      <View key={z.variantId} className="flex-row justify-between py-0.5">
                        <Text className="text-text text-[13px] capitalize">{z.label}</Text>
                        <Text className="text-muted text-[13px]">{s.loose[z.variantId]} pcs</Text>
                      </View>
                    ))}
                  <TouchableOpacity onPress={() => patch(key, { loose: {} })} className="self-start mt-1" hitSlop={6}>
                    <Text className="text-danger text-[12px] font-semibold">{t.loosePieces.clear}</Text>
                  </TouchableOpacity>
                </View>
              )}

              {!issue && resolved.units > 0 ? (
                <Text className="text-primary text-[12px] mt-2">{t.branchTransfers.willSend(resolved.units)}</Text>
              ) : null}
              {show && issue ? <Text className="text-danger text-[12px] font-semibold mt-2">{issueText(t, issue)}</Text> : null}

              <GivenPrice
                t={t}
                remembered={rememberedOf.get(p.productName) ?? null}
                costEstimate={costOf.get(p.productName) ?? null}
                piecesPerCarton={p.kind === 'simple' ? p.piecesPerCarton : 0}
                units={issue ? 0 : resolved.units}
                canChange={isOwner}
                branchName={toShopId ? toName : ''}
                edit={priceEdits[p.productName] ?? NO_EDIT}
                onEdit={(next) => setPriceEdits((m) => ({ ...m, [p.productName]: next }))}
                fmt={(usd) => fmt(usd, 0)}
                rate={rate}
                placeholderColor={brand.mutedSubtle}
              />
            </View>
          );
        })}
        {isOwner && discountTiers?.enabled && (
          <View className="flex-row items-center justify-between bg-card border border-border rounded-2xl px-4 py-3 mb-3">
            <View className="flex-1 mr-3">
              <Text className="text-text text-sm font-semibold">{t.giveDiscount.toggle}</Text>
              <Text className="text-muted text-xs mt-0.5">
                {t.giveDiscount.hint(
                  Number(discountTiers.halfDozenPercent),
                  Number(discountTiers.dozenPercent),
                  Number(discountTiers.cartonPercent),
                )}
              </Text>
            </View>
            <Toggle value={applyDiscount} onChange={setApplyDiscount} accessibilityLabel={t.giveDiscount.toggle} />
          </View>
        )}
        {totalUnits > 0 && (
          <Text className="text-muted text-xs text-right mb-5">
            {t.branchTransfers.totalUnits(totalUnits)}
            {totalDiscount > 0 ? ` · ${t.giveDiscount.discountLine} − ${fmt(totalDiscount, 0)}` : ''}
            {toShopId && rows.every((r) => priceOf(r.product.productName) != null)
              ? ` · ${t.branchTransfers.givenTotalOwes(
                  toName,
                  fmt(rows.reduce((n, r) => n + (priceOf(r.product.productName) ?? 0) * r.resolved.units, 0) - totalDiscount, 0),
                )}`
              : ''}
          </Text>
        )}

        <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-2">{t.branchTransfers.note}</Text>
        <TextInput
          value={note}
          onChangeText={setNote}
          maxLength={500}
          placeholderTextColor={brand.mutedSubtle}
          className="border rounded-2xl px-4 py-3.5 text-text bg-card border-border mb-6"
        />

        <Button label={t.branchTransfers.sendSubmit} onPress={submit} loading={send.isPending} />
      </ScrollView>
      <ProductPickerSheet
        visible={pickerOpen}
        catalog={catalog}
        loading={isOwner ? productsLoading : mineLoading}
        selected={picked}
        onDone={applyPicker}
        onClose={() => setPickerOpen(false)}
      />
    </FormModal>
  );
}

/** Availability under a product's name: pieces (and cartons), or each size's stock. */
function Hint({ t, p }: { t: T; p: PickProduct }) {
  const b = t.branchTransfers;
  if (p.kind === 'simple') {
    const c = splitCartons(p.available, p.piecesPerCarton);
    return (
      <Text className="text-muted text-xs mt-0.5">
        {b.availPieces(p.available)}
        {c ? ` ${b.availAsCartons(c.cartons, c.rest)} · ${b.perCarton(p.piecesPerCarton)}` : ''}
      </Text>
    );
  }
  return (
    <View className="mt-1">
      <View className="flex-row flex-wrap gap-1">
        {p.sizes.map((z) => (
          <View key={z.variantId} className="bg-surface rounded-md px-1.5 py-0.5">
            <Text className="text-text-secondary text-[11px]">
              {z.label} {z.available}
              {z.piecesPerCarton > 0 ? <Text className="text-muted">{` (${z.piecesPerCarton}/ctn)`}</Text> : null}
            </Text>
          </View>
        ))}
      </View>
      <Text className="text-muted text-[11px] mt-1">
        {b.wholeHint(maxWholePieces(p))}
        {hasCartons(p) ? ` · ${b.wholeCartonHint(maxCartons(p))}` : ''}
      </Text>
    </View>
  );
}

interface GivenPriceProps {
  t: T;
  /** Last price given to the chosen branch, USD per piece; null = never sent there. */
  remembered: number | null;
  /** Buying-price estimate, USD per piece (the first-send default). */
  costEstimate: number | null;
  /** Pieces in one carton; 0 = no carton size. */
  piecesPerCarton: number;
  units: number;
  /** Only the owner may set a new price; a custodian gives at the remembered one. */
  canChange: boolean;
  /** The chosen branch's name; empty = none chosen yet. */
  branchName: string;
  edit: GivenEdit;
  onEdit: (next: GivenEdit) => void;
  /** USD → FC display. */
  fmt: (usd: number) => string;
  /** System Rate, FC per USD. */
  rate: number;
  placeholderColor: string;
}

/** FC string for an input: whole francs for cartons, up to 2 decimals per piece. */
const fcText = (usd: number, rate: number, dp: number): string => String(Number((usd * rate).toFixed(dp)));

/**
 * The price per carton and per piece the receiving branch owes for one
 * product: the last one given to that branch — the first time, the buying
 * price, called out so it isn't missed. "Change price" (owner only) works like
 * the give-to-mini form: a carton or piece price, or a markup over buying price.
 */
function GivenPrice({ t, remembered, costEstimate, piecesPerCarton, units, canChange, branchName, edit, onEdit, fmt, rate, placeholderColor }: GivenPriceProps) {
  const b = t.branchTransfers;
  if (!branchName) return <Text className="text-muted text-[12px] mt-3">{b.givenPickBranchFirst}</Text>;

  const ppc = piecesPerCarton > 0 ? piecesPerCarton : 0;
  const firstTime = remembered == null;
  const current = remembered ?? costEstimate;
  const next = edit.on ? editedPieceUsd(edit, costEstimate, rate) : current;
  const changed = edit.on && current != null && next != null && Math.abs(next - current) > 0.00005;
  const belowCost = edit.on && next != null && costEstimate != null && next < costEstimate - 0.00005;
  const ok = (n: number | null): n is number => n != null && n > 0;
  const field = 'border rounded-xl px-3 py-2.5 text-text bg-background border-border';

  const open = (): void => {
    const start = current ?? 0;
    const markup = costEstimate && costEstimate > 0 && current != null ? (current / costEstimate - 1) * 100 : 0;
    onEdit({
      on: true,
      mode: 'manual',
      piece: start > 0 ? fcText(start, rate, 2) : '',
      carton: start > 0 && ppc ? fcText(start * ppc, rate, 0) : '',
      markup: String(Math.max(0, Math.round(markup * 100) / 100)),
    });
  };
  const clean = (v: string): string => v.replace(/[^0-9.,]/g, '');
  const setPiece = (v: string): void => {
    const n = decimal(v);
    onEdit({ ...edit, piece: clean(v), carton: ppc && n > 0 ? String(Math.round(n * ppc)) : edit.carton });
  };
  const setCarton = (v: string): void => {
    const n = decimal(v);
    onEdit({ ...edit, carton: clean(v), piece: ppc && n > 0 ? String(Number((n / ppc).toFixed(2))) : edit.piece });
  };

  return (
    <View className={`bg-surface rounded-xl p-3 mt-3 border ${firstTime ? 'border-warning' : 'border-border'}`}>
      {firstTime ? (
        <View className="bg-warning/15 rounded-lg px-2.5 py-2 mb-2">
          <View className="self-start bg-warning rounded px-1.5 py-0.5">
            <Text className="text-white text-[10px] font-bold uppercase">{b.givenFirstBadge}</Text>
          </View>
          <Text className="text-text text-xs font-semibold mt-1.5">{b.givenFirstExplain(branchName)}</Text>
        </View>
      ) : (
        <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-2">{b.givenLastTo(branchName)}</Text>
      )}

      {ppc > 0 ? (
        <View className="flex-row justify-between py-0.5">
          <Text className="text-muted text-xs">{b.givenPerCarton(ppc)}</Text>
          <Text className="text-text text-xs font-bold">{current != null ? fmt(current * ppc) : b.givenAtCost}</Text>
        </View>
      ) : null}
      <View className="flex-row justify-between py-0.5">
        <Text className="text-muted text-xs">{b.givenPerPiece}</Text>
        <Text className="text-text text-xs font-bold">{current != null ? fmt(current) : b.givenAtCost}</Text>
      </View>

      {canChange ? (
        <View className="flex-row justify-between items-center mt-2">
          <Text className="text-text font-semibold text-sm">{b.givenChange}</Text>
          <Toggle value={edit.on} onChange={(on) => (on ? open() : onEdit(NO_EDIT))} accessibilityLabel={b.givenChange} />
        </View>
      ) : null}

      {edit.on ? (
        <View className="mt-2">
          {/* Manual / markup — the same two modes as giving to a mini */}
          <View className="flex-row gap-2 mb-2">
            {(['manual', 'pct'] as const).map((m) => {
              const disabled = m === 'pct' && costEstimate == null;
              const on = edit.mode === m;
              return (
                <Pressable
                  key={m}
                  disabled={disabled}
                  onPress={() => onEdit({ ...edit, mode: m })}
                  className={`px-3.5 py-1.5 rounded-full border ${on ? 'bg-primary border-primary' : 'bg-card border-border'} ${disabled ? 'opacity-40' : ''}`}
                >
                  <Text className={`text-xs font-semibold ${on ? 'text-white' : 'text-muted'}`}>
                    {m === 'manual' ? b.givenModeManual : b.givenModePct}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {costEstimate == null ? <Text className="text-muted text-[11px] mb-2">{b.givenPctNeedsCost}</Text> : null}

          {edit.mode === 'manual' ? (
            <View className="flex-row gap-2">
              {ppc > 0 ? (
                <View className="flex-1">
                  <Text className="text-muted text-[11px] mb-1">{b.givenNewCarton(ppc)}</Text>
                  <TextInput value={edit.carton} onChangeText={setCarton} keyboardType="decimal-pad" placeholder="0" placeholderTextColor={placeholderColor} className={field} />
                </View>
              ) : null}
              <View className="flex-1">
                <Text className="text-muted text-[11px] mb-1">{b.givenNewPiece}</Text>
                <TextInput value={edit.piece} onChangeText={setPiece} keyboardType="decimal-pad" placeholder="0" placeholderTextColor={placeholderColor} className={field} />
              </View>
            </View>
          ) : (
            <View>
              <Text className="text-muted text-[11px] mb-1">{b.givenMarkupOverCost(fmt(costEstimate ?? 0))}</Text>
              <TextInput
                value={edit.markup}
                onChangeText={(v) => onEdit({ ...edit, markup: clean(v) })}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={placeholderColor}
                className={field}
              />
            </View>
          )}

          <View className="flex-row mt-3">
            <Text className="flex-1" />
            <Text className="w-24 text-right font-mono text-[10px] uppercase text-muted">{b.givenOld}</Text>
            <Text className="w-24 text-right font-mono text-[10px] uppercase text-muted">{b.givenNewCol}</Text>
          </View>
          {ppc > 0 ? (
            <CompareLine label={b.givenPerCarton(ppc)} old={current != null ? fmt(current * ppc) : '—'} next={ok(next) ? fmt(next * ppc) : '—'} changed={changed} />
          ) : null}
          <CompareLine label={b.givenPerPiece} old={current != null ? fmt(current) : '—'} next={ok(next) ? fmt(next) : '—'} changed={changed} />
          {units > 0 ? (
            <CompareLine label={b.givenOwes(units)} old={current != null ? fmt(current * units) : '—'} next={ok(next) ? fmt(next * units) : '—'} changed={changed} />
          ) : null}
          {belowCost ? <Text className="text-danger text-[12px] font-semibold mt-2">{b.givenBelowCost(fmt(costEstimate!))}</Text> : null}
          <Text className="text-muted text-[11px] mt-2">{b.givenNextDefault}</Text>
        </View>
      ) : null}
    </View>
  );
}

interface CompareLineProps {
  label: string;
  old: string;
  next: string;
  changed: boolean;
}

function CompareLine({ label, old, next, changed }: CompareLineProps) {
  return (
    <View className="flex-row py-0.5">
      <Text className="flex-1 text-muted text-xs">{label}</Text>
      <Text className={`w-24 text-right text-xs text-muted ${changed ? 'line-through' : ''}`}>{old}</Text>
      <Text className={`w-24 text-right text-xs ${changed ? 'text-primary font-bold' : 'text-text'}`}>{next}</Text>
    </View>
  );
}
