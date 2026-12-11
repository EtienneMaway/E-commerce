import { useState } from 'react';
import {
  View,
  Text,
  FlatList,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { inventoryApi } from '../../lib/api';
import { fromCachedProduct } from '../../lib/offline-products';
import { useOfflineStore } from '../../store/offline.store';
import { QK } from '../../lib/query-keys';
import { useBrand } from '../../lib/theme';
import { formatDate, breakdownQuantity, formatBreakdown } from '../../lib/utils';
import { useFormatCurrency, useExchangeRate, formatMoney } from '../../lib/currency';
import { useT } from '../../lib/i18n';
import { personHandle } from '../../lib/person';
import { Badge } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { EmptyState } from '../../components/ui/EmptyState';
import { RecordSaleModal } from '../../components/forms/RecordSaleModal';
import { SellSizedProductModal } from '../../components/forms/SellSizedProductModal';
import { EditMiniPriceModal } from '../../components/forms/EditMiniPriceModal';
import { useAuthStore } from '../../store/auth.store';
import { usePendingHandover } from '../../hooks/use-pending-handover';
import type { InventoryEntry, ProductSummary } from '@trading-app/types';
import { useRequireService } from '../../hooks/use-require-service';
import { PullRefreshControl } from '../../components/ui/PullRefreshControl';

const LOW_STOCK = 5;

function sourceBadgeProps(
  source: string,
  t: ReturnType<typeof useT>,
): { label: string; variant: 'personal' | 'supplier' | 'consigned' } {
  if (source === 'PERSONAL') return { label: t.productDetail.personal, variant: 'personal' };
  if (source === 'SUPPLIER') return { label: t.productDetail.supplier, variant: 'supplier' };
  if (source === 'CONSIGNED_IN') return { label: t.productDetail.received, variant: 'consigned' };
  return { label: t.productDetail.sentOut, variant: 'consigned' };
}

function EntryCard({ entry }: { entry: InventoryEntry }) {
  const t = useT();
  const formatCurrency = useFormatCurrency();
  const isLowStock = entry.quantityRemaining <= LOW_STOCK;
  const bd = breakdownQuantity(entry.quantityRemaining, entry.piecesPerCarton);
  const badge = sourceBadgeProps(entry.source, t);
  const counterpartyUser =
    entry.source === 'SUPPLIER'
      ? entry.supplierUser
      : entry.source === 'CONSIGNED_OUT' || entry.source === 'CONSIGNED_IN'
      ? entry.debtorUser ?? entry.supplierUser
      : null;
  const counterparty = counterpartyUser ? personHandle(counterpartyUser, t.common.closedAccount) : null;

  return (
    <View className="bg-card border border-border rounded-2xl p-4 mb-3">
      <View className="flex-row items-center justify-between mb-2">
        <View className="flex-row items-center gap-2 flex-1">
          <Badge label={badge.label} variant={badge.variant} />
          {counterparty && (
            <Text className="text-muted text-xs">
              {t.productDetail.counterparty} {counterparty}
            </Text>
          )}
        </View>
        <Text className="text-muted text-xs ml-2">{formatDate(entry.createdAt)}</Text>
      </View>

      {/* Wraps: a long stock line pushes cost · sell onto its own line. */}
      <View className="flex-row flex-wrap justify-between items-end gap-y-2">
        <View className="flex-shrink mr-3">
          <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-1">
            {t.productDetail.remaining} / {t.productDetail.original}
          </Text>
          <Text
            className={`font-mono-bold text-base ${
              isLowStock ? 'text-danger' : 'text-text'
            }`}
          >
            {formatBreakdown(bd)}
          </Text>
          <Text className="text-muted text-xs">
            {entry.quantityRemaining} / {entry.quantityOriginal} pcs
            {isLowStock && <Text className="text-danger"> · {t.inventory.low}</Text>}
          </Text>
        </View>

        <View className="items-end ml-auto">
          <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-1">{t.inventory.costSell}</Text>
          <Text className="font-mono text-text text-[13px]">
            {formatCurrency(entry.unitCost)} · {formatCurrency(entry.sellingPrice)}
          </Text>
          {entry.piecesPerCarton && (
            <Text className="text-muted text-xs mt-0.5">
              1 ctn = {entry.piecesPerCarton} pcs
            </Text>
          )}
        </View>
      </View>
    </View>
  );
}

export default function ProductDetailScreen() {
  const brand = useBrand();
  // Redirects away if the role does not cover this screen. The API refuses
  // the queries below regardless; this makes the outcome a bounce, not errors.
  useRequireService('inventory.view');
  const { name } = useLocalSearchParams<{ name: string }>();
  const productName = decodeURIComponent(name ?? '');
  const t = useT();
  const formatCurrency = useFormatCurrency();
  const exchangeRate = useExchangeRate();
  const isMini = useAuthStore((s) => s.user?.activeEmployment?.tier === 'SALES_ONLY');
  // Selling is off while a handover waits for approval — the goods are already
  // back with the employer even though the stock only moves on approval.
  const { isBlocked: handoverPending } = usePendingHandover();
  const [saleOpen, setSaleOpen] = useState(false);
  const [sizedSellOpen, setSizedSellOpen] = useState(false);
  const [editPriceOpen, setEditPriceOpen] = useState(false);

  // Product summaries — used to detect a composite (sized) product.
  // Offline it comes from the snapshot instead, whose per-size stock is counted
  // down by every offline sale — so the sell sheet never offers sold pieces.
  const isOffline = useOfflineStore((s) => s.isOffline);
  const cachedProducts = useOfflineStore((s) => s.cachedProducts);
  const { data: productsData } = useQuery({
    queryKey: QK.inventoryProducts,
    queryFn: () => inventoryApi.listProducts(),
    staleTime: 30_000,
    enabled: !isOffline,
  });
  const summaries: ProductSummary[] = isOffline
    ? cachedProducts.map(fromCachedProduct)
    : ((productsData as ProductSummary[] | undefined) ?? []);
  const group =
    summaries.find((p) => p.kind === 'group' && p.productName === productName) ?? null;

  const { data, isFetching, refetch } = useQuery({
    queryKey: QK.inventory({ productName }),
    // The API caps `limit` at 200 (InventoryFilterDto); requesting more 400s and
    // leaves this screen empty. Page through the cap so a product with a long
    // restock history still shows its full ledger.
    queryFn: async () => {
      const fetchPage = (page: number) =>
        inventoryApi.list({ productName, page, limit: 200 }) as Promise<{
          data: InventoryEntry[];
          pagination?: { totalPages: number };
        }>;
      const first = await fetchPage(1);
      const totalPages = first.pagination?.totalPages ?? 1;
      if (totalPages <= 1) return first;
      const rest = await Promise.all(
        Array.from({ length: totalPages - 1 }, (_, i) => fetchPage(i + 2)),
      );
      return { ...first, data: [...first.data, ...rest.flatMap((r) => r.data)] };
    },
    staleTime: 30_000,
    enabled: !!productName && !group,
  });

  const entries =
    ((data as { data?: InventoryEntry[] } | InventoryEntry[] | undefined) as { data?: InventoryEntry[] } | undefined)?.data ??
    ((data as InventoryEntry[] | undefined) ?? []);

  const titleCased = productName.charAt(0).toUpperCase() + productName.slice(1);

  // ── Composite (sized) product view ─────────────────────────────────────────
  if (group) {
    const variants = group.variants ?? [];
    const groupRate = isMini && group.usdToFcRateSnapshot ? group.usdToFcRateSnapshot : exchangeRate;
    const cartonPriceUsd = group.cartonSellingPrice ? parseFloat(group.cartonSellingPrice) : null;
    const money = (usd: string, r?: string | null) =>
      formatMoney(usd, isMini && r ? r : groupRate);

    return (
      <View className="flex-1 bg-background">
        <View className="bg-card border-b border-border px-6 pt-14 pb-5 rounded-b-[28px]">
          <TouchableOpacity
            onPress={() => router.back()}
            className="mb-4 w-10 h-10 rounded-full bg-surface items-center justify-center"
            accessibilityLabel={t.common.back}
          >
            <Icon name="arrow-left" size={18} tone="primary" />
          </TouchableOpacity>
          <View className="flex-row justify-between items-start">
            <Text className="font-bold text-[28px] text-text flex-1 mr-3" numberOfLines={2}>
              {titleCased}
            </Text>
            <View className="flex-row gap-2">
              {isMini && (
                <TouchableOpacity
                  onPress={() => setEditPriceOpen(true)}
                  className="px-4 py-2.5 rounded-full border border-primary"
                >
                  <Text className="text-primary font-semibold text-sm">{t.miniEmployee.actionEditPrice}</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                onPress={() => setSizedSellOpen(true)}
                disabled={handoverPending}
                className="bg-primary px-5 py-2.5 rounded-full"
                style={{ opacity: handoverPending ? 0.4 : 1 }}
              >
                <Text className="text-white font-semibold text-sm">{t.productDetail.sellBtn}</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Carton summary */}
          <View className="mt-4 bg-surface rounded-3xl px-4 py-3.5">
            <View className="flex-row justify-between items-center">
              <View>
                <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-1">{t.productDetail.totalAvailable}</Text>
                <Text className="font-bold text-2xl text-text">
                  {t.sizedSale.cartonCount(group.cartonsAvailable ?? 0)}
                </Text>
                <Text className="text-muted text-xs">{group.totalAvailable} pcs</Text>
              </View>
              {cartonPriceUsd != null && (
                <View className="items-end">
                  <Text className="text-muted text-xs">{t.sizedSale.cartonPrice}</Text>
                  <Text className="text-text text-base font-semibold">
                    {money(cartonPriceUsd.toString())}
                  </Text>
                </View>
              )}
            </View>
          </View>
        </View>

        {/* Per-size breakdown */}
        <ScrollView
          contentContainerClassName="px-4 pt-4 pb-8"
          refreshControl={<PullRefreshControl onRefresh={refetch} tintColor={brand.primary} />}
        >
          <Text className="text-text font-semibold text-sm mb-3 uppercase tracking-wide">
            {t.sizedSale.sizesHeader}
          </Text>
          {variants.map((v) => (
            <View
              key={v.variantId}
              className="bg-card border border-border rounded-2xl px-4 py-3 mb-2 flex-row justify-between items-center"
            >
              <View>
                <Text className="text-text font-semibold capitalize">{v.label}</Text>
                <Text className="text-muted text-xs">
                  {v.available} pcs · {t.sizedSale.perCartonPieces(v.piecesPerCarton)}
                </Text>
              </View>
              <Text className="text-text text-sm font-medium">
                {money(v.sellingPrice, v.usdToFcRateSnapshot)} {t.sizedSale.perPiece}
              </Text>
            </View>
          ))}
        </ScrollView>

        <SellSizedProductModal
          visible={sizedSellOpen}
          onClose={() => setSizedSellOpen(false)}
          group={group}
          // Hand the sizes to the multi-product cart so they land on the same
          // receipt as the customer's other items.
          onSellWithOthers={() => {
            setSizedSellOpen(false);
            setSaleOpen(true);
          }}
        />
        {/* The cart, opened from the sized sheet above — sized lines and normal
            products in one submission, one receipt, one print. */}
        <RecordSaleModal
          visible={saleOpen}
          onClose={() => setSaleOpen(false)}
          prefilledProduct={productName}
          prefilledGroup={productName}
        />
        <EditMiniPriceModal
          visible={editPriceOpen}
          onClose={() => setEditPriceOpen(false)}
          productName={productName}
          variants={variants.map((v) => ({ variantId: v.variantId, label: v.label }))}
          groupId={group.groupId}
          cartonSellingPrice={group.cartonSellingPrice}
        />
      </View>
    );
  }

  // ── Simple product view ────────────────────────────────────────────────────
  const totalAvailable = entries
    .filter((e) => e.source !== 'CONSIGNED_OUT')
    .reduce((s, e) => s + e.quantityRemaining, 0);
  const piecesPerCarton = entries.find((e) => e.piecesPerCarton !== null)?.piecesPerCarton ?? null;
  const latestUnitCost = entries.find((e) => e.source !== 'CONSIGNED_OUT')?.unitCost ?? '0.00';
  const bd = breakdownQuantity(totalAvailable, piecesPerCarton);

  if (isFetching && entries.length === 0) {
    return (
      <View className="flex-1 bg-background items-center justify-center">
        <ActivityIndicator color={brand.primary} />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <View className="bg-card border-b border-border px-6 pt-14 pb-5 rounded-b-[28px]">
        <TouchableOpacity
          onPress={() => router.back()}
          className="mb-4 w-10 h-10 rounded-full bg-surface items-center justify-center"
          accessibilityLabel={t.common.back}
        >
          <Icon name="arrow-left" size={18} tone="primary" />
        </TouchableOpacity>

        <View className="flex-row justify-between items-start">
          <Text className="font-bold text-[28px] text-text flex-1 mr-3" numberOfLines={2}>
            {titleCased}
          </Text>
          <TouchableOpacity
            onPress={() => setSaleOpen(true)}
            disabled={handoverPending}
            className="bg-primary px-5 py-2.5 rounded-full"
            style={{ opacity: handoverPending ? 0.4 : 1 }}
          >
            <Text className="text-white font-semibold text-sm">{t.productDetail.sellBtn}</Text>
          </TouchableOpacity>
        </View>

        <View className="mt-4 bg-surface rounded-3xl px-4 py-3.5">
          <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-1">{t.productDetail.totalAvailable}</Text>
          <Text className="font-bold text-2xl text-text">{formatBreakdown(bd)}</Text>
          {piecesPerCarton && (
            <Text className="text-muted text-xs mt-0.5">1 ctn = {piecesPerCarton} pcs</Text>
          )}
        </View>
      </View>

      <FlatList
        data={entries}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <EntryCard entry={item} />}
        contentContainerClassName="px-4 pt-4 pb-8"
        refreshControl={<PullRefreshControl onRefresh={refetch} tintColor={brand.primary} />}
        ListHeaderComponent={
          <Text className="font-mono text-[10px] uppercase tracking-widest text-muted mb-3 ml-1">
            {t.productDetail.stockLedger} ({entries.length})
          </Text>
        }
        ListEmptyComponent={
          !isFetching ? (
            <EmptyState emoji="📦" title={t.productDetail.noEntries} subtitle={t.productDetail.noEntriesSub} />
          ) : null
        }
      />

      <RecordSaleModal
        visible={saleOpen}
        onClose={() => setSaleOpen(false)}
        prefilledProduct={productName}
        unitCost={latestUnitCost}
      />
    </View>
  );
}
