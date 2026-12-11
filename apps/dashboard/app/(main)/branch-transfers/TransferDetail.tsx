'use client';

import { useState } from 'react';
import { recordedDiscount } from '../../../lib/give-discount';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { branchTransfersApi, type BranchTransfer } from '../../../lib/api';
import { QK } from '../../../lib/query-keys';
import { formatDate, getErrorMessage } from '../../../lib/utils';
import { useFormatCurrency } from '../../../lib/currency';
import { useConfirm } from '../../../components/ui/ConfirmDialog';
import { useToast } from '../../../components/ui/Toast';
import { useT } from '../../../lib/i18n';
import { TransferStatusPill } from './StatusPills';
import { splitCartons } from '../../../lib/transfer-pick';
import { Button } from '../../../components/ui/Button';

interface Props {
  transfer: BranchTransfer;
  /** The branch the viewer is acting for; null under "All branches" (read-only). */
  currentShopId: string | null;
  canWrite: boolean;
  onClose: () => void;
}

const personName = (p: BranchTransfer['sentBy']): string => p?.name ?? p?.username ?? '—';

export default function TransferDetail({ transfer, currentShopId, canWrite, onClose }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const fmt = useFormatCurrency();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const inTransit = transfer.status === 'IN_TRANSIT';
  const isReceiver = canWrite && inTransit && currentShopId === transfer.toShopId;
  const isSender = canWrite && inTransit && currentShopId === transfer.fromShopId;

  const done = (): void => {
    qc.invalidateQueries({ queryKey: QK.branchTransfersAll });
    qc.invalidateQueries({ queryKey: QK.inventoryProducts });
    qc.invalidateQueries({ queryKey: QK.custodyMine });
    qc.invalidateQueries({ queryKey: QK.alerts });
    qc.invalidateQueries({ queryKey: ['inventory'] });
    onClose();
  };
  const fail = (e: unknown): void => {
    const message = getErrorMessage(e);
    setError(message);
    toast({ variant: 'error', title: t.toasts.errorTitle, description: message });
  };

  const receive = useMutation({
    mutationFn: () => branchTransfersApi.receive(transfer.id),
    onSuccess: () => {
      toast({
        variant: 'success',
        title: t.branchTransfers.toastReceivedTitle,
        description: t.branchTransfers.toastReceivedBody(transfer.fromShop.name),
      });
      done();
    },
    onError: fail,
  });
  const reject = useMutation({
    mutationFn: () => branchTransfersApi.reject(transfer.id, reason.trim()),
    onSuccess: () => {
      toast({ variant: 'success', title: t.branchTransfers.toastRejectedTitle });
      done();
    },
    onError: fail,
  });
  const cancel = useMutation({
    mutationFn: () => branchTransfersApi.cancel(transfer.id),
    onSuccess: () => {
      toast({ variant: 'success', title: t.branchTransfers.toastCancelledTitle });
      done();
    },
    onError: fail,
  });
  const busy = receive.isPending || reject.isPending || cancel.isPending;

  /** Whole transfer as "4 ctn + 3 pcs (115 pcs)" — each line split by its own carton size. */
  const transferQty = (): string => {
    let cartons = 0;
    let loose = 0;
    let total = 0;
    for (const i of transfer.items) {
      total += i.quantity;
      const ppc = i.piecesPerCarton ?? 0;
      if (ppc > 0) {
        cartons += Math.floor(i.quantity / ppc);
        loose += i.quantity % ppc;
      } else loose += i.quantity;
    }
    const b = t.branchTransfers;
    return cartons > 0 ? `${b.ctnPcs(cartons, loose)} (${b.pcsTotal(total)})` : b.pcsTotal(total);
  };

  const onReceive = async (): Promise<void> => {
    const ok = await confirm({
      title: t.branchTransfers.receiveConfirmTitle,
      description: t.branchTransfers.receiveConfirmLead,
      highlights: [
        { label: t.confirm.fieldQuantity, value: transferQty() },
        { label: t.confirm.fieldOwedTo, value: transfer.fromShop.name },
        { label: t.confirm.fieldAmount, value: fmt(transfer.totalValue), emphasis: true },
      ],
      warning: t.branchTransfers.receiveConfirmWarning,
      confirmLabel: t.branchTransfers.receiveAll,
      variant: 'success',
    });
    if (ok) receive.mutate();
  };
  const onCancel = async (): Promise<void> => {
    const ok = await confirm({
      title: t.branchTransfers.cancelConfirmTitle,
      description: t.branchTransfers.cancelConfirmBody,
      highlights: [
        { label: t.confirm.fieldTo, value: transfer.toShop.name },
        { label: t.confirm.fieldQuantity, value: transferQty() },
        { label: t.confirm.fieldValue, value: fmt(transfer.totalValue), emphasis: true },
      ],
      confirmLabel: t.branchTransfers.cancelTransfer,
      variant: 'danger',
    });
    if (ok) cancel.mutate();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl p-6 shadow-xl overflow-y-auto border"
        style={{ background: 'var(--card)', borderColor: 'rgba(127,127,127,0.2)', maxHeight: '90vh' }}
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h2 className="text-base font-bold truncate" style={{ color: 'var(--foreground)' }}>
              {t.branchTransfers.detailTitle(transfer.fromShop.name, transfer.toShop.name)}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
              {t.branchTransfers.sentBy(personName(transfer.sentBy), formatDate(transfer.sentAt))}
            </p>
            {transfer.answeredAt && (
              <p className="text-xs" style={{ color: 'var(--muted)' }}>
                {t.branchTransfers.answeredBy(personName(transfer.answeredBy), formatDate(transfer.answeredAt))}
              </p>
            )}
          </div>
          <TransferStatusPill status={transfer.status} />
        </div>

        {transfer.note && (
          <p className="text-sm mb-4 px-3 py-2 rounded-lg" style={{ background: 'var(--surface)', color: 'var(--foreground)' }}>
            {transfer.note}
          </p>
        )}
        {transfer.rejectionReason && (
          <p className="text-sm mb-4 px-3 py-2 rounded-lg" style={{ background: 'var(--danger-light)', color: 'var(--danger)' }}>
            {t.branchTransfers.rejectionReason}: {transfer.rejectionReason}
          </p>
        )}

        <div className="data-table-wrap overflow-x-auto mb-4">
          <table className="w-full">
            <thead>
              <tr className="data-table-head-row">
                <th className="data-table-head-cell">{t.branchTransfers.product}</th>
                <th className="data-table-head-cell text-right">{t.branchTransfers.quantity}</th>
                <th className="data-table-head-cell text-right">{t.branchTransfers.colUnitCost}</th>
                <th className="data-table-head-cell text-right">{t.branchTransfers.colLineValue}</th>
              </tr>
            </thead>
            <tbody>
              {transfer.items.map((i, k) => {
                // Cartons + loose pieces where the product has a carton size —
                // a bare piece count hides how many boxes are on the way.
                const split = splitCartons(i.quantity, i.piecesPerCarton ?? 0);
                return (
                  <tr key={i.id} className="data-table-row" style={{ background: k % 2 === 0 ? 'var(--card)' : 'var(--surface)' }}>
                    <td className="data-table-cell capitalize">
                      {i.productName}
                      {i.variantLabel && <span style={{ color: 'var(--muted)' }}> — {i.variantLabel}</span>}
                    </td>
                    <td className="data-table-cell text-right tabular-nums">
                      {split && split.cartons > 0 ? (
                        <>
                          <span className="font-medium">{t.branchTransfers.ctnPcs(split.cartons, split.rest)}</span>
                          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{t.branchTransfers.pcsTotal(i.quantity)}</div>
                        </>
                      ) : (
                        t.branchTransfers.pcsTotal(i.quantity)
                      )}
                    </td>
                    <td className="data-table-cell text-right tabular-nums">{fmt(i.givenPrice ?? i.unitCost)}</td>
                    <td className="data-table-cell text-right tabular-nums">{fmt(String(Number(i.givenPrice ?? i.unitCost) * i.quantity))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {(() => {
          // The owner's quantity discount, once for the whole send.
          const saved = recordedDiscount(
            transfer.items.map((i) => ({ quantity: i.quantity, price: i.givenPrice ?? i.unitCost, originalPrice: i.originalGivenPrice })),
          );
          return saved > 0 ? (
            <div className="flex items-center justify-between text-sm mb-1">
              <span style={{ color: 'var(--muted)' }}>{t.giveDiscount.discountLine}</span>
              <span className="font-semibold tabular-nums" style={{ color: 'var(--success)' }}>− {fmt(String(saved))}</span>
            </div>
          ) : null;
        })()}
        <div className="flex items-center justify-between text-sm mb-5">
          <span style={{ color: 'var(--muted)' }}>{t.branchTransfers.totalOwed}</span>
          <span className="font-bold tabular-nums" style={{ color: 'var(--foreground)' }}>
            {fmt(transfer.totalValue)}
          </span>
        </div>

        {rejecting && (
          <div className="space-y-2 mb-4">
            <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>
              {t.branchTransfers.rejectTitle}
            </p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              {t.branchTransfers.rejectSub}
            </p>
            <input
              className="input"
              autoFocus
              maxLength={255}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t.branchTransfers.rejectReasonPlaceholder}
            />
          </div>
        )}

        {error && (
          <p className="text-xs rounded-lg px-3 py-2 mb-3" style={{ background: 'var(--danger-light)', color: 'var(--danger)' }}>
            {error}
          </p>
        )}

        <div className="flex gap-2 flex-wrap">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t.common.close}
          </Button>
          <div className="flex-1" />
          {isReceiver && !rejecting && (
            <>
              <Button variant="danger" disabled={busy} onClick={() => setRejecting(true)}>
                {t.branchTransfers.reject}
              </Button>
              <Button variant="primary" disabled={busy} onClick={onReceive}>
                {t.branchTransfers.receiveAll}
              </Button>
            </>
          )}
          {isReceiver && rejecting && (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setRejecting(false)}>
                {t.common.cancel}
              </Button>
              <Button variant="danger"
                disabled={busy || reason.trim().length === 0}
                onClick={() => reject.mutate()}
              >
                {t.branchTransfers.rejectSubmit}
              </Button>
            </>
          )}
          {isSender && (
            <Button variant="danger" disabled={busy} onClick={onCancel}>
              {t.branchTransfers.cancelTransfer}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
