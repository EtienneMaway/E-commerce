import { useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  ActivityIndicator,
} from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  miniSettlementsApi,
  type MiniExpenseAllowance,
  type MiniExpenseSummary,
} from '../lib/api';
import { QK } from '../lib/query-keys';
import { Card } from './ui/Card';
import { StatCard } from './ui/StatCard';
import { EmptyState } from './ui/EmptyState';
import { MiniExpenseModal } from './forms/MiniExpenseModal';
import { formatDate, getErrorMessage } from '../lib/utils';
import { formatFcValue, useExchangeRate } from '../lib/currency';
import { SpendRemainingButton } from './SpendRemainingButton';
import { computeOfflineAllowance } from '../lib/mini-allowance';
import { useOfflineStore } from '../store/offline.store';
import { useT } from '../lib/i18n';
import { showAlert } from '../lib/alert';
import { PullRefreshControl } from './ui/PullRefreshControl';

/**
 * Mini-employee expense history. Lists every expense the mini has recorded — both
 * pending (counted in the next handover) and already handed over — plus any still
 * queued offline. The single "+" entry point records a mini expense (FC), which
 * is what surfaces in the handover report. This replaces the owner/full-employee
 * expenses page for minis, whose `/expenses` endpoints they can't access.
 */
export function MiniExpensesView() {
  const t = useT();
  const qc = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const isOffline = useOfflineStore((s) => s.isOffline);
  const removeSyncedExpenses = useOfflineStore((s) => s.removeSyncedExpenses);

  const { data, isLoading, refetch, isRefetching } = useQuery({
    queryKey: QK.miniExpensesAll,
    queryFn: () => miniSettlementsApi.listAllExpenses(),
    enabled: !isOffline,
  });
  const expenses = (data as MiniExpenseSummary[] | undefined) ?? [];

  const { data: allowanceData } = useQuery({
    queryKey: QK.miniExpenseAllowance,
    queryFn: miniSettlementsApi.expenseAllowance,
    enabled: !isOffline,
    staleTime: 10_000,
  });
  // Offline the ceiling is recomputed locally from the go-offline snapshot plus
  // the queue, so what is left to spend stays live while disconnected.
  const offlineState = useOfflineStore();
  const allowance = isOffline
    ? computeOfflineAllowance({
        snapshot: offlineState.allowanceSnapshot,
        cachedProducts: offlineState.cachedProducts,
        pendingSales: offlineState.pendingSales,
        pendingRejections: offlineState.pendingRejections,
        pendingExpenses: offlineState.pendingExpenses,
        snapshotRate: offlineState.snapshotRate,
      }) ?? undefined
    : (allowanceData as MiniExpenseAllowance | undefined);

  const systemRate = parseFloat(useExchangeRate());

  // Expenses recorded offline (queued, not yet synced to the server).
  const queued = useOfflineStore((s) => s.pendingExpenses).filter((e) => e.kind === 'mini');

  const catLabel = (c: string): string =>
    t.miniEmployee.expenseCat[c as keyof typeof t.miniEmployee.expenseCat] ?? c;

  // Total of everything the mini has spent (synced + queued), in FC.
  const totalFc =
    expenses.reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0) +
    queued.reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => miniSettlementsApi.deleteExpense(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.miniExpensesAll });
      qc.invalidateQueries({ queryKey: QK.miniExpenses });
      qc.invalidateQueries({ queryKey: ['mini-settlements', 'handover-preview'] });
    },
    onError: (err) => showAlert(t.common.error, getErrorMessage(err)),
  });

  const confirmDelete = (e: MiniExpenseSummary) => {
    // Handed-over expenses are part of a submitted settlement — not deletable.
    if (e.settlementId) return;
    showAlert(t.expenses.deleteConfirmTitle, t.expenses.deleteConfirmBody, [
      { text: t.common.cancel, style: 'cancel' },
      { text: t.expenses.deleteBtn, style: 'destructive', onPress: () => deleteMutation.mutate(e.id) },
    ]);
  };

  const StatusBadge = ({ label, tone }: { label: string; tone: 'pending' | 'done' | 'sync' }) => {
    const cls =
      tone === 'done'
        ? 'bg-success-light'
        : tone === 'sync'
          ? 'bg-primary-light'
          : 'bg-warning-light';
    const txt =
      tone === 'done'
        ? 'text-success'
        : tone === 'sync'
          ? 'text-primary'
          : 'text-warning';
    return (
      <View className={`px-2 py-0.5 rounded-full ${cls}`}>
        <Text className={`text-[10px] font-bold uppercase tracking-wide ${txt}`}>{label}</Text>
      </View>
    );
  };

  return (
    <View className="flex-1 bg-background">
      <ScrollView
        contentContainerClassName="px-4 pt-4 pb-24"
        refreshControl={<PullRefreshControl onRefresh={refetch} enabled={!isOffline} />}
      >
        {/* Total card */}
        <Card>
          <Text className="text-muted text-xs font-medium uppercase tracking-wide">
            {t.miniEmployee.expensesTotalSpent}
          </Text>
          <Text className="text-3xl font-bold text-text mt-1">{formatFcValue(totalFc)}</Text>
          <Text className="text-muted text-xs mt-1">
            {expenses.length + queued.length} {t.expenses.countLabel}
          </Text>
        </Card>

        {/* The allowance above already counts queued expenses (offline it is
            recomputed from the queue), so they are not passed again. */}
        <SpendRemainingButton
          className="mt-3"
          isOffline={isOffline}
          input={{
            profitLedgerUsd: null,
            dailyAllowanceUsd: null,
            miniAllowanceFc: allowance?.remainingFc ?? null,
            systemRate,
            marketRate: null,
          }}
        />

        {/* The spending ceiling, side by side: what this round's sales have
            earned them, and what is left of it — so the cap is known before
            they start typing an amount. */}
        {allowance && (
          <>
            <View className="flex-row gap-3 mt-4">
              <StatCard
                label={t.miniEmployee.expenseAllowanceTotal}
                value={formatFcValue(allowance.allowanceFc)}
              />
              <StatCard
                label={t.miniEmployee.expenseAllowanceLeft}
                value={formatFcValue(allowance.remainingFc)}
                // Nothing left reads as a stop sign, not a neutral figure.
                color={parseFloat(allowance.remainingFc) > 0 ? 'success' : 'danger'}
              />
            </View>
            <Text className="text-muted text-xs mt-2 px-1">
              {t.miniEmployee.expenseAllowanceHint(
                allowance.pct,
                formatFcValue(allowance.profitFc ?? '0'),
              )}
            </Text>
          </>
        )}

        {/* Queued offline — recorded but not yet synced */}
        {queued.length > 0 && (
          <Card className="mt-4 border border-primary/30">
            <Text className="text-primary text-xs font-semibold uppercase tracking-wide mb-2">
              🔄 {t.expenses.pendingSyncLabel(queued.length)}
            </Text>
            {queued.map((e) => (
              <Pressable
                key={e.id}
                onLongPress={() => removeSyncedExpenses([e.id])}
                className="flex-row justify-between items-center py-1.5"
              >
                <View className="flex-1 pr-3">
                  <Text className="text-text text-sm">{catLabel(e.category)}</Text>
                  {e.description ? (
                    <Text className="text-muted text-xs" numberOfLines={1}>{e.description}</Text>
                  ) : null}
                </View>
                <View className="items-end gap-1">
                  <Text className="text-text font-semibold text-sm">{formatFcValue(e.amount)}</Text>
                  <StatusBadge label={t.miniEmployee.expenseStatusSyncing} tone="sync" />
                </View>
              </Pressable>
            ))}
          </Card>
        )}

        {/* Synced history */}
        <View className="mt-4">
          {isLoading ? (
            <View className="py-8 items-center">
              <ActivityIndicator />
            </View>
          ) : expenses.length === 0 && queued.length === 0 ? (
            <EmptyState title={t.miniEmployee.expensesEmpty} />
          ) : (
            expenses.map((e) => {
              const handedOver = !!e.settlementId;
              return (
                <Pressable
                  key={e.id}
                  onLongPress={() => confirmDelete(e)}
                  className="bg-card border border-border rounded-xl px-4 py-3 mb-2"
                >
                  <View className="flex-row justify-between items-start">
                    <View className="flex-1 pr-3">
                      <Text className="text-text font-semibold text-sm">{catLabel(e.category)}</Text>
                      {e.description ? (
                        <Text className="text-muted text-xs mt-0.5" numberOfLines={2}>
                          {e.description}
                        </Text>
                      ) : null}
                      <Text className="text-muted text-xs mt-1">{formatDate(e.createdAt)}</Text>
                    </View>
                    <View className="items-end gap-1">
                      <Text className="text-text font-bold text-base">{formatFcValue(e.amount)}</Text>
                      <StatusBadge
                        label={handedOver ? t.miniEmployee.expenseStatusHandedOver : t.miniEmployee.expenseStatusPending}
                        tone={handedOver ? 'done' : 'pending'}
                      />
                    </View>
                  </View>
                </Pressable>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* FAB */}
      <Pressable
        onPress={() => setModalOpen(true)}
        className="absolute right-5 bottom-6 bg-primary rounded-full w-14 h-14 items-center justify-center shadow-lg"
        style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.92 : 1 }] })}
      >
        <Text className="text-white text-3xl leading-7">+</Text>
      </Pressable>

      <MiniExpenseModal visible={modalOpen} onClose={() => setModalOpen(false)} />
    </View>
  );
}
