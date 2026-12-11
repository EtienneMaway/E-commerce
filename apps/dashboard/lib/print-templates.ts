import { buildDocumentHtml } from './print';
import { recordedDiscount } from './give-discount';
import type { ReceiptLineOut } from './receipt-lines';

/* ── Helpers ───────────────────────────────────────────────────────────── */

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function fmtDate(d: string): string {
  const dt = new Date(d);
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/** Words the product blocks print (EN defaults; callers pass the current language). */
export interface ItemLabels {
  carton: string;
  piece: string;
  ctn: string;
  pcs: string;
}
const DEFAULT_ITEM_LABELS: ItemLabels = { carton: 'Carton', piece: 'Piece', ctn: 'ctn', pcs: 'pcs' };

export interface PrintItem {
  productName: string;
  /** Size of a sized product, printed after the name. */
  sizeLabel?: string | null;
  quantity: number;
  /** Price per piece. */
  unitPrice: string;
  /** Line total; defaults to unitPrice × quantity. */
  amount?: string;
  piecesPerCarton?: number | null;
}

/**
 * One framed block per product so a reader sees where each record starts (its
 * number) and ends (the dashed rule):
 *   1  Name — size                           $total
 *      2 ctn + 2 pcs (18 pcs)
 *      Carton (8 pcs): $x · Piece: $y
 * Products without a carton size print pieces and the piece price only.
 */
function productBlocksHtml(items: PrintItem[], fmt: (v: string | number) => string, labels?: Partial<ItemLabels>): string {
  const L = { ...DEFAULT_ITEM_LABELS, ...labels };
  return `<div class="items">${items
    .map((it, i) => {
      const unit = parseFloat(it.unitPrice) || 0;
      const amount = it.amount ?? (unit * it.quantity).toFixed(4);
      const ppc = it.piecesPerCarton && it.piecesPerCarton > 0 ? it.piecesPerCarton : 0;
      const cartons = ppc ? Math.floor(it.quantity / ppc) : 0;
      const loose = ppc ? it.quantity % ppc : it.quantity;
      const qty = cartons > 0
        ? `${cartons} ${L.ctn}${loose ? ` + ${loose} ${L.pcs}` : ''} <span class="muted">(${it.quantity} ${L.pcs})</span>`
        : `${it.quantity} ${L.pcs}`;
      const prices = ppc
        ? `${L.carton} (${ppc} ${L.pcs}): <b>${fmt((unit * ppc).toFixed(4))}</b> &middot; ${L.piece}: <b>${fmt(it.unitPrice)}</b>`
        : `${L.piece}: <b>${fmt(it.unitPrice)}</b>`;
      return `<div class="item">
        <div class="item-head">
          <span class="item-no">${i + 1}</span>
          <span class="item-name">${esc(cap(it.productName))}${it.sizeLabel ? ` <span class="muted">— ${esc(it.sizeLabel)}</span>` : ''}</span>
          <span class="item-amt">${fmt(amount)}</span>
        </div>
        <div class="item-sub">${qty}</div>
        <div class="item-sub">${prices}</div>
      </div>`;
    })
    .join('')}</div>`;
}

/**
 * Customer sale receipt: only what was bought and at what price — "N ctn ×
 * price" and/or "N pcs × price", no carton size or per-piece breakdown. Reports
 * (consignments, external contacts) keep `productBlocksHtml`. A sale record
 * doesn't keep how it was entered, so full cartons + remaining pieces are
 * worked out from the quantity.
 */
function saleBlocksHtml(lines: ReceiptLineOut[], fmt: (v: string | number) => string, labels?: Partial<ItemLabels>): string {
  const L = { ...DEFAULT_ITEM_LABELS, ...labels };
  return `<div class="items">${lines
    .map((it, i) => {
      // A discounted line prints at its price before the discount; the
      // receipt subtracts the discount once, under the products.
      const saved = it.discountFc && it.discountFc > 0 ? it.discountFc : 0;
      const unit = it.unitPriceFc + saved / Math.max(1, it.qty);
      const ppc = it.piecesPerCarton && it.piecesPerCarton > 0 ? it.piecesPerCarton : 0;
      const cartons = ppc ? (it.cartons ?? Math.floor(it.qty / ppc)) : 0;
      const pieces = ppc ? (it.cartons !== undefined ? it.extraPieces ?? 0 : it.qty % ppc) : it.qty;
      const out: string[] = [];
      if (cartons > 0) out.push(`${cartons} ${L.ctn} &times; <b>${fmt((unit * ppc).toFixed(4))}</b>`);
      if (pieces > 0 || out.length === 0) out.push(`${pieces} ${L.pcs} &times; <b>${fmt(unit.toFixed(4))}</b>`);
      return `<div class="item">
        <div class="item-head">
          <span class="item-no">${i + 1}</span>
          <span class="item-name">${esc(cap(it.productName))}</span>
          <span class="item-amt">${fmt((it.totalFc + saved).toFixed(4))}</span>
        </div>
        ${out.map((l) => `<div class="item-sub">${l}</div>`).join('')}
      </div>`;
    })
    .join('')}</div>`;
}

/* ── Types for each template ───────────────────────────────────────────── */

export interface ConsignmentPrintData {
  supplierUsername: string;
  debtorUsername: string;
  status: string;
  note: string | null;
  createdAt: string;
  items: {
    productName: string;
    variantLabel?: string | null;
    quantity: number;
    agreedUnitPrice: string;
    piecesPerCarton?: number | null;
    /** Price before the owner's quantity discount (with quantityDiscountPct). */
    originalUnitPrice?: string | null;
    quantityDiscountPct?: string | null;
  }[];
  formatCurrency: (v: string | number) => string;
  t: {
    /** Label of the one discount line under the products, e.g. "Discount". */
    discount?: string;
    items?: Partial<ItemLabels>;
    title: string;
    from: string;
    to: string;
    date: string;
    status: string;
    product: string;
    qty: string;
    unitPrice: string;
    total: string;
    note: string;
    grandTotal: string;
    cartonPrice: string;
    pcsPerCarton: string;
  };
}

export interface ExternalProductPrintData {
  contactName: string;
  contactPhone: string | null;
  direction: 'out' | 'in';
  transactions: {
    productName: string | null;
    quantity: number | null;
    unitPrice: string | null;
    amount: string;
    createdAt: string;
    notes: string | null;
    piecesPerCarton?: number | null;
  }[];
  balance: string;
  formatCurrency: (v: string | number) => string;
  t: {
    items?: Partial<ItemLabels>;
    title: string;
    contact: string;
    phone: string;
    date: string;
    product: string;
    qty: string;
    unitPrice: string;
    total: string;
    balance: string;
    grandTotal: string;
  };
}

export interface SaleReceiptPrintData {
  /** Receipt lines in USD (`saleRowsToReceiptLines` with rate 1): cartons regrouped, discounts carried. */
  lines: ReceiptLineOut[];
  date: string;
  /** Printed under the title, e.g. "Receipt R7K2-9QXA". */
  receiptId?: string | null;
  formatCurrency: (v: string | number) => string;
  t: {
    items?: Partial<ItemLabels>;
    title: string;
    date: string;
    product: string;
    qty: string;
    unitPrice: string;
    total: string;
    grandTotal: string;
    cartonPrice: string;
    pcsPerCarton: string;
    receiptNo?: string;
    subtotal?: string;
    discount?: string;
  };
}

/* ── 1. Consignment Note ───────────────────────────────────────────────── */

export function consignmentHtml(data: ConsignmentPrintData): string {
  const total = data.items.reduce(
    (s, it) => s + parseFloat(it.agreedUnitPrice) * it.quantity,
    0,
  );
  // The owner's quantity discount, once for the whole give (the products keep
  // the price owed; the total is what they owe).
  const discount = recordedDiscount(
    data.items.map((it) => ({
      quantity: it.quantity,
      price: it.agreedUnitPrice,
      originalPrice: it.quantityDiscountPct != null ? it.originalUnitPrice : null,
    })),
  );
  const blocks = productBlocksHtml(
    data.items.map((it) => ({
      productName: it.productName,
      sizeLabel: it.variantLabel,
      quantity: it.quantity,
      unitPrice: it.agreedUnitPrice,
      piecesPerCarton: it.piecesPerCarton,
    })),
    data.formatCurrency,
    data.t.items,
  );

  const bodyHtml = `
    <div class="summary-row"><span class="label">${data.t.from}:</span><span class="value">@${esc(data.supplierUsername)}</span></div>
    <div class="summary-row"><span class="label">${data.t.to}:</span><span class="value">@${esc(data.debtorUsername)}</span></div>
    <div class="summary-row"><span class="label">${data.t.date}:</span><span class="value">${fmtDate(data.createdAt)}</span></div>
    <div class="summary-row"><span class="label">${data.t.status}:</span><span class="badge">${esc(data.status)}</span></div>
    ${data.note ? `<div class="summary-row"><span class="label">${data.t.note}:</span><span class="value">${esc(data.note)}</span></div>` : ''}
    <hr class="divider" />
    ${blocks}
    <hr class="divider-solid" />
    <table>${
      discount > 0
        ? `<tr><td colspan="3">${esc(data.t.discount ?? 'Discount')}</td><td class="right">− ${data.formatCurrency(discount.toFixed(4))}</td></tr>`
        : ''
    }<tr class="total-row">
      <td colspan="3">${data.t.grandTotal}</td>
      <td class="right">${data.formatCurrency(total.toFixed(4))}</td>
    </tr></table>`;

  return buildDocumentHtml({
    title: data.t.title,
    subtitle: fmtDate(data.createdAt),
    bodyHtml,
  });
}

/* ── 2. External Contact — Product Out / Product In ────────────────────── */

export function externalProductHtml(data: ExternalProductPrintData): string {
  const productTxs = data.transactions.filter((tx) => tx.productName);
  const grandTotal = data.transactions.reduce(
    (s, tx) => s + parseFloat(tx.amount),
    0,
  );

  const rows = productTxs.length
    ? productBlocksHtml(
        productTxs.map((tx) => ({
          productName: tx.productName ?? '—',
          quantity: tx.quantity ?? 0,
          unitPrice: tx.unitPrice ?? '0',
          amount: tx.amount,
          piecesPerCarton: tx.piecesPerCarton,
        })),
        data.formatCurrency,
        data.t.items,
      )
    : '';

  const paymentTxs = data.transactions.filter((tx) => !tx.productName);
  const paymentRows = paymentTxs
    .map(
      (tx) =>
        `<tr>
          <td colspan="3">${tx.notes ? esc(tx.notes) : (data.direction === 'out' ? 'Payment' : 'Payment')}</td>
          <td class="right bold">${data.formatCurrency(tx.amount)}</td>
        </tr>`,
    )
    .join('');

  const bodyHtml = `
    <div class="summary-row"><span class="label">${data.t.contact}:</span><span class="value">${esc(data.contactName)}</span></div>
    ${data.contactPhone ? `<div class="summary-row"><span class="label">${data.t.phone}:</span><span class="value">${esc(data.contactPhone)}</span></div>` : ''}
    <hr class="divider" />
    ${rows}
    ${paymentRows ? `
    <hr class="divider" />
    <table><tbody>${paymentRows}</tbody></table>` : ''}
    <hr class="divider-solid" />
    <table><tr class="total-row">
      <td colspan="3">${data.t.grandTotal}</td>
      <td class="right">${data.formatCurrency(grandTotal.toFixed(4))}</td>
    </tr></table>
    <hr class="divider" />
    <div class="summary-row"><span class="label">${data.t.balance}:</span><span class="value">${data.formatCurrency(data.balance)}</span></div>`;

  return buildDocumentHtml({
    title: data.t.title,
    bodyHtml,
  });
}

/* ── 2b. External Contact — Batch (multi-product) note ─────────────────── */

export interface ExternalBatchPrintData {
  contactName: string;
  contactPhone: string | null;
  direction: 'out' | 'in';
  /** First batch row's createdAt — used as the batch date. */
  createdAt: string;
  items: {
    productName: string;
    quantity: number;
    unitPrice: string;
    amount: string;
    piecesPerCarton?: number | null;
  }[];
  /** Optional shared note attached to the batch. */
  note: string | null;
  /** Resulting contact balance after the batch is applied. */
  balance: string;
  formatCurrency: (v: string | number) => string;
  t: {
    items?: Partial<ItemLabels>;
    title: string;
    contact: string;
    phone: string;
    date: string;
    note: string;
    product: string;
    qty: string;
    unitPrice: string;
    total: string;
    grandTotal: string;
    balance: string;
    cartonPrice: string;
    pcsPerCarton: string;
  };
}

export function externalBatchHtml(data: ExternalBatchPrintData): string {
  const total = data.items.reduce(
    (s, it) => s + parseFloat(it.amount),
    0,
  );
  const blocks = productBlocksHtml(
    data.items.map((it) => ({
      productName: it.productName,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      amount: it.amount,
      piecesPerCarton: it.piecesPerCarton,
    })),
    data.formatCurrency,
    data.t.items,
  );

  const bodyHtml = `
    <div class="summary-row"><span class="label">${data.t.contact}:</span><span class="value">${esc(data.contactName)}</span></div>
    ${data.contactPhone ? `<div class="summary-row"><span class="label">${data.t.phone}:</span><span class="value">${esc(data.contactPhone)}</span></div>` : ''}
    <div class="summary-row"><span class="label">${data.t.date}:</span><span class="value">${fmtDate(data.createdAt)}</span></div>
    ${data.note ? `<div class="summary-row"><span class="label">${data.t.note}:</span><span class="value">${esc(data.note)}</span></div>` : ''}
    <hr class="divider" />
    ${blocks}
    <hr class="divider-solid" />
    <table><tr class="total-row">
      <td colspan="3">${data.t.grandTotal}</td>
      <td class="right">${data.formatCurrency(total.toFixed(4))}</td>
    </tr></table>
    <hr class="divider" />
    <div class="summary-row"><span class="label">${data.t.balance}:</span><span class="value">${data.formatCurrency(data.balance)}</span></div>`;

  return buildDocumentHtml({
    title: data.t.title,
    subtitle: fmtDate(data.createdAt),
    bodyHtml,
  });
}

/* ── 3. Single external transaction print ──────────────────────────────── */

export interface SingleExternalTxPrintData {
  contactName: string;
  contactPhone: string | null;
  tx: {
    type: string;
    productName: string | null;
    quantity: number | null;
    unitPrice: string | null;
    piecesPerCarton?: number | null;
    amount: string;
    createdAt: string;
    notes: string | null;
  };
  balance: string;
  formatCurrency: (v: string | number) => string;
  t: {
    items?: Partial<ItemLabels>;
    title: string;
    contact: string;
    phone: string;
    date: string;
    product: string;
    qty: string;
    unitPrice: string;
    total: string;
    balance: string;
    cartonPrice: string;
    pcsPerCarton: string;
  };
}

export function singleExternalTxHtml(data: SingleExternalTxPrintData): string {
  const tx = data.tx;
  const isProduct = tx.productName !== null;

  const bodyHtml = `
    <div class="summary-row"><span class="label">${data.t.contact}:</span><span class="value">${esc(data.contactName)}</span></div>
    ${data.contactPhone ? `<div class="summary-row"><span class="label">${data.t.phone}:</span><span class="value">${esc(data.contactPhone)}</span></div>` : ''}
    <div class="summary-row"><span class="label">${data.t.date}:</span><span class="value">${fmtDate(tx.createdAt)}</span></div>
    <hr class="divider" />
    ${isProduct ? productBlocksHtml(
      [{
        productName: tx.productName!,
        quantity: tx.quantity ?? 0,
        unitPrice: tx.unitPrice ?? '0',
        amount: tx.amount,
        piecesPerCarton: tx.piecesPerCarton,
      }],
      data.formatCurrency,
      data.t.items,
    ) : `
    <div class="summary-row"><span class="label">${data.t.total}:</span><span class="value" style="font-size:15px">${data.formatCurrency(tx.amount)}</span></div>`}
    ${tx.notes ? `<p style="margin-top:8px;font-size:11px;color:#555">${esc(tx.notes)}</p>` : ''}
    <hr class="divider-solid" />
    <div class="summary-row"><span class="label">${data.t.balance}:</span><span class="value">${data.formatCurrency(data.balance)}</span></div>`;

  return buildDocumentHtml({
    title: data.t.title,
    subtitle: fmtDate(tx.createdAt),
    bodyHtml,
  });
}

/* ── 4. Sale Receipt ───────────────────────────────────────────────────── */

export function saleReceiptHtml(data: SaleReceiptPrintData): string {
  const grandTotal = data.lines.reduce((s, it) => s + it.totalFc, 0);
  const discount = data.lines.reduce((s, it) => s + (it.discountFc ?? 0), 0);
  const blocks = saleBlocksHtml(data.lines, data.formatCurrency, data.t.items);

  const bodyHtml = `
    ${blocks}
    <hr class="divider-solid" />
    <table>${
      discount > 0
        ? `<tr><td colspan="3">${esc(data.t.subtotal ?? 'Subtotal')}</td><td class="right">${data.formatCurrency((grandTotal + discount).toFixed(4))}</td></tr>
      <tr><td colspan="3">${esc(data.t.discount ?? 'Discount')}</td><td class="right">− ${data.formatCurrency(discount.toFixed(4))}</td></tr>`
        : ''
    }<tr class="total-row">
      <td colspan="3">${data.t.grandTotal}</td>
      <td class="right">${data.formatCurrency(grandTotal.toFixed(4))}</td>
    </tr></table>`;

  return buildDocumentHtml({
    title: data.t.title,
    subtitle: data.receiptId ? `${esc(data.t.receiptNo ?? 'Receipt')} ${esc(data.receiptId)} · ${fmtDate(data.date)}` : fmtDate(data.date),
    bodyHtml,
  });
}
