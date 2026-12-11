import { ScrollView, View, Text, TouchableOpacity, ActivityIndicator } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { miniSettlementsApi, type ActiveTeamMember, type HandoverPreview } from '../../lib/api';
import { QK } from '../../lib/query-keys';
import { formatFcValue } from '../../lib/currency';
import { useBrand } from '../../lib/theme';
import { breakdownQuantity, formatBreakdown, getErrorMessage } from '../../lib/utils';
import { Button } from '../ui/Button';
import { useT } from '../../lib/i18n';
import { useOfflineStore } from '../../store/offline.store';
import { syncPendingSales } from '../../lib/sync';
import { showAlert } from '../../lib/alert';
import { FormModal } from '../ui/FormModal';

interface Props {
  visible: boolean;
  onClose: () => void;
}

/**
 * Mini-employee close-out. Shows, automatically, what each product sold generated
 * (revenue, the mini's profit, and what's owed to the owner), the total cash to
 * hand over (owed − expenses), and — cleanly separated — the unsold items being
 * handed back. The mini just reviews and confirms.
 */
export function HandoverModal({ visible, onClose }: Props) {
  const brand = useBrand();
  const t = useT();
  const qc = useQueryClient();

  // The preview is computed server-side from *synced* rows. Anything still in
  // the offline queue would understate the cash owed (unsynced sales) and land
  // its expenses on the next cycle instead of this one (the API claims only
  // already-persisted expenses onto the handover). So the queue must drain
  // before the mini is shown — let alone asked to confirm — a cash figure.
  const { isOffline, pendingSales, pendingExpenses } = useOfflineStore();
  const queued = pendingSales.length + pendingExpenses.length;
  const blocked = isOffline || queued > 0;

  const { data, isLoading, error } = useQuery({
    queryKey: ['mini-settlements', 'handover-preview'],
    queryFn: () => miniSettlementsApi.handoverPreview(),
    enabled: visible && !blocked,
    staleTime: 5_000,
  });

  // Who the employer recorded as being out with these goods. Read-only here —
  // the list is maintained on the dashboard and travels onto this handover.
  const { data: teamData } = useQuery({
    queryKey: QK.miniTeam,
    queryFn: miniSettlementsApi.myTeam,
    enabled: visible && !blocked,
    staleTime: 30_000,
  });
  const team = (teamData as ActiveTeamMember[] | undefined) ?? [];

  const { mutate: runSync, isPending: syncing } = useMutation({
    mutationFn: syncPendingSales,
    onSuccess: (result) => {
      if (result.failed > 0) {
        showAlert(t.miniEmployee.handoverSyncFailed, result.errors.join('\n'));
        return;
      }
      qc.invalidateQueries({ queryKey: ['mini-settlements', 'handover-preview'] });
      qc.invalidateQueries({ queryKey: ['mini-settlements', 'stats'] });
      qc.invalidateQueries({ queryKey: QK.miniExpenses });
      qc.invalidateQueries({ queryKey: QK.miniExpenseAllowance });
    },
    onError: (err) => showAlert(t.common.error, getErrorMessage(err)),
  });

  const preview = data as HandoverPreview | undefined;
  const sold = preview?.sold ?? [];
  const returns = preview?.returns ?? [];
  const expenses = preview?.expenses ?? [];
  // Voided sales this cycle. No money attached — the pieces are already in the
  // returns below; this is the record of the correction.
  const rejected = preview?.rejected ?? [];
  // Everything the mini sees is FC-native at each consignment's locked rate
  // (server-computed) so a rate change never moves it. The USD `cashForSold` is
  // still what books on the owner's (USD) ledger at handover.
  const cashForSoldUsd = parseFloat(preview?.cashForSold ?? '0') || 0;
  const cashForSoldFc = parseFloat(preview?.cashForSoldFc ?? '0') || 0;
  const profitFc = parseFloat(preview?.profitMadeFc ?? '0') || 0;
  const expensesFc = parseFloat(preview?.expensesFc ?? '0') || 0;
  // Current rule: expenses come out of the mini's own profit, so the full agreed
  // value is handed over. (An older server still nets them off the cash.)
  const expensesFromProfit = preview?.expensesDeducted === false;
  const netFc = expensesFromProfit ? cashForSoldFc : Math.max(0, cashForSoldFc - expensesFc);
  const profitKeptFc = profitFc - expensesFc;

  const hasSomething = cashForSoldUsd > 0 || returns.length > 0 || expenses.length > 0;

  const { mutate, isPending } = useMutation({
    mutationFn: () =>
      miniSettlementsApi.create({
        ...(cashForSoldUsd > 0
          ? { cashAmount: cashForSoldUsd.toFixed(4), cashAmountFc: cashForSoldFc.toFixed(4) }
          : {}),
        ...(returns.length > 0
          ? {
              returns: returns.map((l) => ({
                productName: l.productName,
                quantity: l.quantity,
                ...(l.variantId ? { variantId: l.variantId } : {}),
              })),
            }
          : {}),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.miniSettlementsOutgoing });
      qc.invalidateQueries({ queryKey: QK.inventoryProducts });
      qc.invalidateQueries({ queryKey: QK.inventory() });
      qc.invalidateQueries({ queryKey: QK.miniBalance });
      qc.invalidateQueries({ queryKey: QK.miniExpenses });
      qc.invalidateQueries({ queryKey: ['mini-settlements', 'handover-preview'] });
      qc.invalidateQueries({ queryKey: ['mini-settlements', 'stats'] });
      // The handover claims the team, so the next cycle starts with none.
      qc.invalidateQueries({ queryKey: QK.miniTeam });
      onClose();
      showAlert('✅', t.miniEmployee.handoverSubmitted);
    },
    onError: (err) => showAlert(t.common.error, getErrorMessage(err)),
  });

  return (
    <FormModal visible={visible} onRequestClose={onClose}>
      <ScrollView className="flex-1 bg-background" contentContainerClassName="px-6 py-8">
        <View className="flex-row justify-between items-center mb-2">
          <Text className="font-bold text-2xl text-text">{t.miniEmployee.handoverTitle}</Text>
          <TouchableOpacity onPress={onClose}>
            <Text className="text-primary font-medium">{t.common.cancel}</Text>
          </TouchableOpacity>
        </View>
        <Text className="text-muted text-sm mb-5">{t.miniEmployee.handoverAutoSubtitle}</Text>

        {blocked ? (
          <View className="mt-4 bg-warning-light border border-warning/30 rounded-2xl px-4 py-4">
            <Text className="text-warning font-semibold text-base">
              {isOffline ? t.miniEmployee.handoverOfflineTitle : t.miniEmployee.handoverSyncTitle}
            </Text>
            <Text className="text-warning text-sm mt-1">
              {isOffline
                ? t.miniEmployee.handoverOfflineSub
                : t.miniEmployee.handoverSyncSub(queued)}
            </Text>
            {!isOffline && (
              <Button
                label={t.miniEmployee.handoverSyncNow}
                onPress={() => runSync()}
                loading={syncing}
                className="mt-4"
              />
            )}
          </View>
        ) : isLoading ? (
          <ActivityIndicator className="mt-8" />
        ) : error ? (
          <Text className="text-danger text-center mt-10">{getErrorMessage(error)}</Text>
        ) : !hasSomething ? (
          <Text className="text-muted text-center mt-10">{t.miniEmployee.handoverNothingOwed}</Text>
        ) : (
          <>
            {/* ── What you sold ── */}
            <Text className="text-xs font-bold uppercase tracking-wider text-primary mb-2">
              {t.miniEmployee.handoverSoldSection}
            </Text>
            {sold.length === 0 ? (
              <Text className="text-muted text-sm mb-2">{t.miniEmployee.miniNoSalesShort}</Text>
            ) : (
              sold.map((s) => (
                <View
                  key={s.variantId ?? s.productName}
                  className="bg-card border border-border rounded-xl px-4 py-3 mb-2"
                >
                  <View className="flex-row justify-between items-center">
                    <Text className="text-text font-semibold capitalize flex-1 mr-2">
                      {s.productName}
                      {s.variantLabel ? ` · ${s.variantLabel}` : ''}
                    </Text>
                    <Text className="text-muted text-xs text-right flex-shrink">
                      {formatBreakdown(breakdownQuantity(s.qtySold, s.piecesPerCarton))}
                    </Text>
                  </View>
                  <View className="flex-row justify-between mt-1.5">
                    <Text className="text-muted text-xs">{t.miniEmployee.handoverRevenue}</Text>
                    <Text className="text-text text-xs">
                      {formatFcValue((parseFloat(s.agreedValueFc) || 0) + (parseFloat(s.profitFc) || 0))}
                    </Text>
                  </View>
                  <View className="flex-row justify-between mt-0.5">
                    <Text className="text-muted text-xs">{t.miniEmployee.handoverProfit}</Text>
                    <Text className="text-xs" style={{ color: brand.success }}>{formatFcValue(s.profitFc)}</Text>
                  </View>
                  <View className="flex-row justify-between mt-0.5">
                    <Text className="text-muted text-xs">{t.miniEmployee.handoverOwed}</Text>
                    <Text className="text-text text-xs font-semibold">{formatFcValue(s.agreedValueFc)}</Text>
                  </View>
                </View>
              ))
            )}

            {/* ── Cash summary ── */}
            <View className="mt-3 bg-primary/10 border border-primary/30 rounded-2xl px-4 py-3">
              <View className="flex-row justify-between">
                <Text className="text-muted text-sm">{t.miniEmployee.handoverSoldCash}</Text>
                <Text className="text-text text-sm">{formatFcValue(cashForSoldFc)}</Text>
              </View>
              {!expensesFromProfit && expensesFc > 0 && (
                <View className="flex-row justify-between mt-1">
                  <Text className="text-muted text-sm">{t.miniEmployee.handoverExpenses}</Text>
                  <Text className="text-danger text-sm">− {formatFcValue(expensesFc)}</Text>
                </View>
              )}
              <View className="flex-row justify-between mt-2 pt-2 border-t border-primary/20">
                <Text className="text-text font-semibold">{t.miniEmployee.handoverTotalCash}</Text>
                <Text className="font-bold text-xl text-text">{formatFcValue(netFc)}</Text>
              </View>
            </View>

            {/* ── Your profit: what you sold above the agreed price, less your expenses ── */}
            <View className="mt-3 bg-success/10 border border-success/30 rounded-2xl px-4 py-3">
              <View className="flex-row justify-between">
                <Text className="text-muted text-sm">{t.miniEmployee.handoverProfitMade}</Text>
                <Text className="text-sm font-semibold" style={{ color: brand.success }}>{formatFcValue(profitFc)}</Text>
              </View>
              {expensesFromProfit && expensesFc > 0 && (
                <View className="flex-row justify-between mt-1">
                  <Text className="text-muted text-sm">{t.miniEmployee.handoverExpensesFromProfit}</Text>
                  <Text className="text-danger text-sm">− {formatFcValue(expensesFc)}</Text>
                </View>
              )}
              {expensesFromProfit && (
                <View className="flex-row justify-between mt-2 pt-2 border-t border-success/20">
                  <Text className="text-text font-semibold">{t.miniEmployee.handoverProfitKept}</Text>
                  <Text className="font-bold text-lg" style={{ color: profitKeptFc >= 0 ? brand.success : brand.danger }}>
                    {formatFcValue(profitKeptFc)}
                  </Text>
                </View>
              )}
              {/* The profit is handed over too, into the employer's mini-profits drawer. */}
              {expensesFromProfit && (
                <View className="flex-row justify-between mt-2 pt-2 border-t border-success/20">
                  <Text className="text-text font-bold">{t.miniEmployee.handoverAllCash}</Text>
                  <Text className="font-bold text-xl text-text">{formatFcValue(netFc + Math.max(0, profitKeptFc))}</Text>
                </View>
              )}
            </View>

            {/* ── Expenses spent (paid from the mini's profit) ── */}
            {expenses.length > 0 && (
              <>
                <Text className="text-xs font-bold uppercase tracking-wider text-primary mt-6 mb-2">
                  {t.miniEmployee.handoverExpensesSection}
                </Text>
                {expenses.map((e, i) => (
                  <View
                    key={`${e.category}-${i}`}
                    className="bg-card border border-border rounded-xl px-4 py-2.5 mb-2 flex-row justify-between"
                  >
                    <Text className="text-text text-sm">
                      {t.miniEmployee.expenseCat[e.category as keyof typeof t.miniEmployee.expenseCat] ?? e.category}
                      {e.description ? ` · ${e.description}` : ''}
                    </Text>
                    <Text className="text-danger text-sm">− {formatFcValue(e.amount)}</Text>
                  </View>
                ))}
              </>
            )}

            {/* ── Sales rejected as mistakes (record only, no money attached) ── */}
            {rejected.length > 0 && (
              <>
                <Text className="text-xs font-bold uppercase tracking-wider text-primary mt-6 mb-2">
                  {t.miniEmployee.handoverRejectedSection}
                </Text>
                {rejected.map((r, i) => (
                  <View
                    key={`${r.variantId ?? r.productName}-${i}`}
                    className="bg-card border border-border rounded-xl px-4 py-2.5 mb-2"
                  >
                    <View className="flex-row justify-between">
                      <Text className="text-text text-sm capitalize">
                        {r.productName}
                        {r.variantLabel ? ` · ${r.variantLabel}` : ''}
                      </Text>
                      <Text className="text-muted text-sm">×{r.qtySold}</Text>
                    </View>
                    {r.reason ? (
                      <Text className="text-muted text-xs mt-0.5 italic">“{r.reason}”</Text>
                    ) : null}
                  </View>
                ))}
                <Text className="text-muted text-xs mb-1">
                  {t.miniEmployee.handoverRejectedHint}
                </Text>
              </>
            )}

            {/* ── Team out with the goods (record only, no money attached) ── */}
            {team.length > 0 && (
              <>
                <Text className="text-xs font-bold uppercase tracking-wider text-primary mt-6 mb-2">
                  {t.miniEmployee.teamSection}
                </Text>
                {team.map((m) => (
                  <View
                    key={m.id}
                    className="bg-card border border-border rounded-xl px-4 py-2.5 mb-2 flex-row justify-between"
                  >
                    <Text className="text-text text-sm">{m.name}</Text>
                    <Text className="text-muted text-sm">
                      {m.phone ?? t.miniEmployee.teamNoPhone}
                    </Text>
                  </View>
                ))}
              </>
            )}

            {/* ── Returning to owner ── */}
            <Text className="text-xs font-bold uppercase tracking-wider text-primary mt-6 mb-2">
              {t.miniEmployee.handoverReturnsSection}
            </Text>
            {returns.length === 0 ? (
              <Text className="text-muted text-sm">{t.miniEmployee.handoverNothingToReturn}</Text>
            ) : (
              returns.map((l) => (
                <View
                  key={l.variantId ?? l.productName}
                  className="bg-card border border-border rounded-xl px-4 py-2.5 mb-2 flex-row justify-between"
                >
                  <Text className="text-text text-sm capitalize flex-1 mr-2">
                    {l.productName}
                    {l.variantLabel ? ` · ${l.variantLabel}` : ''}
                  </Text>
                  <Text className="text-muted text-sm text-right flex-shrink">
                    {formatBreakdown(breakdownQuantity(l.quantity, l.piecesPerCarton))}
                  </Text>
                </View>
              ))
            )}

            <Button
              label={t.miniEmployee.handoverSubmit}
              onPress={() => mutate()}
              loading={isPending}
              className="mt-6"
            />
          </>
        )}
      </ScrollView>
    </FormModal>
  );
}
