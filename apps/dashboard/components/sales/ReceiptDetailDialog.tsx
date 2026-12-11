'use client';

import { useQuery } from '@tanstack/react-query';
import { salesApi } from '../../lib/api';
import { QK } from '../../lib/query-keys';
import { useFormatCurrency } from '../../lib/currency';
import { formatDate, breakdownQuantity, formatBreakdown } from '../../lib/utils';
import { personHandle } from '../../lib/person';
import { useT } from '../../lib/i18n';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { ActorPill } from '../ui/ActorPill';
import { saleRowsToReceiptLines } from '../../lib/receipt-lines';

/** One sale line of a receipt, as the API returns it. */
export interface SaleLine {
  id: string;
  productName: string;
  variantLabel: string | null;
  source: string;
  qtySold: number;
  unitCost: string;
  salePrice: string;
  profit: string;
  isLoss: boolean;
  date: string;
  actor: { id: string; username: string } | null;
  originalUnitPrice: string | null;
  discountReason: string | null;
  clientName: string | null;
  clientPhone: string | null;
  receiptId: string | null;
  /** Rows of one whole-carton sale share this. */
  cartonSaleId?: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  rejectedBy: { id: string; username: string } | null;
}

/** A row of the receipt list. Money is USD strings. */
export interface ReceiptRow {
  receiptId: string;
  shopId: string;
  products: string;
  date: string;
  clientName: string | null;
  clientPhone: string | null;
  actor: { id: string; username: string } | null;
  lines: number;
  pieces: number;
  total: string;
  profit: string;
  voidedLines: number;
  rejectedAt: string | null;
  rejectionReason: string | null;
  rejectedBy: { id: string; username: string } | null;
}

interface Props {
  receipt: ReceiptRow | null;
  viewerId?: string;
  /** Pieces per carton for a line (simple product or size), for the quantity breakdown. */
  ppcFor: (line: { productName: string; variantLabel: string | null }) => number | null;
  onClose: () => void;
  onPrint: (receipt: ReceiptRow, lines: SaleLine[]) => void;
  /** Omitted where rejecting isn't allowed (no permission, or the rejected view). */
  onRejectLine?: (line: SaleLine) => void;
  onRejectReceipt?: (receipt: ReceiptRow) => void;
}

/** What was bought on one receipt, with each product's profit; print and reject from here. */
export function ReceiptDetailDialog({ receipt, viewerId, ppcFor, onClose, onPrint, onRejectLine, onRejectReceipt }: Props) {
  const t = useT();
  const formatCurrency = useFormatCurrency();
  const { data, isLoading } = useQuery<SaleLine[]>({
    queryKey: QK.salesReceipt(receipt?.receiptId ?? ''),
    queryFn: () => salesApi.receipt(receipt!.receiptId),
    enabled: !!receipt,
    staleTime: 15_000,
  });
  if (!receipt) return null;

  const lines = data ?? [];
  const live = lines.filter((l) => !l.rejectedAt);
  const total = live.reduce((s, l) => s + parseFloat(l.salePrice) * l.qtySold, 0);
  const profit = live.reduce((s, l) => s + parseFloat(l.profit), 0);
  const ppc = {
    product: (n: string) => ppcFor({ productName: n, variantLabel: null }),
    size: (n: string, label: string) => ppcFor({ productName: n, variantLabel: label }),
  };
  // Like the printed receipt: a whole-carton sale is ONE line; the discount shows once.
  const groups: { key: string; rows: SaleLine[] }[] = [];
  for (const l of lines) {
    const g = l.cartonSaleId ? groups.find((x) => x.key === l.cartonSaleId) : undefined;
    if (g) g.rows.push(l);
    else groups.push({ key: l.cartonSaleId ?? l.id, rows: [l] });
  }
  const discount = saleRowsToReceiptLines(live, 1, ppc).reduce((s, x) => s + (x.discountFc ?? 0), 0);
  const th = 'text-left text-[11px] font-semibold uppercase tracking-wide py-2 px-2';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-3xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 shadow-xl"
        style={{ background: 'var(--card)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-1">
          <div>
            <p className="text-[11px] uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{t.sales.receiptNo}</p>
            <h2 className="text-xl font-bold" style={{ color: 'var(--foreground)' }}>{receipt.receiptId}</h2>
          </div>
          <Button variant="icon" onClick={onClose} aria-label={t.common.close}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" className="w-4 h-4">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </Button>
        </div>
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          {formatDate(receipt.date)}
          {receipt.actor ? ` · ${personHandle(receipt.actor, t.common.formerEmployee)}` : ''}
          {receipt.clientName || receipt.clientPhone
            ? ` · ${t.sales.client}: ${[receipt.clientName, receipt.clientPhone].filter(Boolean).join(' ')}`
            : ''}
        </p>

        {isLoading ? (
          <div className="loading-state"><div className="spinner" /></div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr style={{ color: 'var(--muted)', borderBottom: '1px solid var(--border)' }}>
                  <th className={th}>{t.sales.colProduct}</th>
                  <th className={th}>{t.sales.colQty}</th>
                  <th className={th}>{t.sales.colUnitCost}</th>
                  <th className={th}>{t.sales.colSalePrice}</th>
                  <th className={th}>{t.sales.lineTotal}</th>
                  <th className={th}>{t.sales.colProfit}</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => {
                  const voided = g.rows.every((r) => !!r.rejectedAt);
                  const shown = voided ? g.rows : g.rows.filter((r) => !r.rejectedAt);
                  const out = saleRowsToReceiptLines(shown, 1, ppc);
                  const line = out[0];
                  const isCarton = out.length === 1 && !!line?.cartons;
                  const l = g.rows[0];
                  const single = g.rows.length === 1 ? l : null;
                  const pieces = shown.reduce((n, r) => n + r.qtySold, 0);
                  const cost = shown.reduce((s2, r) => s2 + parseFloat(r.unitCost) * r.qtySold, 0);
                  const before = out.reduce((s2, x) => s2 + x.totalFc + (x.discountFc ?? 0), 0);
                  const saved = out.reduce((s2, x) => s2 + (x.discountFc ?? 0), 0);
                  const groupProfit = shown.reduce((s2, r) => s2 + parseFloat(r.profit), 0);
                  const per = isCarton ? line.cartons! : Math.max(1, pieces);
                  return (
                    <tr key={g.key} style={{ borderBottom: '1px solid var(--border)', opacity: voided ? 0.55 : 1 }}>
                      <td className="py-2 px-2">
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium" style={{ color: 'var(--foreground)', textDecoration: voided ? 'line-through' : undefined }}>
                            {l.productName.charAt(0).toUpperCase() + l.productName.slice(1)}
                            {!isCarton && l.variantLabel ? ` · ${l.variantLabel}` : ''}
                          </span>
                          <ActorPill
                            actor={l.actor}
                            viewerId={viewerId}
                            discount={{ originalUnitPrice: l.originalUnitPrice, discountReason: l.discountReason }}
                          />
                          {voided && (
                            <span className="text-xs" style={{ color: 'var(--danger)' }}>
                              {t.sales.rejectedLine}
                              {l.rejectionReason ? ` — “${l.rejectionReason}”` : ''}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        {isCarton ? `${line.cartons} ctn` : formatBreakdown(breakdownQuantity(pieces, ppcFor(l)))}
                      </td>
                      <td className="py-2 px-2">{formatCurrency((cost / per).toFixed(4))}</td>
                      <td className="py-2 px-2">
                        {formatCurrency((before / per).toFixed(4))}
                        {saved > 0 && (
                          <div className="text-[11px]" style={{ color: 'var(--success)' }}>
                            {t.giveDiscount.discountLine} − {formatCurrency(saved.toFixed(4))}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2 font-semibold">{formatCurrency(before.toFixed(4))}</td>
                      <td className="py-2 px-2">
                        <Badge
                          label={groupProfit < 0 ? `-${formatCurrency(Math.abs(groupProfit).toFixed(4))}` : `+${formatCurrency(groupProfit.toFixed(4))}`}
                          variant={groupProfit < 0 ? 'loss' : 'profit'}
                        />
                      </td>
                      <td className="py-2 px-2 text-right">
                        {!voided && single && onRejectLine && (
                          <Button variant="danger" size="sm" onClick={() => onRejectLine(single)} title={t.sales.rejectBtn}>
                            ⛔
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
          <div className="flex gap-5 text-sm flex-wrap">
            {discount > 0 && (
              <>
                <span>
                  <span style={{ color: 'var(--muted)' }}>{t.sales.subtotal}: </span>
                  <b style={{ color: 'var(--foreground)' }}>{formatCurrency((total + discount).toFixed(4))}</b>
                </span>
                <span>
                  <span style={{ color: 'var(--muted)' }}>{t.giveDiscount.discountLine}: </span>
                  <b style={{ color: 'var(--success)' }}>− {formatCurrency(discount.toFixed(4))}</b>
                </span>
              </>
            )}
            <span>
              <span style={{ color: 'var(--muted)' }}>{t.sales.totalPaid}: </span>
              <b style={{ color: 'var(--foreground)' }}>{formatCurrency(total.toFixed(4))}</b>
            </span>
            <span>
              <span style={{ color: 'var(--muted)' }}>{t.sales.profit}: </span>
              <b style={{ color: profit >= 0 ? 'var(--success)' : 'var(--danger)' }}>{formatCurrency(profit.toFixed(4))}</b>
            </span>
          </div>
          {live.length > 0 && (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => onPrint(receipt, live)}>🖨️ {t.sales.printReceipt}</Button>
              {onRejectReceipt && (
                <Button variant="danger" onClick={() => onRejectReceipt(receipt)}>{t.sales.rejectReceiptBtn}</Button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
