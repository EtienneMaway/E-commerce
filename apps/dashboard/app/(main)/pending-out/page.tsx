'use client';

import React, { useMemo, useState } from 'react';
import { recordedDiscount } from '../../../lib/give-discount';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { branchTransfersApi, consignmentsApi, type BranchTransfer } from '../../../lib/api';
import { QK } from '../../../lib/query-keys';
import { useT } from '../../../lib/i18n';
import { useFormatCurrency } from '../../../lib/currency';
import { formatDate, getErrorMessage } from '../../../lib/utils';
import { usePermissions } from '../../../lib/permissions';
import { useConfirm } from '../../../components/ui/ConfirmDialog';
import { useToast } from '../../../components/ui/Toast';
import { Button } from '../../../components/ui/Button';
import { Badge } from '../../../components/ui/Badge';

/** A pending give as /consignments/outgoing returns it (the fields this page reads). */
interface PendingGive {
  id: string;
  createdAt: string;
  stockHeld?: boolean;
  debtorId: string;
  debtor?: { id: string; username: string; name?: string | null } | null;
  items: {
    id: string;
    productName: string;
    variantLabel?: string | null;
    quantity: number;
    agreedUnitPrice: string;
    piecesPerCarton?: number | null;
    actor?: { id: string; username: string } | null;
    originalUnitPrice?: string | null;
    quantityDiscountPct?: string | null;
  }[];
}

/** One batch on the page — a give or a branch send, flattened to the same shape. */
interface Batch {
  key: string;
  kind: 'give' | 'branch';
  id: string;
  to: string;
  by: string;
  date: string;
  held: boolean;
  lines: { key: string; name: string; size: string | null; qty: number; ppc: number | null; price: number }[];
  /** The owner's quantity discount on the whole batch (0 when none). */
  discount: number;
}

type Filter = 'all' | 'give' | 'branch';

const pieces = (b: Batch): number => b.lines.reduce((n, l) => n + l.qty, 0);

/**
 * Full cartons + loose pieces over a set of lines. Each line splits by its own
 * pieces-per-carton (lines without one count as loose pieces), so a batch of
 * several products reads as "boxes + loose pieces" rather than a bare total.
 */
function cartonsOf(lines: Batch['lines']): { cartons: number; loose: number } {
  let cartons = 0;
  let loose = 0;
  for (const l of lines) {
    if (l.ppc && l.ppc > 0) {
      cartons += Math.floor(l.qty / l.ppc);
      loose += l.qty % l.ppc;
    } else loose += l.qty;
  }
  return { cartons, loose };
}
const value = (b: Batch): number => b.lines.reduce((n, l) => n + l.qty * l.price, 0);

/**
 * Everything taken off this branch's shelf and waiting for the other side:
 * pending gives to debtors/minis (consignment escrow) and branch sends in
 * transit (branch-transfer escrow). Expand a batch for its products.
 */
export default function PendingOutPage() {
  const t = useT();
  const p = t.pendingOut;
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const fmt = useFormatCurrency();
  const { can } = usePermissions();
  const canGive = can('consignments.send');
  const canBranch = can('custody.manage') || can('custody.hold');
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string | null>(null);

  const gives = useQuery<PendingGive[]>({
    queryKey: [...QK.consignmentsOutgoing, 'pending'],
    queryFn: consignmentsApi.outgoingPending,
    enabled: canGive,
  });
  const sends = useQuery<BranchTransfer[]>({
    queryKey: [...QK.branchTransfersAll, 'outgoing', 'in-transit'],
    queryFn: () => branchTransfersApi.list({ direction: 'outgoing', status: 'IN_TRANSIT' }),
    enabled: canBranch,
  });

  const batches = useMemo((): Batch[] => {
    const out: Batch[] = [];
    for (const g of gives.data ?? []) {
      out.push({
        key: `g:${g.id}`,
        kind: 'give',
        id: g.id,
        to: g.debtor ? `@${g.debtor.username}` : '—',
        by: g.items.find((i) => i.actor)?.actor?.username ?? '—',
        date: g.createdAt,
        held: g.stockHeld === true,
        lines: g.items.map((i) => ({
          key: i.id,
          name: i.productName,
          size: i.variantLabel ?? null,
          qty: i.quantity,
          ppc: i.piecesPerCarton ?? null,
          price: parseFloat(i.agreedUnitPrice) || 0,
        })),
        discount: recordedDiscount(
          g.items.map((i) => ({
            quantity: i.quantity,
            price: i.agreedUnitPrice,
            originalPrice: i.quantityDiscountPct != null ? i.originalUnitPrice : null,
          })),
        ),
      });
    }
    for (const s of sends.data ?? []) {
      out.push({
        key: `b:${s.id}`,
        kind: 'branch',
        id: s.id,
        to: s.toShop?.name ?? '—',
        by: s.sentBy?.name || s.sentBy?.username || '—',
        date: s.sentAt,
        held: true,
        lines: s.items.map((i) => ({
          key: i.id,
          name: i.productName,
          size: i.variantLabel,
          qty: i.quantity,
          ppc: i.piecesPerCarton,
          price: parseFloat(i.givenPrice ?? i.unitCost) || 0,
        })),
        discount: recordedDiscount(
          s.items.map((i) => ({ quantity: i.quantity, price: i.givenPrice ?? i.unitCost, originalPrice: i.originalGivenPrice })),
        ),
      });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }, [gives.data, sends.data]);

  const shown = batches.filter((b) => filter === 'all' || b.kind === filter);
  const heldOnly = batches.filter((b) => b.held);
  const heldLines = heldOnly.flatMap((b) => b.lines);
  const heldBoxes = cartonsOf(heldLines);
  const totals = {
    batches: batches.length,
    pieces: heldLines.reduce((n, l) => n + l.qty, 0),
    value: heldOnly.reduce((n, b) => n + value(b), 0),
  };
  const bt = t.branchTransfers;

  const cancel = useMutation({
    mutationFn: (b: Batch) => (b.kind === 'give' ? consignmentsApi.cancel(b.id) : branchTransfersApi.cancel(b.id)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['consignments'] });
      qc.invalidateQueries({ queryKey: QK.branchTransfersAll });
      qc.invalidateQueries({ queryKey: ['inventory'] });
      toast({ variant: 'success', title: p.cancelled });
    },
    onError: (e) => toast({ variant: 'error', title: t.toasts.errorTitle, description: getErrorMessage(e) }),
  });

  const askCancel = async (b: Batch): Promise<void> => {
    const q = cartonsOf(b.lines);
    const bt = t.branchTransfers;
    const ok = await confirm({
      title: b.kind === 'give' ? p.cancelTitle : p.cancelBranchTitle,
      description: b.kind === 'give' ? p.cancelLeadGive : p.cancelLeadBranch,
      highlights: [
        { label: t.confirm.fieldTo, value: b.to },
        {
          label: t.confirm.fieldQuantity,
          value: q.cartons > 0 ? `${bt.ctnPcs(q.cartons, q.loose)} (${bt.pcsTotal(pieces(b))})` : bt.pcsTotal(pieces(b)),
        },
        { label: t.confirm.fieldValue, value: fmt(value(b)), emphasis: true },
      ],
      confirmLabel: p.cancel,
      variant: 'danger',
    });
    if (ok) cancel.mutate(b);
  };

  const loading = (canGive && gives.isLoading) || (canBranch && sends.isLoading);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{p.title}</h1>
          <p className="page-sub">{p.sub}</p>
        </div>
      </div>

      <div className="page-content space-y-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <Kpi label={p.batches} value={String(totals.batches)} />
          <Kpi
            label={p.units}
            value={bt.ctnPcs(heldBoxes.cartons, heldBoxes.loose)}
            sub={heldBoxes.cartons > 0 ? bt.pcsTotal(totals.pieces) : undefined}
          />
          <Kpi label={p.value} value={fmt(totals.value)} />
        </div>

        {canGive && canBranch && (
          <div className="flex gap-1.5 flex-wrap">
            {(['all', 'give', 'branch'] as const).map((f) => (
              <Button key={f} variant="pill" active={filter === f} onClick={() => setFilter(f)}>
                {f === 'all' ? p.filterAll : f === 'give' ? p.filterGives : p.filterBranches}
              </Button>
            ))}
          </div>
        )}

        <div className="data-table-wrap overflow-x-auto">
          <table className="w-full" style={{ minWidth: 760 }}>
            <thead>
              <tr className="data-table-head-row">
                {[p.colType, p.colTo, p.colBy, p.colDate, p.colProducts, p.colPieces, p.colValue, p.colHeld, ''].map((h, i) => (
                  <th key={i} className="data-table-head-cell">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={9} className="px-4 py-14 text-center" style={{ color: 'var(--muted)' }}><div className="spinner mx-auto" /></td></tr>
              ) : shown.length === 0 ? (
                <tr><td colSpan={9} className="px-4 py-14 text-center text-sm" style={{ color: 'var(--muted)' }}>{p.empty}</td></tr>
              ) : (
                shown.map((b, i) => (
                  <React.Fragment key={b.key}>
                    <tr className="data-table-row" style={{ background: i % 2 === 0 ? 'var(--card)' : 'var(--surface)' }}>
                      <td className="data-table-cell">
                        <Badge label={b.kind === 'give' ? p.typeGive : p.typeBranch} variant={b.kind === 'give' ? 'consigned' : 'supplier'} />
                      </td>
                      <td className="data-table-cell font-medium">{b.to}</td>
                      <td className="data-table-cell" style={{ color: 'var(--muted)' }}>{b.by}</td>
                      <td className="data-table-cell" style={{ color: 'var(--muted)' }}>{formatDate(b.date)}</td>
                      <td className="data-table-cell">
                        <Button variant="link" className="text-xs" onClick={() => setOpen(open === b.key ? null : b.key)} aria-expanded={open === b.key}>
                          {p.products(b.lines.length)} {open === b.key ? '▴' : '▾'}
                        </Button>
                      </td>
                      <td className="data-table-cell tabular-nums">
                        {(() => {
                          const q = cartonsOf(b.lines);
                          return (
                            <>
                              <span className="font-medium">{bt.ctnPcs(q.cartons, q.loose)}</span>
                              {q.cartons > 0 && (
                                <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{bt.pcsTotal(pieces(b))}</div>
                              )}
                            </>
                          );
                        })()}
                      </td>
                      <td className="data-table-cell tabular-nums">
                        {fmt(value(b))}
                        {b.discount > 0 && (
                          <div className="text-[11px]" style={{ color: 'var(--success)' }}>
                            {t.giveDiscount.discountLine} − {fmt(b.discount)}
                          </div>
                        )}
                      </td>
                      <td className="data-table-cell">
                        {b.held ? (
                          <Badge label={p.held} variant="accepted" />
                        ) : (
                          <span title={p.notHeldHint}><Badge label={p.notHeld} variant="neutral" /></span>
                        )}
                      </td>
                      <td className="data-table-cell text-right">
                        {((b.kind === 'give' && canGive) || (b.kind === 'branch' && canBranch)) && (
                          <Button variant="danger" size="sm" onClick={() => askCancel(b)} disabled={cancel.isPending}>
                            {p.cancel}
                          </Button>
                        )}
                      </td>
                    </tr>
                    {open === b.key && (
                      <tr style={{ background: 'var(--background)', borderBottom: '1px solid var(--border-subtle)' }}>
                        <td colSpan={9} className="px-6 py-3">
                          <table className="w-full text-xs">
                            <thead>
                              <tr style={{ color: 'var(--muted)' }}>
                                <th className="text-left font-semibold pb-1">{p.colProduct}</th>
                                <th className="text-left font-semibold pb-1">{p.colQty}</th>
                                <th className="text-right font-semibold pb-1">{p.colPrice}</th>
                                <th className="text-right font-semibold pb-1">{p.colLine}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {b.lines.map((l) => (
                                <tr key={l.key}>
                                  <td className="py-0.5 pr-4 capitalize" style={{ color: 'var(--foreground)' }}>
                                    {l.name}
                                    {l.size && <span style={{ color: 'var(--muted)' }}> — {l.size}</span>}
                                  </td>
                                  <td className="py-0.5 pr-4 tabular-nums" style={{ color: 'var(--foreground)' }}>
                                    {(() => {
                                      const q = cartonsOf([l]);
                                      return (
                                        <>
                                          {bt.ctnPcs(q.cartons, q.loose)}
                                          {q.cartons > 0 && <span style={{ color: 'var(--muted)' }}> ({bt.pcsTotal(l.qty)})</span>}
                                        </>
                                      );
                                    })()}
                                  </td>
                                  <td className="py-0.5 text-right tabular-nums" style={{ color: 'var(--foreground)' }}>{fmt(l.price)}</td>
                                  <td className="py-0.5 text-right tabular-nums font-semibold" style={{ color: 'var(--foreground)' }}>{fmt(l.price * l.qty)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function Kpi({ label, value: v, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card" style={{ padding: '18px 20px' }}>
      <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{label}</p>
      <p className="text-2xl font-bold mt-1 tabular-nums" style={{ color: 'var(--foreground)' }}>{v}</p>
      {sub && <p className="text-xs mt-0.5 tabular-nums" style={{ color: 'var(--muted)' }}>{sub}</p>}
    </div>
  );
}
