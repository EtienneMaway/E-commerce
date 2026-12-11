/**
 * Thermal-style 80mm receipt — port of `apps/mobile/lib/receipt.ts`.
 *
 * Used for Bluetooth thermal printing (ESC/POS path) AND for the browser
 * fallback when no thermal printer is paired (renders the same 80mm HTML in
 * a new window and triggers the system print dialog). Keeps the printed
 * output visually identical to the mobile app.
 */

export interface ReceiptItem {
  readonly productName: string;
  readonly qty: number;
  readonly unitPriceFc: number;
  readonly totalFc: number;
  readonly cartons?: number;
  readonly extraPieces?: number;
  readonly piecesPerCarton?: number | null;
  readonly cartonPriceFc?: number;
  /** What this line saved (FC); it then prints at the price before the discount (see mobile receipt.ts). */
  readonly discountFc?: number;
}

/** Total discount on a receipt (0 when none). */
export function receiptDiscountFc(items: readonly ReceiptItem[]): number {
  return items.reduce((s, it) => s + (it.discountFc && it.discountFc > 0 ? it.discountFc : 0), 0);
}

export interface ReceiptData {
  readonly items: ReceiptItem[];
  readonly grandTotalFc: number;
  readonly markupPct: number;
  readonly date: string;
  readonly businessName?: string;
  readonly businessHandle?: string;
  readonly sellerName?: string;
  readonly sellerUsername?: string;
  readonly receiptId?: string;
  readonly clientName?: string;
  readonly clientPhone?: string;
}

const BRAND = 'KMB-Talk';

export const RECEIPT_FOOTER = {
  address: 'Durba Duembe, RondPoint Zima Moto',
  phone: '+243 836 743 579',
  thanks: 'Merci, que Dieu vous bénisse',
} as const;

export function formatPackagingLine(item: ReceiptItem): string {
  const ppc = item.piecesPerCarton ?? 0;
  const cartons = item.cartons ?? 0;
  const extra = item.extraPieces ?? 0;
  if (!ppc || cartons <= 0) return '';
  const unit = ppc === 12
    ? (cartons === 1 ? 'douzaine' : 'douzaines')
    : (cartons === 1 ? 'carton' : 'cartons');
  let line = `${cartons} ${unit} × ${ppc} pcs`;
  if (extra > 0) line += ` + ${extra} pcs`;
  return line;
}

export function formatCartonInfoLine(item: ReceiptItem): string {
  const ppc = item.piecesPerCarton ?? 0;
  if (!ppc) return '';
  const cartonPrice = item.cartonPriceFc ?? item.unitPriceFc * ppc;
  if (cartonPrice <= 0) return '';
  return `${formatFc(cartonPrice)} / ctn (${ppc} pcs)`;
}

/**
 * One product as a framed block — the same on the 80mm HTML and on ESC/POS. A
 * customer receipt only says what was bought and at what price (identical to
 * the mobile `itemBlock`):
 *   1. Jus ice 180ml            38 304 FC
 *      4 ctn × 9 408 FC
 *      2 pcs × 336 FC
 * The carton figure is what was charged per carton (piece price × carton size),
 * so the lines add up to the total. Cartons come from the item when the sale
 * recorded them, else from qty ÷ carton size.
 */
export interface ItemBlock {
  readonly title: string;
  readonly total: string;
  readonly details: readonly string[];
}

export function itemBlock(item: ReceiptItem, index: number): ItemBlock {
  // A discounted line prints at its price before the discount; the receipt
  // subtracts the discount once, under the products.
  const saved = item.discountFc && item.discountFc > 0 && item.qty > 0 ? item.discountFc : 0;
  const unit = item.unitPriceFc + saved / Math.max(1, item.qty);
  return {
    title: `${index + 1}. ${item.productName}`,
    total: formatFc(item.totalFc + saved),
    details: saleLines({ ...item, unitPriceFc: unit }),
  };
}

/** "N ctn × price" and/or "N pcs × price" for one sale line. */
export function saleLines(item: {
  qty: number;
  unitPriceFc: number;
  piecesPerCarton?: number | null;
  cartons?: number;
  extraPieces?: number;
}): string[] {
  const ppc = item.piecesPerCarton && item.piecesPerCarton > 0 ? item.piecesPerCarton : 0;
  const cartons = ppc ? (item.cartons ?? Math.floor(item.qty / ppc)) : 0;
  const pieces = ppc ? (item.cartons !== undefined ? item.extraPieces ?? 0 : item.qty % ppc) : item.qty;
  const lines: string[] = [];
  if (cartons > 0) lines.push(`${cartons} ctn × ${formatFc(item.unitPriceFc * ppc)}`);
  if (pieces > 0 || lines.length === 0) lines.push(`${pieces} pcs × ${formatFc(item.unitPriceFc)}`);
  return lines;
}

function formatFc(value: number): string {
  return new Intl.NumberFormat('fr-CD').format(Math.round(value)) + ' FC';
}

export function generateReceiptId(): string {
  return Date.now().toString(36).slice(-6).toUpperCase();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 80mm thermal-shaped HTML. Mirrors the mobile app's `buildHtml` from
 * `lib/receipt.ts` so the system-print fallback produces a receipt that
 * matches what a thermal printer would emit.
 */
export function buildThermalReceiptHtml(data: ReceiptData): string {
  const itemRows = data.items
    .map((item, i) => {
      const b = itemBlock(item, i);
      return `
        <div class="row item">
          <div class="line">
            <span class="name">${escapeHtml(b.title)}</span>
            <span class="total">${b.total}</span>
          </div>
          ${b.details.map((d) => `<div class="line unit"><span class="detail">${escapeHtml(d)}</span></div>`).join('')}
        </div>`;
    })
    .join('');

  const businessLine = data.businessName
    ? escapeHtml(data.businessName)
    : data.businessHandle
      ? `@${escapeHtml(data.businessHandle)}`
      : '';
  const businessHandleLine =
    data.businessName && data.businessHandle ? `@${escapeHtml(data.businessHandle)}` : '';

  const sellerLabel = data.sellerName
    ? escapeHtml(data.sellerName)
    : data.sellerUsername
      ? `@${escapeHtml(data.sellerUsername)}`
      : '';
  const sellerHandle =
    data.sellerName && data.sellerUsername ? `@${escapeHtml(data.sellerUsername)}` : '';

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
    .brand { text-align: center; font-size: 16px; font-weight: 800; letter-spacing: 2px; margin-bottom: 1mm; }
    .brand-sub { text-align: center; font-size: 9px; letter-spacing: 1px; text-transform: uppercase; color: #555; margin-bottom: 3mm; }
    .divider { border: none; border-top: 1px dashed #000; margin: 2.5mm 0; }
    .divider-solid { border: none; border-top: 2px solid #000; margin: 2mm 0; }
    .business { text-align: center; font-weight: 700; font-size: 13px; margin-bottom: 0.5mm; }
    .business-handle { text-align: center; font-size: 10px; color: #555; margin-bottom: 2mm; }
    .meta { font-size: 10.5px; }
    .meta-row { display: flex; justify-content: space-between; }
    .meta-row .label { color: #555; }
    .row.item { padding: 1.4mm 0 1.6mm; border-bottom: 1px dashed #777; }
    .row.item:last-child { border-bottom: none; }
    .line .detail { padding-left: 4mm; }
    .line { display: flex; justify-content: space-between; gap: 4mm; }
    .line .name { flex: 1; text-transform: capitalize; word-break: break-word; }
    .line .total { white-space: nowrap; font-weight: 700; }
    .line.unit { font-size: 10.5px; color: #444; }
    .total-row { display: flex; justify-content: space-between; align-items: baseline; font-size: 15px; font-weight: 800; margin-top: 1mm; }
    .total-row .label { letter-spacing: 2px; }
    .footer-meta { font-size: 10.5px; margin-top: 3mm; }
    .footer { text-align: center; font-size: 11px; margin-top: 3mm; }
    .thanks { font-weight: 700; letter-spacing: 2px; margin-top: 0.5mm; }
  </style>
</head>
<body>
  <div class="brand">${escapeHtml(BRAND)}</div>
  <div class="brand-sub">sales receipt</div>
  <hr class="divider-solid" />
  ${businessLine ? `<div class="business">${businessLine}</div>` : ''}
  ${businessHandleLine ? `<div class="business-handle">${businessHandleLine}</div>` : ''}
  <div class="meta">
    ${data.receiptId ? `<div class="meta-row"><span class="label">Receipt #</span><span>${escapeHtml(data.receiptId)}</span></div>` : ''}
    <div class="meta-row"><span class="label">Date</span><span>${escapeHtml(data.date)}</span></div>
    ${data.clientName ? `<div class="meta-row"><span class="label">Client</span><span>${escapeHtml(data.clientName)}</span></div>` : ''}
    ${data.clientPhone ? `<div class="meta-row"><span class="label">Tél</span><span>${escapeHtml(data.clientPhone)}</span></div>` : ''}
  </div>
  <hr class="divider" />
  <div class="items">${itemRows}</div>
  <hr class="divider" />
  ${
    receiptDiscountFc(data.items) > 0
      ? `<div class="meta-row"><span class="label">Subtotal</span><span>${formatFc(data.grandTotalFc + receiptDiscountFc(data.items))}</span></div>
  <div class="meta-row"><span class="label">Discount</span><span>− ${formatFc(receiptDiscountFc(data.items))}</span></div>`
      : ''
  }
  <div class="total-row">
    <span class="label">TOTAL</span>
    <span>${formatFc(data.grandTotalFc)}</span>
  </div>
  <hr class="divider-solid" />
  ${sellerLabel ? `<div class="footer-meta">
    <div class="meta-row"><span class="label">Sold by</span><span>${sellerLabel}</span></div>
    ${sellerHandle ? `<div class="meta-row"><span></span><span>${sellerHandle}</span></div>` : ''}
  </div>` : ''}
  <div class="footer">
    ${data.markupPct > 0 ? `<div>Markup ${data.markupPct}%</div>` : ''}
    <div>${escapeHtml(RECEIPT_FOOTER.address)}</div>
    <div>${escapeHtml(RECEIPT_FOOTER.phone)}</div>
    <div class="thanks">${escapeHtml(RECEIPT_FOOTER.thanks)}</div>
  </div>
</body>
</html>`;
}
