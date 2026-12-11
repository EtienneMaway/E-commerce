import { ScrollView, View, Text, TouchableOpacity, ActivityIndicator, Pressable } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { salesApi, inventoryApi, type ReceiptSummary } from '../../lib/api';
import { saleRowsToReceiptLines } from '../../lib/receipt-lines';
import { QK } from '../../lib/query-keys';
import { useFormatCurrency } from '../../lib/currency';
import { formatDate } from '../../lib/utils';
import { personHandle } from '../../lib/person';
import { useT } from '../../lib/i18n';
import { FormModal } from '../ui/FormModal';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';

/** One line of a receipt as the API returns it. */
export interface ReceiptLine {
  id: string;
  productName: string;
  variantId?: string | null;
  variantLabel?: string | null;
  qtySold: number;
  unitCost: string;
  salePrice: string;
  profit: string;
  isLoss: boolean;
  date: string;
  clientName?: string | null;
  clientPhone?: string | null;
  receiptId?: string | null;
  actor?: { id: string; username: string } | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  /** Price before a discount (per piece; per CARTON on a carton sale). */
  originalUnitPrice?: string | null;
  /** Rows of one whole-carton sale share this. */
  cartonSaleId?: string | null;
}

/** What the sheet lists: one carton sale (several size rows) or one line. */
interface Group {
  key: string;
  rows: ReceiptLine[];
}

interface Props {
  receipt: ReceiptSummary | null;
  onClose: () => void;
  onReprint: (line: ReceiptLine) => void;
  /** Void one line (a product entered by mistake). Omitted where not allowed. */
  onRejectLine?: (line: ReceiptLine) => void;
}

/**
 * What was bought on one receipt: each product with its quantity, price, line
 * total and profit (voided lines struck through), and a reprint button.
 * Rejecting is press-and-hold only, so a tap meant for print never rejects:
 * hold a product here to reject it, hold the receipt in the list to reject it all.
 */
export function ReceiptDetailSheet({ receipt, onClose, onReprint, onRejectLine }: Props) {
  const t = useT();
  const formatCurrency = useFormatCurrency();
  const { data, isLoading, isError } = useQuery({
    queryKey: QK.salesReceipt(receipt?.receiptId ?? ''),
    queryFn: () => salesApi.receipt(receipt!.receiptId) as Promise<ReceiptLine[]>,
    enabled: !!receipt,
    staleTime: 15_000,
  });
  // Carton sizes, to turn a carton sale's size rows back into cartons.
  const { data: products } = useQuery({
    queryKey: QK.inventoryProducts,
    queryFn: () => inventoryApi.listProducts(),
    enabled: !!receipt,
    staleTime: 5 * 60_000,
  });
  if (!receipt) return null;

  const ppc = {
    product: (n: string): number | null => products?.find((p) => p.productName === n)?.piecesPerCarton ?? null,
    size: (n: string, label: string): number | null =>
      products?.find((p) => p.productName === n)?.variants?.find((v) => v.label === label)?.piecesPerCarton ?? null,
  };
  const lines = data ?? [];
  const live = lines.filter((l) => !l.rejectedAt);
  const total = live.reduce((s, l) => s + parseFloat(l.salePrice) * l.qtySold, 0);
  const profit = live.reduce((s, l) => s + parseFloat(l.profit), 0);
  // Like the printed receipt: a whole-carton sale is ONE line, and the
  // discount shows once as a total.
  const groups: Group[] = [];
  for (const l of lines) {
    const g = l.cartonSaleId ? groups.find((x) => x.key === l.cartonSaleId) : undefined;
    if (g) g.rows.push(l);
    else groups.push({ key: l.cartonSaleId ?? l.id, rows: [l] });
  }
  const discount = saleRowsToReceiptLines(live, 1, ppc).reduce((s, x) => s + (x.discountFc ?? 0), 0);

  return (
    <FormModal visible onRequestClose={onClose}>
      <ScrollView className="flex-1 bg-background" contentContainerClassName="px-5 py-7">
        <View className="flex-row justify-between items-start mb-1">
          <View className="flex-1 mr-3">
            <Text className="font-mono text-[10px] uppercase tracking-widest text-muted">{t.sales.receiptNo}</Text>
            <Text className="font-bold text-2xl text-text">{receipt.receiptId}</Text>
          </View>
          <TouchableOpacity onPress={onClose}>
            <Text className="text-primary font-medium">{t.common.back}</Text>
          </TouchableOpacity>
        </View>
        <Text className="text-muted text-xs mb-1">
          {formatDate(receipt.date)}
          {receipt.actor ? ` · ${personHandle(receipt.actor, t.common.formerEmployee)}` : ''}
        </Text>
        {(receipt.clientName || receipt.clientPhone) && (
          <View className="flex-row items-center gap-1.5 mb-1">
            <Icon name="user" size={12} tone="muted" />
            <Text className="text-text text-xs font-medium">{receipt.clientName ?? ''}</Text>
            {receipt.clientPhone ? <Text className="text-muted text-xs">{receipt.clientPhone}</Text> : null}
          </View>
        )}

        {isLoading ? (
          <ActivityIndicator className="mt-8" />
        ) : isError && !lines.length ? (
          <Text className="text-muted text-center mt-8">{t.sales.receiptOffline}</Text>
        ) : (
          <>
            <View className="mt-4">
              {groups.map((g, i) => {
                const voided = g.rows.every((r) => !!r.rejectedAt);
                const shown = voided ? g.rows : g.rows.filter((r) => !r.rejectedAt);
                // The receipt line(s) for this group: a carton sale regroups to one.
                const out = saleRowsToReceiptLines(shown, 1, ppc);
                const line = out[0];
                const isCarton = out.length === 1 && !!line?.cartons;
                const groupProfit = shown.reduce((s2, r) => s2 + parseFloat(r.profit), 0);
                const single = g.rows.length === 1 ? g.rows[0] : null;
                const saved = out.reduce((s2, x) => s2 + (x.discountFc ?? 0), 0);
                const before = out.reduce((s2, x) => s2 + x.totalFc + (x.discountFc ?? 0), 0);
                return (
                  <Pressable
                    key={g.key}
                    // One product: hold it to reject it. A carton sale goes as a
                    // whole — hold the receipt in the list.
                    onLongPress={!voided && single && onRejectLine ? () => onRejectLine(single) : undefined}
                    className="bg-card border border-border rounded-2xl px-4 py-3 mb-2"
                    style={{ opacity: voided ? 0.6 : 1 }}
                  >
                    <View className="flex-row justify-between items-start">
                      <Text
                        className={`flex-1 mr-2 font-semibold text-[15px] capitalize ${voided ? 'text-muted line-through' : 'text-text'}`}
                        numberOfLines={2}
                      >
                        {i + 1}. {isCarton ? g.rows[0].productName : line?.productName ?? g.rows[0].productName}
                      </Text>
                      <Text className={`font-mono-bold text-sm ${voided ? 'text-muted line-through' : 'text-text'}`}>
                        {formatCurrency(before.toFixed(4))}
                      </Text>
                    </View>
                    <View className="flex-row justify-between items-center mt-1.5">
                      <Text className="text-muted text-xs">
                        {isCarton
                          ? `${line.cartons} ctn × ${formatCurrency(((line.totalFc + (line.discountFc ?? 0)) / line.cartons!).toFixed(4))}`
                          : `×${shown.reduce((n, r) => n + r.qtySold, 0)} · ${formatCurrency(
                              ((line.totalFc + (line.discountFc ?? 0)) / Math.max(1, line.qty)).toFixed(4),
                            )}`}
                        {saved > 0 ? `  · −${formatCurrency(saved.toFixed(4))}` : ''}
                      </Text>
                      {voided ? (
                        <Text className="text-danger font-mono text-[10px] uppercase tracking-wider">{t.sales.rejectedBadge}</Text>
                      ) : (
                        <Badge
                          label={
                            groupProfit < 0
                              ? t.sales.loss(formatCurrency(Math.abs(groupProfit).toFixed(4)))
                              : `+${formatCurrency(groupProfit.toFixed(4))}`
                          }
                          variant={groupProfit < 0 ? 'loss' : 'profit'}
                        />
                      )}
                    </View>
                    {voided && g.rows[0].rejectionReason ? (
                      <Text className="text-muted text-xs mt-1 italic">“{g.rows[0].rejectionReason}”</Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>

            {discount > 0 && (
              <View className="bg-surface rounded-2xl px-4 py-2.5 mt-2">
                <View className="flex-row justify-between">
                  <Text className="text-muted text-xs">{t.sales.subtotal}</Text>
                  <Text className="text-text text-xs">{formatCurrency((total + discount).toFixed(4))}</Text>
                </View>
                <View className="flex-row justify-between mt-0.5">
                  <Text className="text-muted text-xs">{t.giveDiscount.discountLine}</Text>
                  <Text className="text-success text-xs font-semibold">− {formatCurrency(discount.toFixed(4))}</Text>
                </View>
              </View>
            )}
            <View className="bg-surface rounded-2xl px-4 py-3 mt-2 flex-row">
              <View className="flex-1">
                <Text className="font-mono text-[9px] uppercase tracking-widest text-muted">{t.sales.totalPaid}</Text>
                <Text className="font-mono-bold text-text text-base mt-0.5">{formatCurrency(total.toFixed(4))}</Text>
              </View>
              <View className="flex-1 items-end">
                <Text className="font-mono text-[9px] uppercase tracking-widest text-muted">{t.sales.profitLabel}</Text>
                <Text className={`font-mono-bold text-base mt-0.5 ${profit < 0 ? 'text-danger' : 'text-primary'}`}>
                  {formatCurrency(profit.toFixed(4))}
                </Text>
              </View>
            </View>

            {live.length > 0 && (
              <>
                <Button label={t.sales.reprintReceipt} icon="printer" variant="primary" onPress={() => onReprint(live[0])} className="mt-4" />
                {onRejectLine && <Text className="text-muted text-[11px] text-center mt-3">{t.sales.holdLineToReject}</Text>}
              </>
            )}
          </>
        )}
      </ScrollView>
    </FormModal>
  );
}
