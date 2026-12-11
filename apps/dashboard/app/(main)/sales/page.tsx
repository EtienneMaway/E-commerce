'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import Link from 'next/link';
import { salesApi, inventoryApi } from '../../../lib/api';
import { QK } from '../../../lib/query-keys';
import { formatDate } from '../../../lib/utils';
import { useFormatCurrency } from '../../../lib/currency';
import { DataTable, type Column } from '../../../components/ui/DataTable';
import { Badge } from '../../../components/ui/Badge';
import { ActorPill } from '../../../components/ui/ActorPill';
import {
  ACTOR_FILTER_ALL,
  ActorFilter,
  resolveActorFilter,
} from '../../../components/ui/ActorFilter';
import { useAuthStore } from '../../../store/auth.store';
import { useT } from '../../../lib/i18n';
import { usePermissions } from '../../../lib/permissions';
import { saleReceiptHtml } from '../../../lib/print-templates';
import { PrintDialog } from '../../../components/ui/PrintDialog';
import { type ReceiptData } from '../../../lib/thermal-receipt';
import { getErrorMessage } from '../../../lib/utils';
import { useShopScope } from '../../../hooks/use-shop-scope';
import { personHandle } from '../../../lib/person';
import { Button } from '../../../components/ui/Button';
import {
  ReceiptDetailDialog,
  type ReceiptRow,
  type SaleLine,
} from '../../../components/sales/ReceiptDetailDialog';

type Period = '7d' | '30d' | '90d' | 'all' | 'custom';

/** Rows fetched per query — the sales list DTO caps `limit` at 200. Beyond this
 *  the table shows the most recent 200 (with a note); the header count stays
 *  exact via the aggregate endpoint. */
const MAX_LIST_ROWS = 200;
/** Client-side page size for the history table. */
const TABLE_PAGE_SIZE = 15;

/** A user-picked date range (YYYY-MM-DD strings; '' = open-ended). */
interface CustomRange {
  from: string;
  to: string;
}

/**
 * Map the sales-history period to profit-summary params. 7d/30d align exactly
 * with the endpoint's rolling week/month windows; 90d and the user 'custom'
 * range both use the summary endpoint's custom mode.
 */
function summaryParams(period: Period, custom: CustomRange): {
  period: 'week' | 'month' | 'all' | 'custom';
  dateFrom?: string;
  dateTo?: string;
} {
  if (period === '7d') return { period: 'week' };
  if (period === '30d') return { period: 'month' };
  if (period === 'all') return { period: 'all' };
  if (period === 'custom') {
    // Undefined (not '') so an open-ended side is omitted from the query string.
    return { period: 'custom', dateFrom: custom.from || undefined, dateTo: custom.to || undefined };
  }
  const from = new Date();
  from.setDate(from.getDate() - 90);
  return { period: 'custom', dateFrom: from.toISOString().slice(0, 10), dateTo: new Date().toISOString().slice(0, 10) };
}

/**
 * Params for the sales LIST endpoint. Its `period` enum has no `custom` value,
 * so a user range is expressed as `period: 'all'` (which makes the API skip the
 * rolling-window filter) plus explicit dateFrom/dateTo. The presets pass through.
 */
function listParams(period: Period, custom: CustomRange, actorId?: string): {
  period: string;
  dateFrom?: string;
  dateTo?: string;
  actorId?: string;
} {
  if (period === 'custom') {
    return { period: 'all', dateFrom: custom.from || undefined, dateTo: custom.to || undefined, actorId };
  }
  return { period, actorId };
}

/** What the reject confirmation is about: one product line, or a whole receipt. */
type RejectJob =
  | { kind: 'line'; line: SaleLine }
  | { kind: 'receipt'; receipt: ReceiptRow };

export default function SalesPage() {
  const t = useT();
  const { can } = usePermissions();
  const { isAllShops, shopName } = useShopScope();
  const formatCurrency = useFormatCurrency();
  const { user } = useAuthStore();
  const [period, setPeriod] = useState<Period>('30d');
  const [custom, setCustom] = useState<CustomRange>({ from: '', to: '' });
  const [actorFilter, setActorFilter] = useState<string>(ACTOR_FILTER_ALL);
  // A receipt to print, with its live lines.
  const [printJob, setPrintJob] = useState<{ receipt: ReceiptRow; lines: SaleLine[] } | null>(null);
  // Which side of the rejection line the table is showing. 'active' is the
  // default so every existing view keeps its exact meaning.
  const [status, setStatus] = useState<'active' | 'rejected'>('active');
  const [openReceipt, setOpenReceipt] = useState<ReceiptRow | null>(null);
  const [rejectJob, setRejectJob] = useState<RejectJob | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const qc = useQueryClient();
  // Rejecting is the mirror of recording, so it rides on the same permission.
  const mayReject = status === 'active' && can('sales.record');

  const rejectMutation = useMutation({
    mutationFn: (vars: { job: RejectJob; reason?: string }) => {
      const body = vars.reason ? { reason: vars.reason } : {};
      return vars.job.kind === 'receipt'
        ? salesApi.rejectReceipt(vars.job.receipt.receiptId, body)
        : salesApi.reject(vars.job.line.id, body);
    },
    onSuccess: () => {
      // Everything downstream of a sale moves: the list, stock, the cash
      // position and the profit cards.
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: QK.inventoryProducts });
      qc.invalidateQueries({ queryKey: ['inventory'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['mini-settlements'] });
      qc.invalidateQueries({ queryKey: ['activity-logs'] });
      setRejectJob(null);
      setRejectReason('');
    },
    onError: (err) => alert(getErrorMessage(err)),
  });

  const { data: productsData } = useQuery<{ productName: string; piecesPerCarton: number | null; variants?: { label: string; piecesPerCarton: number }[] }[]>({
    queryKey: QK.inventoryProducts,
    queryFn: () => inventoryApi.listProducts(),
    enabled: can('inventory.view'),
    staleTime: 60_000,
  });
  const ppcMap = new Map((productsData ?? []).map((p) => [p.productName, p.piecesPerCarton]));
  // Sized products: each size has its own carton count, keyed "product|size".
  const sizePpc = new Map(
    (productsData ?? []).flatMap((p) => (p.variants ?? []).map((v) => [`${p.productName}|${v.label}`, v.piecesPerCarton] as const)),
  );
  const ppcFor = (r: { productName: string; variantLabel: string | null }): number | null =>
    (r.variantLabel ? sizePpc.get(`${r.productName}|${r.variantLabel}`) : ppcMap.get(r.productName)) ?? null;
  /** Sized rows print as "product · size" — two sizes of one product would
   *  otherwise reprint as two identical lines. */
  const receiptName = (r: SaleLine): string =>
    r.variantLabel ? `${r.productName} · ${r.variantLabel}` : r.productName;

  const PERIODS: { label: string; value: Period }[] = [
    { label: t.sales.period7d, value: '7d' },
    { label: t.sales.period30d, value: '30d' },
    { label: t.sales.period90d, value: '90d' },
    { label: t.sales.periodAll, value: 'all' },
    { label: t.sales.periodCustom, value: 'custom' },
  ];

  const COLUMNS: Column<ReceiptRow>[] = [
    {
      key: 'receiptId', header: t.sales.colReceipt, sortable: true,
      render: (r) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-semibold" style={{ color: 'var(--foreground)' }}>{r.receiptId}</span>
          <span className="text-xs capitalize truncate max-w-[260px]" style={{ color: 'var(--muted)' }} title={r.products}>
            {r.products}
          </span>
          <ActorPill actor={r.actor} viewerId={user?.id} />
        </div>
      ),
    },
    // Only when the list spans branches — at one branch the column would say
    // the same name on every row.
    ...(isAllShops
      ? [
          {
            key: 'shopId',
            header: t.shops.branch,
            sortable: true,
            getValue: (r: ReceiptRow) => shopName(r.shopId),
            render: (r: ReceiptRow) => (
              <span style={{ color: 'var(--muted)' }}>{shopName(r.shopId) || '—'}</span>
            ),
          } as Column<ReceiptRow>,
        ]
      : []),
    {
      key: 'clientName', header: t.sales.colClient, sortable: true,
      getValue: (r) => r.clientName ?? '',
      render: (r) =>
        r.clientName || r.clientPhone ? (
          <div className="flex flex-col">
            <span style={{ color: 'var(--foreground)' }}>{r.clientName ?? ''}</span>
            {r.clientPhone && <span className="text-xs" style={{ color: 'var(--muted)' }}>{r.clientPhone}</span>}
          </div>
        ) : (
          <span style={{ color: 'var(--muted)' }}>—</span>
        ),
    },
    {
      key: 'lines', header: t.sales.colProducts, sortable: true,
      getValue: (r) => r.lines,
      render: (r) => (
        <div className="flex flex-col">
          <span>{t.sales.productsCount(r.lines)}</span>
          {status === 'active' && r.voidedLines > 0 && (
            <span className="text-xs" style={{ color: 'var(--danger)' }}>{t.sales.voidedLines(r.voidedLines)}</span>
          )}
        </div>
      ),
    },
    {
      key: 'total', header: t.sales.colTotalPaid, sortable: true,
      getValue: (r) => parseFloat(r.total),
      render: (r) => <span className="font-semibold">{formatCurrency(r.total)}</span>,
    },
    {
      key: 'profit', header: t.sales.colProfit, sortable: true,
      getValue: (r) => parseFloat(r.profit),
      render: (r) => {
        const p = parseFloat(r.profit);
        return (
          <Badge
            label={p < 0 ? `-${formatCurrency(Math.abs(p).toFixed(4))}` : `+${formatCurrency(r.profit)}`}
            variant={p < 0 ? 'loss' : 'profit'}
          />
        );
      },
    },
    { key: 'date', header: t.sales.colDate, sortable: true, getValue: (r) => r.date, render: (r) => formatDate(r.date) },
    // Only on the rejected view: when it happened, who did it and why.
    ...(status === 'rejected'
      ? [
          {
            key: 'rejectedAt',
            header: t.sales.colRejected,
            sortable: true,
            getValue: (r: ReceiptRow) => r.rejectedAt ?? '',
            render: (r: ReceiptRow) => (
              <div className="flex flex-col gap-0.5">
                <span>{r.rejectedAt ? formatDate(r.rejectedAt) : '—'}</span>
                {r.rejectedBy && (
                  <span className="text-xs" style={{ color: 'var(--muted)' }}>
                    {t.sales.rejectedBy(personHandle(r.rejectedBy, t.common.formerEmployee))}
                  </span>
                )}
                {r.rejectionReason && (
                  <span className="text-xs italic" style={{ color: 'var(--muted)' }}>
                    “{r.rejectionReason}”
                  </span>
                )}
              </div>
            ),
          } as Column<ReceiptRow>,
        ]
      : []),
    {
      key: 'actions',
      header: '',
      render: (r) => (
        // Buttons act on the row; clicking elsewhere on it opens the receipt.
        <div className="flex gap-1.5 justify-end" onClick={(e) => e.stopPropagation()}>
          {status === 'active' && (
            <Button variant="secondary" size="sm"
              onClick={async () => {
                const lines = await qc.fetchQuery<SaleLine[]>({
                  queryKey: QK.salesReceipt(r.receiptId),
                  queryFn: () => salesApi.receipt(r.receiptId),
                  staleTime: 15_000,
                });
                setPrintJob({ receipt: r, lines: lines.filter((l) => !l.rejectedAt) });
              }}
              title={t.print.printBtn}
            >
              🖨️
            </Button>
          )}
          {mayReject && (
            <Button variant="danger" size="sm"
              onClick={() => {
                setRejectJob({ kind: 'receipt', receipt: r });
                setRejectReason('');
              }}
              title={t.sales.rejectReceiptBtn}
            >
              ⛔
            </Button>
          )}
        </div>
      ),
    },
  ];

  // Fetch the whole filtered period (up to the API's hard cap) and paginate the
  // table client-side. TABLE_PAGE_SIZE drives DataTable's own pager.
  const queryParams = {
    ...listParams(period, custom, resolveActorFilter(actorFilter)),
    limit: MAX_LIST_ROWS,
    status,
  };
  const { data, isLoading } = useQuery({
    queryKey: QK.salesReceipts(queryParams),
    queryFn: () => salesApi.receipts(queryParams),
    // A filter already viewed this session serves from cache, and
    // keepPreviousData holds the current rows while the next filter loads.
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  const rows = ((data as { data: ReceiptRow[]; total: number } | undefined)?.data) ?? [];
  const listTotal = (data as { total: number } | undefined)?.total ?? 0;
  // True when the period holds more receipts than the API cap returned.
  const isTruncated = listTotal > rows.length;

  // Period totals come from the dedicated profit-summary endpoint so they cover
  // the WHOLE period — not just the rows on the current page.
  const sParams = { ...summaryParams(period, custom), actorId: resolveActorFilter(actorFilter) };
  const { data: summary } = useQuery({
    queryKey: QK.salesProfitSummary(sParams),
    queryFn: () => salesApi.profitSummary(sParams),
    // Revenue/profit header — a role may include the sales list without the analysis.
    enabled: can('sales.analytics'),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
  const totalRevenue = summary ? parseFloat(summary.totalRevenue) : 0;
  const totalProfit = summary ? parseFloat(summary.totalProfit) : 0;
  const txnCount = summary?.salesCount ?? listTotal;

  const printLines = printJob?.lines ?? [];
  const rejectTitle = rejectJob?.kind === 'receipt' ? t.sales.rejectReceiptTitle : t.sales.rejectTitle;
  const rejectBody = !rejectJob
    ? ''
    : rejectJob.kind === 'receipt'
      ? t.sales.rejectReceiptBody(rejectJob.receipt.receiptId, rejectJob.receipt.lines)
      : t.sales.rejectBody(receiptName(rejectJob.line), rejectJob.line.qtySold);

  return (
    <div>
      <PrintDialog
        open={!!printJob}
        onClose={() => setPrintJob(null)}
        buildHtml={(fmt) => saleReceiptHtml({
          items: printLines.map((l) => ({
            productName: l.productName,
            sizeLabel: l.variantLabel,
            qtySold: l.qtySold,
            salePrice: l.salePrice,
            piecesPerCarton: ppcFor(l),
          })),
          date: printJob?.receipt.date ?? '',
          receiptId: printJob?.receipt.receiptId,
          formatCurrency: fmt,
          t: { items: t.print.items, title: t.print.saleReceipt, date: t.print.date, product: t.print.product, qty: t.print.qty, unitPrice: t.print.unitPrice, total: t.print.total, grandTotal: t.print.grandTotal, cartonPrice: t.print.cartonPrice, pcsPerCarton: t.print.pcsPerCarton, receiptNo: t.sales.receiptNo },
        })}
        buildReceiptData={(rate): ReceiptData => {
          // Convert the stored USD sales into FC for the thermal receipt. The
          // sale rows only carry total pieces, so cartons are worked out from
          // each product's carton size.
          const r = parseFloat(rate) || 1;
          if (!printJob) {
            return { items: [], grandTotalFc: 0, markupPct: 0, date: '' };
          }
          const items = printLines.map((l) => {
            const unitFc = parseFloat(l.salePrice) * r;
            return {
              productName: receiptName(l),
              qty: l.qtySold,
              unitPriceFc: unitFc,
              totalFc: unitFc * l.qtySold,
              piecesPerCarton: ppcFor(l),
            };
          });
          const first = printLines[0];
          return {
            items,
            grandTotalFc: items.reduce((s, it) => s + it.totalFc, 0),
            markupPct: 0,
            date: new Date(printJob.receipt.date).toLocaleString('fr-CD'),
            businessName: user?.name ?? undefined,
            businessHandle: user?.username,
            sellerName: first?.actor ? undefined : user?.name ?? undefined,
            sellerUsername: first?.actor?.username ?? user?.username,
            receiptId: printJob.receipt.receiptId,
            clientName: printJob.receipt.clientName ?? undefined,
            clientPhone: printJob.receipt.clientPhone ?? undefined,
          };
        }}
      />
      <ReceiptDetailDialog
        receipt={openReceipt}
        viewerId={user?.id}
        ppcFor={ppcFor}
        onClose={() => setOpenReceipt(null)}
        onPrint={(receipt, lines) => {
          setOpenReceipt(null);
          setPrintJob({ receipt, lines });
        }}
        onRejectLine={
          mayReject
            ? (line) => {
                setOpenReceipt(null);
                setRejectJob({ kind: 'line', line });
                setRejectReason('');
              }
            : undefined
        }
        onRejectReceipt={
          mayReject
            ? (receipt) => {
                setOpenReceipt(null);
                setRejectJob({ kind: 'receipt', receipt });
                setRejectReason('');
              }
            : undefined
        }
      />
      {rejectJob && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
          onClick={() => setRejectJob(null)}
        >
          <div
            className="card w-full max-w-md p-5"
            style={{ background: 'var(--card)', borderColor: 'rgba(127,127,127,0.2)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-lg font-semibold mb-1" style={{ color: 'var(--foreground)' }}>
              {rejectTitle}
            </h2>
            <p className="text-sm mb-4" style={{ color: 'var(--muted)' }}>
              {rejectBody}
            </p>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--foreground)' }}>
              {t.sales.rejectReasonLabel}
            </label>
            <input
              className="input w-full mb-4"
              value={rejectReason}
              maxLength={300}
              placeholder={t.sales.rejectReasonPlaceholder}
              onChange={(e) => setRejectReason(e.target.value)}
            />
            <div className="flex gap-2 justify-end">
              <Button variant="ghost" onClick={() => setRejectJob(null)}>
                {t.sales.rejectCancel}
              </Button>
              <Button variant="danger"
                disabled={rejectMutation.isPending}
                onClick={() =>
                  rejectMutation.mutate({ job: rejectJob, reason: rejectReason.trim() || undefined })
                }
              >
                {t.sales.rejectConfirm}
              </Button>
            </div>
          </div>
        </div>
      )}
      <div className="page-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div className="flex-1 min-w-0">
          <h1 className="page-title">{t.sales.title}</h1>
          <p className="page-sub">
            {t.sales.transactions(txnCount)} · {t.sales.revenue}:{' '}
            <span style={{ fontWeight: 600, color: 'var(--foreground)' }}>{formatCurrency(totalRevenue.toFixed(4))}</span>
            {' '}· {t.sales.profit}:{' '}
            <span style={{ fontWeight: 600, color: totalProfit >= 0 ? 'var(--success)' : 'var(--danger)' }}>
              {formatCurrency(totalProfit.toFixed(4))}
            </span>
          </p>
          {/* Period + actor filters */}
          <div className="flex gap-2 mt-3 flex-wrap items-center">
            <div className="flex gap-1.5">
              {PERIODS.map((p) => (
                <Button variant="pill" active={period === p.value} key={p.value} onClick={() => setPeriod(p.value)}>
                  {p.label}
                </Button>
              ))}
            </div>
            {period === 'custom' && (
              <div className="flex items-center gap-2">
                <span className="text-xs" style={{ color: 'var(--muted)' }}>{t.sales.filterFrom}</span>
                <input
                  type="date"
                  value={custom.from}
                  max={custom.to || undefined}
                  onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                  className="rounded-lg border outline-none"
                  style={{ background: 'var(--input)', borderColor: 'var(--border)', color: 'var(--foreground)', padding: '4px 8px', fontSize: 12 }}
                />
                <span className="text-xs" style={{ color: 'var(--muted)' }}>{t.sales.filterTo}</span>
                <input
                  type="date"
                  value={custom.to}
                  min={custom.from || undefined}
                  onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                  className="rounded-lg border outline-none"
                  style={{ background: 'var(--input)', borderColor: 'var(--border)', color: 'var(--foreground)', padding: '4px 8px', fontSize: 12 }}
                />
              </div>
            )}
            <ActorFilter value={actorFilter} onChange={setActorFilter} />
            {/* Live vs rejected. Rejected sales are kept for good; they are
                simply excluded from every figure above. */}
            <div className="flex gap-1.5">
              <Button variant="pill" active={status === 'active'}
                onClick={() => setStatus('active')}
              >
                {t.sales.viewActive}
              </Button>
              <Button variant="pill" active={status === 'rejected'}
                onClick={() => setStatus('rejected')}
              >
                {t.sales.viewRejected}
              </Button>
            </div>
          </div>
        </div>
{can('sales.analytics') && (
        <Link href="/sales/top-products" className="btn btn-primary flex-shrink-0">
          {t.sales.topProducts}
        </Link>
        )}
      </div>

      <div className="page-content">
        {isLoading ? (
          <div className="loading-state"><div className="spinner" /><span>{t.sales.loading}</span></div>
        ) : (
          <>
            {status === 'rejected' ? (
              <p className="text-sm mb-3" style={{ color: 'var(--muted)' }}>
                {rows.length === 0 ? t.sales.noRejected : t.sales.rejectedNote}
              </p>
            ) : (
              rows.length > 0 && (
                <p className="text-xs mb-2" style={{ color: 'var(--muted)' }}>{t.sales.openReceiptHint}</p>
              )
            )}
            <DataTable
              columns={COLUMNS}
              data={rows}
              keyField="receiptId"
              searchPlaceholder={t.sales.searchReceipts}
              searchFields={['receiptId', 'clientName', 'clientPhone', 'products']}
              pageSize={TABLE_PAGE_SIZE}
              onRowClick={setOpenReceipt}
            />
            {isTruncated && (
              <p className="text-xs mt-2" style={{ color: 'var(--muted)' }}>
                {t.sales.showingRecent(rows.length, listTotal)}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
