import axios from 'axios';
import type { RestockBase } from './restock-pricing';
import * as SecureStore from 'expo-secure-store';

export const TOKEN_KEY = 'auth_token';

export type ActingAs = 'self' | 'employer';

// Module-level mirror of the persona store. Set by store/persona.store.ts so
// the interceptor can read synchronously without importing the store (avoids a
// circular dependency: store imports api, api would import store).
let _actingAs: ActingAs = 'self';
export function setActingAs(kind: ActingAs): void {
  _actingAs = kind;
}

// Module-level mirror of store/shop.store.ts, for the same reason. Null means
// "send no X-Shop-Id": the API then resolves the business's default branch for
// an owner, or the employment's branch for an employee.
let _shopId: string | null = null;
export function setShopId(shopId: string | null): void {
  _shopId = shopId;
}

/** Per-call overrides. The offline replay pins both: a slow-link timeout, and
 *  the branch each queued row was recorded at (`X-Shop-Id`). */
export interface RequestOverrides {
  timeout?: number;
  headers?: Record<string, string>;
}

export const api = axios.create({
  baseURL: process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:3001/api',
  // 10s was too tight for the 2G/edge links this app runs on — lib/sync.ts had
  // already concluded the same and overrode it to 45s, but only for offline
  // replay, leaving every interactive request to fail at 10s. 30s is the
  // compromise: long enough that a slow response completes rather than being
  // abandoned (and, for writes, abandoned *after* the server committed), short
  // enough that a genuinely dead link still surfaces an error while the
  // merchant is looking at the screen. Individual calls can still pass a
  // per-request `timeout` override.
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});

// Attach JWT + persona on every request.
api.interceptors.request.use(async (config) => {
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  config.headers['X-Acting-As'] = _actingAs;
  // A request that already names its branch keeps it — the offline replay
  // must land each row where it was recorded, not in whichever branch is
  // selected when the connection comes back.
  if (_shopId && !config.headers['X-Shop-Id']) {
    config.headers['X-Shop-Id'] = _shopId;
  }
  return config;
});

// ─── Auth ──────────────────────────────────────────────────────────────────

export const authApi = {
  register: (body: { username: string; email?: string; phone?: string; password: string }) =>
    api.post('/auth/register', body).then((r) => r.data),

  login: (body: { emailOrPhone: string; password: string }) =>
    api.post('/auth/login', body).then((r) => r.data),

  restore: (body: { emailOrPhone: string; password: string }) =>
    api.post('/auth/restore', body).then((r) => r.data),

  me: () => api.get('/auth/me').then((r) => r.data),

  // Mini employee pairs with the one-time code shown to the employer at creation.
  pairMiniEmployee: (body: { username: string; pairingCode: string }) =>
    api.post('/auth/pair-mini-employee', body).then((r) => r.data),
};

export type PendingDeletionPayload = {
  pendingDeletion: true;
  deletedAt: string;
  expiresAt: string;
  message?: string;
};

// ─── Users ─────────────────────────────────────────────────────────────────

export const usersApi = {
  search: (q: string) =>
    api.get('/users/search', { params: { q } }).then((r) => r.data),
};

// ─── Expenses ──────────────────────────────────────────────────────────────

export const EXPENSE_CATEGORIES = [
  'TRANSPORT',
  'RENT',
  'UTILITIES',
  'COMMUNICATION',
  'STAFF',
  'PACKAGING',
  'MARKETING',
  'TAXES',
  'MAINTENANCE',
  'MEALS',
  'OTHER',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export type ExpenseCurrency = 'USD' | 'FC';
export type ExpensePeriod = 'today' | 'week' | 'month' | 'lastNDays' | 'all';

export interface Expense {
  id: string;
  ownerId: string;
  amount: string;
  currency: ExpenseCurrency;
  category: ExpenseCategory;
  description: string | null;
  usdToFcRateSnapshot: string | null;
  date: string;
  createdAt: string;
  updatedAt: string;
  amountUsd: string;
  actorId: string | null;
  actor?: { id: string; username: string } | null;
}

export interface ExpenseListResponse {
  data: Expense[];
  totals: {
    totalAmountUsd: string;
    byCategory: { category: ExpenseCategory; totalUsd: string; count: number }[];
    count: number;
  };
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface ExpenseListParams {
  period?: ExpensePeriod;
  days?: number;
  from?: string;
  to?: string;
  category?: ExpenseCategory;
  actorId?: string;
  page?: number;
  limit?: number;
}

/**
 * A full employee's spending ceiling for today: the employer-set percentage of
 * what the employee has sold today. All figures are USD strings; resets daily.
 */
export interface FullDailyAllowance {
  pct: string;
  soldUsd: string;
  allowanceUsd: string;
  spentUsd: string;
  remainingUsd: string;
}

export const expensesApi = {
  list: (params?: ExpenseListParams): Promise<ExpenseListResponse> =>
    api.get('/expenses', { params }).then((r) => r.data),

  // Full employees only (403 otherwise) — how much they may still spend today.
  allowance: (): Promise<FullDailyAllowance> =>
    api.get('/expenses/allowance').then((r) => r.data),

  create: (body: {
    amount: string;
    currency: ExpenseCurrency;
    category: ExpenseCategory;
    description?: string;
    date?: string;
    clientId?: string;
  },
  // Per-call overrides (offline sync uses a longer timeout for slow links).
  config?: RequestOverrides,
  ): Promise<Expense> => api.post('/expenses', body, config).then((r) => r.data),

  delete: (id: string): Promise<void> => api.delete(`/expenses/${id}`).then(() => undefined),
};

// ─── Account (self-service profile + deletion) ─────────────────────────────

export const accountApi = {
  updateProfile: (body: { name?: string | null; email?: string | null; phone?: string | null }) =>
    api.patch('/users/me', body).then((r) => r.data),

  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    api.patch('/users/me/password', body).then((r) => r.data),

  deleteAccount: (body: { password: string }) =>
    api
      .delete('/users/me', { data: body })
      .then((r) => r.data as { deletedAt: string; expiresAt: string }),
};

// ─── Inventory ─────────────────────────────────────────────────────────────

export interface ProductVariantSummary {
  variantId: string;
  label: string;
  unitCost: string;
  sellingPrice: string;
  piecesPerCarton: number;
  available: number;
  usdToFcRateSnapshot?: string | null;
}

export interface ProductSummary {
  productName: string;
  category: string | null;
  piecesPerCarton: number | null;
  latestCartonPrice: string | null;
  totalAvailable: number;
  sourceBreakdown: {
    personal: number;
    supplier: number;
    consignedIn: number;
    consignedOut: number;
  };
  latestSellingPrice: string;
  latestUnitCost: string;
  /** Locked FC/USD rate for a mini employee's consigned-in stock (null/absent
   *  for owner/full stock). The mini's app converts this product's prices at
   *  this rate instead of the live one. */
  usdToFcRateSnapshot?: string | null;
  /** Simple products only: the prices a restock reuses (null = none of my own stock, can't restock). */
  restockBase?: RestockBase | null;
  // Sized (carton-with-variants) products — absent on simple products.
  kind?: 'simple' | 'group';
  groupId?: string;
  cartonSellingPrice?: string | null;
  cartonsAvailable?: number;
  variants?: ProductVariantSummary[];
}

/** Sized (multi-size) products. */
export const productGroupsApi = {
  /** Add stock to sizes of one product, in one transaction, at the sizes' current prices. */
  addStock: (groupId: string, items: { variantId: string; quantity: number }[]) =>
    api.post(`/product-groups/${groupId}/stock`, { items }).then((r) => r.data),
};

export const inventoryApi = {
  listProducts: (): Promise<ProductSummary[]> =>
    api.get('/inventory/products').then((r) => r.data),

  list: (params?: { source?: string; supplierUserId?: string; category?: string; productName?: string; page?: number; limit?: number }) =>
    api.get('/inventory', { params }).then((r) => r.data),

  addPersonal: (body: {
    productName: string; unitCost: string; sellingPrice: string;
    quantity: number; category?: string; piecesPerCarton?: number;
  }) => api.post('/inventory/personal', body).then((r) => r.data),

  /** Restock existing products. Omit `priceChange` to keep the current prices (the server applies them). */
  restock: (body: {
    items: Array<{
      productName: string;
      quantity: number;
      priceChange?: {
        unitCost: string; sellingPrice: string; cartonPrice?: string;
        markupPercent?: number; taxPercent?: number; transportPercent?: number;
      };
    }>;
  }) => api.post('/inventory/restock', body).then((r) => r.data),

  receiveFromSupplier: (body: {
    supplierUserId: string; productName: string; unitCost: string;
    sellingPrice: string; quantity: number; category?: string; piecesPerCarton?: number;
  }) => api.post('/inventory/receive', body).then((r) => r.data),

  consignToDebtor: (body: {
    debtorUserId: string; productName: string;
    quantity: number; agreedUnitPrice: string; category?: string;
  }) => api.post('/inventory/consign', body).then((r) => r.data),

  // Mini employee raises the selling price on their own consigned-in stock (>= agreed price).
  updateMiniSellingPrice: (id: string, sellingPrice: string) =>
    api.patch(`/inventory/${id}/mini-selling-price`, { sellingPrice }).then((r) => r.data),

  // Mini employee sets the whole-carton selling price for a sized product.
  updateMiniCartonPrice: (groupId: string, cartonSellingPrice: string) =>
    api.patch('/inventory/mini-carton-price', { groupId, cartonSellingPrice }).then((r) => r.data),
};

// ─── Employments (mini-employee handshake) ───────────────────────────────────

export interface EmploymentSummary {
  id: string;
  employerId: string;
  employeeId: string;
  tier: 'FULL' | 'SALES_ONLY';
  /** Tier the employer has proposed changing this employment to, awaiting accept/reject. */
  pendingTier?: 'FULL' | 'SALES_ONLY' | null;
  status: 'PENDING' | 'ACTIVE' | 'REJECTED' | 'TERMINATION_REQUESTED' | 'TERMINATED';
  employer?: { id: string; username: string; name?: string | null };
  createdAt: string;
}

export const employmentsApi = {
  list: (params?: { role?: 'employer' | 'employee'; status?: string }): Promise<EmploymentSummary[]> =>
    api.get('/employments', { params }).then((r) => r.data),
  accept: (id: string) => api.patch(`/employments/${id}/accept`).then((r) => r.data),
  reject: (id: string) => api.patch(`/employments/${id}/reject`).then((r) => r.data),
  // Hiring/tier-management is dashboard-only — mobile only answers a proposal
  // about its own job.
  acceptTierChange: (id: string) => api.patch(`/employments/${id}/tier-change/accept`).then((r) => r.data),
  rejectTierChange: (id: string) => api.patch(`/employments/${id}/tier-change/reject`).then((r) => r.data),
};

// ─── Consignments (mini receives assigned products) ──────────────────────────

export interface ConsignmentItemSummary {
  id: string;
  productName: string;
  quantity: number;
  agreedUnitPrice: string;
  piecesPerCarton?: number | null;
  /** Sized products: the size (variant) + its group + label; null on simple products. */
  variantId?: string | null;
  groupId?: string | null;
  variantLabel?: string | null;
  /** The owner's quantity discount: the price before it, and the %. */
  originalUnitPrice?: string | null;
  quantityDiscountPct?: string | null;
}

export interface ConsignmentSummary {
  id: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  note: string | null;
  createdAt: string;
  supplier?: { id: string; username: string; name?: string | null };
  items: ConsignmentItemSummary[];
}

export const consignmentsApi = {
  incoming: (): Promise<ConsignmentSummary[]> =>
    api.get('/consignments/incoming').then((r) => r.data),
  /** Only deliveries still waiting for an answer — short however long the history is. */
  incomingPending: (): Promise<ConsignmentSummary[]> =>
    api.get('/consignments/incoming', { params: { status: 'PENDING' } }).then((r) => r.data),
  /** One page of incoming consignments, newest first. */
  incomingPage: (
    page: number,
    limit: number,
  ): Promise<{ data: ConsignmentSummary[]; pagination: { total: number } }> =>
    api.get('/consignments/incoming', { params: { page, limit } }).then((r) => r.data),
  confirm: (id: string) => api.patch(`/consignments/${id}/confirm`).then((r) => r.data),
  reject: (id: string) => api.patch(`/consignments/${id}/reject`).then((r) => r.data),
};

// ─── Mini-employee settlements (cash + returns handover) ─────────────────────

export interface MiniSettlementSummary {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  cashAmount: string;
  /** FC value of the sold cash at the batches' locked rates; null for
   *  pre-snapshot handovers (fall back to converting cashAmount at live rate). */
  cashAmountFc?: string | null;
  note: string | null;
  createdAt: string;
  approvedAt: string | null;
  /** Employer receiving the handover — present on outgoing rows. */
  owner?: { id: string; username: string; name?: string | null };
  /** Snapshot of products sold this cycle, for the printable receipt. Null on
   *  handovers created before this feature. */
  soldLines?: MiniSettlementSoldLine[] | null;
  /** Snapshot of sales rejected during this cycle. Null when there were none. */
  rejectedLines?: MiniSettlementRejectedLine[] | null;
  /** Expenses the mini claimed on this handover — deducted from the sold cash
   *  and booked on the owner's books when approved. */
  expenses?: { category: string; description: string | null; amount: string }[];
  /** Unsold lines being returned to the owner. */
  /** What this handover's expense % applied to: PROFIT (expenses from the mini's
   *  markup, full cash handed over) or SOLD (older: expenses netted the cash). */
  expenseAllowanceBasis?: 'SOLD' | 'PROFIT';
  items: {
    id: string;
    productName: string;
    quantity: number;
    agreedUnitPrice: string;
    variantLabel?: string | null;
  }[];
}

export interface MiniSettlementSoldLine {
  productName: string;
  variantLabel: string | null;
  qtySold: number;
  piecesPerCarton: number | null;
  /** FC owed to the owner for these units — the cash contribution. */
  agreedValueFc: string;
  /** The mini's markup on these units, FC. */
  profitFc: string;
}

/** A sale voided during the cycle a handover settles, snapshotted on it. */
export interface MiniSettlementRejectedLine {
  productName: string;
  variantLabel: string | null;
  qtySold: number;
  agreedValueFc: string;
  rejectedAt: string;
  reason: string | null;
}

export const miniSettlementsApi = {
  create: (body: {
    cashAmount?: string;
    cashAmountFc?: string;
    returns?: { productName: string; quantity: number; variantId?: string }[];
    note?: string;
  }) => api.post('/mini-settlements', body).then((r) => r.data),
  outgoing: (): Promise<MiniSettlementSummary[]> =>
    api.get('/mini-settlements/outgoing').then((r) => r.data),
  myBalance: (): Promise<{ outstanding: string }> =>
    api.get('/mini-settlements/my-balance').then((r) => r.data),
  stats: (period: MiniStatsPeriod = 'since_handover'): Promise<MiniStats> =>
    api.get('/mini-settlements/stats', { params: { period } }).then((r) => r.data),
  handoverPreview: (): Promise<HandoverPreview> =>
    api.get('/mini-settlements/handover-preview').then((r) => r.data),
  createExpense: (
    body: {
      amount: string; // FC
      category: string;
      description?: string;
      clientId?: string;
    },
    // Per-call overrides (offline sync uses a longer timeout for slow links).
    config?: RequestOverrides,
  ): Promise<MiniExpenseSummary> =>
    api.post('/mini-settlements/expenses', body, config).then((r) => r.data),
  listExpenses: (): Promise<MiniExpenseSummary[]> =>
    api.get('/mini-settlements/expenses').then((r) => r.data),
  // Full history — pending AND already-handed-over expenses.
  listAllExpenses: (): Promise<MiniExpenseSummary[]> =>
    api.get('/mini-settlements/expenses', { params: { scope: 'all' } }).then((r) => r.data),
  deleteExpense: (id: string): Promise<void> =>
    api.delete(`/mini-settlements/expenses/${id}`).then((r) => r.data),
  /** How much of my sales I may still spend on expenses this round. */
  expenseAllowance: (): Promise<MiniExpenseAllowance> =>
    api.get('/mini-settlements/expense-allowance').then((r) => r.data),
  /** Who is out with the goods I'm holding. Read-only — the employer maintains
   *  this list on the dashboard. */
  myTeam: (): Promise<ActiveTeamMember[]> =>
    api.get('/mini-settlements/team').then((r) => r.data),
};

/**
 * The employer caps expenses at a share of what the mini has SOLD this round, so
 * the budget grows as they sell. All figures FC. The cap always applies.
 */
export interface MiniExpenseAllowance {
  /** Share of the mini's PROFIT they may spend — 30% by default, set by the employer. */
  pct: string;
  /** What `pct` applies to (older servers omit it: then it was a share of sales). */
  basis?: 'PROFIT';
  soldFc: string;
  /** The mini's profit this cycle (sold above the agreed price), FC. */
  profitFc?: string;
  allowanceFc: string;
  spentFc: string;
  remainingFc: string;
}

export interface ActiveTeamMember {
  id: string;
  name: string;
  phone: string | null;
  /** SELF — the mini themself (always first); GIVE — came in with a
   *  consignment; MANUAL — added by the employer. */
  source: 'SELF' | 'GIVE' | 'MANUAL';
}

export interface MiniExpenseSummary {
  id: string;
  amount: string; // FC
  category: string;
  description: string | null;
  /** null while pending; set once a handover has claimed it. */
  settlementId: string | null;
  createdAt: string;
}

export type MiniStatsPeriod = 'since_handover' | 'today' | 'week' | 'month' | 'all';

export interface MiniStats {
  period: MiniStatsPeriod;
  windowStart: string | null;
  windowEnd: string | null;
  lastHandoverAt: string | null;
  /** Agreed value of consigned-in goods accepted in the window (USD). */
  iOwe: string;
  /** Gross owed for goods sold in the window (USD). */
  cashForSold: string;
  /** The mini's markup on the sold goods (USD). */
  profitMade: string;
  /** FC-native versions, each row at its consignment's locked rate — what the
   *  mini's app displays so a rate change never moves them. */
  iOweFc: string;
  cashForSoldFc: string;
  profitMadeFc: string;
  /** Pending expenses in the window (FC) — paid from the mini's profit. */
  expensesFc: string;
  /** false on current servers: expenses no longer reduce the cash to hand over. */
  expensesDeducted?: boolean;
  /** profitMadeFc − expensesFc. */
  profitKeptFc?: string;
  soldUnits: number;
}

export interface HandoverPreview {
  sold: {
    productName: string;
    variantId: string | null;
    variantLabel: string | null;
    qtySold: number;
    piecesPerCarton: number | null;
    revenue: string;
    agreedValue: string;
    profit: string;
    agreedValueFc: string; // FC at the sale's locked rate
    profitFc: string; // FC at the sale's locked rate
  }[];
  returns: {
    productName: string;
    variantId: string | null;
    variantLabel: string | null;
    quantity: number;
    piecesPerCarton: number | null;
  }[];
  cashForSold: string; // USD
  profitMade: string; // USD
  cashForSoldFc: string; // FC (each sale at its locked rate) — what the app shows
  profitMadeFc: string; // FC
  expensesFc: string; // FC — paid from the mini's profit
  /** false on current servers: expenses no longer reduce the cash to hand over. */
  expensesDeducted?: boolean;
  /** profitMadeFc − expensesFc. */
  profitKeptFc?: string;
  expenses: { category: string; description: string | null; amount: string }[]; // amount FC
  /**
   * Sales voided as mistakes during this cycle. They owe nothing — their pieces
   * are back on the shelf and already counted in `returns` — but the employer
   * sees the correction on the handover report instead of an unexplained gap.
   */
  rejected: {
    productName: string;
    variantId: string | null;
    variantLabel: string | null;
    qtySold: number;
    agreedValueFc: string;
    rejectedAt: string;
    reason: string | null;
  }[];
}

export const MINI_EXPENSE_CATEGORIES = [
  'TRANSPORT', 'MEALS', 'COMMUNICATION', 'PACKAGING', 'OTHER',
] as const;

// ─── Sales ─────────────────────────────────────────────────────────────────

export const salesApi = {
  record: (
    body: {
      productName: string;
      /** Pieces sold — required for a simple or single-size sale; omitted for a
       *  whole-carton sale (use cartonQty). */
      qtySold?: number;
      salePrice: string;
      /** FC price the customer paid — sent by minis so each deducted lot books
       *  at its own locked consignment rate. */
      salePriceFc?: string;
      /** Sell one size of a sized product (stock looked up by size). */
      variantId?: string;
      /** Sell whole cartons of a sized product at the group carton price. */
      carton?: boolean;
      groupId?: string;
      cartonQty?: number;
      confirmedOverride?: boolean;
      discountReason?: string;
      /** Pre-discount unit price (USD) to store on the row — sent when a
       *  quantity ("group of prices") discount was applied. */
      originalUnitPrice?: string;
      clientName?: string;
      clientPhone?: string;
      receiptId?: string;
      // Idempotency key — the offline queue sends the same value on every
      // retry so a sale committed during a dropped connection is never
      // duplicated server-side.
      clientSaleId?: string;
    },
    // Per-call overrides (offline sync uses a longer timeout for slow links).
    config?: RequestOverrides,
  ) => api.post('/sales', body, config).then((r) => r.data),

  list: (params?: {
    productName?: string;
    dateFrom?: string;
    dateTo?: string;
    period?: string;
    page?: number;
    limit?: number;
    clientQuery?: string;
    /** Live sales (default), the ones rejected as mistakes, or both. */
    status?: 'active' | 'rejected' | 'all';
  }) => api.get('/sales', { params }).then((r) => r.data),

  topProducts: (params?: { rankBy?: 'qty' | 'revenue' | 'profit'; period?: string; dateFrom?: string; dateTo?: string }) =>
    api.get('/sales/top-products', { params }).then((r) => r.data),

  /** Fetch every sale row sharing a receiptId — used to reconstruct a multi-item original receipt. */
  byReceipt: (receiptId: string, config?: RequestOverrides) =>
    api.get(`/sales/by-receipt/${encodeURIComponent(receiptId)}`, config).then((r) => r.data),

  /** Attach (or update) buyer name + phone on a sale. Propagates across the whole receipt when receiptId is set. */
  updateClient: (saleId: string, body: { clientName?: string; clientPhone?: string }) =>
    api.patch(`/sales/${saleId}/client`, body).then((r) => r.data),

  /**
   * Reject a sale recorded by mistake. The row is kept (listed under
   * `status: 'rejected'`), its quantity goes back on the shelf, and it leaves
   * every money figure. Idempotent server-side, which is what lets the offline
   * queue replay it safely.
   */
  reject: (
    saleId: string,
    body?: { reason?: string },
    config?: RequestOverrides,
  ) => api.post(`/sales/${saleId}/reject`, body ?? {}, config).then((r) => r.data),

  /** Sales history, one row per receipt. `q` matches product, client name/phone or receipt number. */
  receipts: (params?: {
    period?: string;
    page?: number;
    limit?: number;
    q?: string;
    status?: 'active' | 'rejected' | 'all';
  }): Promise<ReceiptsPage> => api.get('/sales/receipts', { params }).then((r) => r.data),

  /** Every line of one receipt (live and voided), for the receipt sheet. */
  receipt: (receiptId: string) =>
    api.get(`/sales/receipts/${encodeURIComponent(receiptId)}`).then((r) => r.data),

  /** Reject a whole receipt in one transaction (idempotent — safe to replay). */
  rejectReceipt: (receiptId: string, body?: { reason?: string }, config?: RequestOverrides) =>
    api.post(`/sales/receipts/${encodeURIComponent(receiptId)}/reject`, body ?? {}, config).then((r) => r.data),
};

/** One receipt in the sales list. Money is USD (strings), like sale rows. */
export interface ReceiptSummary {
  receiptId: string;
  shopId: string;
  /** What was bought, e.g. "oil, rice · large". */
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

export interface ReceiptsPage {
  [k: string]: unknown;
  data: ReceiptSummary[];
  total: number;
  totals?: { revenue: string; profit: string };
}

// ─── Payments ──────────────────────────────────────────────────────────────

export const paymentsApi = {
  paySupplier: (body: { supplierUserId: string; amount: string; note?: string }) =>
    api.post('/payments/to-supplier', body).then((r) => r.data),
};

// ─── Currency ──────────────────────────────────────────────────────────────

export const currencyApi = {
  getRate: () =>
    api
      .get('/currency/rate')
      .then(
        (r) =>
          r.data as {
            usdToFcRate: string;
            sellingRate?: string | null;
            updatedAt: string;
          },
      ),
};

// ─── Quantity discounts ("group of prices") ──────────────────────────────────

export interface QuantityDiscountConfig {
  enabled: boolean;
  halfDozenPercent: string;
  dozenPercent: string;
  cartonPercent: string;
  updatedAt: string | null;
}

export const quantityDiscountsApi = {
  get: (): Promise<QuantityDiscountConfig> =>
    api.get('/quantity-discounts').then((r) => r.data),
};

// ─── Salary Payments ───────────────────────────────────────────────────────

export type SalaryPaymentStatus =
  | 'PENDING_CONFIRMATION'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'CANCELLED';

export interface SalaryPaymentParty {
  id: string;
  username: string;
}

export interface SalaryEmployment {
  id: string;
  monthlyPay: string | null;
  payrollActive: boolean;
  status: string;
  tier: string;
}

export interface SalaryPayment {
  id: string;
  employmentId: string;
  employerId: string;
  employer?: SalaryPaymentParty;
  employeeId: string;
  employee?: SalaryPaymentParty;
  employment?: SalaryEmployment;
  amount: string;
  periodMonth: string;
  status: SalaryPaymentStatus;
  /** MONTHLY pay against the period target, or a mini's handover COMMISSION. */
  kind: 'MONTHLY' | 'COMMISSION';
  note: string | null;
  rejectionReason: string | null;
  paidAt: string;
  confirmedAt: string | null;
  rejectedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CommissionSummary {
  pct: string | null;
  earned: string;
  paidConfirmed: string;
  pendingConfirmation: string;
  remaining: string;
}

export interface SalarySummary {
  employmentId: string;
  periodMonth: string;
  monthlyPay: string | null;
  paidConfirmed: string;
  pendingConfirmation: string;
  rejected: string;
  balanceRemaining: string | null;
  paymentCount: number;
  /** Mini-employee handover commission; null when never in play for this employment. */
  commission: CommissionSummary | null;
}

export const salaryPaymentsApi = {
  pending: (): Promise<SalaryPayment[]> =>
    api.get('/salary-payments/pending').then((r) => r.data),
  myHistory: (): Promise<SalaryPayment[]> =>
    api.get('/salary-payments', { params: { role: 'employee' } }).then((r) => r.data),
  summary: (employmentId: string, periodMonth?: string): Promise<SalarySummary> =>
    api
      .get('/salary-payments/summary', { params: { employmentId, periodMonth } })
      .then((r) => r.data),
  confirm: (id: string): Promise<SalaryPayment> =>
    api.patch(`/salary-payments/${id}/confirm`).then((r) => r.data),
  reject: (id: string, reason?: string): Promise<SalaryPayment> =>
    api.patch(`/salary-payments/${id}/reject`, { reason }).then((r) => r.data),
};

// ─── Dashboard ─────────────────────────────────────────────────────────────

export interface CashPosition {
  totalExpenses: string;
  totalExpensesAtBuyingRate: string;
  availableBusinessCash: string;
  availableProfitCash: string;
}

/**
 * Composite payload from GET /dashboard/home. The per-part shapes stay `unknown`
 * where the screen already casts them locally — this type exists to name the
 * envelope, not to re-declare shapes the screens already own.
 */
export interface DashboardSummary {
  totalIOwe: string;
  totalOwedToMe: string;
  netPosition: string;
  totalProfitAllTime: string;
  totalPurchaseValue: string;
  totalSellingValue: string;
}

export interface DashboardHome {
  summary: DashboardSummary;
  /** Shape is cast at the render site, which already owns it. */
  suppliers: unknown[];
  alerts: unknown[];
  cashPosition: CashPosition;
  pendingSalaryCount: number;
  /** Σ of pending payslips, 4dp string — the only figure the screen renders. */
  pendingSalaryTotal: string;
}

export const dashboardApi = {
  /**
   * One request for the whole home screen, replacing five (summary, suppliers,
   * alerts, cash-position, pending-salary). On a 2G link that removes four
   * round-trips from the first screen a merchant opens. Owner/full-employee
   * only — minis 403 here and use their own MiniHomeStats instead.
   */
  home: (): Promise<DashboardHome> => api.get('/dashboard/home').then((r) => r.data),
  summary: () => api.get('/dashboard').then((r) => r.data),
  suppliers: () => api.get('/dashboard/suppliers').then((r) => r.data),
  supplierDetail: (id: string) => api.get(`/dashboard/suppliers/${id}`).then((r) => r.data),
  profitByProduct: () => api.get('/dashboard/profit-by-product').then((r) => r.data),
  profitBySource: () => api.get('/dashboard/profit-by-source').then((r) => r.data),
  alerts: () => api.get('/dashboard/alerts').then((r) => r.data),
  cashPosition: (): Promise<CashPosition> => api.get('/dashboard/cash-position').then((r) => r.data),
  profitSummary: (params?: {
    period?: 'today' | 'week' | 'month' | 'all' | 'custom';
    actorId?: string; // 'self' or a UUID
    dateFrom?: string;
    dateTo?: string;
  }): Promise<DashboardProfitSummary> =>
    api.get('/dashboard/profit-summary', { params }).then((r) => r.data),
};

export interface DashboardProfitSummary {
  period: string;
  dateFrom: string | null;
  dateTo: string | null;
  salesCount: number;
  totalQtySold: number;
  totalRevenue: string;
  totalCost: string;
  salesProfit: string;
  externalProfit: string;
  totalProfit: string;
}

// ─── App version ───────────────────────────────────────────────────────────

export interface AppVersionInfo {
  platform: 'android' | 'ios';
  latestVersion: string;
  minSupportedVersion: string;
  /** Newest versionCode on the store, when the server knows one. */
  latestBuild: number | null;
  storeUrl: string | null;
  releaseNotes: { en: string; fr: string } | null;
  updateAvailable: boolean;
  updateRequired: boolean;
}

export const appVersionApi = {
  /**
   * Public endpoint — no token needed, which is the point: an install too old
   * to sign in still has to learn that it must update. The server does the
   * comparison so the rule can be changed without shipping a build.
   */
  check: (
    platform: 'android' | 'ios',
    version: string,
    build: number | null,
  ): Promise<AppVersionInfo> =>
    api
      .get('/app-version', {
        // `build` is omitted rather than sent as null when unknown — the server
        // then judges on the version name alone.
        params: { platform, version, ...(build !== null ? { build } : {}) },
        timeout: 15_000,
      })
      .then((r) => r.data),
};

// ─── Shop custody (the custodian's own view) ──────────────────────────────────

export interface CustodyVolumeLine {
  productName: string;
  variantId: string | null;
  variantLabel: string | null;
  quantityRemaining: number;
  unitCost: string;
  sellingPrice: string;
  piecesPerCarton: number | null;
  entryIds: string[];
}

export interface CustodyOverview {
  custody: { id: string; openedAt: string; note: string | null };
  lines: CustodyVolumeLine[];
  totalUnits: number;
  pendingSaleCount: number;
  pendingIssueCount: number;
  teamSize: number;
}

export interface CustodyIssueSummary {
  id: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  isOpeningSweep: boolean;
  note: string | null;
  createdAt: string;
  items: { id: string; productName: string; quantity: number; variantLabel: string | null }[];
}

export interface CustodyPendingSale {
  id: string;
  productName: string;
  variantLabel: string | null;
  qtySold: number;
  salePrice: string;
  date: string;
  actor?: { id: string; name: string | null; username: string } | null;
}

export interface CustodyHandoverPreview {
  custodyId: string;
  periodStart: string;
  periodEnd: string;
  soldLines: {
    productName: string;
    variantLabel: string | null;
    qtySold: number;
    piecesPerCarton: number | null;
    valueFc: string;
    profitFc: string;
  }[];
  rejectedLines: { productName: string; qtySold: number; valueFc: string }[];
  miniRollupLines: { miniId: string; miniName: string; cashFc: string; returnedUnits: number }[];
  pendingMiniHandovers: { miniId: string; miniName: string; settlementId: string }[];
  salesFc: string;
  miniRollupCashFc: string;
  expensesFc: string;
  /** Branch-transfer cash the custodian moved in the period (FC). */
  branchPaidOutFc: string;
  branchReceivedFc: string;
  cashExpectedFc: string;
  unattestedSaleCount: number;
  holding: {
    inventoryEntryId: string;
    productName: string;
    variantLabel: string | null;
    quantityRemaining: number;
    unitCost: string;
    piecesPerCarton: number | null;
  }[];
}

export const custodyApi = {
  mine: (): Promise<CustodyOverview | null> =>
    api.get('/custody/mine').then((r) => r.data),
  myIssues: (): Promise<CustodyIssueSummary[]> =>
    api.get('/custody/mine/issues').then((r) => r.data),
  acceptIssue: (id: string): Promise<CustodyIssueSummary> =>
    api.patch(`/custody/issues/${id}/accept`).then((r) => r.data),
  rejectIssue: (id: string, reason?: string): Promise<CustodyIssueSummary> =>
    api.patch(`/custody/issues/${id}/reject`, { reason }).then((r) => r.data),

  pendingSales: (): Promise<CustodyPendingSale[]> =>
    api.get('/custody/mine/pending-sales').then((r) => r.data),
  /**
   * `expectedCount` is what makes "approve all" honest: the server refuses with
   * 409 if the queue grew since this screen rendered, rather than sweeping in
   * lines the custodian never saw.
   */
  approveSales: (body: {
    saleIds: string[];
    expectedCount: number;
    reviewed: true;
  }): Promise<{ approved: number }> =>
    api.post('/custody/mine/approve-sales', body).then((r) => r.data),

  handoverPreview: (): Promise<CustodyHandoverPreview | null> =>
    api.get('/custody/mine/handover-preview').then((r) => r.data),
  // No `items` any more — a handover always hands back everything currently
  // held (the API computes it), which is what lets approval end the custody.
  submitHandover: (body: { cashDeclaredFc: string; note?: string }): Promise<{ id: string }> =>
    api.post('/custody/handovers', body).then((r) => r.data),
};

// ─── Branch transfers (same business, branch A → branch B) ────────────────────
// Online only by design: nothing here goes through the offline queue.
// Mirrors apps/dashboard/lib/api.ts.

export type BranchTransferStatus = 'IN_TRANSIT' | 'RECEIVED' | 'REJECTED' | 'CANCELLED';
export type BranchPaymentStatus = 'PENDING' | 'CONFIRMED' | 'REJECTED';

interface BranchShopRef {
  id: string;
  name: string;
}

interface BranchPersonRef {
  id: string;
  username: string;
  name?: string | null;
}

export interface BranchDestination {
  shopId: string;
  name: string;
  isDefault: boolean;
}

/** Last price a product was given to a branch at — the default for the next send. */
export interface BranchGivenPrice {
  productName: string;
  /** USD per piece. */
  unitPrice: string;
  updatedAt: string;
}

export interface BranchTransferItem {
  id: string;
  productName: string;
  quantity: number;
  unitCost: string;
  /** Price per piece the receiving branch owes. Null on transfers sent before given prices. */
  givenPrice?: string | null;
  /** Given price before the owner's quantity discount (null when none). */
  originalGivenPrice?: string | null;
  quantityDiscountPct?: string | null;
  variantId: string | null;
  variantLabel: string | null;
  /** Pieces per carton for this line (null when the product has no carton size). */
  piecesPerCarton?: number | null;
}

export interface BranchTransfer {
  id: string;
  fromShopId: string;
  toShopId: string;
  fromShop: BranchShopRef;
  toShop: BranchShopRef;
  status: BranchTransferStatus;
  sentBy: BranchPersonRef | null;
  answeredBy: BranchPersonRef | null;
  /** USD, 4dp — what the receiver owes once received. */
  totalValue: string;
  note: string | null;
  rejectionReason: string | null;
  sentAt: string;
  answeredAt: string | null;
  items: BranchTransferItem[];
}

export interface BranchBalance {
  id: string;
  creditorShopId: string;
  debtorShopId: string;
  creditorShop: BranchShopRef;
  debtorShop: BranchShopRef;
  totalGiven: string;
  totalPaid: string;
  outstanding: string;
}

export interface BranchPayment {
  id: string;
  fromShopId: string;
  toShopId: string;
  fromShop: BranchShopRef;
  toShop: BranchShopRef;
  amount: string;
  currency: 'USD' | 'FC';
  amountUsd: string;
  status: BranchPaymentStatus;
  paidBy: BranchPersonRef | null;
  createdAt: string;
}

export const branchTransfersApi = {
  destinations: (): Promise<BranchDestination[]> =>
    api.get('/branch-transfers/destinations').then((r) => r.data),
  list: (direction: 'incoming' | 'outgoing'): Promise<BranchTransfer[]> =>
    api.get('/branch-transfers', { params: { direction } }).then((r) => r.data),
  listPage: (
    direction: 'incoming' | 'outgoing',
    page: number,
    limit: number,
  ): Promise<{ data: BranchTransfer[]; pagination: { total: number } }> =>
    api.get('/branch-transfers', { params: { direction, page, limit } }).then((r) => r.data),
  send: (body: {
    toShopId: string;
    items: { productName: string; quantity: number; variantId?: string; givenPrice?: string }[];
    note?: string;
  }): Promise<BranchTransfer> => api.post('/branch-transfers', body).then((r) => r.data),
  givenPrices: (toShopId: string): Promise<BranchGivenPrice[]> =>
    api.get('/branch-transfers/given-prices', { params: { toShopId } }).then((r) => r.data),
  receive: (id: string): Promise<BranchTransfer> =>
    api.patch(`/branch-transfers/${id}/receive`).then((r) => r.data),
  reject: (id: string, reason: string): Promise<BranchTransfer> =>
    api.patch(`/branch-transfers/${id}/reject`, { reason }).then((r) => r.data),
  cancel: (id: string): Promise<BranchTransfer> =>
    api.patch(`/branch-transfers/${id}/cancel`).then((r) => r.data),
  balances: (): Promise<BranchBalance[]> =>
    api.get('/branch-transfers/balances').then((r) => r.data),
  payments: (): Promise<BranchPayment[]> =>
    api.get('/branch-transfers/payments').then((r) => r.data),
  pay: (body: { toShopId: string; amount: string; currency: 'USD' | 'FC'; note?: string }): Promise<BranchPayment> =>
    api.post('/branch-transfers/payments', body).then((r) => r.data),
  confirmPayment: (id: string): Promise<BranchPayment> =>
    api.patch(`/branch-transfers/payments/${id}/confirm`).then((r) => r.data),
  rejectPayment: (id: string): Promise<BranchPayment> =>
    api.patch(`/branch-transfers/payments/${id}/reject`).then((r) => r.data),
};
