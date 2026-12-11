import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { BRAND, RECEIPT_FOOTER, BLOCK_CSS, blocksHtml, escapeHtml, formatFc, productBlock, type ItemBlock } from './receipt';
import { recordedDiscount } from './give-discount';
import { formatDate } from './utils';
import type { ConsignmentSummary, MiniSettlementSummary } from './api';
import { usePrinterStore } from '../store/printer.store';
import {
  printReceivedGoodsSlipToBluetooth,
  printApprovedHandoverToBluetooth,
} from './bluetooth-printer';
import {
  printReceivedGoodsSlipToBuiltIn,
  printApprovedHandoverToBuiltIn,
} from './builtin-printer';

/**
 * Printable records for the mini-employee ↔ employer loop:
 *   1. A "goods received" slip — printed by the mini right after they confirm a
 *      consignment their employer assigned to them (what they now hold + owe).
 *   2. A "handover receipt" — printed once the employer approves the mini's
 *      handover (cash turned in + unsold goods returned).
 *
 * Same routing as the POS sales receipt (lib/receipt.ts): only the paired
 * printer (printer.store) is supported — either an external Bluetooth
 * thermal printer or a POS terminal's built-in printer (lib/builtin-printer.ts,
 * raw ESC/POS on genuine Sunmi hardware, system print dialog otherwise) — no
 * ad-hoc network/IP printer picker. The print functions throw if no printer
 * is paired. Share-to-PDF (expo-print's printToFileAsync) remains available
 * separately for sending a copy via WhatsApp/email/etc. — it never shows a
 * printer picker either. Their internal labels are hardcoded to match the
 * sales receipt's style; only the surrounding app UI is translated.
 */

/** A named party on a slip — employer or the mini. Either field may be absent. */
export interface SlipParty {
  readonly name?: string;
  readonly handle?: string; // username, rendered as "@handle"
}

/** One product line, already reduced to FC (no exchange-rate math in here). */
export interface ReceivedGoodsLine {
  readonly productName: string;
  /** Pieces received. */
  readonly qty: number;
  readonly piecesPerCarton: number | null;
  readonly unitPriceFc: number;
  readonly lineTotalFc: number;
}

export interface ReceivedGoodsSlip {
  readonly from: SlipParty; // employer/supplier who assigned the goods
  readonly receivedBy: SlipParty; // the mini confirming receipt
  readonly date: string; // locale-formatted date/time
  readonly reference?: string;
  readonly note?: string;
  readonly items: ReceivedGoodsLine[];
  readonly totalOwedFc: number;
  /** The owner's quantity discount on the whole give, FC (0 when none) — printed once. */
  readonly discountFc: number;
}

export interface HandoverReturnLine {
  readonly productName: string;
  readonly qty: number;
}

/** One sold product line on the handover receipt — the FC amount is the cash
 *  contribution (agreed value), so the section sums to the cash total. */
export interface HandoverSoldLine {
  readonly productName: string;
  readonly qty: number;
  readonly piecesPerCarton: number | null;
  readonly amountFc: number;
}

/** One expense the mini claimed on this handover cycle — deducted from the
 *  sold cash to arrive at what was physically handed over. */
export interface HandoverExpenseSlipLine {
  readonly category: string;
  readonly description: string | null;
  readonly amountFc: number;
}

/** One sale voided during the cycle. Printed so the employer can see the
 *  correction; it contributes nothing to the cash. */
export interface HandoverRejectedSlipLine {
  readonly productName: string;
  readonly qty: number;
  readonly amountFc: number;
  readonly reason: string | null;
}

export interface ApprovedHandoverSlip {
  readonly to: SlipParty; // employer/owner receiving the handover
  readonly handedOverBy: SlipParty; // the mini
  readonly submittedDate: string;
  readonly approvedDate?: string;
  readonly reference?: string;
  readonly note?: string;
  /** Gross cash owed for the sold goods, before expenses are deducted. */
  readonly cashHandedOverFc: number;
  /** Products sold this cycle (itemizes the cash). Empty for pre-snapshot handovers. */
  readonly sold: HandoverSoldLine[];
  /** Expenses claimed on this handover. Empty when none were claimed. */
  readonly expenses: HandoverExpenseSlipLine[];
  /**
   * true (current rule): the expenses came out of the mini's profit — the CASH
   * is the full agreed value and a "your profit" section shows profit, expenses
   * and profit kept. false (handovers before the change): expenses netted the cash.
   */
  readonly expensesFromProfit: boolean;
  /** The mini's profit on the sold goods this cycle, FC. */
  readonly profitFc: number;
  /** Sales rejected as mistakes this cycle. Empty when there were none (and on
   *  handovers predating the feature). */
  readonly rejected: HandoverRejectedSlipLine[];
  readonly returns: HandoverReturnLine[];
}

/**
 * Reduce a settlement (as returned by `/mini-settlements/outgoing`) to a
 * printable handover slip. Single source of truth shared by the home banner and
 * the handover-history screen so a reprint matches the original.
 *
 * `self` is the mini (the party handing over). Cash is FC-native when the
 * settlement carries `cashAmountFc`; otherwise it is converted from the USD
 * `cashAmount` at `rate` (pre-snapshot handovers only). Returned items carry no
 * piecesPerCarton, so they render as plain pieces.
 */
export function toApprovedHandoverSlip(
  settlement: MiniSettlementSummary,
  self: SlipParty,
  rate: string,
): ApprovedHandoverSlip {
  const cashFc = settlement.cashAmountFc
    ? parseFloat(settlement.cashAmountFc) || 0
    : (parseFloat(settlement.cashAmount) || 0) * (parseFloat(rate) || 1);
  return {
    to: { name: settlement.owner?.name ?? undefined, handle: settlement.owner?.username },
    handedOverBy: self,
    submittedDate: formatDate(settlement.createdAt),
    approvedDate: settlement.approvedAt ? formatDate(settlement.approvedAt) : undefined,
    reference: settlement.id.slice(0, 6).toUpperCase(),
    note: settlement.note ?? undefined,
    cashHandedOverFc: cashFc,
    expensesFromProfit: settlement.expenseAllowanceBasis === 'PROFIT',
    profitFc: (settlement.soldLines ?? []).reduce((sum, l) => sum + (parseFloat(l.profitFc) || 0), 0),
    sold: (settlement.soldLines ?? []).map((l) => ({
      productName: l.variantLabel ? `${l.productName} · ${l.variantLabel}` : l.productName,
      qty: l.qtySold,
      piecesPerCarton: l.piecesPerCarton,
      amountFc: parseFloat(l.agreedValueFc) || 0,
    })),
    expenses: (settlement.expenses ?? []).map((e) => ({
      category: e.category,
      description: e.description ?? null,
      amountFc: parseFloat(e.amount) || 0,
    })),
    rejected: (settlement.rejectedLines ?? []).map((l) => ({
      productName: l.variantLabel ? `${l.productName} · ${l.variantLabel}` : l.productName,
      qty: l.qtySold,
      amountFc: parseFloat(l.agreedValueFc) || 0,
      reason: l.reason,
    })),
    returns: settlement.items.map((it) => ({
      productName: it.variantLabel ? `${it.productName} · ${it.variantLabel}` : it.productName,
      qty: it.quantity,
    })),
  };
}

/**
 * Reduce a consignment (as returned by `/consignments/incoming`) to a printable
 * "goods received" slip. Shared by the receive modal (print on confirm) and the
 * received-items history tab (reprint). Consignment prices are per-piece USD;
 * convert at `rate` the same way the receive list rows are shown.
 */
export function toReceivedGoodsSlip(
  consignment: ConsignmentSummary,
  self: SlipParty,
  rate: string,
): ReceivedGoodsSlip {
  const r = parseFloat(rate) || 1;
  const items = consignment.items.map((it) => {
    const unitFc = (parseFloat(it.agreedUnitPrice) || 0) * r;
    return {
      productName: it.variantLabel ? `${it.productName} · ${it.variantLabel}` : it.productName,
      qty: it.quantity,
      piecesPerCarton: it.piecesPerCarton ?? null,
      unitPriceFc: unitFc,
      lineTotalFc: unitFc * it.quantity,
    };
  });
  return {
    from: { name: consignment.supplier?.name ?? undefined, handle: consignment.supplier?.username },
    receivedBy: self,
    date: formatDate(consignment.createdAt),
    reference: consignment.id.slice(0, 6).toUpperCase(),
    note: consignment.note ?? undefined,
    items,
    totalOwedFc: items.reduce((s, i) => s + i.lineTotalFc, 0),
    discountFc:
      recordedDiscount(
        consignment.items.map((it) => ({
          quantity: it.quantity,
          price: it.agreedUnitPrice,
          originalPrice: it.quantityDiscountPct != null ? it.originalUnitPrice : null,
        })),
      ) * r,
  };
}

/* ── Product blocks for the slips (shared by the HTML and ESC/POS paths) ── */

export function receivedGoodsBlocks(slip: ReceivedGoodsSlip): ItemBlock[] {
  return slip.items.map((it, i) =>
    productBlock(
      { name: it.productName, qty: it.qty, piecesPerCarton: it.piecesPerCarton, unitPriceFc: it.unitPriceFc, totalFc: it.lineTotalFc },
      i,
    ),
  );
}

/** Sold lines: cartons + pieces, carton and piece price (agreed value ÷ pieces), line value. */
export function soldBlocks(slip: ApprovedHandoverSlip): ItemBlock[] {
  return slip.sold.map((l, i) =>
    productBlock(
      {
        name: l.productName,
        qty: l.qty,
        piecesPerCarton: l.piecesPerCarton,
        unitPriceFc: l.qty > 0 ? l.amountFc / l.qty : null,
        totalFc: l.amountFc,
      },
      i,
    ),
  );
}

/** Returned goods: quantity only — returns carry no price on this slip. */
export function returnBlocks(slip: ApprovedHandoverSlip): ItemBlock[] {
  return slip.returns.map((r, i) => productBlock({ name: r.productName, qty: r.qty }, i));
}

/** Rejected sales: quantity and reason, deliberately no amount (a voided sale owes nothing). */
export function rejectedBlocks(slip: ApprovedHandoverSlip): ItemBlock[] {
  return slip.rejected.map((r, i) => productBlock({ name: r.productName, qty: r.qty, note: r.reason }, i));
}

/** Receipt text is deliberately hardcoded English regardless of app locale
 *  (see the module doc above) — just prettify the raw enum value. */
export function prettyExpenseCategory(category: string): string {
  return category.charAt(0) + category.slice(1).toLowerCase().replace(/_/g, ' ');
}

function partyLine(party: SlipParty): string {
  if (party.name) return escapeHtml(party.name);
  if (party.handle) return `@${escapeHtml(party.handle)}`;
  return '—';
}

function partyHandleLine(party: SlipParty): string {
  return party.name && party.handle ? `@${escapeHtml(party.handle)}` : '';
}

/**
 * Shared 80mm thermal-shaped page. `subtitle` is the document kind printed under
 * the brand; `body` is the pre-built inner HTML. Styling mirrors the sales
 * receipt so all printed documents look like they came from the same shop.
 */
function wrapSlipHtml(subtitle: string, body: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    @page { size: 80mm auto; margin: 0; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 80mm; }
    body {
      font-family: 'Courier New', 'Menlo', monospace;
      font-size: 12px;
      line-height: 1.45;
      padding: 6mm 4mm 8mm;
      color: #000;
      background: #fff;
    }
    .brand {
      text-align: center;
      font-size: 16px;
      font-weight: 800;
      letter-spacing: 2px;
      margin-bottom: 1mm;
    }
    .brand-sub {
      text-align: center;
      font-size: 9px;
      letter-spacing: 1px;
      text-transform: uppercase;
      color: #555;
      margin-bottom: 3mm;
    }
    .divider {
      border: none;
      border-top: 1px dashed #000;
      margin: 2.5mm 0;
    }
    .divider-solid {
      border: none;
      border-top: 2px solid #000;
      margin: 2mm 0;
    }
    .party {
      text-align: center;
      font-weight: 700;
      font-size: 13px;
      margin-bottom: 0.5mm;
    }
    .party-handle {
      text-align: center;
      font-size: 10px;
      color: #555;
      margin-bottom: 2mm;
    }
    .meta { font-size: 10.5px; }
    .meta-row { display: flex; justify-content: space-between; }
    .meta-row .label { color: #555; }
    .line { display: flex; justify-content: space-between; gap: 4mm; }
    .line .name { flex: 1; text-transform: capitalize; word-break: break-word; }
    .line .amount { white-space: nowrap; font-weight: 700; }
    .line.sub { font-size: 10.5px; color: #444; }
    ${BLOCK_CSS}
    .total-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 15px;
      font-weight: 800;
      margin-top: 1mm;
    }
    .total-row .label { letter-spacing: 2px; }
    .section {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 1px;
      color: #555;
      margin: 3mm 0 1mm;
    }
    .footer { text-align: center; font-size: 11px; margin-top: 3mm; }
    .thanks { font-weight: 700; letter-spacing: 2px; margin-top: 0.5mm; }
    .muted { color: #555; }
  </style>
</head>
<body>
  <div class="brand">${escapeHtml(BRAND)}</div>
  <div class="brand-sub">${escapeHtml(subtitle)}</div>
  <hr class="divider-solid" />
  ${body}
  <div class="footer">
    <div>${escapeHtml(RECEIPT_FOOTER.address)}</div>
    <div>${escapeHtml(RECEIPT_FOOTER.phone)}</div>
    <div class="thanks">${escapeHtml(RECEIPT_FOOTER.thanks)}</div>
  </div>
</body>
</html>`;
}

export function buildReceivedGoodsHtml(slip: ReceivedGoodsSlip): string {
  const fromLine = partyLine(slip.from);
  const fromHandle = partyHandleLine(slip.from);
  const itemRows = blocksHtml(receivedGoodsBlocks(slip));

  const body = `
  <div class="section">From</div>
  <div class="party">${fromLine}</div>
  ${fromHandle ? `<div class="party-handle">${fromHandle}</div>` : ''}

  <div class="meta">
    ${slip.reference ? `<div class="meta-row"><span class="label">Ref #</span><span>${escapeHtml(slip.reference)}</span></div>` : ''}
    <div class="meta-row"><span class="label">Date</span><span>${escapeHtml(slip.date)}</span></div>
    <div class="meta-row"><span class="label">Received by</span><span>${partyLine(slip.receivedBy)}</span></div>
    ${slip.note ? `<div class="meta-row"><span class="label">Note</span><span>${escapeHtml(slip.note)}</span></div>` : ''}
  </div>

  <hr class="divider" />
  <div class="items">${itemRows}</div>
  <hr class="divider" />
  ${
    slip.discountFc > 0
      ? `<div class="meta-row"><span class="label">Discount</span><span>− ${formatFc(slip.discountFc)}</span></div>`
      : ''
  }
  <div class="total-row">
    <span class="label">OWED</span>
    <span>${formatFc(slip.totalOwedFc)}</span>
  </div>
  <hr class="divider-solid" />`;

  return wrapSlipHtml('goods received', body);
}

export function buildApprovedHandoverHtml(slip: ApprovedHandoverSlip): string {
  const toLine = partyLine(slip.to);
  const toHandle = partyHandleLine(slip.to);
  const soldRows = blocksHtml(soldBlocks(slip));
  const soldSection = slip.sold.length
    ? `
  <div class="section">Products sold</div>
  <div class="items">${soldRows}</div>
  <hr class="divider" />`
    : '';
  const expensesTotalFc = slip.expenses.reduce((sum, e) => sum + e.amountFc, 0);
  const expenseRows = slip.expenses
    .map(
      (e) => `
        <div class="line">
          <span class="name">${escapeHtml(prettyExpenseCategory(e.category))}${e.description ? ` · ${escapeHtml(e.description)}` : ''}</span>
          <span class="amount">- ${formatFc(e.amountFc)}</span>
        </div>`,
    )
    .join('');
  const expensesSection = slip.expenses.length
    ? `
  <div class="section">${slip.expensesFromProfit ? 'Expenses (paid from your profit)' : 'Expenses claimed'}</div>
  <div class="items">${expenseRows}</div>
  <hr class="divider" />`
    : '';
  const rejectedRows = blocksHtml(rejectedBlocks(slip));
  // No amount column on purpose: a rejected sale owes nothing, and printing a
  // figure beside it would read as money the mini still has to hand over.
  const rejectedSection = slip.rejected.length
    ? `
  <div class="section">Sales rejected (mistakes)</div>
  <div class="items">${rejectedRows}</div>
  <hr class="divider" />`
    : '';
  // Current rule: the full agreed value is handed over; expenses are the mini's.
  const netCashFc = slip.expensesFromProfit ? slip.cashHandedOverFc : slip.cashHandedOverFc - expensesTotalFc;
  const profitSection = slip.expensesFromProfit
    ? `
  <div class="section">Your profit</div>
  <div class="line sub"><span>Profit made</span><span>${formatFc(slip.profitFc)}</span></div>
  ${expensesTotalFc > 0 ? `<div class="line sub"><span>Your expenses</span><span>- ${formatFc(expensesTotalFc)}</span></div>` : ''}
  <div class="line"><span class="name"><b>Profit handed over</b></span><span class="amount">${formatFc(slip.profitFc - expensesTotalFc)}</span></div>
  <hr class="divider" />`
    : '';
  const returnRows =
    slip.returns.length === 0
      ? '<div class="line sub"><span>&nbsp;&nbsp;None — everything was sold.</span></div>'
      : blocksHtml(returnBlocks(slip));

  const body = `
  <div class="section">To</div>
  <div class="party">${toLine}</div>
  ${toHandle ? `<div class="party-handle">${toHandle}</div>` : ''}

  <div class="meta">
    ${slip.reference ? `<div class="meta-row"><span class="label">Ref #</span><span>${escapeHtml(slip.reference)}</span></div>` : ''}
    <div class="meta-row"><span class="label">Handed over by</span><span>${partyLine(slip.handedOverBy)}</span></div>
    <div class="meta-row"><span class="label">Submitted</span><span>${escapeHtml(slip.submittedDate)}</span></div>
    ${slip.approvedDate ? `<div class="meta-row"><span class="label">Approved</span><span>${escapeHtml(slip.approvedDate)}</span></div>` : ''}
    ${slip.note ? `<div class="meta-row"><span class="label">Note</span><span>${escapeHtml(slip.note)}</span></div>` : ''}
  </div>

  <hr class="divider" />
  ${soldSection}
  ${expensesSection}
  ${
    !slip.expensesFromProfit && expensesTotalFc > 0
      ? `<div class="line sub"><span>Cash for sold goods</span><span>${formatFc(slip.cashHandedOverFc)}</span></div>
  <div class="line sub"><span>Expenses</span><span>- ${formatFc(expensesTotalFc)}</span></div>`
      : ''
  }
  <div class="total-row">
    <span class="label">CASH</span>
    <span>${formatFc(netCashFc)}</span>
  </div>
  <hr class="divider" />
  ${profitSection}

  <div class="section">Items returned</div>
  <div class="items">${returnRows}</div>
  ${rejectedSection ? `<hr class="divider" />${rejectedSection}` : ''}
  <hr class="divider-solid" />`;

  return wrapSlipHtml('handover receipt', body);
}

async function sharePdf(html: string, dialogTitle: string): Promise<void> {
  const { uri } = await Print.printToFileAsync({ html });
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, {
      mimeType: 'application/pdf',
      dialogTitle,
      UTI: 'com.adobe.pdf',
    });
  }
}

/**
 * Print a "goods received" slip to the paired printer (Bluetooth or Sunmi
 * built-in). No system-print / network-printer fallback — throws if no
 * printer is paired.
 */
export async function printReceivedGoods(slip: ReceivedGoodsSlip): Promise<void> {
  const paired = usePrinterStore.getState().printer;
  if (!paired) {
    throw new Error('No printer paired');
  }
  if (paired.kind === 'builtin') {
    await printReceivedGoodsSlipToBuiltIn(slip);
    return;
  }
  await printReceivedGoodsSlipToBluetooth(paired, slip);
}

export const shareReceivedGoodsPdf = (slip: ReceivedGoodsSlip): Promise<void> =>
  sharePdf(buildReceivedGoodsHtml(slip), 'Goods received');

/**
 * Print an "approved handover" slip to the paired printer (Bluetooth or
 * Sunmi built-in). Same no-fallback behavior as `printReceivedGoods` above.
 */
export async function printApprovedHandover(slip: ApprovedHandoverSlip): Promise<void> {
  const paired = usePrinterStore.getState().printer;
  if (!paired) {
    throw new Error('No printer paired');
  }
  if (paired.kind === 'builtin') {
    await printApprovedHandoverToBuiltIn(slip);
    return;
  }
  await printApprovedHandoverToBluetooth(paired, slip);
}

export const shareApprovedHandoverPdf = (slip: ApprovedHandoverSlip): Promise<void> =>
  sharePdf(buildApprovedHandoverHtml(slip), 'Handover receipt');
