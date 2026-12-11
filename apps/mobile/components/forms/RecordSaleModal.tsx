import { useState, useMemo, useEffect } from 'react';
import {
  View,
  Text,
  Modal,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Pressable,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { salesApi, inventoryApi, quantityDiscountsApi, type ProductSummary, type ProductVariantSummary } from '../../lib/api';
import { QK } from '../../lib/query-keys';
import { useBrand } from '../../lib/theme';
import { usePermissions } from '../../lib/permissions';
import { RoleDeniedSheet } from '../ui/RoleDeniedSheet';
import {
  resolveQuantityDiscountPercent,
  quantityTierFor,
  clampPercent,
  type QuantityTier,
} from '../../lib/quantity-discount';
import { Button } from '../ui/Button';
import {
  getErrorMessage,
  getPriceGuardWarning,
  isPriceGuardWarning,
  isDiscountReasonRequired,
  getDiscountReasonInfo,
  isNetworkError,
} from '../../lib/utils';
import { useFormatCurrency, useExchangeRate, usdToFcStr, formatFcValue, formatMoney } from '../../lib/currency';
import { fromCachedProduct } from '../../lib/offline-products';
import { useT } from '../../lib/i18n';
import { marginState } from '../../lib/price-margin';
import { useAuthStore } from '../../store/auth.store';
import { useOfflineStore } from '../../store/offline.store';
import { printReceipt, shareReceiptAsPdf, generateReceiptId, type ReceiptData } from '../../lib/receipt';
import { usePrinterStore } from '../../store/printer.store';
import { receiptIdentity } from '../../lib/receipt-identity';
import { showAlert } from '../../lib/alert';
import { FormModal } from '../ui/FormModal';

interface Props {
  visible: boolean;
  onClose: () => void;
  prefilledProduct?: string;
  unitCost?: string;
  /**
   * Name of a sized (carton-with-sizes) product to open already expanded on
   * its size picker. Set when the merchant started the sale from a sized
   * product in the inventory list and wants it in the same cart — and so the
   * same receipt — as everything else they're selling.
   */
  prefilledGroup?: string;
}

/**
 * A line in the in-progress sale.
 *
 * `cartons` is the user-typed quantity. When `piecesPerCarton` is set the unit
 * is cartons; otherwise it's already in pieces.
 *
 * **All price fields are FC strings.** Mobile is FC-only — no USD ever
 * surfaces in the UI. The API speaks USD, so prices are converted on
 * submission via the current exchange rate.
 *
 * `unitCostFc` is derived once from `product.latestUnitCost` × rate at the
 * moment the product is added to the cart (read-only reference).
 */
/**
 * Mints a client-side sale id. Same shape as the offline queue's row ids
 * (store/offline.store.ts), so online and replayed sales share one key space —
 * both land in sale_transactions.client_sale_id and dedupe the same way.
 */
function newClientSaleId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

interface CartItem {
  /**
   * Idempotency key for this cart line, minted once when the line is added and
   * reused by every submit attempt. The server dedupes on (ownerId,
   * clientSaleId), so a request that timed out after the server committed is
   * recognised on retry instead of recording the sale twice.
   *
   * It deliberately does NOT derive from receiptId: a fresh receiptId is minted
   * on every tap of Record Sale (see handleSubmit), which is exactly the retry
   * this key has to survive.
   */
  clientSaleId: string;
  productName: string;
  unitCostFc: string;        // FC, read-only reference
  piecesPerCarton: number | null;
  totalAvailable: number;
  /** FC/USD rate to convert THIS product's prices. For a mini it's the
   *  consignment's locked rate (so the agreement stays fixed); otherwise the
   *  live rate. Captured when the product is added so submit + display agree. */
  rate: string;
  // Quantity. For a carton-aware product, pieces is the PRIMARY control (most
  // sales here are by the piece) and cartons is secondary/collapsed — the
  // opposite used to be true. For a simple (non-carton) product, `cartons`
  // doubles as the plain piece count and `extraPieces` is unused.
  cartons: string;
  extraPieces: string;
  showCartons: boolean;
  // Pricing — FC
  unitPriceFc: string;       // per piece, in FC (pre-discount)
  cartonPriceFc: string;     // per carton, FC (bidirectionally bound to unitPriceFc via ppc)
  // Original dashboard-set price, in FC, for the "set in dashboard" hint.
  dashboardPriceFc: string;
  // Quantity ("group of prices") discount — off by default. When on, the tier
  // is auto-picked from the line quantity; `discountPctOverride` (blank = use
  // the auto tier %) lets the seller tweak it for this sale.
  applyDiscount: boolean;
  discountPctOverride: string;
}

interface DiscountPending {
  cartItem: CartItem;
  totalPieces: number;
  standardPrice: string;
  submittedPrice: string;
  reason: string;
}

/**
 * One selected size of a sized (carton-with-variants) product, added directly
 * from the regular product list so a customer buying normal products AND a
 * few specific sizes at once still gets one cart and one receipt. Always a
 * by-size line (fixed dashboard price, no discount) — never a whole-carton
 * line; selling whole cartons stays in the dedicated SellSizedProductModal.
 */
interface SizedCartLine {
  key: string; // `${productName}::${variantId}` — unique across all group products in the cart
  /** Idempotency key, sent online and reused if the line has to be queued. */
  clientSaleId: string;
  productName: string;
  variantId: string;
  variantLabel: string;
  rate: string; // this size's FC/USD rate (mini-locked or live)
  qty: number;
  unitPriceFc: number; // rounded FC per piece
  /** This size's cost per piece in FC (a mini's agreed price), for the margin note. */
  unitCostFc: number;
  available: number;
}

/** A price-guard rejection from either a simple cart item or a sized line —
 *  surfaced together in one "selling at a loss" confirmation screen. */
type AnyPriceGuardPending =
  | { kind: 'simple'; cartItem: CartItem; warning: string; potentialLoss: string; totalPieces: number }
  | { kind: 'sized'; line: SizedCartLine; warning: string };

/** Compute total pieces from cartons + optional loose pieces. */
function totalPiecesOf(item: Pick<CartItem, 'cartons' | 'extraPieces' | 'piecesPerCarton'>): number {
  const cartons = parseInt(item.cartons, 10) || 0;
  const extra = parseInt(item.extraPieces, 10) || 0;
  if (item.piecesPerCarton) return cartons * item.piecesPerCarton + extra;
  return cartons;
}

/** Carton price = unit price × pieces-per-carton. Same direction regardless of currency. */
function deriveCartonPrice(unitPrice: string, ppc: number | null): string {
  const up = parseFloat(unitPrice);
  if (isNaN(up) || up <= 0 || !ppc) return '';
  // Whole-number FC for nicer display in the carton input.
  return String(Math.round(up * ppc));
}

function RecordSaleModalForm({ visible, onClose, prefilledProduct = '', prefilledGroup }: Props) {
  const brand = useBrand();
  const t = useT();
  const qc = useQueryClient();
  const formatCurrency = useFormatCurrency();
  const exchangeRate = useExchangeRate();
  const user = useAuthStore((s) => s.user);
  // A mini converts each product's prices at its consignment's locked rate, not
  // the live rate — so a rate change never shifts the agreed prices or what they
  // enter/owe. Owner/full employees always use the live rate.
  const isMini = user?.activeEmployment?.tier === 'SALES_ONLY';
  // Only the owner may sell below the buying / agreed price (the API refuses
  // anyone else); at exactly that price everyone may, with a warning.
  const mayGoBelowCost = !user?.activeEmployment;
  const rateForProduct = (p: Pick<ProductSummary, 'usdToFcRateSnapshot'>): string =>
    isMini && p.usdToFcRateSnapshot ? p.usdToFcRateSnapshot : exchangeRate;
  const { isOffline, cachedProducts, recordOfflineSale, attachOfflineClient } = useOfflineStore();

  const [search, setSearch] = useState(prefilledProduct);
  const [cart, setCart] = useState<Map<string, CartItem>>(new Map());
  const [priceGuardPending, setPriceGuardPending] = useState<AnyPriceGuardPending[]>([]);
  const [discountPending, setDiscountPending] = useState<DiscountPending[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [receiptPrompt, setReceiptPrompt] = useState<ReceiptData | null>(null);
  const [receiptClientName, setReceiptClientName] = useState('');
  const [receiptClientPhone, setReceiptClientPhone] = useState('');
  // IDs of the sale rows just created by submitItems — used by the post-sale
  // prompt to PATCH the client info onto them via salesApi.updateClient. The
  // server is the source of truth for buyer details after this; the prompt
  // is just a UX-friendly capture point that runs after the sale lands.
  const [lastOnlineSaleIds, setLastOnlineSaleIds] = useState<string[]>([]);
  // ReceiptId shared across every row of one cart submission. Generated at
  // submit time, sent to the API with each record() / queued with each
  // recordOfflineSale() so a later reprint can regroup the whole receipt.
  const [lastReceiptId, setLastReceiptId] = useState<string | null>(null);

  // Sized (carton-with-variants) products selected by specific size, added
  // alongside the regular cart above — see SizedCartLine. `expandedGroup`
  // tracks which single sized product currently has its size picker open
  // (mirrors how a simple product's row expands to show qty/price editing).
  const [sizedLines, setSizedLines] = useState<Map<string, SizedCartLine>>(new Map());
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  // Rows/items already recorded server-side from an earlier pass of this same
  // submission (first attempt, or a discount-reason resubmission), carried
  // over so the eventual receipt includes them even when other rows in the
  // same batch needed a price-guard confirmation first.
  const [alreadySoldSimple, setAlreadySoldSimple] = useState<
    { item: CartItem; totalPieces: number; salePrice: string; salePriceFc: number }[]
  >([]);
  const [alreadySoldSized, setAlreadySoldSized] = useState<SizedCartLine[]>([]);

  useEffect(() => {
    if (visible) {
      setSearch(prefilledProduct);
      setCart(new Map());
      setPriceGuardPending([]);
      setDiscountPending([]);
      setSizedLines(new Map());
      setExpandedGroup(prefilledGroup ?? null);
      setAlreadySoldSimple([]);
      setAlreadySoldSized([]);
    }
  }, [visible, prefilledProduct, prefilledGroup]);

  const { data: productsData, isLoading: inventoryLoading } = useQuery({
    queryKey: QK.inventoryProducts,
    queryFn: inventoryApi.listProducts,
    staleTime: 30_000,
    enabled: visible && !isOffline,
  });

  // Shop quantity-discount tiers. Cached long so a config fetched while online
  // stays available if the modal is reopened offline in the same session.
  const { data: qdConfig } = useQuery({
    queryKey: QK.quantityDiscounts,
    queryFn: quantityDiscountsApi.get,
    staleTime: 5 * 60_000,
    enabled: visible && !isOffline,
  });

  const onlineProducts: ProductSummary[] = (productsData ?? []).filter(
    (p) => p.totalAvailable > 0,
  );

  // Offline fallback uses the snapshotted cache. Newer snapshots carry the
  // full carton-aware fields (ppc, latest selling price, latest carton price,
  // category) so the modal offers the same UX as online — sell in cartons,
  // edit carton + unit price, see the dashboard-set selling price as the
  // default. Older snapshots that predate that change fall back gracefully
  // to piece-only mode with selling price = cost.
  const products: ProductSummary[] = isOffline
    ? cachedProducts.filter((p) => p.availableQty > 0).map(fromCachedProduct)
    : onlineProducts;

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) => p.productName.includes(q));
  }, [products, search]);

  const cartArray = Array.from(cart.values());

  // ── Quantity discount helpers ──────────────────────────────────────────────
  /** Auto tier % for the line's current quantity (0 when no tier is reached). */
  const autoPctFor = (item: CartItem): number =>
    resolveQuantityDiscountPercent(totalPiecesOf(item), item.piecesPerCarton, qdConfig);

  /** Percentage actually applied: the override if typed, else the auto tier %. */
  const effectivePctFor = (item: CartItem): number => {
    if (!qdConfig?.enabled || !item.applyDiscount) return 0;
    const ov = item.discountPctOverride.trim();
    return ov !== '' ? clampPercent(parseFloat(ov)) : autoPctFor(item);
  };

  /** Discounted per-piece FC price (whole FC), or the plain price when no discount. */
  const effectiveUnitPriceFc = (item: CartItem): number => {
    const base = parseFloat(item.unitPriceFc) || 0;
    const pct = effectivePctFor(item);
    return pct > 0 ? Math.round(base * (1 - pct / 100)) : base;
  };

  const tierName = (tier: QuantityTier | null): string =>
    tier === 'carton'
      ? t.recordSaleModal.qdTierCarton
      : tier === 'dozen'
        ? t.recordSaleModal.qdTierDozen
        : tier === 'half_dozen'
          ? t.recordSaleModal.qdTierHalfDozen
          : '';

  /** Free-text discount reason stored on the sale (satisfies the employee rule). */
  const qdReasonFor = (item: CartItem): string | undefined => {
    const pct = effectivePctFor(item);
    if (pct <= 0) return undefined;
    const tier = quantityTierFor(totalPiecesOf(item), item.piecesPerCarton, qdConfig);
    const prefix = t.recordSaleModal.qdReasonPrefix;
    // No tier when the seller manually overrode below the first threshold.
    return tier ? `${prefix}: ${tierName(tier)} (${pct}%)` : `${prefix} (${pct}%)`;
  };

  /** Row total in FC (uses the discounted unit price when a discount applies). */
  const computeRowTotal = (item: CartItem): number => {
    const up = effectiveUnitPriceFc(item);
    const tp = totalPiecesOf(item);
    if (isNaN(up) || up <= 0 || tp <= 0) return 0;
    return up * tp;
  };

  const grandTotal = cartArray.reduce((sum, item) => sum + computeRowTotal(item), 0);

  const toggleProduct = (product: ProductSummary): void => {
    setCart((prev) => {
      const next = new Map(prev);
      if (next.has(product.productName)) {
        next.delete(product.productName);
        return next;
      }
      const ppc = product.piecesPerCarton;
      // Convert the USD API values to FC for in-modal display + input at this
      // product's rate (locked for a mini). The dashboard-set selling price
      // becomes the default; the cost is shown read-only as an FC reference.
      const rate = rateForProduct(product);
      const unitPriceFc = usdToFcStr(product.latestSellingPrice ?? '0', rate);
      const unitCostFc = usdToFcStr(product.latestUnitCost ?? '0', rate);
      next.set(product.productName, {
        clientSaleId: newClientSaleId(),
        productName: product.productName,
        unitCostFc,
        piecesPerCarton: ppc,
        totalAvailable: product.totalAvailable,
        rate,
        // Carton-aware products start at 0 cartons + 1 loose piece — most
        // sales here are by the piece, not the carton (see CartItem above).
        // A simple product has no separate pieces control, so its quantity
        // (`cartons`, doubling as the raw piece count) still starts at 1.
        cartons: ppc ? '0' : '1',
        extraPieces: ppc ? '1' : '',
        showCartons: false,
        unitPriceFc,
        cartonPriceFc: deriveCartonPrice(unitPriceFc, ppc),
        dashboardPriceFc: unitPriceFc,
        applyDiscount: false,
        discountPctOverride: '',
      });
      return next;
    });
  };

  // ── Sized (by-size) lines ─────────────────────────────────────────────────
  const sizedLinesArray = Array.from(sizedLines.values());
  const sizedGrandTotalFc = sizedLinesArray.reduce((s, l) => s + l.unitPriceFc * l.qty, 0);

  const toggleSizedVariant = (product: ProductSummary, v: ProductVariantSummary): void => {
    if (v.available <= 0) return;
    const key = `${product.productName}::${v.variantId}`;
    setSizedLines((prev) => {
      const next = new Map(prev);
      if (next.has(key)) {
        next.delete(key);
        return next;
      }
      const rate = isMini && v.usdToFcRateSnapshot ? v.usdToFcRateSnapshot : rateForProduct(product);
      next.set(key, {
        key,
        clientSaleId: newClientSaleId(),
        productName: product.productName,
        variantId: v.variantId,
        variantLabel: v.label,
        rate,
        qty: 1,
        unitPriceFc: Math.round(parseFloat(v.sellingPrice) * (parseFloat(rate) || 1)),
        unitCostFc: (parseFloat(v.unitCost) || 0) * (parseFloat(rate) || 1),
        available: v.available,
      });
      return next;
    });
  };

  const adjustSizedQty = (key: string, delta: number): void => {
    setSizedLines((prev) => {
      const next = new Map(prev);
      const row = next.get(key);
      if (!row) return prev;
      const q = Math.max(1, Math.min(row.available, row.qty + delta));
      next.set(key, { ...row, qty: q });
      return next;
    });
  };

  const updateItem = (productName: string, patch: Partial<CartItem>): void => {
    setCart((prev) => {
      const next = new Map(prev);
      const cur = next.get(productName);
      if (cur) next.set(productName, { ...cur, ...patch });
      return next;
    });
  };

  const setCartonsAdj = (productName: string, delta: number): void => {
    setCart((prev) => {
      const next = new Map(prev);
      const cur = next.get(productName);
      if (!cur) return prev;
      const current = parseInt(cur.cartons, 10) || 0;
      next.set(productName, { ...cur, cartons: String(Math.max(0, current + delta)) });
      return next;
    });
  };

  /** Stepper for the primary pieces field on a carton-aware product — capped
   *  below one carton's worth, same floor as the manual-entry clamp: a value
   *  ≥ ppc would be a whole carton, so it must be entered via the (secondary)
   *  cartons control instead. */
  const setExtraPiecesAdj = (productName: string, delta: number): void => {
    setCart((prev) => {
      const next = new Map(prev);
      const cur = next.get(productName);
      if (!cur) return prev;
      const ppc = cur.piecesPerCarton ?? 0;
      const maxExtra = ppc > 0 ? ppc - 1 : Infinity;
      const current = parseInt(cur.extraPieces, 10) || 0;
      const clamped = Math.max(0, Math.min(maxExtra, current + delta));
      next.set(productName, { ...cur, extraPieces: String(clamped) });
      return next;
    });
  };

  const setUnitPriceFc = (productName: string, value: string): void => {
    updateItem(productName, {
      unitPriceFc: value,
      cartonPriceFc: deriveCartonPrice(value, cart.get(productName)?.piecesPerCarton ?? null),
    });
  };

  const setCartonPriceFc = (productName: string, value: string): void => {
    const item = cart.get(productName);
    if (!item?.piecesPerCarton) return;
    const cp = parseFloat(value);
    // FC values are whole numbers, so round here to keep the bound unit price tidy.
    const derivedUnit =
      !isNaN(cp) && cp > 0 ? String(Math.round(cp / item.piecesPerCarton)) : item.unitPriceFc;
    updateItem(productName, { cartonPriceFc: value, unitPriceFc: derivedUnit });
  };

  const handleClose = (): void => {
    setCart(new Map());
    setSearch('');
    setPriceGuardPending([]);
    setDiscountPending([]);
    setSizedLines(new Map());
    setExpandedGroup(null);
    setAlreadySoldSimple([]);
    setAlreadySoldSized([]);
    onClose();
  };

  // ── Validation ───────────────────────────────────────────────────────────
  // Each cart item must: have qty > 0, valid extra pieces (< ppc when set),
  // a positive selling price.
  const isItemValid = (item: CartItem): { ok: boolean; reason?: string } => {
    const tp = totalPiecesOf(item);
    if (tp <= 0) return { ok: false, reason: 'qty' };
    if (tp > item.totalAvailable) return { ok: false, reason: 'overstock' };
    if (item.piecesPerCarton) {
      const extra = parseInt(item.extraPieces, 10) || 0;
      if (extra >= item.piecesPerCarton) {
        return { ok: false, reason: 'extra-too-large' };
      }
    }
    const up = parseFloat(item.unitPriceFc);
    if (isNaN(up) || up <= 0) return { ok: false, reason: 'price' };
    return { ok: true };
  };

  const allValid = cartArray.length > 0 && cartArray.every((i) => isItemValid(i).ok);
  // A non-owner line priced below cost can't be submitted (online or queued offline).
  const lineBelowCost = (sellFc: number, costFc: number): boolean =>
    costFc > 0 && sellFc > 0 && marginState(sellFc, costFc) === 'loss';
  const blockedBelowCost =
    !mayGoBelowCost &&
    (cartArray.some((i) => lineBelowCost(effectiveUnitPriceFc(i), parseFloat(i.unitCostFc))) ||
      sizedLinesArray.some((l) => lineBelowCost(l.unitPriceFc, Math.round(l.unitCostFc))));

  // ── Submission ───────────────────────────────────────────────────────────
  /**
   * Tries to record every cart item. Returns the items that need follow-up:
   *   - priceGuard: sale was at or below cost — caller decides whether to retry with confirmedOverride
   *   - discount: employee priced below standard — caller must collect a reason and retry
   * Errors that aren't recoverable are alerted inline.
   */
  const submitItems = async (
    items: { item: CartItem; totalPieces: number; salePrice: string; salePriceFc?: number; confirmedOverride?: boolean; discountReason?: string; originalUnitPrice?: string }[],
    receiptId: string,
  ): Promise<{
    priceGuard: Extract<AnyPriceGuardPending, { kind: 'simple' }>[];
    discount: DiscountPending[];
    saleIds: string[];
    /** Product names whose sale was queued for sync after a network failure. */
    queued: string[];
  }> => {
    const priceGuard: Extract<AnyPriceGuardPending, { kind: 'simple' }>[] = [];
    const discount: DiscountPending[] = [];
    const saleIds: string[] = [];
    const queued: string[] = [];
    for (const { item, totalPieces, salePrice, salePriceFc, confirmedOverride, discountReason, originalUnitPrice } of items) {
      try {
        const sale = await salesApi.record({
          productName: item.productName,
          qtySold: totalPieces,
          salePrice,
          // Stable across retries — if this request already committed server-side
          // but the response never arrived, the retry returns that row instead
          // of recording a second sale.
          clientSaleId: item.clientSaleId,
          // Minis send the FC price so the server books each deducted lot at its
          // own locked rate (exact across batches given at different rates).
          ...(isMini && salePriceFc ? { salePriceFc: salePriceFc.toFixed(4) } : {}),
          receiptId,
          ...(confirmedOverride ? { confirmedOverride: true } : {}),
          ...(discountReason ? { discountReason } : {}),
          ...(originalUnitPrice ? { originalUnitPrice } : {}),
        });
        if (sale && typeof sale === 'object' && 'id' in sale && typeof sale.id === 'string') {
          saleIds.push(sale.id);
        }
      } catch (err) {
        if (isPriceGuardWarning(err)) {
          const w = getPriceGuardWarning(err)!;
          priceGuard.push({
            kind: 'simple',
            cartItem: item,
            warning: w.message,
            potentialLoss: w.potentialLoss,
            totalPieces,
          });
        } else if (isDiscountReasonRequired(err)) {
          const info = getDiscountReasonInfo(err)!;
          discount.push({
            cartItem: item,
            totalPieces,
            standardPrice: info.standardPrice,
            submittedPrice: info.submittedPrice,
            reason: '',
          });
        } else if (isNetworkError(err)) {
          // No verdict from the server — the write may or may not have landed.
          // Queue it under the SAME clientSaleId that was just sent, so the
          // replay either records it once or is recognised as already done.
          // Previously this fell through to a plain alert and the sale was lost.
          recordOfflineSale(item.productName, totalPieces, salePrice, {
            id: item.clientSaleId,
            receiptId,
            ...(originalUnitPrice ? { originalUnitPrice } : {}),
            ...(discountReason ? { discountReason } : {}),
          });
          queued.push(item.productName);
        } else {
          showAlert(t.common.error, `${item.productName}: ${getErrorMessage(err)}`);
        }
      }
    }
    if (queued.length > 0) {
      showAlert(t.sales.queuedTitle, t.sales.queuedBody(queued.join(', ')));
    }
    return { priceGuard, discount, saleIds, queued };
  };

  /**
   * Records every sized line the same way SellSizedProductModal does for its
   * own by-size cart — one salesApi.record() call per size, all sharing the
   * batch's receiptId. A dropped connection queues the line instead (see
   * `queueSizedLine`). Sized lines never trigger the discount-reason flow (their price is always
   * the fixed dashboard price), only the price guard.
   */
  const submitSizedLines = async (
    lines: SizedCartLine[],
    receiptId: string,
    confirmedOverride = false,
  ): Promise<{
    succeeded: SizedCartLine[];
    priceGuard: Extract<AnyPriceGuardPending, { kind: 'sized' }>[];
    saleIds: string[];
  }> => {
    const succeeded: SizedCartLine[] = [];
    const priceGuard: Extract<AnyPriceGuardPending, { kind: 'sized' }>[] = [];
    const saleIds: string[] = [];
    const queued: string[] = [];
    for (const line of lines) {
      try {
        const salePriceUsd = (line.unitPriceFc / (parseFloat(line.rate) || 1)).toFixed(4);
        const sale = await salesApi.record({
          productName: line.productName,
          variantId: line.variantId,
          qtySold: line.qty,
          salePrice: salePriceUsd,
          ...(isMini ? { salePriceFc: line.unitPriceFc.toFixed(4) } : {}),
          receiptId,
          clientSaleId: line.clientSaleId,
          ...(confirmedOverride ? { confirmedOverride: true } : {}),
        });
        if (sale && typeof sale === 'object' && 'id' in sale && typeof sale.id === 'string') {
          saleIds.push(sale.id);
        }
        succeeded.push(line);
      } catch (err) {
        if (isPriceGuardWarning(err)) {
          const w = getPriceGuardWarning(err);
          priceGuard.push({ kind: 'sized', line, warning: w?.message ?? '' });
        } else if (isNetworkError(err)) {
          // Connection dropped mid-sale: queue it under the key just sent (the
          // replay dedupes if this request did land) and keep it on the receipt.
          queueSizedLine(line, receiptId);
          queued.push(`${line.productName} · ${line.variantLabel}`);
          succeeded.push(line);
        } else {
          showAlert(t.common.error, `${line.productName} · ${line.variantLabel}: ${getErrorMessage(err)}`);
        }
      }
    }
    if (queued.length > 0) {
      showAlert(t.sales.queuedTitle, t.sales.queuedBody(queued.join(', ')));
    }
    return { succeeded, priceGuard, saleIds };
  };

  /** Put one size line in the offline queue (offline mode, or a dropped connection). */
  const queueSizedLine = (line: SizedCartLine, receiptId: string): void => {
    recordOfflineSale(
      line.productName,
      line.qty,
      (line.unitPriceFc / (parseFloat(line.rate) || 1)).toFixed(4),
      {
        id: line.clientSaleId,
        receiptId,
        variantId: line.variantId,
        variantLabel: line.variantLabel,
        ...(isMini ? { salePriceFc: line.unitPriceFc.toFixed(4) } : {}),
      },
    );
  };

  const invalidate = (): void => {
    qc.invalidateQueries({ queryKey: QK.inventoryProducts });
    qc.invalidateQueries({ queryKey: QK.inventory() });
    qc.invalidateQueries({ queryKey: QK.salesHistory() });
    // Prefix key: covers summary, home, cash-position, alerts, suppliers.
    qc.invalidateQueries({ queryKey: QK.dashboardAll });
    // Mini employees: refresh their home stats (cash to hand over, I owe, profit).
    qc.invalidateQueries({ queryKey: ['mini-settlements', 'stats'] });
  };

  const offerReceipt = (
    soldItems: { item: CartItem; totalPieces: number; salePrice: string; salePriceFc: number }[],
    receiptId: string,
    soldSizedLines: SizedCartLine[] = [],
  ): void => {
    // Business + branch come from the books the sale is on (lib/receipt-identity).
    // The "seller" is always the logged-in user — the person who pressed
    // Record Sale, regardless of persona.
    const identity = receiptIdentity(user);

    const receiptData: ReceiptData = {
      // Receipt is FC-native — pass per-row FC prices directly (typed by the
      // user) so what the customer sees on the printout matches what was
      // entered, without an extra USD-rate round-trip that can drift by 1 FC.
      items: [
        ...soldItems.map(({ item, totalPieces, salePriceFc }) => {
          // Pass the merchant-typed carton price through to the receipt so the
          // printed "X FC / ctn" matches the headline number on the quote.
          // The cart's cartonPriceFc is bidirectionally bound to unitPriceFc
          // via piecesPerCarton, but small rounding differences can exist when
          // the merchant edited the carton price directly — preserve what was
          // typed rather than re-deriving.
          const cartonPriceFc = parseFloat(item.cartonPriceFc);
          // A quantity discount prints as one "Discount" line under the products.
          const baseFc = parseFloat(item.unitPriceFc) || 0;
          const discountFc = effectivePctFor(item) > 0 ? Math.max(0, (baseFc - salePriceFc) * totalPieces) : 0;
          return {
            productName: item.productName,
            qty: totalPieces,
            unitPriceFc: salePriceFc,
            totalFc: salePriceFc * totalPieces,
            ...(discountFc > 0 ? { discountFc } : {}),
            cartons: parseInt(item.cartons, 10) || 0,
            extraPieces: parseInt(item.extraPieces, 10) || 0,
            piecesPerCarton: item.piecesPerCarton,
            cartonPriceFc: isFinite(cartonPriceFc) && cartonPriceFc > 0 ? cartonPriceFc : undefined,
          };
        }),
        // Sized (by-size) lines — same product but a specific size, sold by the
        // piece at its fixed dashboard price. Labelled "product · size" so a
        // mixed receipt reads clearly.
        ...soldSizedLines.map((l) => ({
          productName: `${l.productName} · ${l.variantLabel}`,
          qty: l.qty,
          unitPriceFc: l.unitPriceFc,
          totalFc: l.unitPriceFc * l.qty,
        })),
      ],
      grandTotalFc:
        soldItems.reduce((sum, { totalPieces, salePriceFc }) => sum + salePriceFc * totalPieces, 0) +
        soldSizedLines.reduce((sum, l) => sum + l.unitPriceFc * l.qty, 0),
      // Per-item pricing — no single markup applies. Receipt builder reads
      // this only for the footer; treat 0 as "n/a" and the printer skips it.
      markupPct: 0,
      date: new Date().toLocaleString('fr-CD'),
      ...identity,
      sellerName: user?.name ?? undefined,
      sellerUsername: user?.username,
      receiptId,
    };

    setReceiptClientName('');
    setReceiptClientPhone('');
    setReceiptPrompt(receiptData);
  };

  /**
   * Persists the buyer details captured at the prompt — server-side for
   * online sales (PATCH against every just-created row) and locally in the
   * pending-sales queue for offline ones (the queued POST will carry them
   * when sync runs). Best-effort: failures here don't block the receipt
   * print, since the slip already has the buyer's name on it.
   */
  const persistClient = (clientName: string, clientPhone: string): void => {
    const name = clientName.trim();
    const phone = clientPhone.trim();
    if (!name && !phone) return; // nothing to attach

    // Queued rows (offline mode, or lines queued after a dropped connection)
    // carry the buyer in their eventual POST. A no-op when none share the id.
    if (lastReceiptId) {
      attachOfflineClient(lastReceiptId, name || undefined, phone || undefined);
    }
    if (isOffline) return;
    // Online: PATCH the first row — the server propagates to siblings via
    // receiptId. We send one request instead of N for cleaner network use.
    const firstId = lastOnlineSaleIds[0];
    if (!firstId) return;
    void salesApi
      .updateClient(firstId, {
        clientName: name || undefined,
        clientPhone: phone || undefined,
      })
      .catch(() => {
        // best-effort — the print continues regardless
      });
  };

  /**
   * Merge the typed client name/phone into the stored receipt before printing
   * or sharing. Keeps the inputs optional — empty strings are dropped.
   */
  const buildPromptReceipt = (base: ReceiptData): ReceiptData => ({
    ...base,
    clientName: receiptClientName.trim() || undefined,
    clientPhone: receiptClientPhone.trim() || undefined,
  });

  const handlePromptPrint = async (): Promise<void> => {
    if (!receiptPrompt) return;
    persistClient(receiptClientName, receiptClientPhone);
    const data = buildPromptReceipt(receiptPrompt);
    setReceiptPrompt(null);
    try {
      await printReceipt(data);
    } catch (err) {
      if (usePrinterStore.getState().printer) {
        showAlert(t.printer.printFailed, getErrorMessage(err));
      } else {
        showAlert(t.printer.printFailed, t.printer.noPrinterPaired);
      }
    }
  };

  const handlePromptShare = (): void => {
    if (!receiptPrompt) return;
    persistClient(receiptClientName, receiptClientPhone);
    const data = buildPromptReceipt(receiptPrompt);
    setReceiptPrompt(null);
    void shareReceiptAsPdf(data);
  };

  const handlePromptSkip = (): void => {
    // Persist anyway — if the merchant typed a name/phone then chose "Skip"
    // they probably meant "don't print but save the buyer info".
    persistClient(receiptClientName, receiptClientPhone);
    setReceiptPrompt(null);
  };

  /**
   * Build the per-item submission payload. Converts the user-typed FC price
   * to a USD string (4dp) for the API while keeping the FC value around for
   * the receipt + offline cache.
   */
  const buildSubmitItems = (items: CartItem[]) => items.map((item) => itemToPayloadFull(item));

  const handleSubmit = async (): Promise<void> => {
    if (cart.size === 0 && sizedLines.size === 0) {
      showAlert(t.common.noProductsSelected, t.recordSaleModal.noProductsSelectedMsg);
      return;
    }
    for (const item of cartArray) {
      const v = isItemValid(item);
      if (!v.ok && v.reason === 'extra-too-large') {
        showAlert(t.common.error, t.recordSaleModal.extraPiecesTooLarge(item.piecesPerCarton ?? 0));
        return;
      }
    }
    if (cartArray.length > 0 && !allValid) {
      showAlert(t.common.missingFields, t.recordSaleModal.noProductsSelectedMsg);
      return;
    }
    // One receipt id per cart submission — every row in this batch carries
    // it so the server can later regroup them into a single reprintable
    // receipt. Same id is shown to the merchant on the printed slip.
    const receiptId = generateReceiptId();
    setLastReceiptId(receiptId);

    // ── Offline path ─────────────────────────────────────────────────────────
    if (isOffline) {
      const soldItems = buildSubmitItems(cartArray);
      for (const { item, totalPieces, salePrice, salePriceFc, originalUnitPrice, discountReason } of soldItems) {
        recordOfflineSale(item.productName, totalPieces, salePrice, {
          id: item.clientSaleId,
          receiptId,
          originalUnitPrice,
          discountReason,
          // Minis send the FC price online too, so each lot books at its own rate.
          ...(isMini && salePriceFc ? { salePriceFc: salePriceFc.toFixed(4) } : {}),
        });
      }
      // Sizes picked in this cart go in the same queue, under the same receipt.
      for (const line of sizedLinesArray) queueSizedLine(line, receiptId);
      setLastOnlineSaleIds([]);
      // Open the receipt prompt FIRST, then close the main modal. If the
      // parent ever unmounts us when `visible` flips, the prompt state would
      // be lost — offline this branch is fully synchronous so React commits
      // everything in one render pass and the race was guaranteed. Setting
      // the prompt before handleClose() ensures it lands first.
      offerReceipt(soldItems, receiptId, sizedLinesArray);
      handleClose();
      return;
    }

    // ── Online path ───────────────────────────────────────────────────────────
    setIsSubmitting(true);
    const submitInputs = buildSubmitItems(cartArray);
    const { priceGuard, discount, saleIds } = await submitItems(submitInputs, receiptId);
    const succeededSimple = submitInputs.filter(
      (si) => !priceGuard.some((p) => p.cartItem === si.item) && !discount.some((d) => d.cartItem === si.item),
    );
    const {
      succeeded: succeededSized,
      priceGuard: sizedGuard,
      saleIds: sizedSaleIds,
    } =
      sizedLinesArray.length > 0
        ? await submitSizedLines(sizedLinesArray, receiptId)
        : {
            succeeded: [] as SizedCartLine[],
            priceGuard: [] as Extract<AnyPriceGuardPending, { kind: 'sized' }>[],
            saleIds: [] as string[],
          };
    setIsSubmitting(false);
    setLastOnlineSaleIds([...saleIds, ...sizedSaleIds]);

    const combinedGuard: AnyPriceGuardPending[] = [...priceGuard, ...sizedGuard];

    if (discount.length > 0 || combinedGuard.length > 0) {
      // Discount reason flow takes priority — the items are blocked server-side
      // until a reason is provided. Whatever already succeeded (simple or
      // sized) rides along so the eventual receipt still includes it.
      setAlreadySoldSimple(succeededSimple);
      setAlreadySoldSized(succeededSized);
      setDiscountPending(discount);
      setPriceGuardPending(combinedGuard);
    } else {
      invalidate();
      offerReceipt(submitInputs, receiptId, succeededSized);
      handleClose();
    }
  };

  /** Map a CartItem to a full submission payload, converting its FC unit price →
   *  USD at the item's rate (a mini's locked consignment rate, or live) and
   *  folding in any quantity discount: the sent price is the DISCOUNTED price,
   *  and the pre-discount price + reason ride along so the sale records them. */
  const itemToPayloadFull = (
    item: CartItem,
  ): {
    item: CartItem;
    totalPieces: number;
    salePrice: string;
    salePriceFc: number;
    originalUnitPrice?: string;
    discountReason?: string;
  } => {
    const rate = parseFloat(item.rate) || 1;
    const baseFc = parseFloat(item.unitPriceFc) || 0;
    const pct = effectivePctFor(item);
    const salePriceFc = effectiveUnitPriceFc(item); // discounted whole FC
    const salePrice = (salePriceFc / rate).toFixed(4);
    return {
      item,
      totalPieces: totalPiecesOf(item),
      salePrice,
      salePriceFc,
      ...(pct > 0 ? { originalUnitPrice: (baseFc / rate).toFixed(4) } : {}),
      ...(pct > 0 ? { discountReason: qdReasonFor(item) } : {}),
    };
  };

  const handleConfirmOverrides = async (): Promise<void> => {
    const simplePending = priceGuardPending.filter(
      (p): p is Extract<AnyPriceGuardPending, { kind: 'simple' }> => p.kind === 'simple',
    );
    const sizedPending = priceGuardPending.filter(
      (p): p is Extract<AnyPriceGuardPending, { kind: 'sized' }> => p.kind === 'sized',
    );
    const inputs = simplePending.map((p) => ({
      ...itemToPayloadFull(p.cartItem),
      totalPieces: p.totalPieces,
      confirmedOverride: true,
    }));
    const receiptId = lastReceiptId ?? generateReceiptId();
    setLastReceiptId(receiptId);
    setIsSubmitting(true);
    const { saleIds } = await submitItems(inputs, receiptId);
    const { succeeded: succeededSized, saleIds: sizedSaleIds } =
      sizedPending.length > 0
        ? await submitSizedLines(sizedPending.map((p) => p.line), receiptId, true)
        : { succeeded: [] as SizedCartLine[], saleIds: [] as string[] };
    setIsSubmitting(false);
    setLastOnlineSaleIds((prev) => [...prev, ...saleIds, ...sizedSaleIds]);
    invalidate();
    offerReceipt([...alreadySoldSimple, ...inputs], receiptId, [...alreadySoldSized, ...succeededSized]);
    setPriceGuardPending([]);
    setAlreadySoldSimple([]);
    setAlreadySoldSized([]);
    handleClose();
  };

  const handleSubmitWithDiscountReasons = async (): Promise<void> => {
    // Validate that every pending discount row has a reason filled in.
    const missing = discountPending.some((p) => !p.reason.trim());
    if (missing) {
      showAlert(t.common.error, t.recordSaleModal.discountReasonRequiredMsg);
      return;
    }
    const inputs = discountPending.map((p) => ({
      ...itemToPayloadFull(p.cartItem),
      totalPieces: p.totalPieces,
      discountReason: p.reason.trim(),
    }));
    const receiptId = lastReceiptId ?? generateReceiptId();
    setLastReceiptId(receiptId);
    setIsSubmitting(true);
    const { priceGuard, saleIds } = await submitItems(inputs, receiptId);
    setIsSubmitting(false);
    setLastOnlineSaleIds((prev) => [...prev, ...saleIds]);
    const succeededFromDiscount = inputs.filter((i) => !priceGuard.some((p) => p.cartItem === i.item));
    setDiscountPending([]);
    // Merge with whatever price-guard was already pending (e.g. sized lines
    // from the original submit pass) instead of overwriting it.
    const stillPending: AnyPriceGuardPending[] = [...priceGuardPending, ...priceGuard];
    if (stillPending.length > 0) {
      setAlreadySoldSimple((prev) => [...prev, ...succeededFromDiscount]);
      setPriceGuardPending(stillPending);
      return;
    }
    invalidate();
    offerReceipt([...alreadySoldSimple, ...succeededFromDiscount], receiptId, alreadySoldSized);
    setAlreadySoldSimple([]);
    setAlreadySoldSized([]);
    handleClose();
  };

  /**
   * Renders a sized (carton-with-variants) product's row: tapping it expands
   * an inline by-size picker (same multi-select-with-qty-stepper UX as
   * SellSizedProductModal's "By size" tab) instead of the plain qty/price
   * editor a simple product gets. Selecting sizes here writes into
   * `sizedLines`, merged into this same cart + receipt at submit time.
   */
  const renderGroupRow = (product: ProductSummary) => {
    const variants = product.variants ?? [];
    const groupLines = sizedLinesArray.filter((l) => l.productName === product.productName);
    const isExpanded = expandedGroup === product.productName;
    const hasSelection = groupLines.length > 0;
    const groupTotalFc = groupLines.reduce((s, l) => s + l.unitPriceFc * l.qty, 0);
    return (
      <View
        key={product.productName}
        className={`rounded-2xl border mb-2 ${
          hasSelection ? 'bg-primary/5 border-primary' : 'bg-card border-border'
        }`}
      >
        <TouchableOpacity
          onPress={() => setExpandedGroup(isExpanded ? null : product.productName)}
          activeOpacity={0.85}
          className="flex-row items-start justify-between p-4"
        >
          <View className="flex-1 mr-3">
            <Text className="text-text font-semibold capitalize text-base" numberOfLines={1}>
              {product.productName}
            </Text>
            <View className="flex-row flex-wrap items-center gap-x-3 mt-1">
              <Text className="text-muted text-xs">
                {hasSelection ? t.sizedSale.sizesSelected(groupLines.length) : t.sizedSale.pickSize}
              </Text>
              {hasSelection && (
                <Text className="text-success text-xs font-semibold">{formatFcValue(groupTotalFc)}</Text>
              )}
            </View>
          </View>
          <View
            className={`w-6 h-6 rounded-full border-2 items-center justify-center ${
              hasSelection ? 'bg-primary border-primary' : 'border-border bg-card'
            }`}
          >
            {hasSelection && <Text className="text-white text-xs font-bold leading-none">✓</Text>}
          </View>
        </TouchableOpacity>

        {isExpanded && (
          <View className="px-4 pb-4 pt-1 border-t border-primary/20">
            <Text className="text-muted text-xs mb-2">{t.sizedSale.multiSizeHint}</Text>
            {variants.map((v) => {
              const key = `${product.productName}::${v.variantId}`;
              const row = sizedLines.get(key);
              const isSel = !!row;
              const out = v.available <= 0;
              return (
                <View
                  key={v.variantId}
                  className={`rounded-xl mb-2 border ${
                    isSel ? 'border-primary bg-primary/10' : 'border-border'
                  }`}
                  style={{ opacity: out ? 0.45 : 1 }}
                >
                  <Pressable
                    onPress={() => toggleSizedVariant(product, v)}
                    disabled={out}
                    className="flex-row justify-between items-center px-3 py-2.5"
                  >
                    <View className="flex-1 mr-2">
                      <Text className="text-text font-medium capitalize text-sm">{v.label}</Text>
                      <Text className="text-muted text-xs">
                        {out ? t.sizedSale.outOfStock : t.sizedSale.sizeAvailable(v.available)}
                      </Text>
                    </View>
                    <Text className="text-text text-sm font-medium mr-2">
                      {formatMoney(v.sellingPrice, isMini && v.usdToFcRateSnapshot ? v.usdToFcRateSnapshot : rateForProduct(product))}
                    </Text>
                    <View
                      className={`w-5 h-5 rounded-full border-2 items-center justify-center ${
                        isSel ? 'bg-primary border-primary' : 'border-border'
                      }`}
                    >
                      {isSel && <Text className="text-white text-[10px] font-bold leading-none">✓</Text>}
                    </View>
                  </Pressable>
                  {isSel && row && (
                    <View className="flex-row justify-between items-center px-3 pb-2.5 pt-0.5">
                      <Text className="text-muted text-xs">{t.sizedSale.quantity}</Text>
                      <View className="flex-row items-center gap-2">
                        <TouchableOpacity
                          onPress={() => adjustSizedQty(key, -1)}
                          className="w-7 h-7 rounded-full bg-background items-center justify-center"
                        >
                          <Text className="text-text font-bold leading-none">−</Text>
                        </TouchableOpacity>
                        <Text className="text-text font-bold w-5 text-center">{row.qty}</Text>
                        <TouchableOpacity
                          onPress={() => adjustSizedQty(key, +1)}
                          className="w-7 h-7 rounded-full bg-background items-center justify-center"
                        >
                          <Text className="text-text font-bold leading-none">+</Text>
                        </TouchableOpacity>
                        <Text className="text-primary font-semibold text-xs ml-1">
                          {formatFcValue(row.unitPriceFc * row.qty)}
                        </Text>
                      </View>
                    </View>
                  )}
                  {isSel && row && (() => {
                    // Same amber / red note as simple lines, against this size's cost
                    // (a mini's agreed price) at the line's own rate.
                    const costFc = row.unitCostFc;
                    const state = costFc > 0 ? marginState(row.unitPriceFc, Math.round(costFc)) : 'profit';
                    if (state === 'profit') return null;
                    return state === 'even' ? (
                      <Text className="text-warning text-[11px] font-medium px-3 pb-2">⚠ {t.priceMargin.even}</Text>
                    ) : (
                      <Text className="text-danger text-[11px] font-bold px-3 pb-2">
                        ⚠{' '}
                        {mayGoBelowCost
                          ? t.priceMargin.loss(formatFcValue(Math.ceil(costFc - row.unitPriceFc)))
                          : t.priceMargin.notAllowed(formatFcValue(Math.ceil(costFc)))}
                      </Text>
                    );
                  })()}
                </View>
              );
            })}
          </View>
        )}
      </View>
    );
  };

  // ── Sub-screens ─────────────────────────────────────────────────────────

  if (discountPending.length > 0) {
    return (
      <FormModal visible onRequestClose={handleClose}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={{ flex: 1 }}
        >
          <ScrollView
            className="flex-1 bg-background"
            contentContainerClassName="px-6 py-8"
            keyboardShouldPersistTaps="handled"
          >
            <View className="bg-warning-light border border-warning/30 rounded-2xl p-5 mb-5">
              <Text className="text-2xl mb-2">⚠️</Text>
              <Text className="text-warning font-bold text-lg mb-1">
                {t.recordSaleModal.discountTitle}
              </Text>
              <Text className="text-warning text-sm">
                {t.recordSaleModal.discountSub(discountPending.length)}
              </Text>
            </View>

            {discountPending.map((d, idx) => (
              <View
                key={d.cartItem.productName}
                className="bg-card border border-border rounded-2xl px-4 py-3 mb-3"
              >
                <Text className="text-text font-semibold capitalize">
                  {d.cartItem.productName}
                </Text>
                <Text className="text-muted text-xs mt-0.5">
                  {t.recordSaleModal.pricedBelow(
                    formatCurrency(d.standardPrice),
                  )}
                </Text>
                <Text className="text-warning text-xs mb-2">
                  → {formatCurrency(d.submittedPrice)}
                </Text>
                <Text className="text-muted text-xs mb-1">
                  {t.recordSaleModal.discountReasonLabel}
                </Text>
                <TextInput
                  value={d.reason}
                  onChangeText={(v) =>
                    setDiscountPending((arr) =>
                      arr.map((p, i) => (i === idx ? { ...p, reason: v } : p)),
                    )
                  }
                  placeholder={t.recordSaleModal.discountReasonPlaceholder}
                  placeholderTextColor={brand.mutedSubtle}
                  multiline
                  className="bg-surface border border-border rounded-xl px-3 py-2 text-text text-sm"
                  style={{ minHeight: 60, textAlignVertical: 'top' }}
                />
              </View>
            ))}

            <Button
              label={t.recordSaleModal.confirmDiscountBtn}
              onPress={handleSubmitWithDiscountReasons}
              loading={isSubmitting}
              className="mb-2"
            />
            <Button label={t.recordSaleModal.goBack} variant="ghost" onPress={handleClose} />
          </ScrollView>
        </KeyboardAvoidingView>
      </FormModal>
    );
  }

  if (priceGuardPending.length > 0) {
    return (
      <FormModal visible onRequestClose={handleClose}>
        <ScrollView
          className="flex-1 bg-background"
          contentContainerClassName="px-6 py-8"
        >
          <View className="bg-card border border-danger rounded-2xl p-5 mb-5">
            <Text className="text-2xl mb-2">⚠️</Text>
            <Text className="text-danger font-bold text-lg mb-1">{t.recordSaleModal.priceGuardTitle}</Text>
            <Text className="text-muted text-sm mb-4">
              {t.recordSaleModal.priceGuardSub(priceGuardPending.length)}
            </Text>
            {priceGuardPending.map((p) => {
              const label = p.kind === 'simple' ? p.cartItem.productName : `${p.line.productName} · ${p.line.variantLabel}`;
              const key = p.kind === 'simple' ? p.cartItem.productName : p.line.key;
              return (
                <View key={key} className="border-t border-border pt-3 mb-2">
                  <Text className="text-text font-semibold capitalize">{label}</Text>
                  {p.kind === 'simple' && parseFloat(p.potentialLoss) > 0 ? (
                    <Text className="text-danger font-bold text-base mt-0.5">
                      {t.recordSaleModal.lossAmount(formatCurrency(p.potentialLoss))}
                    </Text>
                  ) : p.kind === 'simple' ? (
                    <Text className="text-warning font-semibold text-sm mt-0.5">{t.priceMargin.even}</Text>
                  ) : null}
                  <Text className="text-muted text-xs mt-0.5">{p.warning}</Text>
                </View>
              );
            })}
          </View>
          <Button
            label={t.recordSaleModal.confirmSellAtLoss}
            variant="danger"
            onPress={handleConfirmOverrides}
            loading={isSubmitting}
            className="mb-3"
          />
          <Button label={t.recordSaleModal.goBack} variant="ghost" onPress={handleClose} />
        </ScrollView>
      </FormModal>
    );
  }

  // ─── Main screen ─────────────────────────────────────────────────────────────
  return (
    <>
    <FormModal visible={visible} onRequestClose={handleClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <View className="flex-1 bg-background">
          {/* Header */}
          <View className="flex-row justify-between items-center px-6 pt-8 pb-4">
            <View className="flex-row items-center gap-2">
              <Text className="font-bold text-2xl text-text">{t.recordSaleModal.title}</Text>
              {isOffline && (
                <View className="bg-warning-light rounded-full px-2 py-0.5">
                  <Text className="text-warning text-xs font-bold">📴 OFFLINE</Text>
                </View>
              )}
            </View>
            <TouchableOpacity onPress={handleClose}>
              <Text className="text-primary font-medium">{t.common.cancel}</Text>
            </TouchableOpacity>
          </View>

          {/* Search bar */}
          <View className="px-4 mb-3">
            <View className="flex-row items-center bg-card border border-border rounded-xl px-4">
              <Text className="text-muted mr-2 text-base">🔍</Text>
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder={t.recordSaleModal.searchPlaceholder}
                placeholderTextColor={brand.mutedSubtle}
                className="flex-1 py-3 text-text text-base"
                autoCapitalize="none"
              />
              {search.length > 0 && (
                <TouchableOpacity onPress={() => setSearch('')} hitSlop={8}>
                  <Text className="text-muted text-xl px-1">×</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>

          {/* Product list */}
          <ScrollView
            className="flex-1"
            contentContainerClassName="px-4 pb-4"
            keyboardShouldPersistTaps="handled"
          >
            {inventoryLoading ? (
              <ActivityIndicator className="mt-12" color={brand.primary} />
            ) : filteredProducts.length === 0 ? (
              <View className="items-center mt-12">
                <Text className="text-4xl mb-3">📦</Text>
                <Text className="text-text font-semibold">{t.recordSaleModal.noProductsTitle}</Text>
                <Text className="text-muted text-sm text-center mt-1">
                  {search.trim() ? t.recordSaleModal.noProductsSearchMsg : t.recordSaleModal.noProductsEmptyMsg}
                </Text>
              </View>
            ) : (
              filteredProducts.map((product) => {
                if (product.kind === 'group') {
                  return renderGroupRow(product);
                }
                const cartItem = cart.get(product.productName);
                const isSelected = !!cartItem;
                return (
                  <View
                    key={product.productName}
                    className={`rounded-2xl border mb-2 ${
                      isSelected
                        ? 'bg-primary/5 border-primary'
                        : 'bg-card border-border'
                    }`}
                  >
                    {/* Header row — tap to toggle */}
                    <TouchableOpacity
                      onPress={() => toggleProduct(product)}
                      activeOpacity={0.85}
                      className="flex-row items-start justify-between p-4"
                    >
                      <View className="flex-1 mr-3">
                        <Text className="text-text font-semibold capitalize text-base" numberOfLines={1}>
                          {product.productName}
                        </Text>
                        <View className="flex-row flex-wrap gap-x-3 mt-1">
                          <Text className="text-muted text-xs">
                            {t.recordSaleModal.costPerUnit(formatMoney(product.latestUnitCost, rateForProduct(product)))}
                          </Text>
                          <Text className="text-success text-xs font-semibold">
                            {t.recordSaleModal.sellAt(formatMoney(product.latestSellingPrice, rateForProduct(product)))}
                          </Text>
                          <Text className="text-muted text-xs">
                            {t.recordSaleModal.inStock(product.totalAvailable)}
                          </Text>
                        </View>
                      </View>
                      <View
                        className={`w-6 h-6 rounded-full border-2 items-center justify-center ${
                          isSelected
                            ? 'bg-primary border-primary'
                            : 'border-border bg-card'
                        }`}
                      >
                        {isSelected && <Text className="text-white text-xs font-bold leading-none">✓</Text>}
                      </View>
                    </TouchableOpacity>

                    {/* Expanded editing */}
                    {isSelected && cartItem && (
                      <View className="px-4 pb-4 pt-1 border-t border-primary/20">
                        {/* Pieces — the primary quantity control for a carton-aware product
                            (most sales here are by the piece); for a simple product this is
                            just its plain Quantity, bound to `cartons`. */}
                        <View className="flex-row items-center gap-3 mt-3">
                          <Text className="text-muted text-xs flex-shrink-0">
                            {cartItem.piecesPerCarton ? t.recordSaleModal.piecesLabel : t.recordSaleModal.qtyLabel}
                          </Text>
                          <View className="flex-row items-center gap-1">
                            <TouchableOpacity
                              onPress={() =>
                                cartItem.piecesPerCarton
                                  ? setExtraPiecesAdj(product.productName, -1)
                                  : setCartonsAdj(product.productName, -1)
                              }
                              className="w-8 h-8 rounded-full bg-background items-center justify-center"
                            >
                              <Text className="font-bold text-xl text-text leading-none">−</Text>
                            </TouchableOpacity>
                            <TextInput
                              value={cartItem.piecesPerCarton ? cartItem.extraPieces : cartItem.cartons}
                              onChangeText={(v) => {
                                const digits = v.replace(/[^0-9]/g, '');
                                const ppc = cartItem.piecesPerCarton;
                                if (!ppc) {
                                  updateItem(product.productName, { cartons: digits });
                                  return;
                                }
                                // Clamp below one carton's worth — a value ≥ ppc would be a
                                // whole carton, so it must be entered via the cartons control.
                                let clamped = digits;
                                if (digits !== '') {
                                  const n = parseInt(digits, 10);
                                  if (!isNaN(n) && n >= ppc) clamped = String(ppc - 1);
                                }
                                updateItem(product.productName, { extraPieces: clamped });
                              }}
                              keyboardType="number-pad"
                              selectTextOnFocus
                              placeholder="0"
                              placeholderTextColor={brand.mutedSubtle}
                              className="text-text font-bold text-base text-center w-12 border-b border-border mx-1"
                            />
                            <TouchableOpacity
                              onPress={() =>
                                cartItem.piecesPerCarton
                                  ? setExtraPiecesAdj(product.productName, +1)
                                  : setCartonsAdj(product.productName, +1)
                              }
                              className="w-8 h-8 rounded-full bg-background items-center justify-center"
                            >
                              <Text className="font-bold text-xl text-text leading-none">+</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                        {cartItem.piecesPerCarton ? (
                          <Text className="text-muted text-[10px] mt-1 italic">
                            {t.recordSaleModal.extraPiecesHint(cartItem.piecesPerCarton)}
                          </Text>
                        ) : null}

                        {/* Cartons — secondary, collapsed by default (only for carton-aware products) */}
                        {cartItem.piecesPerCarton ? (
                          cartItem.showCartons ? (
                            <View className="mt-2">
                              <View className="flex-row items-center gap-3">
                                <Text className="text-muted text-xs flex-shrink-0">
                                  {t.recordSaleModal.cartonsLabel}
                                </Text>
                                <TouchableOpacity
                                  onPress={() => setCartonsAdj(product.productName, -1)}
                                  className="w-7 h-7 rounded-full bg-background items-center justify-center"
                                >
                                  <Text className="text-text font-bold leading-none">−</Text>
                                </TouchableOpacity>
                                <TextInput
                                  value={cartItem.cartons}
                                  onChangeText={(v) => updateItem(product.productName, { cartons: v.replace(/[^0-9]/g, '') })}
                                  keyboardType="number-pad"
                                  selectTextOnFocus
                                  className="text-text font-semibold text-base w-12 text-center border-b border-border"
                                />
                                <TouchableOpacity
                                  onPress={() => setCartonsAdj(product.productName, +1)}
                                  className="w-7 h-7 rounded-full bg-background items-center justify-center"
                                >
                                  <Text className="text-text font-bold leading-none">+</Text>
                                </TouchableOpacity>
                                <Text className="text-muted text-[11px] flex-1">
                                  × {cartItem.piecesPerCarton} pcs
                                </Text>
                                <TouchableOpacity
                                  onPress={() => updateItem(product.productName, { showCartons: false, cartons: '0' })}
                                >
                                  <Text className="text-danger text-xs">{t.recordSaleModal.cartonsRemove}</Text>
                                </TouchableOpacity>
                              </View>
                            </View>
                          ) : (
                            <Pressable
                              onPress={() => updateItem(product.productName, { showCartons: true })}
                              className="mt-2"
                            >
                              <Text className="text-primary text-xs font-semibold">
                                {t.recordSaleModal.cartonsToggle}
                              </Text>
                            </Pressable>
                          )
                        ) : null}

                        {/* Total pieces (when carton mode) */}
                        {cartItem.piecesPerCarton ? (
                          <Text className="text-muted text-[11px] mt-1">
                            {t.recordSaleModal.totalPieces(totalPiecesOf(cartItem))}
                          </Text>
                        ) : null}

                        {/* Price inputs — FC native */}
                        <View className="mt-3">
                          <Text className="text-muted text-xs mb-1">
                            {t.recordSaleModal.sellingPriceLabel}
                          </Text>
                          <TextInput
                            value={cartItem.unitPriceFc}
                            onChangeText={(v) => setUnitPriceFc(product.productName, v.replace(/[^0-9]/g, ''))}
                            keyboardType="number-pad"
                            placeholder="0"
                            placeholderTextColor={brand.mutedSubtle}
                            className="bg-surface border border-border rounded-xl px-3 py-2 text-text text-base"
                          />
                          {cartItem.dashboardPriceFc && cartItem.unitPriceFc === cartItem.dashboardPriceFc ? (
                            <Text className="text-muted text-[11px] mt-1 italic">
                              {t.recordSaleModal.dashboardPriceHint}
                            </Text>
                          ) : null}
                        </View>

                        {cartItem.piecesPerCarton ? (
                          <View className="mt-2">
                            <Text className="text-muted text-xs mb-1">
                              {t.recordSaleModal.cartonPriceLabel}
                            </Text>
                            <TextInput
                              value={cartItem.cartonPriceFc}
                              onChangeText={(v) => setCartonPriceFc(product.productName, v.replace(/[^0-9]/g, ''))}
                              keyboardType="number-pad"
                              placeholder="0"
                              placeholderTextColor={brand.mutedSubtle}
                              className="bg-surface border border-border rounded-xl px-3 py-2 text-text text-base"
                            />
                          </View>
                        ) : null}

                        {/* Quantity ("group of prices") discount */}
                        {qdConfig?.enabled ? (
                          <View className="mt-3 rounded-xl border border-border px-3 py-2.5">
                            <Pressable
                              onPress={() =>
                                updateItem(product.productName, {
                                  applyDiscount: !cartItem.applyDiscount,
                                })
                              }
                              className="flex-row items-center justify-between"
                            >
                              <Text className="text-text text-sm font-medium flex-1 mr-2">
                                {t.recordSaleModal.qdToggle}
                              </Text>
                              <View
                                className={`w-11 h-6 rounded-full px-0.5 justify-center ${
                                  cartItem.applyDiscount ? 'bg-primary' : 'bg-muted-subtle'
                                }`}
                              >
                                <View
                                  className={`w-5 h-5 rounded-full bg-white ${
                                    cartItem.applyDiscount ? 'self-end' : 'self-start'
                                  }`}
                                />
                              </View>
                            </Pressable>

                            {cartItem.applyDiscount ? (
                              (() => {
                                const auto = autoPctFor(cartItem);
                                const pct = effectivePctFor(cartItem);
                                const tier = quantityTierFor(
                                  totalPiecesOf(cartItem),
                                  cartItem.piecesPerCarton,
                                  qdConfig,
                                );
                                if (auto <= 0 && !cartItem.discountPctOverride.trim()) {
                                  return (
                                    <Text className="text-muted text-[11px] mt-2">
                                      {t.recordSaleModal.qdNotQualified}
                                    </Text>
                                  );
                                }
                                return (
                                  <View className="mt-2">
                                    <View className="flex-row items-center gap-2">
                                      <Text className="text-muted text-xs flex-1">
                                        {tier
                                          ? t.recordSaleModal.qdTierApplied(tierName(tier))
                                          : t.recordSaleModal.qdCustom}
                                      </Text>
                                      <TextInput
                                        value={cartItem.discountPctOverride}
                                        onChangeText={(v) =>
                                          updateItem(product.productName, {
                                            discountPctOverride: v.replace(/[^0-9.]/g, ''),
                                          })
                                        }
                                        keyboardType="decimal-pad"
                                        placeholder={String(auto)}
                                        placeholderTextColor={brand.mutedSubtle}
                                        selectTextOnFocus
                                        className="text-text font-semibold text-base w-14 text-center border-b border-border"
                                      />
                                      <Text className="text-muted text-sm">%</Text>
                                    </View>
                                    <Text className="text-success text-[11px] mt-1.5">
                                      {t.recordSaleModal.qdPreview(
                                        pct,
                                        formatFcValue(effectiveUnitPriceFc(cartItem)),
                                      )}
                                    </Text>
                                  </View>
                                );
                              })()
                            ) : null}
                          </View>
                        ) : null}

                        {/* Price vs cost (for a mini, unitCostFc is the agreed price), both FC:
                            amber at exactly the same price (no profit), red below it. Neither
                            blocks — the server's price guard asks to confirm a real loss. */}
                        {(() => {
                          const cost = parseFloat(cartItem.unitCostFc);
                          const sell = effectiveUnitPriceFc(cartItem);
                          if (isNaN(cost) || !(cost > 0) || isNaN(sell) || !(sell > 0)) return null;
                          const state = marginState(sell, cost);
                          if (state === 'even') {
                            return (
                              <Text className="text-warning text-[11px] font-medium mt-2">
                                ⚠ {t.priceMargin.even}
                              </Text>
                            );
                          }
                          if (state === 'loss') {
                            return (
                              <Text className="text-danger text-[11px] font-bold mt-2">
                                ⚠{' '}
                                {mayGoBelowCost
                                  ? t.priceMargin.loss(formatFcValue(Math.ceil(cost - sell)))
                                  : t.priceMargin.notAllowed(formatFcValue(Math.ceil(cost)))}
                              </Text>
                            );
                          }
                          return null;
                        })()}

                        {/* Row total — pure FC, no exchange-rate conversion. */}
                        <View className="mt-3 pt-2 border-t border-border flex-row justify-between items-center">
                          <Text className="text-muted text-xs">
                            {formatFcValue(effectiveUnitPriceFc(cartItem) || 0)} × {totalPiecesOf(cartItem)}
                          </Text>
                          <Text className="text-primary font-bold text-base">
                            {formatFcValue(computeRowTotal(cartItem))}
                          </Text>
                        </View>
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </ScrollView>

          {/* Footer */}
          <View className="px-4 pb-8 pt-3 border-t border-border bg-surface">
            {(cart.size > 0 || sizedLinesArray.length > 0) && (
              <View className="flex-row justify-between items-center mb-3">
                <Text className="text-muted text-sm">
                  {t.recordSaleModal.productsSelected(cart.size + sizedLinesArray.length)}
                </Text>
                <Text className="font-bold text-xl text-text">
                  {t.recordSaleModal.total(formatFcValue(grandTotal + sizedGrandTotalFc))}
                </Text>
              </View>
            )}
            <View className="bg-primary-light border border-primary/30 rounded-xl px-3 py-2 mb-3">
              <Text className="text-primary text-xs">{t.recordSaleModal.supplierFirst}</Text>
            </View>
            <Button
              label={
                cart.size === 0 && sizedLinesArray.length === 0
                  ? t.recordSaleModal.selectProductsBtn
                  : t.recordSaleModal.recordSaleBtn(cart.size + sizedLinesArray.length)
              }
              onPress={handleSubmit}
              loading={isSubmitting}
              disabled={
                (cart.size === 0 && sizedLinesArray.length === 0) ||
                (cartArray.length > 0 && !allValid) ||
                blockedBelowCost
              }
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </FormModal>

    {/* Post-sale: capture optional client details, then print/share/skip. */}
    <Modal
      visible={receiptPrompt !== null}
      transparent
      animationType="fade"
      onRequestClose={handlePromptSkip}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1 justify-center bg-black/50 px-6"
      >
        <View className="bg-surface rounded-2xl p-5">
          <Text className="font-bold text-xl text-text">
            {t.recordSaleModal.receiptPromptTitle}
          </Text>
          <Text className="text-muted text-sm mt-1 mb-4">
            {t.recordSaleModal.receiptPromptSubtitle}
          </Text>

          <Text className="text-text text-xs font-semibold mb-1">
            {t.recordSaleModal.receiptClientNameLabel}
          </Text>
          <TextInput
            value={receiptClientName}
            onChangeText={setReceiptClientName}
            placeholder=""
            className="bg-card border border-border rounded-lg px-3 py-2.5 text-text mb-3"
            autoCapitalize="words"
          />

          <Text className="text-text text-xs font-semibold mb-1">
            {t.recordSaleModal.receiptClientPhoneLabel}
          </Text>
          <TextInput
            value={receiptClientPhone}
            onChangeText={setReceiptClientPhone}
            placeholder="+243 …"
            keyboardType="phone-pad"
            className="bg-card border border-border rounded-lg px-3 py-2.5 text-text mb-4"
          />

          <View className="flex-row gap-2">
            <Button
              label={t.recordSaleModal.receiptSkipBtn}
              variant="ghost"
              onPress={handlePromptSkip}
              className="flex-1"
            />
            <Button
              label={t.recordSaleModal.receiptShareBtn}
              variant="outline"
              onPress={handlePromptShare}
              className="flex-1"
            />
            <Button
              label={t.recordSaleModal.receiptPrintBtn}
              onPress={() => void handlePromptPrint()}
              className="flex-1"
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
    </>
  );
}

/**
 * Role gate: an employee whose role lacks `sales.record` gets the denial sheet
 * the moment they tap Record Sale, instead of filling the whole form and being
 * refused by the server at submit. The API still enforces it.
 */
export function RecordSaleModal(props: Props) {
  const { can } = usePermissions();
  const t = useT();
  if (props.visible && !can('sales.record')) {
    return <RoleDeniedSheet visible onClose={props.onClose} feature={t.denied.featureRecordSale} />;
  }
  return <RecordSaleModalForm {...props} />;
}
