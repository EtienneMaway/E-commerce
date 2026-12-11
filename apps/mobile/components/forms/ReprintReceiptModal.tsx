import { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  View,
  Text,
  Pressable,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsOnline } from '../../lib/connectivity';
import { useOfflineStore } from '../../store/offline.store';
import { pendingReceiptItems } from '../../lib/offline-receipt';
import { saleRowsToReceiptLines } from '../../lib/receipt-lines';
import { QK } from '../../lib/query-keys';
import { salesApi, inventoryApi } from '../../lib/api';
import { useExchangeRate } from '../../lib/currency';
import { useT } from '../../lib/i18n';
import { useBrand } from '../../lib/theme';
import { useAuthStore } from '../../store/auth.store';
import { usePrinterStore } from '../../store/printer.store';
import { receiptIdentity } from '../../lib/receipt-identity';
import { Button } from '../ui/Button';
import {
  printReceipt,
  shareReceiptAsPdf,
  type ReceiptData,
  type ReceiptItem,
} from '../../lib/receipt';
import { formatDate, getErrorMessage } from '../../lib/utils';
import { showAlert } from '../../lib/alert';

interface SaleRow {
  id: string;
  productName: string;
  /** Size sold, for a sized (carton-with-sizes) product. Null for simple ones. */
  variantLabel?: string | null;
  qtySold: number;
  salePrice: string;
  date: string;
  clientName?: string | null;
  clientPhone?: string | null;
  receiptId?: string | null;
  actor?: { id: string; username: string } | null;
  /** Price before a discount (per piece; per CARTON on a carton sale). */
  originalUnitPrice?: string | null;
  /** Rows of one whole-carton sale share this — reprinted as one carton line. */
  cartonSaleId?: string | null;
}

/** A receipt still in the offline queue (not synced yet). */
export interface PendingReprint {
  receiptId: string | null;
  /** Queue ids — used when the sales carry no receipt number. */
  ids: string[];
}

interface Props {
  /** The sale row the user tapped. Drives the lookup — if it carries a
   *  receiptId, we fetch all sibling rows to reconstruct the full original
   *  receipt; otherwise we reprint just this single row. */
  source: SaleRow | null;
  /** Reprint sales that haven't synced yet, built from the offline queue. */
  pending?: PendingReprint | null;
  onClose: () => void;
}

/**
 * Reprint a past sale from the sales history. Reconstructs a `ReceiptData`
 * from the stored row(s) — uses the original USD `salePrice` × current
 * exchange rate to derive the FC amount printed. The original carton vs.
 * loose-piece breakdown isn't preserved on `SaleTransaction` (only total
 * qty is stored), so the reprint shows `qty × unit` without the
 * "3 cartons × 24 pcs + 2 pcs" line, but the carton-tier price line still
 * renders when the product has a known `piecesPerCarton`.
 */
export function ReprintReceiptModal({ source, pending, onClose }: Props) {
  const brand = useBrand();
  const t = useT();
  const user = useAuthStore((s) => s.user);
  const exchangeRate = useExchangeRate();
  const [printing, setPrinting] = useState(false);

  // If the source carries a receiptId we fetch all siblings to rebuild the
  // multi-item receipt. Without one we reprint just the tapped row.
  const open = !!source || !!pending;
  const receiptId = source?.receiptId ?? pending?.receiptId ?? null;
  const online = useIsOnline();
  const qc = useQueryClient();
  const { data: siblings, isLoading } = useQuery({
    queryKey: ['sales', 'by-receipt', receiptId],
    queryFn: () => salesApi.byReceipt(receiptId!),
    // Offline there's nothing to ask: use the saved copy and the queue below.
    enabled: !!receiptId && open && online,
    staleTime: 30_000,
    retry: false,
  });

  // Sales of this receipt still waiting to sync — printable before they reach
  // the server (and the rest of a half-synced receipt).
  const pendingSales = useOfflineStore((st) => st.pendingSales);
  const queued = useMemo(
    () =>
      open
        ? pendingSales.filter((p) =>
            receiptId ? p.receiptId === receiptId : (pending?.ids ?? []).includes(p.id),
          )
        : [],
    [open, pendingSales, receiptId, pending],
  );

  // Product list for piecesPerCarton lookup — used so the reprint can render
  // the "X FC / ctn (N pcs)" line even though SaleTransaction doesn't carry
  // ppc directly. Falls back to no carton info if the product was renamed
  // or removed since the sale.
  const { data: products } = useQuery({
    queryKey: ['inventory', 'products'],
    queryFn: () => inventoryApi.listProducts(),
    enabled: open,
    staleTime: 5 * 60_000,
  });
  const ppcMap = useMemo(() => {
    const m = new Map<string, number | null>();
    for (const p of (products as { productName: string; piecesPerCarton: number | null }[] | undefined) ?? []) {
      m.set(p.productName, p.piecesPerCarton);
    }
    return m;
  }, [products]);
  // Pieces of each size in a carton of a multi-size product, "product|size".
  const sizePpcMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of (products as { productName: string; variants?: { label: string; piecesPerCarton: number }[] }[] | undefined) ?? []) {
      for (const v of p.variants ?? []) m.set(`${p.productName}|${v.label}`, v.piecesPerCarton);
    }
    return m;
  }, [products]);

  // Sibling rows from the API. When no receiptId, fall back to the trigger
  // row only — keeps legacy sales (pre-receiptId migration) reprintable as
  // single-item receipts.
  const rows: SaleRow[] = useMemo(() => {
    if (receiptId && Array.isArray(siblings)) return siblings as SaleRow[];
    // Offline (or the lookup failed): the copy saved when the receipt was
    // last opened, else the tapped row alone.
    if (receiptId) {
      const saved =
        (qc.getQueryData(['sales', 'by-receipt', receiptId]) as SaleRow[] | undefined) ??
        (qc.getQueryData(QK.salesReceipt(receiptId)) as (SaleRow & { rejectedAt?: string | null })[] | undefined)?.filter(
          (r) => !r.rejectedAt,
        );
      if (saved?.length) return saved;
    }
    return source ? [source] : [];
  }, [receiptId, siblings, source, qc]);

  const receiptData: ReceiptData | null = useMemo(() => {
    if (rows.length === 0 && queued.length === 0) return null;
    const rate = parseFloat(exchangeRate) || 1;
    // Carton sales regroup into one carton line; discounts come from the
    // price before the discount stored on each sale.
    const serverItems: ReceiptItem[] = saleRowsToReceiptLines(rows, rate, {
      product: (n) => ppcMap.get(n) ?? null,
      size: (n, label) => sizePpcMap.get(`${n}|${label}`) ?? null,
    });
    const items = [...serverItems, ...pendingReceiptItems(queued, rate, (n) => ppcMap.get(n) ?? null)];
    if (items.length === 0) return null;
    const grandTotalFc = items.reduce((sum, it) => sum + it.totalFc, 0);

    // The sales list is scoped to the selected branch, so the branch in use is
    // the one this sale was made at.
    const identity = receiptIdentity(user);

    // Seller = the actor who recorded the original sale (preserved on the row).
    const firstActor = rows.find((r) => r.actor)?.actor;
    const sellerName = firstActor ? undefined : user?.name ?? undefined;
    const sellerUsername = firstActor?.username ?? user?.username;

    const clientName =
      rows.find((r) => r.clientName)?.clientName ?? queued.find((q) => q.clientName)?.clientName ?? undefined;
    const clientPhone =
      rows.find((r) => r.clientPhone)?.clientPhone ?? queued.find((q) => q.clientPhone)?.clientPhone ?? undefined;
    const receiptIdent =
      rows.find((r) => r.receiptId)?.receiptId ?? receiptId ?? source?.id.slice(0, 6).toUpperCase();
    const when = rows[0]?.date ?? queued[0]?.recordedAt ?? new Date().toISOString();

    return {
      items,
      grandTotalFc,
      markupPct: 0,
      date: new Date(when).toLocaleString('fr-CD'),
      ...identity,
      sellerName,
      sellerUsername,
      receiptId: receiptIdent,
      clientName: clientName ?? undefined,
      clientPhone: clientPhone ?? undefined,
    };
  }, [rows, queued, ppcMap, sizePpcMap, exchangeRate, user, source, receiptId]);

  // Reset the printing flag when the modal closes.
  useEffect(() => {
    if (!open) setPrinting(false);
  }, [open]);

  if (!open) return null;

  const handlePrint = async () => {
    if (!receiptData) return;
    setPrinting(true);
    try {
      await printReceipt(receiptData);
      onClose();
    } catch (err) {
      if (usePrinterStore.getState().printer) {
        showAlert(t.printer.printFailed, getErrorMessage(err));
      } else {
        showAlert(t.printer.printFailed, t.printer.noPrinterPaired);
      }
    } finally {
      setPrinting(false);
    }
  };

  const handleShare = () => {
    if (!receiptData) return;
    void shareReceiptAsPdf(receiptData);
    onClose();
  };

  const total = receiptData?.grandTotalFc ?? 0;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 justify-end bg-black/50">
        <View className="bg-background rounded-t-3xl px-5 py-6 max-h-[85%]">
          <Text className="font-bold text-xl text-text mb-1">
            {t.sales.reprintTitle}
          </Text>
          <Text className="text-muted text-xs mb-3">
            {formatDate(source?.date ?? queued[0]?.recordedAt ?? new Date().toISOString())}
            {queued.length > 0 ? ` · ${t.sales.pendingSyncBadge}` : ''}
          </Text>

          {isLoading && online ? (
            <View className="items-center py-8">
              <ActivityIndicator color={brand.primary} />
              <Text className="text-muted text-sm mt-2">
                {t.sales.reprintLoading}
              </Text>
            </View>
          ) : !receiptData ? (
            <Text className="text-muted text-sm text-center py-8">{t.sales.reprintNeedsConnection}</Text>
          ) : (
            <ScrollView className="max-h-72 mb-3">
              {/* Client info */}
              {receiptData?.clientName || receiptData?.clientPhone ? (
                <View className="bg-card border border-border rounded-xl px-3 py-2 mb-3">
                  <Text className="text-muted text-xs">
                    {t.sales.clientLabel}
                  </Text>
                  <Text className="text-text font-semibold">
                    {receiptData?.clientName ?? ''}
                  </Text>
                  {receiptData?.clientPhone ? (
                    <Text className="text-muted text-sm">
                      {receiptData.clientPhone}
                    </Text>
                  ) : null}
                </View>
              ) : (
                <Text className="text-muted text-xs italic mb-3">
                  {t.sales.reprintNoClient}
                </Text>
              )}

              {/* Line items */}
              {receiptData?.items.map((it, idx) => (
                <View
                  key={`${it.productName}-${idx}`}
                  className="flex-row justify-between py-1.5 border-b border-border"
                >
                  <View className="flex-1 mr-2">
                    <Text className="text-text capitalize">
                      {it.productName} × {it.qty}
                    </Text>
                    {it.piecesPerCarton ? (
                      <Text className="text-muted text-xs">
                        {Math.round(it.unitPriceFc * it.piecesPerCarton).toLocaleString('fr-CD')} FC / ctn ({it.piecesPerCarton} pcs)
                      </Text>
                    ) : null}
                  </View>
                  <Text className="text-text font-semibold">
                    {Math.round(it.totalFc).toLocaleString('fr-CD')} FC
                  </Text>
                </View>
              ))}

              <View className="flex-row justify-between mt-3 pt-2 border-t-2 border-text">
                <Text className="text-text font-bold text-base">TOTAL</Text>
                <Text className="text-text font-bold text-base">
                  {Math.round(total).toLocaleString('fr-CD')} FC
                </Text>
              </View>
            </ScrollView>
          )}

          <View className="flex-row gap-2 mt-2">
            <Button label={t.sales.reprintClose} variant="ghost" onPress={onClose} className="flex-1" />
            <Button label={t.sales.reprintShare} variant="outline" onPress={handleShare} className="flex-1" />
            <Button
              label={t.sales.reprintPrint}
              onPress={() => void handlePrint()}
              loading={printing}
              className="flex-1"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}
