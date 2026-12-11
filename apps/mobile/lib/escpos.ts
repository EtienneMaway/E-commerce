/**
 * Minimal ESC/POS encoder for 58 mm Bluetooth thermal receipt printers.
 *
 * Most cheap Bluetooth thermal printers sold for POS use (Goojprt, Xprinter,
 * Munbyn, NETUM, etc.) speak ESC/POS over SPP at 32 columns / 58 mm. We emit
 * a base64 string of raw command bytes that the platform layer pipes into the
 * paired device's RFCOMM stream.
 */

import {
  BRAND,
  RECEIPT_FOOTER,
  itemBlock,
  receiptDiscountFc,
  productBlock,
  type ItemBlock,
  type ReceiptData,
  type ReceiptItem,
} from './receipt';
import {
  prettyExpenseCategory,
  receivedGoodsBlocks,
  soldBlocks,
  returnBlocks,
  rejectedBlocks,
  type ReceivedGoodsSlip,
  type ApprovedHandoverSlip,
  type SlipParty,
} from './handover-receipt';

const ENC = {
  INIT: [0x1b, 0x40],
  ALIGN_LEFT: [0x1b, 0x61, 0x00],
  ALIGN_CENTER: [0x1b, 0x61, 0x01],
  ALIGN_RIGHT: [0x1b, 0x61, 0x02],
  BOLD_ON: [0x1b, 0x45, 0x01],
  BOLD_OFF: [0x1b, 0x45, 0x00],
  DOUBLE_HEIGHT_ON: [0x1b, 0x21, 0x10],
  NORMAL: [0x1b, 0x21, 0x00],
  CUT: [0x1d, 0x56, 0x42, 0x00],
  LF: [0x0a],
  FEED_LINES: (n: number) => [0x1b, 0x64, n],
} as const;

const COLS = 32;

function ascii(s: string): number[] {
  // Strip non-ASCII so the printer doesn't choke on an unsupported code page.
  // Replace common Unicode characters with safe ASCII equivalents.
  const cleaned = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip combining accents
    .replace(/[—–]/g, '-') // em/en dash → hyphen
    .replace(/·/g, '-')    // middle dot (used for "product · size") → hyphen
    .replace(/×/g, 'x')    // multiplication sign (packaging lines) → letter x
    // fr-CD groups thousands with a narrow no-break space; dropping it glued
    // digits together AND shifted every column (widths are measured before
    // this pass), so map it to a plain space instead.
    .replace(/[\u00a0\u2009\u202f]/g, ' ')
    .replace(/[‘’]/g, "'") // smart quotes
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]/g, '');   // drop anything still non-printable
  const out: number[] = [];
  for (let i = 0; i < cleaned.length; i++) out.push(cleaned.charCodeAt(i) & 0xff);
  return out;
}

function padRight(s: string, width: number): string {
  if (s.length >= width) return s.slice(0, width);
  return s + ' '.repeat(width - s.length);
}

function padLeft(s: string, width: number): string {
  if (s.length >= width) return s.slice(0, width);
  return ' '.repeat(width - s.length) + s;
}

function centerLine(s: string): string {
  if (s.length >= COLS) return s.slice(0, COLS);
  const pad = Math.floor((COLS - s.length) / 2);
  return ' '.repeat(pad) + s;
}

function divider(char: string): number[] {
  return [...ascii(char.repeat(COLS)), ...ENC.LF];
}

function fc(value: number): string {
  // Whole FC, fr-CD thousand separators (thin space), suffix " FC".
  return new Intl.NumberFormat('fr-CD').format(Math.round(value)) + ' FC';
}

/**
 * One product block (see `productBlock` in receipt.ts): "1. name ... total",
 * then indented quantity (cartons + pieces), carton price and piece price. A
 * long name wraps instead of being cut; the total sits on its last line.
 */
function blockBytes(b: ItemBlock): number[] {
  const out: number[] = [];
  const width = b.total ? COLS - b.total.length - 1 : COLS;
  const lines: string[] = [];
  let cur = '';
  for (const w of b.title.split(' ')) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > width && cur) {
      lines.push(cur);
      cur = `   ${w}`;
    } else cur = next;
  }
  lines.push(cur);
  lines.forEach((l, k) => {
    const last = k === lines.length - 1;
    out.push(...ascii(last && b.total ? padRight(l.slice(0, width), width) + ' ' + b.total : l.slice(0, COLS)), ...ENC.LF);
  });
  for (const d of b.details) out.push(...ascii(('   ' + d).slice(0, COLS)), ...ENC.LF);
  return out;
}

/** Blocks with a light dashed rule between records (where one ends and the next starts). */
function blocksBytes(blocks: readonly ItemBlock[]): number[] {
  const out: number[] = [];
  blocks.forEach((b, i) => {
    if (i > 0) out.push(...ascii('- '.repeat(COLS / 2)), ...ENC.LF);
    out.push(...blockBytes(b));
  });
  return out;
}

/**
 * Encode a receipt into ESC/POS bytes for a 58 mm thermal printer.
 *
 * Output is a Uint8Array — callers convert to base64 / string as needed
 * for the bluetooth-classic write call.
 */
export function encodeReceipt(data: ReceiptData): Uint8Array {
  const bytes: number[] = [];

  bytes.push(...ENC.INIT);

  // ── Brand header (double-height, bold) ──────────────────────────────────
  bytes.push(...ENC.ALIGN_CENTER);
  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ENC.DOUBLE_HEIGHT_ON);
  bytes.push(...ascii(BRAND));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.NORMAL);
  bytes.push(...ENC.BOLD_OFF);

  bytes.push(...ascii('sales receipt'));
  bytes.push(...ENC.LF);

  bytes.push(...divider('='));

  // ── Business identity ───────────────────────────────────────────────────
  const businessLine = data.businessName ?? (data.businessHandle ? `@${data.businessHandle}` : '');
  if (businessLine) {
    bytes.push(...ENC.BOLD_ON);
    bytes.push(...ascii(businessLine));
    bytes.push(...ENC.LF);
    bytes.push(...ENC.BOLD_OFF);
  }
  if (data.businessName && data.businessHandle) {
    bytes.push(...ascii(`@${data.businessHandle}`));
    bytes.push(...ENC.LF);
  }
  // The branch that made the sale — the printer wraps a long address itself.
  if (data.branchName) {
    bytes.push(...ascii(data.branchName));
    bytes.push(...ENC.LF);
  }
  if (data.branchAddress) {
    bytes.push(...ascii(data.branchAddress));
    bytes.push(...ENC.LF);
  }

  bytes.push(...ENC.LF);

  // ── Meta (receipt # + date + optional client) ──────────────────────────
  bytes.push(...ENC.ALIGN_LEFT);
  if (data.receiptId) {
    bytes.push(...ascii(metaLine('Receipt #', data.receiptId)));
    bytes.push(...ENC.LF);
  }
  bytes.push(...ascii(metaLine('Date', data.date)));
  bytes.push(...ENC.LF);
  if (data.clientName) {
    bytes.push(...ascii(metaLine('Client', data.clientName)));
    bytes.push(...ENC.LF);
  }
  if (data.clientPhone) {
    bytes.push(...ascii(metaLine('Tel', data.clientPhone)));
    bytes.push(...ENC.LF);
  }

  bytes.push(...divider('-'));

  // ── Items ───────────────────────────────────────────────────────────────
  bytes.push(...blocksBytes(data.items.map((item, i) => itemBlock(item, i))));

  bytes.push(...divider('-'));

  // ── Discount, once for the receipt ──────────────────────────────────────
  const discount = receiptDiscountFc(data.items);
  if (discount > 0) {
    const sub = fc(data.grandTotalFc + discount);
    bytes.push(...ascii(padRight('Subtotal', COLS - sub.length) + sub));
    bytes.push(...ENC.LF);
    const d = `- ${fc(discount)}`;
    bytes.push(...ascii(padRight('Discount', COLS - d.length) + d));
    bytes.push(...ENC.LF);
  }

  // ── Total (bold + double-height) ────────────────────────────────────────
  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ENC.DOUBLE_HEIGHT_ON);
  const totalStr = fc(data.grandTotalFc);
  const totalLine = padRight('TOTAL', COLS - totalStr.length) + totalStr;
  bytes.push(...ascii(totalLine));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.NORMAL);
  bytes.push(...ENC.BOLD_OFF);

  bytes.push(...divider('='));

  // ── Seller (who recorded the sale) ──────────────────────────────────────
  if (data.sellerName || data.sellerUsername) {
    const sellerLabel = data.sellerName ?? `@${data.sellerUsername ?? ''}`;
    bytes.push(...ascii(metaLine('Sold by', sellerLabel)));
    bytes.push(...ENC.LF);
    if (data.sellerName && data.sellerUsername) {
      bytes.push(...ascii(metaLine('', `@${data.sellerUsername}`)));
      bytes.push(...ENC.LF);
    }
  }

  // ── Footer ──────────────────────────────────────────────────────────────
  bytes.push(...ENC.LF);
  bytes.push(...ENC.ALIGN_CENTER);
  if (data.markupPct > 0) {
    bytes.push(...ascii(`Markup ${data.markupPct}%`));
    bytes.push(...ENC.LF);
  }
  bytes.push(...ascii(RECEIPT_FOOTER.address));
  bytes.push(...ENC.LF);
  bytes.push(...ascii(RECEIPT_FOOTER.phone));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.LF);
  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ascii(RECEIPT_FOOTER.thanks));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.BOLD_OFF);

  // Feed + cut
  bytes.push(...ENC.FEED_LINES(3));
  bytes.push(...ENC.CUT);

  return new Uint8Array(bytes);
}

/** Format a "Label    value" line right-aligned to the 32-col paper width. */
function metaLine(label: string, value: string): string {
  const left = label;
  const right = value;
  const space = COLS - left.length - right.length;
  if (space < 1) return (left + ' ' + right).slice(0, COLS);
  return left + ' '.repeat(space) + right;
}

/**
 * A short header-only test stream — used by the "test print" button to verify
 * the device is connected and the paper feed works without wasting much roll.
 */
export function encodeTestPrint(deviceName?: string): Uint8Array {
  const bytes: number[] = [];
  bytes.push(...ENC.INIT);
  bytes.push(...ENC.ALIGN_CENTER);
  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ENC.DOUBLE_HEIGHT_ON);
  bytes.push(...ascii('TEST PRINT'));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.NORMAL);
  bytes.push(...ENC.BOLD_OFF);
  if (deviceName) {
    bytes.push(...ascii(deviceName));
    bytes.push(...ENC.LF);
  }
  bytes.push(...ascii(new Date().toLocaleString('en-US')));
  bytes.push(...ENC.LF);
  bytes.push(...divider('-'));
  bytes.push(...ENC.ALIGN_LEFT);
  bytes.push(...ascii('Connection OK. Receipts will print like this.'));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.FEED_LINES(3));
  bytes.push(...ENC.CUT);
  return new Uint8Array(bytes);
}

function partyLabel(party: SlipParty): string {
  if (party.name) return party.name;
  if (party.handle) return `@${party.handle}`;
  return '-';
}

function partyHandleLabel(party: SlipParty): string {
  return party.name && party.handle ? `@${party.handle}` : '';
}

/** "name ... amount", right-aligned amount, matching `renderItem`'s layout. */
function nameAmountLine(name: string, amount: string): number[] {
  const maxNameWidth = COLS - amount.length - 1;
  const line =
    name.length <= maxNameWidth
      ? padRight(name, maxNameWidth) + ' ' + amount
      : name.slice(0, maxNameWidth) + ' ' + amount;
  return [...ascii(line), ...ENC.LF];
}

function footerBytes(): number[] {
  const out: number[] = [];
  out.push(...ENC.LF);
  out.push(...ENC.ALIGN_CENTER);
  out.push(...ascii(RECEIPT_FOOTER.address));
  out.push(...ENC.LF);
  out.push(...ascii(RECEIPT_FOOTER.phone));
  out.push(...ENC.LF);
  out.push(...ENC.LF);
  out.push(...ENC.BOLD_ON);
  out.push(...ascii(RECEIPT_FOOTER.thanks));
  out.push(...ENC.LF);
  out.push(...ENC.BOLD_OFF);
  return out;
}

/**
 * Encode a "goods received" slip (mini-employee confirms a consignment) into
 * ESC/POS bytes. Mirrors `buildReceivedGoodsHtml` in handover-receipt.ts so a
 * Bluetooth printout matches the PDF/system-print fallback layout.
 */
export function encodeReceivedGoodsSlip(slip: ReceivedGoodsSlip): Uint8Array {
  const bytes: number[] = [];

  bytes.push(...ENC.INIT);

  bytes.push(...ENC.ALIGN_CENTER);
  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ENC.DOUBLE_HEIGHT_ON);
  bytes.push(...ascii(BRAND));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.NORMAL);
  bytes.push(...ENC.BOLD_OFF);
  bytes.push(...ascii('goods received'));
  bytes.push(...ENC.LF);
  bytes.push(...divider('='));

  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ascii(partyLabel(slip.from)));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.BOLD_OFF);
  const fromHandle = partyHandleLabel(slip.from);
  if (fromHandle) {
    bytes.push(...ascii(fromHandle));
    bytes.push(...ENC.LF);
  }
  bytes.push(...ENC.LF);

  bytes.push(...ENC.ALIGN_LEFT);
  if (slip.reference) {
    bytes.push(...ascii(metaLine('Ref #', slip.reference)));
    bytes.push(...ENC.LF);
  }
  bytes.push(...ascii(metaLine('Date', slip.date)));
  bytes.push(...ENC.LF);
  bytes.push(...ascii(metaLine('Received by', partyLabel(slip.receivedBy))));
  bytes.push(...ENC.LF);
  if (slip.note) {
    bytes.push(...ascii(metaLine('Note', slip.note)));
    bytes.push(...ENC.LF);
  }

  bytes.push(...divider('-'));

  bytes.push(...blocksBytes(receivedGoodsBlocks(slip)));

  bytes.push(...divider('-'));
  if (slip.discountFc > 0) {
    // The owner's quantity discount, once for the whole give.
    const d = `- ${fc(slip.discountFc)}`;
    bytes.push(...ascii(padRight('Discount', COLS - d.length) + d));
    bytes.push(...ENC.LF);
  }

  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ENC.DOUBLE_HEIGHT_ON);
  const owedStr = fc(slip.totalOwedFc);
  bytes.push(...ascii(padRight('OWED', COLS - owedStr.length) + owedStr));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.NORMAL);
  bytes.push(...ENC.BOLD_OFF);

  bytes.push(...divider('='));
  bytes.push(...footerBytes());

  bytes.push(...ENC.FEED_LINES(3));
  bytes.push(...ENC.CUT);

  return new Uint8Array(bytes);
}

/**
 * Encode an "approved handover" slip (mini-employee's cash + returns turned
 * in, once the employer approves) into ESC/POS bytes. Mirrors
 * `buildApprovedHandoverHtml` in handover-receipt.ts.
 */
export function encodeApprovedHandoverSlip(slip: ApprovedHandoverSlip): Uint8Array {
  const bytes: number[] = [];

  bytes.push(...ENC.INIT);

  bytes.push(...ENC.ALIGN_CENTER);
  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ENC.DOUBLE_HEIGHT_ON);
  bytes.push(...ascii(BRAND));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.NORMAL);
  bytes.push(...ENC.BOLD_OFF);
  bytes.push(...ascii('handover receipt'));
  bytes.push(...ENC.LF);
  bytes.push(...divider('='));

  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ascii(partyLabel(slip.to)));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.BOLD_OFF);
  const toHandle = partyHandleLabel(slip.to);
  if (toHandle) {
    bytes.push(...ascii(toHandle));
    bytes.push(...ENC.LF);
  }
  bytes.push(...ENC.LF);

  bytes.push(...ENC.ALIGN_LEFT);
  if (slip.reference) {
    bytes.push(...ascii(metaLine('Ref #', slip.reference)));
    bytes.push(...ENC.LF);
  }
  bytes.push(...ascii(metaLine('Handed over by', partyLabel(slip.handedOverBy))));
  bytes.push(...ENC.LF);
  bytes.push(...ascii(metaLine('Submitted', slip.submittedDate)));
  bytes.push(...ENC.LF);
  if (slip.approvedDate) {
    bytes.push(...ascii(metaLine('Approved', slip.approvedDate)));
    bytes.push(...ENC.LF);
  }
  if (slip.note) {
    bytes.push(...ascii(metaLine('Note', slip.note)));
    bytes.push(...ENC.LF);
  }

  bytes.push(...divider('-'));

  if (slip.sold.length > 0) {
    bytes.push(...ascii('PRODUCTS SOLD'));
    bytes.push(...ENC.LF);
    bytes.push(...blocksBytes(soldBlocks(slip)));
    bytes.push(...divider('-'));
  }

  const expensesTotalFc = slip.expenses.reduce((sum, e) => sum + e.amountFc, 0);
  if (slip.expenses.length > 0) {
    bytes.push(...ascii(slip.expensesFromProfit ? 'EXPENSES (FROM YOUR PROFIT)' : 'EXPENSES CLAIMED'));
    bytes.push(...ENC.LF);
    for (const e of slip.expenses) {
      const label = prettyExpenseCategory(e.category) + (e.description ? ` - ${e.description}` : '');
      bytes.push(...nameAmountLine(label, `-${fc(e.amountFc)}`));
    }
    bytes.push(...divider('-'));
  }

  if (!slip.expensesFromProfit && expensesTotalFc > 0) {
    bytes.push(...nameAmountLine('Cash for sold goods', fc(slip.cashHandedOverFc)));
    bytes.push(...nameAmountLine('Expenses', `-${fc(expensesTotalFc)}`));
  }

  bytes.push(...ENC.BOLD_ON);
  bytes.push(...ENC.DOUBLE_HEIGHT_ON);
  // Current rule: the full agreed value is handed over; expenses are the mini's.
  const netCashFc = slip.expensesFromProfit ? slip.cashHandedOverFc : slip.cashHandedOverFc - expensesTotalFc;
  const cashStr = fc(netCashFc);
  bytes.push(...ascii(padRight('CASH', COLS - cashStr.length) + cashStr));
  bytes.push(...ENC.LF);
  bytes.push(...ENC.NORMAL);
  bytes.push(...ENC.BOLD_OFF);

  if (slip.expensesFromProfit) {
    bytes.push(...divider('-'));
    bytes.push(...ascii('YOUR PROFIT'));
    bytes.push(...ENC.LF);
    bytes.push(...nameAmountLine('Profit made', fc(slip.profitFc)));
    if (expensesTotalFc > 0) bytes.push(...nameAmountLine('Your expenses', `-${fc(expensesTotalFc)}`));
    bytes.push(...ENC.BOLD_ON);
    bytes.push(...nameAmountLine('Profit handed over', fc(slip.profitFc - expensesTotalFc)));
    bytes.push(...ENC.BOLD_OFF);
  }

  bytes.push(...divider('-'));

  bytes.push(...ascii('ITEMS RETURNED'));
  bytes.push(...ENC.LF);
  if (slip.returns.length === 0) {
    bytes.push(...ascii('  None - everything was sold.'));
    bytes.push(...ENC.LF);
  } else {
    bytes.push(...blocksBytes(returnBlocks(slip)));
  }

  // Rejected sales close the slip: printed without an amount, because a voided
  // sale owes nothing — a figure here would read as cash still to hand over.
  if (slip.rejected.length > 0) {
    bytes.push(...divider('-'));
    bytes.push(...ascii('SALES REJECTED (MISTAKES)'));
    bytes.push(...ENC.LF);
    bytes.push(...blocksBytes(rejectedBlocks(slip)));
  }

  bytes.push(...divider('='));
  bytes.push(...footerBytes());

  bytes.push(...ENC.FEED_LINES(3));
  bytes.push(...ENC.CUT);

  return new Uint8Array(bytes);
}

/**
 * Encode the byte stream as a base64 string, which is what
 * `react-native-bluetooth-classic`'s `writeToDevice` accepts.
 */
export function toBase64(bytes: Uint8Array): string {
  // Atob/btoa exist in React Native global scope.
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  // eslint-disable-next-line no-undef
  return global.btoa ? global.btoa(binary) : Buffer.from(bytes).toString('base64');
}
