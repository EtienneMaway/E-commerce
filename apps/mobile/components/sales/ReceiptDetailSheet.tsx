import { ScrollView, View, Text, TouchableOpacity, ActivityIndicator, Pressable } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { salesApi, type ReceiptSummary } from '../../lib/api';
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
}

interface Props {
  receipt: ReceiptSummary | null;
  onClose: () => void;
  onReprint: (line: ReceiptLine) => void;
  /** Void one line (a product entered by mistake). Omitted where not allowed. */
  onRejectLine?: (line: ReceiptLine) => void;
  /** Void the whole receipt. Omitted where not allowed. */
  onRejectReceipt?: (receipt: ReceiptSummary, lines: ReceiptLine[]) => void;
}

/**
 * What was bought on one receipt: each product with its quantity, price, line
 * total and profit (voided lines struck through), plus reprint and reject.
 */
export function ReceiptDetailSheet({ receipt, onClose, onReprint, onRejectLine, onRejectReceipt }: Props) {
  const t = useT();
  const formatCurrency = useFormatCurrency();
  const { data, isLoading, isError } = useQuery({
    queryKey: QK.salesReceipt(receipt?.receiptId ?? ''),
    queryFn: () => salesApi.receipt(receipt!.receiptId) as Promise<ReceiptLine[]>,
    enabled: !!receipt,
    staleTime: 15_000,
  });
  if (!receipt) return null;

  const lines = data ?? [];
  const live = lines.filter((l) => !l.rejectedAt);
  const total = live.reduce((s, l) => s + parseFloat(l.salePrice) * l.qtySold, 0);
  const profit = live.reduce((s, l) => s + parseFloat(l.profit), 0);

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
              {lines.map((l, i) => {
                const voided = !!l.rejectedAt;
                const lineTotal = (parseFloat(l.salePrice) * l.qtySold).toFixed(4);
                return (
                  <Pressable
                    key={l.id}
                    onLongPress={!voided && onRejectLine ? () => onRejectLine(l) : undefined}
                    className="bg-card border border-border rounded-2xl px-4 py-3 mb-2"
                    style={{ opacity: voided ? 0.6 : 1 }}
                  >
                    <View className="flex-row justify-between items-start">
                      <Text
                        className={`flex-1 mr-2 font-semibold text-[15px] capitalize ${voided ? 'text-muted line-through' : 'text-text'}`}
                        numberOfLines={2}
                      >
                        {i + 1}. {l.productName}
                        {l.variantLabel ? ` · ${l.variantLabel}` : ''}
                      </Text>
                      <Text className={`font-mono-bold text-sm ${voided ? 'text-muted line-through' : 'text-text'}`}>
                        {formatCurrency(lineTotal)}
                      </Text>
                    </View>
                    <View className="flex-row justify-between items-center mt-1.5">
                      <Text className="text-muted text-xs">
                        ×{l.qtySold} · {formatCurrency(l.salePrice)}
                      </Text>
                      {voided ? (
                        <Text className="text-danger font-mono text-[10px] uppercase tracking-wider">{t.sales.rejectedBadge}</Text>
                      ) : (
                        <Badge
                          label={
                            l.isLoss
                              ? t.sales.loss(formatCurrency(Math.abs(parseFloat(l.profit)).toFixed(4)))
                              : `+${formatCurrency(l.profit)}`
                          }
                          variant={l.isLoss ? 'loss' : 'profit'}
                        />
                      )}
                    </View>
                    {voided && l.rejectionReason ? (
                      <Text className="text-muted text-xs mt-1 italic">“{l.rejectionReason}”</Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>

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
                <Button label={t.sales.reprintReceipt} icon="printer" variant="outline" onPress={() => onReprint(live[0])} className="mt-4" />
                {onRejectReceipt && (
                  <Button
                    label={t.sales.rejectReceiptBtn}
                    variant="danger"
                    onPress={() => onRejectReceipt(receipt, lines)}
                    className="mt-2"
                  />
                )}
                {onRejectLine && <Text className="text-muted text-[11px] text-center mt-3">{t.sales.holdLineToReject}</Text>}
              </>
            )}
          </>
        )}
      </ScrollView>
    </FormModal>
  );
}
