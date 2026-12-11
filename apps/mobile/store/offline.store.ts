import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useShopStore } from './shop.store';
import { applyStockDraw } from '../lib/offline-stock';

export type { StockDraw } from '../lib/offline-stock';

/**
 * The branch a row being queued right now belongs to. Captured at enqueue, not
 * at replay: an owner who records a sale in branch A, switches to B and then
 * reconnects must still see that sale land in A. Null for an employee — the API
 * resolves their branch from the employment.
 */
const captureShop = (): string | null => useShopStore.getState().captureShopId();

export interface CachedProduct {
  productName: string;
  unitCost: string;
  availableQty: number;
  // Carton-aware fields snapshotted at the moment of going offline so the
  // Record Sale modal can offer the same UX it does online (sell in cartons,
  // edit carton + unit price). Optional for backwards compat with stored
  // state from an older app version — falls back to piece-only mode.
  piecesPerCarton?: number | null;
  latestSellingPrice?: string;
  latestCartonPrice?: string | null;
  category?: string | null;
  /**
   * The consignment rate this product's stock was locked at (minis only).
   * Cached so an offline expense allowance converts each sale to FC exactly the
   * way the server will when the queue drains, instead of at the session rate.
   */
  usdToFcRateSnapshot?: string | null;
  /**
   * Sized (carton-with-variants) products. Without these the offline cache
   * flattened a sized product into a "simple" one priced like its first size,
   * and the queued sale (no size) failed to sync. Absent on simple products and
   * on snapshots taken by an older build.
   */
  kind?: 'simple' | 'group';
  groupId?: string;
  cartonSellingPrice?: string | null;
  /** Derived from the sizes after every offline sale — see `withVariantStock`. */
  cartonsAvailable?: number;
  variants?: CachedVariant[];
}

/** One size of a cached sized product. `available` is counted down offline. */
export interface CachedVariant {
  variantId: string;
  label: string;
  unitCost: string;
  sellingPrice: string;
  piecesPerCarton: number;
  available: number;
  usdToFcRateSnapshot?: string | null;
}

/**
 * The mini's expense ceiling as the server last computed it, frozen when going
 * offline. `soldFc`/`spentFc` cover everything already synced; the app adds the
 * offline queue on top (see `lib/mini-allowance.ts`) so the budget keeps growing
 * with offline sales and expenses are refused on the spot rather than piling up
 * to be rejected at sync time.
 */
export interface AllowanceSnapshot {
  /** Employer's percentage; null = no ceiling was set. */
  pct: string | null;
  /** Agreed value sold this cycle, FC, at the point of going offline. */
  soldFc: string;
  /**
   * The mini's profit this cycle, FC, at the point of going offline — what the
   * percentage applies to. Absent on snapshots saved by an older build; then
   * nothing can be spent offline until the next online refresh.
   */
  profitFc?: string;
  /** Expenses already claimed this cycle, FC, at the point of going offline. */
  spentFc: string;
}

export interface PendingSale {
  id: string;
  productName: string;
  /** Pieces. For a whole-carton sale: every piece across every size. */
  qtySold: number;
  /**
   * Per piece, USD. For a whole-carton sale this is the carton price spread
   * over its pieces, so `salePrice × qtySold` totals hold everywhere; sync
   * sends `carton.cartonPrice` instead.
   */
  salePrice: string;
  /** FC per piece (per carton for a carton sale) — sent by minis, as online. */
  salePriceFc?: string;
  /** Sold one size of a sized product. */
  variantId?: string;
  variantLabel?: string;
  /** Sold whole cartons of a sized product. */
  carton?: { groupId: string; cartonQty: number; cartonPrice: string };
  recordedAt: string;
  syncError: string | null;
  // Buyer details captured at the post-sale receipt prompt. Sent with the
  // initial POST when the queue drains — saves a round-trip vs the online
  // create+PATCH pattern. Optional: if the merchant skipped the prompt
  // these stay undefined.
  clientName?: string;
  clientPhone?: string;
  // Shared across every PendingSale that came out of one cart submission so
  // the server can group them into a single reprintable receipt.
  receiptId?: string;
  // Quantity ("group of prices") discount metadata, when one was applied. The
  // `salePrice` above is already the discounted per-unit USD; these preserve
  // the pre-discount price + reason so the replayed sale records identically.
  originalUnitPrice?: string;
  discountReason?: string;
  /**
   * Set when the merchant rejected this sale before it ever reached the server.
   * The row STAYS in the queue on purpose: sync records the sale and then
   * rejects it, so the history the employer sees offline and online is the
   * same — a sale that happened and was corrected, not a sale that vanished.
   */
  rejectedOffline?: { at: string; reason?: string };
  /**
   * Branch the sale was recorded at, replayed as `X-Shop-Id`. Null = send none
   * (an employee). Absent on rows queued by a build that predates branches.
   */
  shopId?: string | null;
}

/**
 * A rejection of a sale that HAD already reached the server, made while
 * offline. Replayed as `POST /sales/:id/reject` when the queue drains; the
 * endpoint is idempotent, so a retry after a lost response is harmless.
 */
export interface PendingRejection {
  id: string;
  saleId: string;
  /** For the local stock restore and for naming the row in the sync list. */
  productName: string;
  /** Size of the rejected row, so the offline shelf puts it back on that size. */
  variantId?: string | null;
  qtySold: number;
  reason?: string;
  /** The rejected sale's profit, USD — taken back out of the offline expense limit. */
  profitUsd?: string | null;
  recordedAt: string;
  syncError: string | null;
  /** Branch the rejection was made in — see `PendingSale.shopId`. */
  shopId?: string | null;
  /**
   * Set when the whole receipt was rejected: each of its lines is queued (so the
   * offline shelf and expense limit adjust), and sync replays ONE
   * `POST /sales/receipts/:id/reject` — all or nothing on the server.
   */
  receiptId?: string | null;
}

export interface PendingExpense {
  id: string;
  /** 'mini' → mini-employee handover expense (FC); 'normal' → owner/full-employee expense. */
  kind: 'mini' | 'normal';
  amount: string;
  category: string;
  /** Normal expenses only — mini expenses are always FC. */
  currency?: 'USD' | 'FC';
  description?: string;
  /** Normal expenses only — ISO date. */
  date?: string;
  recordedAt: string;
  syncError: string | null;
  /** Branch the expense was recorded at — see `PendingSale.shopId`. */
  shopId?: string | null;
}

export interface SyncProgress {
  /** Total sales in this sync run (synced-so-far + still-remaining). */
  total: number;
  /** How many have been confirmed synced so far in this run. */
  completed: number;
}

interface OfflineState {
  isOffline: boolean;
  cachedProducts: CachedProduct[];
  pendingSales: PendingSale[];
  pendingRejections: PendingRejection[];
  pendingExpenses: PendingExpense[];
  syncStatus: 'idle' | 'syncing' | 'error';
  // Live progress of the current/last sync run. Drives the progress bar + %.
  // Persisted so a run interrupted by an app kill still shows where it stood.
  syncProgress: SyncProgress | null;
  lastSyncedAt: string | null;
  snapshotTakenAt: string | null;
  // Exchange rate at the moment of going offline. The rate is administratively
  // set on the API and doesn't fluctuate intraday, so freezing it for the
  // duration of an offline session is correct — every FC↔USD conversion the
  // app does while offline reads from here, never from the (failing) currency
  // query that would otherwise fall back to '1' and silently corrupt prices.
  snapshotRate: string | null;
  /** Mini employees only — null for everyone else, and when no cap is set. */
  allowanceSnapshot: AllowanceSnapshot | null;

  enableOfflineMode: (
    products: CachedProduct[],
    rate: string,
    allowance?: AllowanceSnapshot | null,
  ) => void;
  disableOfflineMode: () => void;
  recordOfflineSale: (
    productName: string,
    qtySold: number,
    salePrice: string,
    extras?: {
      receiptId?: string;
      clientName?: string;
      clientPhone?: string;
      originalUnitPrice?: string;
      discountReason?: string;
      salePriceFc?: string;
      variantId?: string;
      variantLabel?: string;
      carton?: { groupId: string; cartonQty: number; cartonPrice: string };
      /**
       * Reuse an id already sent to the server as `clientSaleId` (an online
       * attempt that failed with no verdict). The replay in lib/sync.ts sends
       * the row id as `clientSaleId`, so carrying the original key over is what
       * makes the retry dedupe instead of recording the sale twice.
       */
      id?: string;
    },
  ) => void;
  /** Patch buyer info onto every pending sale that shares the given receiptId. */
  attachOfflineClient: (receiptId: string, clientName?: string, clientPhone?: string) => void;
  /**
   * Reject a sale that is still sitting in the queue. Kept (not dropped) so the
   * server ends up with the same rejected-sale record an online rejection makes.
   */
  rejectPendingSale: (id: string, reason?: string) => void;
  /** Queue the rejection of a sale the server already has. */
  recordOfflineRejection: (
    saleId: string,
    productName: string,
    qtySold: number,
    reason?: string,
    variantId?: string | null,
    profitUsd?: string | null,
    receiptId?: string | null,
  ) => void;
  /** Queue a mini-employee expense (FC) for sync — used online-fail or offline. */
  recordOfflineExpense: (amount: string, category: string, description?: string) => void;
  /** Queue an owner/full-employee expense for sync when offline. */
  recordOfflineNormalExpense: (
    amount: string,
    currency: 'USD' | 'FC',
    category: string,
    description?: string,
    date?: string,
  ) => void;
  setSyncStatus: (status: 'idle' | 'syncing' | 'error') => void;
  setSyncProgress: (progress: SyncProgress | null) => void;
  setLastSyncedAt: (at: string) => void;
  removeSyncedSales: (ids: string[]) => void;
  updateSaleError: (id: string, error: string) => void;
  removeSyncedRejections: (ids: string[]) => void;
  updateRejectionError: (id: string, error: string) => void;
  removeSyncedExpenses: (ids: string[]) => void;
  updateExpenseError: (id: string, error: string) => void;
  /** Wipe per-row error flags before a "Restart" run so they can be retried fresh. */
  clearSyncErrors: () => void;
}

export const useOfflineStore = create<OfflineState>()(
  persist(
    (set) => ({
      isOffline: false,
      cachedProducts: [],
      pendingSales: [],
      pendingRejections: [],
      pendingExpenses: [],
      syncStatus: 'idle',
      syncProgress: null,
      lastSyncedAt: null,
      snapshotTakenAt: null,
      snapshotRate: null,
      allowanceSnapshot: null,

      enableOfflineMode: (products, rate, allowance = null) =>
        set({
          isOffline: true,
          cachedProducts: products,
          snapshotTakenAt: new Date().toISOString(),
          snapshotRate: rate,
          allowanceSnapshot: allowance,
        }),

      disableOfflineMode: () => set({ isOffline: false }),

      recordOfflineSale: (productName, qtySold, salePrice, extras) => {
        const id = extras?.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        set((s) => ({
          pendingSales: [
            ...s.pendingSales,
            {
              id,
              productName,
              qtySold,
              salePrice,
              recordedAt: new Date().toISOString(),
              syncError: null,
              receiptId: extras?.receiptId,
              clientName: extras?.clientName,
              clientPhone: extras?.clientPhone,
              originalUnitPrice: extras?.originalUnitPrice,
              discountReason: extras?.discountReason,
              salePriceFc: extras?.salePriceFc,
              variantId: extras?.variantId,
              variantLabel: extras?.variantLabel,
              carton: extras?.carton,
              shopId: captureShop(),
            },
          ],
          cachedProducts: applyStockDraw(
            s.cachedProducts,
            {
              productName,
              qty: qtySold,
              variantId: extras?.variantId,
              cartonQty: extras?.carton?.cartonQty,
            },
            -1,
          ),
        }));
      },

      rejectPendingSale: (id, reason) =>
        set((s) => {
          const sale = s.pendingSales.find((p) => p.id === id);
          if (!sale || sale.rejectedOffline) return {};
          return {
            pendingSales: s.pendingSales.map((p) =>
              p.id === id
                ? { ...p, rejectedOffline: { at: new Date().toISOString(), reason } }
                : p,
            ),
            // Straight back onto the offline shelf, so the next sale sees it.
            cachedProducts: applyStockDraw(
              s.cachedProducts,
              {
                productName: sale.productName,
                qty: sale.qtySold,
                variantId: sale.variantId,
                cartonQty: sale.carton?.cartonQty,
              },
              1,
            ),
          };
        }),

      recordOfflineRejection: (saleId, productName, qtySold, reason, variantId, profitUsd, receiptId) =>
        set((s) => {
          // One rejection per sale — tapping twice must not restore twice.
          if (s.pendingRejections.some((r) => r.saleId === saleId)) return {};
          return {
            pendingRejections: [
              ...s.pendingRejections,
              {
                id: `rej-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                saleId,
                productName,
                variantId: variantId ?? null,
                qtySold,
                reason,
                profitUsd: profitUsd ?? null,
                recordedAt: new Date().toISOString(),
                syncError: null,
                shopId: captureShop(),
                receiptId: receiptId ?? null,
              },
            ],
            // A server row is always one size (a carton sale is one row per
            // size), so putting it back is a size draw, never a carton draw.
            cachedProducts: applyStockDraw(
              s.cachedProducts,
              { productName, qty: qtySold, variantId: variantId ?? undefined },
              1,
            ),
          };
        }),

      attachOfflineClient: (receiptId, clientName, clientPhone) =>
        set((s) => ({
          pendingSales: s.pendingSales.map((p) =>
            p.receiptId === receiptId
              ? { ...p, clientName: clientName || undefined, clientPhone: clientPhone || undefined }
              : p,
          ),
        })),

      recordOfflineExpense: (amount, category, description) => {
        const id = `exp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        set((s) => ({
          pendingExpenses: [
            ...s.pendingExpenses,
            { id, kind: 'mini', amount, category, description, recordedAt: new Date().toISOString(), syncError: null, shopId: captureShop() },
          ],
        }));
      },

      recordOfflineNormalExpense: (amount, currency, category, description, date) => {
        const id = `nexp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        set((s) => ({
          pendingExpenses: [
            ...s.pendingExpenses,
            { id, kind: 'normal', amount, currency, category, description, date, recordedAt: new Date().toISOString(), syncError: null, shopId: captureShop() },
          ],
        }));
      },

      setSyncStatus: (syncStatus) => set({ syncStatus }),
      setSyncProgress: (syncProgress) => set({ syncProgress }),
      setLastSyncedAt: (lastSyncedAt) => set({ lastSyncedAt }),
      removeSyncedSales: (ids) =>
        set((s) => ({ pendingSales: s.pendingSales.filter((p) => !ids.includes(p.id)) })),
      updateSaleError: (id, error) =>
        set((s) => ({
          pendingSales: s.pendingSales.map((p) => (p.id === id ? { ...p, syncError: error } : p)),
        })),
      removeSyncedRejections: (ids) =>
        set((s) => ({ pendingRejections: s.pendingRejections.filter((r) => !ids.includes(r.id)) })),
      updateRejectionError: (id, error) =>
        set((s) => ({
          pendingRejections: s.pendingRejections.map((r) =>
            r.id === id ? { ...r, syncError: error } : r,
          ),
        })),
      removeSyncedExpenses: (ids) =>
        set((s) => ({ pendingExpenses: s.pendingExpenses.filter((p) => !ids.includes(p.id)) })),
      updateExpenseError: (id, error) =>
        set((s) => ({
          pendingExpenses: s.pendingExpenses.map((p) => (p.id === id ? { ...p, syncError: error } : p)),
        })),
      clearSyncErrors: () =>
        set((s) => ({
          pendingSales: s.pendingSales.map((p) => ({ ...p, syncError: null })),
          pendingRejections: s.pendingRejections.map((r) => ({ ...r, syncError: null })),
          pendingExpenses: s.pendingExpenses.map((p) => ({ ...p, syncError: null })),
        })),
    }),
    {
      name: 'offline-store',
      storage: createJSONStorage(() => AsyncStorage),
    },
  ),
);
