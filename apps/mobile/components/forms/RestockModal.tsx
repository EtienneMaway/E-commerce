import { useMemo, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, TextInput } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { inventoryApi, productGroupsApi, type ProductSummary } from '../../lib/api';
import { QK } from '../../lib/query-keys';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Toggle } from '../ui/Toggle';
import { ProductBrowseSheet } from './ProductBrowseSheet';
import { FormModal } from '../ui/FormModal';
import { getErrorMessage } from '../../lib/utils';
import { useExchangeRate, useFormatCurrency } from '../../lib/currency';
import { useT } from '../../lib/i18n';
import { showAlert } from '../../lib/alert';
import { useBrand } from '../../lib/theme';
import { usePersonaStore } from '../../store/persona.store';
import { useOfflineStore } from '../../store/offline.store';
import {
  cartonCostOf,
  percentsOf,
  piecesFrom,
  sellingFor,
  totalPercent,
  type Percents,
} from '../../lib/restock-pricing';

interface Props {
  visible: boolean;
  onClose: () => void;
}

interface Line {
  productName: string;
  cartons: string;
  pieces: string;
  changePrice: boolean;
  /** New buying price in FC: per carton when the product has cartons, else per piece. */
  newCostFc: string;
  markup: string;
  tax: string;
  transport: string;
}

/** A sized (multi-size) product on this restock: cartons fill every size, each size stays editable. */
interface SizedLine {
  productName: string;
  groupId: string;
  cartons: string;
  /** Pieces per size, by variantId. */
  sizeQty: Record<string, string>;
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const num = (s: string): number => Math.max(0, parseFloat(s.replace(',', '.')) || 0);

/** "Restock" side of Add stock: pick existing products, add quantity, optionally change prices. */
export function RestockModal({ visible, onClose }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const brand = useBrand();
  const rate = parseFloat(useExchangeRate()) || 1;
  const fmt = useFormatCurrency();
  const isOffline = useOfflineStore((s) => s.isOffline);
  // Changing your own prices is owner-only (the API enforces it too).
  const isOwner = usePersonaStore((s) => s.kind) === 'self';
  const [lines, setLines] = useState<Line[]>([]);
  const [sizedLines, setSizedLines] = useState<SizedLine[]>([]);
  const [search, setSearch] = useState('');
  /** The "Browse all products" sheet on top of this form. */
  const [browseOpen, setBrowseOpen] = useState(false);

  const { data } = useQuery({
    queryKey: QK.inventoryProducts,
    queryFn: () => inventoryApi.listProducts(),
    staleTime: 30_000,
    enabled: visible && !isOffline,
  });

  // Simple products with own stock to restock, and sized products (by size or carton).
  const restockable = useMemo(
    () =>
      (data ?? []).filter((p) =>
        p.kind === 'group' ? !!p.groupId && (p.variants ?? []).length > 0 : !!p.restockBase,
      ),
    [data],
  );
  const byName = useMemo(
    () => new Map<string, ProductSummary>(restockable.map((p) => [p.productName, p])),
    [restockable],
  );
  // Products not yet on this restock.
  const available = useMemo(() => {
    const taken = new Set([...lines.map((l) => l.productName), ...sizedLines.map((l) => l.productName)]);
    return restockable.filter((p) => !taken.has(p.productName));
  }, [restockable, lines, sizedLines]);
  /** Price shown next to a product in the pickers. */
  const priceHint = (p: ProductSummary): string =>
    p.kind === 'group'
      ? p.cartonSellingPrice
        ? `${t.restock.cartonShort} ${fmt(p.cartonSellingPrice, 0)}`
        : t.restock.sizesCount((p.variants ?? []).length)
      : fmt(p.restockBase!.sellingPrice, 0);
  // Suggestions only once something is typed — a long catalogue never shows as a wall.
  const query = search.trim().toLowerCase();
  const matches = useMemo(
    () => (query ? available.filter((p) => p.productName.includes(query)).slice(0, 8) : []),
    [available, query],
  );

  const reset = (): void => {
    setLines([]);
    setSizedLines([]);
    setSearch('');
    setBrowseOpen(false);
  };
  const close = (): void => {
    reset();
    onClose();
  };

  const addLine = (p: ProductSummary): void => {
    if (p.kind === 'group') {
      setSizedLines((prev) => [...prev, { productName: p.productName, groupId: p.groupId!, cartons: '', sizeQty: {} }]);
      setSearch('');
      return;
    }
    setLines((prev) => [
      ...prev,
      { productName: p.productName, cartons: '', pieces: '', changePrice: false, newCostFc: '', markup: '', tax: '', transport: '' },
    ]);
    setSearch('');
  };
  const update = (i: number, patch: Partial<Line>): void =>
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const remove = (i: number): void => setLines((prev) => prev.filter((_, idx) => idx !== i));

  /** Turning "Change price" on starts from the current prices and percentages. */
  const togglePrice = (i: number, on: boolean): void => {
    const base = byName.get(lines[i].productName)?.restockBase;
    if (!on || !base) return update(i, { changePrice: on });
    const { percents } = percentsOf(base);
    const costUsd = cartonCostOf(base) ?? parseFloat(base.unitCost);
    update(i, {
      changePrice: true,
      newCostFc: String(Math.round(costUsd * rate)),
      markup: String(percents.markup),
      tax: percents.tax ? String(percents.tax) : '',
      transport: percents.transport ? String(percents.transport) : '',
    });
  };

  const resolved = lines.map((l) => {
    const base = byName.get(l.productName)?.restockBase;
    if (!base) return null;
    const ppc = base.piecesPerCarton;
    const old = {
      pieceCost: parseFloat(base.unitCost),
      cartonCost: cartonCostOf(base),
      pieceSelling: parseFloat(base.sellingPrice),
      ...percentsOf(base),
    };
    let next: { pieceCost: number; cartonCost: number | null; pieceSelling: number; percents: Percents } | null = null;
    if (l.changePrice) {
      const typedUsd = num(l.newCostFc) / rate;
      const pieceCost = ppc ? typedUsd / ppc : typedUsd;
      const percents = { markup: num(l.markup), tax: num(l.tax), transport: num(l.transport) };
      next = { pieceCost, cartonCost: ppc ? typedUsd : null, pieceSelling: sellingFor(pieceCost, percents), percents };
    }
    return { ppc, qty: piecesFrom(l.cartons, l.pieces, ppc), old, next };
  });

  // ── Sized products ───────────────────────────────────────────────────────
  const updateSized = (i: number, patch: Partial<SizedLine>): void =>
    setSizedLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  /** A carton count fills each size with cartons × its pieces per carton; sizes stay editable. */
  const setSizedCartons = (i: number, value: string): void => {
    const p = byName.get(sizedLines[i].productName);
    const n = parseInt(value, 10);
    const sizeQty: Record<string, string> = {};
    if (p && n > 0) {
      for (const v of p.variants ?? []) if (v.piecesPerCarton > 0) sizeQty[v.variantId] = String(n * v.piecesPerCarton);
    }
    updateSized(i, { cartons: value, sizeQty });
  };
  const sizedItems = (l: SizedLine): { variantId: string; quantity: number }[] =>
    Object.entries(l.sizeQty)
      .map(([variantId, q]) => ({ variantId, quantity: parseInt(q, 10) || 0 }))
      .filter((it) => it.quantity > 0);

  const changing = lines.filter((l) => l.changePrice);
  const lineCount = lines.length + sizedLines.length;
  const canSubmit =
    !isOffline &&
    lineCount > 0 &&
    resolved.every((r) => r !== null && r.qty > 0 && (!r.next || r.next.pieceCost > 0)) &&
    sizedLines.every((l) => sizedItems(l).length > 0);

  const { mutate, isPending } = useMutation({
    mutationFn: async () => {
      // Sized products first (each in its own transaction), then simple products.
      for (const l of sizedLines) await productGroupsApi.addStock(l.groupId, sizedItems(l));
      if (lines.length === 0) return;
      return inventoryApi.restock({
        items: lines.map((l, i) => {
          const r = resolved[i]!;
          if (!r.next) return { productName: l.productName, quantity: r.qty };
          return {
            productName: l.productName,
            quantity: r.qty,
            priceChange: {
              unitCost: r.next.pieceCost.toFixed(4),
              sellingPrice: r.next.pieceSelling.toFixed(4),
              ...(r.next.cartonCost !== null ? { cartonPrice: r.next.cartonCost.toFixed(4) } : {}),
              markupPercent: r.next.percents.markup,
              taxPercent: r.next.percents.tax,
              transportPercent: r.next.percents.transport,
            },
          };
        }),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.inventoryProducts });
      qc.invalidateQueries({ queryKey: QK.inventory() });
      close();
    },
    onError: (err) => showAlert(t.common.error, getErrorMessage(err)),
  });

  const submit = (): void => {
    if (!canSubmit) {
      showAlert(t.common.missingFields, t.restock.missingQty);
      return;
    }
    if (changing.length === 0) return mutate();
    // New prices change remaining stock too — confirm before applying.
    showAlert(
      t.restock.confirmTitle,
      t.restock.confirmBody(changing.map((l) => cap(l.productName)).join(', ')),
      [
        { text: t.common.cancel, style: 'cancel' },
        { text: t.restock.confirmApply, onPress: () => mutate() },
      ],
      { tone: 'primary', icon: 'refresh-cw' },
    );
  };

  const pct = (p: Percents): string => {
    const parts = [`${t.restock.markup} ${p.markup}%`];
    if (p.tax > 0) parts.push(`${t.restock.tax} ${p.tax}%`);
    if (p.transport > 0) parts.push(`${t.restock.transport} ${p.transport}%`);
    return parts.join(' · ');
  };

  return (
    <FormModal visible={visible} onRequestClose={close}>
      <ScrollView className="flex-1 bg-background" contentContainerClassName="px-6 py-8" keyboardShouldPersistTaps="handled">
        <View className="flex-row justify-between items-center mb-6">
          <Text className="font-bold text-2xl text-text">{t.restock.title}</Text>
          <TouchableOpacity onPress={close}><Text className="text-primary font-medium">{t.common.cancel}</Text></TouchableOpacity>
        </View>

        {isOffline && (
          <Text className="text-warning text-sm mb-4">{t.restock.needsConnection}</Text>
        )}

        {/* Product picker */}
        <Input
          label={t.restock.pickProduct}
          value={search}
          onChangeText={setSearch}
          placeholder={restockable.length === 0 ? t.restock.noProducts : t.restock.searchPlaceholder}
          editable={restockable.length > 0}
          autoCapitalize="none"
        />
        {query ? (
        <View className="rounded-xl border border-border bg-card -mt-2 mb-4 overflow-hidden">
          {matches.length === 0 ? (
            <Text className="px-3 py-3 text-muted text-sm">{t.restock.noMatch}</Text>
          ) : (
            matches.map((p) => (
              <TouchableOpacity
                key={p.productName}
                onPress={() => addLine(p)}
                className="px-3 py-3 border-b border-border flex-row justify-between items-center"
              >
                <Text className="text-text font-semibold flex-1 mr-2">{cap(p.productName)}</Text>
                <Text className="text-muted text-xs">
                  {t.restock.inStock(p.totalAvailable)} · {priceHint(p)}
                </Text>
              </TouchableOpacity>
            ))
          )}
        </View>
        ) : null}
        {restockable.length > 0 ? (
          <View className="flex-row items-center justify-between -mt-1 mb-4">
            <Text className="text-text font-semibold">{t.restock.browseAll}</Text>
            <Toggle value={browseOpen} onChange={setBrowseOpen} accessibilityLabel={t.restock.browseAll} />
          </View>
        ) : null}

        {lines.map((l, i) => {
          const r = resolved[i];
          const product = byName.get(l.productName);
          if (!r || !product) return null;
          const loss = r.next !== null && r.next.pieceSelling <= r.next.pieceCost;
          return (
            <View key={l.productName} className="rounded-2xl border border-border bg-surface p-4 mb-4">
              <View className="flex-row justify-between items-start mb-3">
                <View className="flex-1 mr-2">
                  <Text className="text-text font-bold text-base">{cap(l.productName)}</Text>
                  <Text className="text-muted text-xs mt-0.5">
                    {t.restock.inStock(product.totalAvailable)}
                    {r.ppc ? ` · ${t.restock.perCarton(r.ppc)}` : ''}
                  </Text>
                </View>
                <TouchableOpacity onPress={() => remove(i)} hitSlop={10}>
                  <Icon name="x" size={18} tone="muted" />
                </TouchableOpacity>
              </View>

              {/* Current prices */}
              <View className="rounded-xl bg-card p-3 mb-3">
                <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-1">{t.restock.currentPrices}</Text>
                {r.old.cartonCost !== null && <PriceRow label={t.restock.buyingCarton} value={fmt(r.old.cartonCost, 0)} />}
                <PriceRow label={t.restock.buyingPiece} value={fmt(r.old.pieceCost, 0)} />
                <PriceRow label={t.restock.sellingPiece} value={fmt(r.old.pieceSelling, 0)} strong />
                <PriceRow label={r.old.derived ? t.restock.marginEstimated : t.restock.percents} value={pct(r.old.percents)} />
              </View>

              {/* Quantity */}
              <View className="flex-row gap-3">
                {r.ppc ? (
                  <View className="flex-1">
                    <Input label={t.restock.cartons} value={l.cartons} onChangeText={(v) => update(i, { cartons: v.replace(/[^0-9]/g, '') })} placeholder="0" keyboardType="number-pad" />
                  </View>
                ) : null}
                <View className="flex-1">
                  <Input label={r.ppc ? t.restock.extraPieces : t.restock.pieces} value={l.pieces} onChangeText={(v) => update(i, { pieces: v.replace(/[^0-9]/g, '') })} placeholder="0" keyboardType="number-pad" />
                </View>
              </View>
              <View className="flex-row justify-between -mt-2 mb-3">
                <Text className="text-muted text-xs">{t.restock.totalPieces}</Text>
                <Text className="text-text text-xs font-bold">{r.qty}</Text>
              </View>

              {isOwner ? (
                <View className="flex-row items-center justify-between mb-2">
                  <Text className="text-text font-semibold">{t.restock.changePrice}</Text>
                  <Toggle
                    value={l.changePrice}
                    onChange={(v) => togglePrice(i, v)}
                    accessibilityLabel={t.restock.changePrice}
                  />
                </View>
              ) : null}
              {!l.changePrice && <Text className="text-muted text-xs">{t.restock.keepPricesHint}</Text>}

              {l.changePrice && r.next && (
                <View className="mt-2">
                  <Input
                    label={r.ppc ? t.restock.newBuyingCarton : t.restock.newBuyingPiece}
                    value={l.newCostFc}
                    onChangeText={(v) => update(i, { newCostFc: v.replace(/[^0-9]/g, '') })}
                    placeholder="0"
                    keyboardType="number-pad"
                  />
                  <View className="flex-row gap-2">
                    <PercentInput label={t.restock.markup} value={l.markup} onChange={(v) => update(i, { markup: v })} placeholderColor={brand.mutedSubtle} />
                    <PercentInput label={t.restock.tax} value={l.tax} onChange={(v) => update(i, { tax: v })} placeholderColor={brand.mutedSubtle} />
                    <PercentInput label={t.restock.transport} value={l.transport} onChange={(v) => update(i, { transport: v })} placeholderColor={brand.mutedSubtle} />
                  </View>

                  {/* Old vs new */}
                  <View className="rounded-xl bg-card p-3">
                    <View className="flex-row mb-1">
                      <Text className="flex-1" />
                      <Text className="w-24 text-right font-mono text-[10px] uppercase text-muted">{t.restock.old}</Text>
                      <Text className="w-24 text-right font-mono text-[10px] uppercase text-muted">{t.restock.new}</Text>
                    </View>
                    {r.old.cartonCost !== null && r.next.cartonCost !== null && (
                      <CompareRow label={t.restock.buyingCarton} old={fmt(r.old.cartonCost, 0)} next={fmt(r.next.cartonCost, 0)} />
                    )}
                    <CompareRow label={t.restock.buyingPiece} old={fmt(r.old.pieceCost, 0)} next={fmt(r.next.pieceCost, 0)} />
                    <CompareRow label={t.restock.sellingPiece} old={fmt(r.old.pieceSelling, 0)} next={fmt(r.next.pieceSelling, 0)} />
                    <CompareRow label={t.restock.totalPercent} old={`${totalPercent(r.old.percents)}%`} next={`${totalPercent(r.next.percents)}%`} />
                  </View>
                  {loss && <Text className="text-danger text-xs font-semibold mt-2">{t.restock.lossWarning}</Text>}
                  <Text className="text-muted text-xs mt-2">{t.restock.appliesToOldStock}</Text>
                </View>
              )}
            </View>
          );
        })}

        {sizedLines.map((l, i) => {
          const p = byName.get(l.productName);
          if (!p) return null;
          const variants = p.variants ?? [];
          const items = sizedItems(l);
          const pieces = items.reduce((n, it) => n + it.quantity, 0);
          const valueUsd = items.reduce(
            (s2, it) => s2 + (parseFloat(variants.find((v) => v.variantId === it.variantId)?.unitCost ?? '0') || 0) * it.quantity,
            0,
          );
          const hasCartons = variants.some((v) => v.piecesPerCarton > 0);
          return (
            <View key={l.productName} className="rounded-2xl border border-border bg-surface p-4 mb-4">
              <View className="flex-row justify-between items-start mb-3">
                <View className="flex-1 mr-2">
                  <Text className="text-text font-bold text-base">{cap(l.productName)}</Text>
                  <Text className="text-muted text-xs mt-0.5">
                    {t.restock.inStock(p.totalAvailable)} · {t.restock.sizesCount(variants.length)}
                  </Text>
                </View>
                <TouchableOpacity onPress={() => setSizedLines((prev) => prev.filter((_, idx) => idx !== i))} hitSlop={10}>
                  <Icon name="x" size={18} tone="muted" />
                </TouchableOpacity>
              </View>

              {hasCartons && (
                <Input
                  label={t.restock.cartons}
                  value={l.cartons}
                  onChangeText={(v) => setSizedCartons(i, v.replace(/[^0-9]/g, ''))}
                  placeholder="0"
                  keyboardType="number-pad"
                />
              )}
              <Text className="text-muted text-xs -mt-1 mb-2">{t.restock.sizesHint}</Text>
              {variants.map((v) => (
                <View key={v.variantId} className="flex-row items-center mb-2">
                  <View className="flex-1 mr-3">
                    <Text className="text-text text-sm font-semibold capitalize">{v.label}</Text>
                    <Text className="text-muted text-[11px]">
                      {t.restock.inStock(v.available)}
                      {v.piecesPerCarton > 0 ? ` · ${t.restock.perCarton(v.piecesPerCarton)}` : ''}
                    </Text>
                  </View>
                  <TextInput
                    value={l.sizeQty[v.variantId] ?? ''}
                    onChangeText={(q) =>
                      updateSized(i, { sizeQty: { ...l.sizeQty, [v.variantId]: q.replace(/[^0-9]/g, '') } })
                    }
                    placeholder="0"
                    placeholderTextColor={brand.mutedSubtle}
                    keyboardType="number-pad"
                    className="w-24 border border-border rounded-xl px-3 py-2.5 text-text bg-card text-right"
                  />
                </View>
              ))}
              <View className="flex-row justify-between mt-1">
                <Text className="text-muted text-xs">{t.restock.totalPieces}</Text>
                <Text className="text-text text-xs font-bold">{pieces}</Text>
              </View>
              {valueUsd > 0 && (
                <View className="flex-row justify-between mt-0.5">
                  <Text className="text-muted text-xs">{t.restock.stockValue}</Text>
                  <Text className="text-text text-xs">{fmt(valueUsd, 0)}</Text>
                </View>
              )}
              <Text className="text-muted text-xs mt-2">{t.restock.sizedPricesHint}</Text>
            </View>
          );
        })}

        <Button
          label={changing.length > 0 ? t.restock.submitWithPrices : t.restock.submit(lineCount)}
          onPress={submit}
          loading={isPending}
          disabled={lineCount === 0 || isOffline}
          className="mt-2"
        />
      </ScrollView>
      <ProductBrowseSheet
        visible={browseOpen}
        title={t.restock.browseTitle}
        emptyText={t.restock.noProducts}
        items={available.map((p) => ({
          key: p.productName,
          label: p.productName,
          meta: `${t.restock.inStock(p.totalAvailable)} · ${priceHint(p)}`,
        }))}
        onPick={(key) => {
          const p = byName.get(key);
          if (p) addLine(p);
          setBrowseOpen(false);
        }}
        onClose={() => setBrowseOpen(false)}
      />
    </FormModal>
  );
}

interface PriceRowProps {
  label: string;
  value: string;
  strong?: boolean;
}

function PriceRow({ label, value, strong }: PriceRowProps) {
  return (
    <View className="flex-row justify-between py-0.5">
      <Text className="text-muted text-xs mr-2">{label}</Text>
      <Text className={`text-text text-xs flex-shrink text-right ${strong ? 'font-bold' : ''}`}>{value}</Text>
    </View>
  );
}

interface CompareRowProps {
  label: string;
  old: string;
  next: string;
}

function CompareRow({ label, old, next }: CompareRowProps) {
  const changed = old !== next;
  return (
    <View className="flex-row py-0.5 items-center">
      <Text className="flex-1 text-muted text-xs">{label}</Text>
      <Text className={`w-24 text-right text-xs text-muted ${changed ? 'line-through' : ''}`}>{old}</Text>
      <Text className={`w-24 text-right text-xs ${changed ? 'text-primary font-bold' : 'text-text'}`}>{next}</Text>
    </View>
  );
}

interface PercentInputProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholderColor: string;
}

function PercentInput({ label, value, onChange, placeholderColor }: PercentInputProps) {
  return (
    <View className="flex-1 mb-3">
      <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-2">{label} %</Text>
      <TextInput
        value={value}
        onChangeText={(v) => onChange(v.replace(/[^0-9.,]/g, ''))}
        placeholder="0"
        placeholderTextColor={placeholderColor}
        keyboardType="decimal-pad"
        className="border border-border rounded-xl px-3 py-3 text-text bg-card"
      />
    </View>
  );
}
