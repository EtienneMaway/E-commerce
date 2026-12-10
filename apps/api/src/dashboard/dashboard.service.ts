import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, MoreThanOrEqual, Not, Repository } from 'typeorm';
import Decimal from 'decimal.js';
import {
  BranchPaymentStatus,
  ConsignmentRequest,
  ConsignmentStatus,
  DebtorCredit,
  Expense,
  ExpenseCurrency,
  ExternalContact,
  ExternalContactRole,
  ExternalTransaction,
  ExternalTransactionType,
  InventoryEntry,
  InventorySource,
  Payment,
  PaymentDirection,
  PaymentStatus,
  SaleTransaction,
  Shop,
  SupplierDebt,
  User,
  Withdrawal,
} from '../entities';
import { LOW_STOCK_THRESHOLD, OVERDUE_DAYS } from '../common/constants';
import { ConsignmentsService } from '../consignments/consignments.service';
import { CurrencyService } from '../currency/currency.service';
import { SalesService } from '../sales/sales.service';
import { SalaryPaymentsService } from '../salary-payments/salary-payments.service';
import { SalesSummaryFilterDto } from '../sales/dto/sales-filter.dto';
import type { ActorContext } from '../common/types/actor-context';
import { holderCond, holderScope, readScope } from '../common/shop-scope';
import { applyActorCondToQb, resolveActorFilter } from '../common/actor-filter';
import { BranchTransfersService } from '../branch-transfers/branch-transfers.service';
import { profitInTill, segmentIndex } from './profit-in-till';

export interface DashboardSummary {
  totalIOwe: string;
  totalOwedToMe: string;
  netPosition: string;
  totalProfitAllTime: string;
  totalPurchaseValue: string;
  totalSellingValue: string;
}

export interface SupplierListItem {
  supplierUserId: string;
  supplierUsername: string;
  outstandingBalance: string;
  totalCreditReceived: string;
  totalPaid: string;
  createdAt: Date;
}

export interface SupplierDetailView {
  supplierUserId: string;
  supplierUsername: string;
  supplierEmail: string | null;
  supplierPhone: string | null;
  debt: SupplierDebt;
  productsReceived: InventoryEntry[];
  totalValueSold: string;
  payments: Payment[];
}

export interface DebtorListItem {
  debtorUserId: string;
  debtorUsername: string;
  outstandingBalance: string;
  totalCreditGiven: string;
  totalReceived: string;
  createdAt: Date;
}

export interface DebtorDetailView {
  debtorUserId: string;
  debtorUsername: string;
  debtorEmail: string | null;
  debtorPhone: string | null;
  credit: DebtorCredit;
  productsConsigned: InventoryEntry[];
  payments: Payment[];   // all statuses (PENDING + APPROVED), unified view
}

export interface ProfitByProduct {
  productName: string;
  totalProfit: string;
  totalQtySold: number;
}

export interface AlertItem {
  type:
    | 'overdue_debtor'
    | 'low_stock'
    | 'pending_consignment'
    | 'inverted_exchange_rates'
    | 'amended_sale'
    | 'incoming_branch_transfer'
    | 'pending_branch_payment';
  // overdue_debtor fields
  debtorUserId?: string;
  debtorUsername?: string;
  outstandingBalance?: string;
  daysSinceActivity?: number;
  // low_stock fields
  productName?: string;
  quantityRemaining?: number;
  source?: string;
  // pending_consignment fields
  pendingCount?: number;
  // inverted_exchange_rates fields — system selling rate (usdToFcRate) is below the Current Market Rate
  systemSellingRate?: string;
  buyingRate?: string;
  // amended_sale fields — an employee corrected one of today's sales
  amendedCount?: number;
  // incoming_branch_transfer / pending_branch_payment — waiting on this branch
  transferCount?: number;
}

export interface ProfitBySource {
  source: string;
  supplierUserId: string | null;
  supplierUsername: string | null;
  totalProfit: string;
}

/** Composite payload for the mobile home screen — see getHome(). */
export interface DashboardHome {
  summary: DashboardSummary;
  suppliers: SupplierListItem[];
  alerts: AlertItem[];
  cashPosition: CashPosition;
  /** Payslips awaiting this actor's confirmation. */
  pendingSalaryCount: number;
  /** Σ of those payslips, 4dp string — all the client rendered. */
  pendingSalaryTotal: string;
}

export interface CashPosition {
  // Accrual view — used to guard spending against earned profit
  totalIncome: string;              // Gross revenue across all streams (USD, accrual)
  totalCogs: string;                // Cost of goods sold (USD)
  totalProfit: string;              // totalIncome − totalCogs (USD)
  totalExpenses: string;            // Sum of all expenses converted to USD at the System Rate (ledger)
  totalExpensesAtBuyingRate: string;// Same sum but converted at the Current Market Rate — for display only
  availableProfitCash: string;      // Profit still inside the till (see profitStillInTill), capped by availableBusinessCash; negative = over-spent
  // Cash-basis view — actual money that has arrived
  totalCashReceived: string;        // direct sales + debtor payments + external PAYMENT_IN
  totalWithdrawn: string;           // Cumulative withdrawals (USD)
  availableBusinessCash: string;    // totalCashReceived + branchIn − branchOut − totalExpenses − totalWithdrawn
  breakdown: {
    directSalesRevenue: string;         // Accrual
    consignmentRevenue: string;         // Accrual at ACCEPTED
    externalProductOutRevenue: string;  // Accrual at PRODUCT_OUT
    directSalesCash: string;
    debtorPaymentsCash: string;
    externalPaymentInCash: string;
    /**
     * Confirmed branch-transfer payments into / out of this branch (USD). Cash
     * moving between two branches of one business: never profit, never an
     * expense. Both are zero under "All branches", where they cancel out.
     */
    branchPaymentsInCash: string;
    branchPaymentsOutCash: string;
  };
}

/**
 * Period-scoped profit for the dashboard's "today's / this range's profit"
 * cards. Unlike the sales-only `SalesProfitSummary`, this folds external-contact
 * profit into the headline: `totalProfit = salesProfit + externalProfit`.
 *
 * External-contact profit is realized on PAYMENT_IN (stored on the row) and is
 * bounded here by the same resolved window (via `createdAt`), so cash collected
 * today counts in today's profit. Consignment profit is NOT included — it is
 * realized as a derived aggregate (see computeConsignmentProfits) with no
 * per-date record, so it can't be date-scoped without separate work.
 */
export interface DashboardProfitSummary {
  period: string;
  dateFrom: string | null; // ISO; null when unbounded ("all")
  dateTo: string | null;
  salesCount: number; // direct-sale rows in range
  totalQtySold: number; // direct-sale qty in range
  totalRevenue: string; // Σ salePrice × qty — direct sales only
  totalCost: string; // Σ unitCost × qty — direct sales only (COGS)
  salesProfit: string; // direct-sales profit in range
  externalProfit: string; // external PAYMENT_IN profit realized in range
  branchProfit: string; // given-price margin realized as other branches paid this one, in range
  totalProfit: string; // salesProfit + externalProfit + branchProfit
}

/**
 * One branch's headline figures, for the "All branches" rollup. Computed by
 * running the single-branch queries once per shop, so each row is exactly what
 * the owner would see after switching to that branch.
 */
export interface ShopBreakdownRow {
  shopId: string;
  shopName: string;
  isArchived: boolean;
  salesCount: number;
  totalRevenue: string;
  totalProfit: string;
  availableBusinessCash: string;
}

@Injectable()
export class DashboardService {
  constructor(
    @InjectRepository(SupplierDebt)
    private readonly supplierDebtRepo: Repository<SupplierDebt>,
    @InjectRepository(DebtorCredit)
    private readonly debtorCreditRepo: Repository<DebtorCredit>,
    @InjectRepository(SaleTransaction)
    private readonly saleRepo: Repository<SaleTransaction>,
    @InjectRepository(InventoryEntry)
    private readonly entryRepo: Repository<InventoryEntry>,
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    @InjectRepository(ConsignmentRequest)
    private readonly consignmentRequestRepo: Repository<ConsignmentRequest>,
    @InjectRepository(ExternalContact)
    private readonly externalContactRepo: Repository<ExternalContact>,
    @InjectRepository(ExternalTransaction)
    private readonly externalTxRepo: Repository<ExternalTransaction>,
    @InjectRepository(Expense)
    private readonly expenseRepo: Repository<Expense>,
    @InjectRepository(Withdrawal)
    private readonly withdrawalRepo: Repository<Withdrawal>,
    private readonly consignmentsService: ConsignmentsService,
    private readonly currencyService: CurrencyService,
    private readonly salesService: SalesService,
    private readonly salaryPaymentsService: SalaryPaymentsService,
    private readonly branchTransfers: BranchTransfersService,
  ) {}

  /**
   * Everything the mobile home screen needs, in ONE request.
   *
   * That screen previously issued five independent calls (summary, suppliers,
   * alerts, cash-position, pending-salary). On a 2G link each costs a full
   * round-trip plus auth plus its own query work — and several of them scan the
   * same tables in the same second. Folding them into one response removes four
   * round-trips from the screen users open first.
   *
   * The parts still run in parallel server-side, so this is never slower than
   * the slowest individual call.
   */
  async getHome(ctx: ActorContext): Promise<DashboardHome> {
    const ownerId = ctx.effectiveOwnerId;
    const [summary, suppliers, alerts, cashPosition, pendingSalary] =
      await Promise.all([
        this.getSummary(ctx),
        this.getSuppliers(ctx),
        this.getAlerts(ctx),
        this.getCashPosition(ctx),
        // Salary confirmations belong to the ACTOR, not the books being viewed:
        // an employee sees their own pending payslips regardless of persona.
        this.salaryPaymentsService.pendingForEmployee(ctx.actorId),
      ]);

    // The client only ever rendered a count and a total from the payslip rows
    // (it reduced the array itself), so send those instead of the full objects.
    const pendingSalaryTotal = pendingSalary
      .reduce((sum, p) => sum.plus(new Decimal(p.amount)), new Decimal(0))
      .toFixed(4);

    return {
      summary,
      suppliers,
      alerts,
      cashPosition,
      pendingSalaryCount: pendingSalary.length,
      pendingSalaryTotal,
    };
  }

  /**
   * Combined period profit for the dashboard's profit cards: direct-sales
   * profit + external-contact PAYMENT_IN profit realized in the same window.
   *
   * Reuses `SalesService.profitSummary` for the sales portion (and its resolved
   * date range), then sums external profit bounded by the identical range on
   * `createdAt`. A product-scoped call (filter.productName) skips external
   * profit — external payments aren't tied to a single product.
   */
  async getProfitSummary(
    ctx: ActorContext,
    filter: SalesSummaryFilterDto,
  ): Promise<DashboardProfitSummary> {
    const ownerId = ctx.effectiveOwnerId;
    const sales = await this.salesService.profitSummary(ctx, filter);

    const salesProfit = new Decimal(sales.totalProfit);
    let externalProfit = new Decimal(0);
    let branchProfit = new Decimal(0);

    // Only fold in external profit for the whole-book view. When narrowed to a
    // product, external payments (not product-attributable) would distort it.
    if (!filter.productName) {
      const extQb = this.externalTxRepo
        .createQueryBuilder('tx')
        .select('COALESCE(SUM(CAST(tx.profit AS DECIMAL)), 0)', 'total')
        .where('tx.orgId = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
        .andWhere('tx.type = :type', { type: ExternalTransactionType.PAYMENT_IN })
        .andWhere('tx.profit IS NOT NULL');
      applyActorCondToQb(extQb, 'tx.actor_id', resolveActorFilter(filter.actorId, ctx));
      if (sales.dateFrom) {
        extQb.andWhere('tx.createdAt >= :from', { from: new Date(sales.dateFrom) });
      }
      if (sales.dateTo) {
        extQb.andWhere('tx.createdAt <= :to', { to: new Date(sales.dateTo) });
      }
      const extRow = await extQb.getRawOne<{ total: string }>();
      externalProfit = new Decimal(extRow?.total ?? 0);
    }

    // Margin on goods given to another branch above their buying price, earned
    // as that branch pays (like a debtor's payment). Not product-attributable,
    // and branch payments aren't one actor's work, so whole-book view only.
    if (!filter.productName && !filter.actorId && ctx.tier !== 'MINI_EMPLOYEE') {
      const from = sales.dateFrom ? new Date(sales.dateFrom).getTime() : -Infinity;
      const to = sales.dateTo ? new Date(sales.dateTo).getTime() : Infinity;
      for (const p of await this.branchTransfers.timedPaymentProfits(ctx.orgId, ctx.shopId ?? null)) {
        const at = p.at.getTime();
        if (at >= from && at <= to) branchProfit = branchProfit.plus(p.profitUsd);
      }
    }

    return {
      period: sales.period,
      dateFrom: sales.dateFrom,
      dateTo: sales.dateTo,
      salesCount: sales.salesCount,
      totalQtySold: sales.totalQtySold,
      totalRevenue: sales.totalRevenue,
      totalCost: sales.totalCost,
      salesProfit: salesProfit.toFixed(4),
      externalProfit: externalProfit.toFixed(4),
      branchProfit: branchProfit.toFixed(4),
      totalProfit: salesProfit.plus(externalProfit).plus(branchProfit).toFixed(4),
    };
  }

  /**
   * Computes realized consignment profit for an owner across all debtor relationships.
   *
   * Formula per debtor:
   *   realizedProfit = (totalReceived / totalCreditGiven) × totalPotentialProfit
   * where:
   *   totalPotentialProfit = Σ (agreedUnitPrice − unitCost) × qty  (all ACCEPTED items)
   *   totalCreditGiven     = Σ agreedUnitPrice × qty               (= DebtorCredit.totalCreditGiven)
   *
   * Returns the total realized profit and a per-product breakdown.
   */
  private async computeConsignmentProfits(ctx: ActorContext): Promise<{
    total: Decimal;
    byProduct: Map<string, Decimal>;
  }> {
    const credits = await this.debtorCreditRepo.find({ where: holderScope(ctx) });
    if (credits.length === 0) {
      return { total: new Decimal(0), byProduct: new Map() };
    }

    // All ACCEPTED consignment requests sent by this owner as supplier
    const requests = await this.consignmentRequestRepo.find({
      where: {
            supplierOrgId: ctx.orgId,
            ...(ctx.shopId ? { supplierShopId: ctx.shopId } : {}),
            status: ConsignmentStatus.ACCEPTED,
          },
      relations: { items: true },
    });
    if (requests.length === 0) {
      return { total: new Decimal(0), byProduct: new Map() };
    }

    // Aggregate potential profit and total credit per (debtorId, productName)
    type ItemStats = { potential: Decimal; creditFromItems: Decimal };
    const debtorProductMap = new Map<string, Map<string, ItemStats>>();

    for (const req of requests) {
      if (!debtorProductMap.has(req.debtorId)) {
        debtorProductMap.set(req.debtorId, new Map());
      }
      const productMap = debtorProductMap.get(req.debtorId)!;

      for (const item of req.items) {
        const margin = new Decimal(item.agreedUnitPrice).minus(item.unitCost).mul(item.quantity);
        const credit = new Decimal(item.agreedUnitPrice).mul(item.quantity);

        const existing = productMap.get(item.productName) ?? {
          potential: new Decimal(0),
          creditFromItems: new Decimal(0),
        };
        productMap.set(item.productName, {
          potential: existing.potential.plus(margin),
          creditFromItems: existing.creditFromItems.plus(credit),
        });
      }
    }

    // Apply the payment ratio per debtor to realize profits proportionally
    let total = new Decimal(0);
    const byProduct = new Map<string, Decimal>();

    for (const credit of credits) {
      const totalCreditGiven = new Decimal(credit.totalCreditGiven);
      if (totalCreditGiven.lte(0)) continue;

      const totalReceived = new Decimal(credit.totalReceived);
      if (totalReceived.lte(0)) continue;

      const ratio = Decimal.min(totalReceived.div(totalCreditGiven), new Decimal(1));
      const productMap = debtorProductMap.get(credit.debtorUserId);
      if (!productMap) continue;

      for (const [productName, stats] of productMap) {
        const realized = stats.potential.mul(ratio);
        total = total.plus(realized);
        byProduct.set(productName, (byProduct.get(productName) ?? new Decimal(0)).plus(realized));
      }
    }

    return { total, byProduct };
  }

  async getSummary(ctx: ActorContext): Promise<DashboardSummary> {
    const [supplierDebts, debtorCredits, sales, { total: consignmentProfit }, externalContacts, inventoryEntries] = await Promise.all([
      this.supplierDebtRepo.find({ where: holderScope(ctx) }),
      this.debtorCreditRepo.find({ where: holderScope(ctx) }),
      // Rejected sales are voided mistakes — they keep their row but leave
      // every figure. Same rule in every aggregation below.
      this.saleRepo.find({ where: { ...holderScope(ctx), rejectedAt: IsNull() } }),
      this.computeConsignmentProfits(ctx),
      this.externalContactRepo.find({ where: readScope(ctx) }),
      this.entryRepo.find({ where: holderScope(ctx) }),
    ]);

    // App-user balances
    let totalIOwe = supplierDebts
      .reduce((sum, d) => sum.plus(d.outstandingBalance), new Decimal(0));

    let totalOwedToMe = debtorCredits
      .reduce((sum, c) => sum.plus(c.outstandingBalance), new Decimal(0));

    // Add external contact balances
    for (const c of externalContacts) {
      if (c.role === ExternalContactRole.SUPPLIER || c.role === ExternalContactRole.BOTH) {
        totalIOwe = totalIOwe.plus(c.supplierBalance);
      }
      if (c.role === ExternalContactRole.DEBTOR || c.role === ExternalContactRole.BOTH) {
        totalOwedToMe = totalOwedToMe.plus(c.debtorBalance);
      }
    }

    // External contact profits (realized at PAYMENT_IN time, like consignments)
    const externalProfit = await this.externalTxRepo
      .createQueryBuilder('tx')
      .select('SUM(CAST(tx.profit AS DECIMAL))', 'total')
      .where('tx.orgId = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
      .andWhere('tx.type = :type', { type: ExternalTransactionType.PAYMENT_IN })
      .andWhere('tx.profit IS NOT NULL')
      .getRawOne<{ total: string | null }>();

    const directSalesProfit = sales.reduce((sum, s) => sum.plus(s.profit), new Decimal(0));
    const extProfit = new Decimal(externalProfit?.total ?? 0);
    const totalProfitAllTime = directSalesProfit.plus(consignmentProfit).plus(extProfit).toFixed(4);

    // Inventory value totals (only entries with remaining stock, excluding CONSIGNED_OUT)
    let totalPurchaseValue = new Decimal(0);
    let totalSellingValue = new Decimal(0);
    for (const entry of inventoryEntries) {
      if (entry.source === InventorySource.CONSIGNED_OUT || entry.quantityRemaining <= 0) continue;
      totalPurchaseValue = totalPurchaseValue.plus(new Decimal(entry.unitCost).mul(entry.quantityRemaining));
      totalSellingValue = totalSellingValue.plus(new Decimal(entry.sellingPrice).mul(entry.quantityRemaining));
    }

    const iOweFixed = totalIOwe.toFixed(4);
    const owedFixed = totalOwedToMe.toFixed(4);

    return {
      totalIOwe: iOweFixed,
      totalOwedToMe: owedFixed,
      netPosition: new Decimal(owedFixed).minus(iOweFixed).toFixed(4),
      totalProfitAllTime,
      totalPurchaseValue: totalPurchaseValue.toFixed(4),
      totalSellingValue: totalSellingValue.toFixed(4),
    };
  }

  /**
   * Cash position: two parallel views.
   *
   * Accrual (for spending guard):
   *   - Direct sales: revenue = salePrice × qtySold, COGS = unitCost × qtySold
   *   - Consignments ACCEPTED: revenue = Σ agreedUnitPrice × qty, COGS = Σ unitCost × qty
   *   - External PRODUCT_OUT: revenue = amount, COGS = unitCostUsed × qty
   *   (totalProfit is reported as is; it no longer drives the spending cap)
   *
   * Spending guard:
   *   - availableProfitCash = min(profit still inside the till, availableBusinessCash)
   *     — see profitStillInTill. A withdrawal takes its share of the till's
   *     profit; it is never a debt against future profit.
   *
   * Cash-basis (for withdrawal / business cash):
   *   - totalCashReceived = direct sales + approved debtor payments + external PAYMENT_IN
   *   - availableBusinessCash = totalCashReceived − totalExpenses − totalWithdrawn
   *
   * Expenses: summed in USD using each entry's snapshot Current Market Rate.
   * Withdrawals: summed from persisted amountUsd (snapshotted at withdrawal time).
   */
  async getCashPosition(ctx: ActorContext): Promise<CashPosition> {
    const [salesAgg, acceptedRequests, extOutAgg, expenses, cashPayments, extPaymentIn, withdrawnAgg] =
      await Promise.all([
        this.saleRepo
          .createQueryBuilder('s')
          .select('COALESCE(SUM(CAST(s.salePrice AS DECIMAL) * s.qtySold), 0)', 'revenue')
          .addSelect('COALESCE(SUM(CAST(s.unitCost AS DECIMAL) * s.qtySold), 0)', 'cogs')
          // Own direct sales only: a mini's sales sit at this branch too, but
          // their cash arrives through the handover payment, not the till.
          .where(...holderCond('s', ctx))
          .andWhere('s.rejected_at IS NULL')
          .getRawOne<{ revenue: string; cogs: string }>(),
        this.consignmentRequestRepo.find({
          where: {
            supplierOrgId: ctx.orgId,
            ...(ctx.shopId ? { supplierShopId: ctx.shopId } : {}),
            status: ConsignmentStatus.ACCEPTED,
          },
          relations: { items: true },
        }),
        this.externalTxRepo
          .createQueryBuilder('tx')
          .select('COALESCE(SUM(CAST(tx.amount AS DECIMAL)), 0)', 'revenue')
          .addSelect(
            'COALESCE(SUM(CAST(tx.unitCostUsed AS DECIMAL) * tx.quantity), 0)',
            'cogs',
          )
          .where('tx.orgId = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
          .andWhere('tx.type = :type', { type: ExternalTransactionType.PRODUCT_OUT })
          .getRawOne<{ revenue: string; cogs: string }>(),
        this.expenseRepo.find({ where: readScope(ctx) }),
        this.paymentRepo
          .createQueryBuilder('p')
          .select('COALESCE(SUM(CAST(p.amount AS DECIMAL)), 0)', 'total')
          // A payment row is shared by BOTH businesses — the debtor who sent the
          // cash and the supplier who received it — so its own `shop_id` can
          // only speak for one of them (it records the paying branch). The
          // receiving branch is the one holding the DebtorCredit this payment
          // settles, which is a row on *our* books, so join through it.
          //
          // Filtering on the payment's own shop_id here silently reported zero
          // income to the branch that was actually paid.
          .innerJoin('debtor_credits', 'dc', 'dc.id = p.debtor_credit_id')
          .where('dc.org_id = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'dc.shop_id = :shopId' : '1=1', { shopId: ctx.shopId })
          // tenancy-exempt: paidToUserId names the PERSON who received the cash.
          .andWhere('p.paidToUserId = :payee', { payee: ctx.effectiveOwnerId })
          .andWhere('p.direction = :dir', { dir: PaymentDirection.DEBTOR_TO_OWNER })
          .andWhere('p.status = :status', { status: PaymentStatus.APPROVED })
          .getRawOne<{ total: string }>(),
        this.externalTxRepo
          .createQueryBuilder('tx')
          .select('COALESCE(SUM(CAST(tx.amount AS DECIMAL)), 0)', 'total')
          .where('tx.orgId = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
          .andWhere('tx.type = :type', { type: ExternalTransactionType.PAYMENT_IN })
          .getRawOne<{ total: string }>(),
        this.withdrawalRepo
          .createQueryBuilder('w')
          .select('COALESCE(SUM(CAST(w.amountUsd AS DECIMAL)), 0)', 'total')
          .where('w.orgId = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'w.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
          .getRawOne<{ total: string }>(),
      ]);

    let consignmentRevenue = new Decimal(0);
    let consignmentCogs = new Decimal(0);
    for (const req of acceptedRequests) {
      for (const item of req.items) {
        consignmentRevenue = consignmentRevenue.plus(
          new Decimal(item.agreedUnitPrice).mul(item.quantity),
        );
        consignmentCogs = consignmentCogs.plus(
          new Decimal(item.unitCost).mul(item.quantity),
        );
      }
    }

    const directRevenue = new Decimal(salesAgg?.revenue ?? 0);
    const directCogs = new Decimal(salesAgg?.cogs ?? 0);
    const extRevenue = new Decimal(extOutAgg?.revenue ?? 0);
    const extCogs = new Decimal(extOutAgg?.cogs ?? 0);

    const totalIncome = directRevenue.plus(consignmentRevenue).plus(extRevenue);
    const totalCogs = directCogs.plus(consignmentCogs).plus(extCogs);
    const totalProfit = totalIncome.minus(totalCogs);

    // Convert expenses to USD twice:
    //   - totalExpenses uses the System Rate (each row's snapshot) — this is
    //     the canonical ledger value used in profit / cash-position math.
    //   - totalExpensesAtBuyingRate uses the Current Market Rate — display-
    //     only, mirroring the per-row USD shown on /expenses so the page's
    //     top KPI matches the table totals.
    const currentRate = await this.currencyService.getRate(ctx.orgId);
    const fallbackRate = currentRate?.usdToFcRate
      ? new Decimal(currentRate.usdToFcRate)
      : null;
    const buyingRate = currentRate?.sellingRate
      ? new Decimal(currentRate.sellingRate)
      : null;

    let totalExpenses = new Decimal(0);
    let totalExpensesAtBuyingRate = new Decimal(0);
    const timedExpenses: { at: Date; usd: Decimal }[] = [];
    for (const e of expenses) {
      const amount = new Decimal(e.amount);
      if (e.currency === ExpenseCurrency.USD) {
        totalExpenses = totalExpenses.plus(amount);
        totalExpensesAtBuyingRate = totalExpensesAtBuyingRate.plus(amount);
        timedExpenses.push({ at: e.createdAt, usd: amount });
        continue;
      }
      const systemRateForRow = e.usdToFcRateSnapshot
        ? new Decimal(e.usdToFcRateSnapshot)
        : fallbackRate;
      if (systemRateForRow && systemRateForRow.gt(0)) {
        totalExpenses = totalExpenses.plus(amount.div(systemRateForRow));
        timedExpenses.push({ at: e.createdAt, usd: amount.div(systemRateForRow) });
      }
      const buyingRateForRow =
        buyingRate && buyingRate.gt(0) ? buyingRate : systemRateForRow;
      if (buyingRateForRow && buyingRateForRow.gt(0)) {
        totalExpensesAtBuyingRate = totalExpensesAtBuyingRate.plus(
          amount.div(buyingRateForRow),
        );
      }
    }

    // Cash-basis (for business cash / withdrawal)
    const directSalesCash = directRevenue; // sale price received at sale time
    const debtorPaymentsCash = new Decimal(cashPayments?.total ?? 0);
    const externalPaymentInCash = new Decimal(extPaymentIn?.total ?? 0);
    const totalCashReceived = directSalesCash
      .plus(debtorPaymentsCash)
      .plus(externalPaymentInCash);
    const totalWithdrawn = new Decimal(withdrawnAgg?.total ?? 0);
    // Money paid between branches of this business (BRANCH_TRANSFER_PLAN.md §5).
    // One branch's outflow is another's inflow, so the org-wide figure skips it.
    // It is the BUSINESS's money: a mini's cash position is their own books
    // (holder scope) at the employer's branch, and must never pick it up.
    const branchFlows = ctx.shopId && ctx.tier !== 'MINI_EMPLOYEE'
      ? await this.branchTransfers.timedCashFlows(ctx.orgId, ctx.shopId)
      : [];
    const branchCash = branchFlows.reduce(
      (acc, f) =>
        f.direction === 'in'
          ? { in: acc.in.plus(f.amountUsd), out: acc.out }
          : { in: acc.in, out: acc.out.plus(f.amountUsd) },
      { in: new Decimal(0), out: new Decimal(0) },
    );
    const availableBusinessCash = totalCashReceived
      .plus(branchCash.in)
      .minus(branchCash.out)
      .minus(totalExpenses)
      .minus(totalWithdrawn);

    const profitInTillNow = await this.profitStillInTill(ctx, timedExpenses, branchFlows);
    const availableProfitCash = Decimal.min(profitInTillNow, availableBusinessCash);

    return {
      totalIncome: totalIncome.toFixed(4),
      totalCogs: totalCogs.toFixed(4),
      totalProfit: totalProfit.toFixed(4),
      totalExpenses: totalExpenses.toFixed(4),
      totalExpensesAtBuyingRate: totalExpensesAtBuyingRate.toFixed(4),
      availableProfitCash: availableProfitCash.toFixed(4),
      totalCashReceived: totalCashReceived.toFixed(4),
      totalWithdrawn: totalWithdrawn.toFixed(4),
      availableBusinessCash: availableBusinessCash.toFixed(4),
      breakdown: {
        directSalesRevenue: directRevenue.toFixed(4),
        consignmentRevenue: consignmentRevenue.toFixed(4),
        externalProductOutRevenue: extRevenue.toFixed(4),
        directSalesCash: directSalesCash.toFixed(4),
        debtorPaymentsCash: debtorPaymentsCash.toFixed(4),
        externalPaymentInCash: externalPaymentInCash.toFixed(4),
        branchPaymentsInCash: branchCash.in.toFixed(4),
        branchPaymentsOutCash: branchCash.out.toFixed(4),
      },
    };
  }

  /**
   * The profit still sitting inside the till, in ledger USD — what expenses may
   * be paid from.
   *
   * Every inflow brings cash plus the profit it carries: a direct sale its
   * margin; a debtor or external payment its share of that counterparty's
   * margin rate (paying 50% of a debt brings 50% of its profit); a payment from
   * another branch none (goods move between branches at cost). Expenses take
   * their full value out of profit. Take-outs — owner withdrawals and payments
   * to other branches — take the same share of profit as of cash, so emptying
   * the till empties the profit and later sales refill it. See profit-in-till.ts.
   *
   * Profit counts when the cash arrives, not when goods leave on consignment.
   */
  private async profitStillInTill(
    ctx: ActorContext,
    timedExpenses: readonly { at: Date; usd: Decimal }[],
    branchFlows: readonly { at: Date; amountUsd: Decimal; direction: 'in' | 'out'; profitUsd: Decimal }[],
  ): Promise<Decimal> {
    const withdrawals = await this.withdrawalRepo.find({
      where: { orgId: ctx.orgId, ...(ctx.shopId ? { shopId: ctx.shopId } : {}) },
      select: { id: true, withdrawnAt: true, amountUsd: true },
    });
    const branchOut = branchFlows.filter((f) => f.direction === 'out');
    const takeOuts = [
      ...withdrawals.map((w) => ({ at: w.withdrawnAt, usd: new Decimal(w.amountUsd) })),
      ...branchOut.map((f) => ({ at: f.at, usd: f.amountUsd })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());
    const takeOutTimes = takeOuts.map((t) => t.at);

    // SQL twin of segmentIndex(): how many take-outs happened at or before `ts`.
    // Counted in the database so sales never have to be loaded row by row.
    const tillParams = {
      tillOrg: ctx.orgId,
      ...(ctx.shopId ? { tillShop: ctx.shopId } : {}),
      tillBpStatus: BranchPaymentStatus.CONFIRMED,
    };
    const takeOutsBefore = (ts: string): string => {
      const w =
        `(SELECT COUNT(*) FROM withdrawals tw WHERE tw.org_id = :tillOrg` +
        `${ctx.shopId ? ' AND tw.shop_id = :tillShop' : ''} AND tw.withdrawn_at <= ${ts})`;
      const b =
        branchOut.length > 0
          ? ` + (SELECT COUNT(*) FROM branch_payments tb WHERE tb.org_id = :tillOrg` +
            ` AND tb.from_shop_id = :tillShop AND tb.status = :tillBpStatus` +
            ` AND COALESCE(tb.answered_at, tb.created_at) <= ${ts})`
          : '';
      return `(${w}${b})`;
    };

    const [sales, debtorPayments, debtorRates, extPayments, extRates] = await Promise.all([
      this.saleRepo
        .createQueryBuilder('s')
        .select(takeOutsBefore('s.created_at'), 'seg')
        .addSelect('COALESCE(SUM(CAST(s.salePrice AS DECIMAL) * s.qtySold), 0)', 'cash')
        .addSelect(
          'COALESCE(SUM((CAST(s.salePrice AS DECIMAL) - CAST(s.unitCost AS DECIMAL)) * s.qtySold), 0)',
          'profit',
        )
        .where(...holderCond('s', ctx))
        .andWhere('s.rejected_at IS NULL')
        .setParameters(tillParams)
        .groupBy('seg')
        .getRawMany<{ seg: string; cash: string; profit: string }>(),
      // Same rows as getCashPosition's debtorPaymentsCash.
      this.paymentRepo
        .createQueryBuilder('p')
        .innerJoin('debtor_credits', 'dc', 'dc.id = p.debtor_credit_id')
        .select(takeOutsBefore('p.created_at'), 'seg')
        .addSelect('dc.debtor_user_id', 'debtor')
        .addSelect('dc.shop_id', 'shop')
        .addSelect('COALESCE(SUM(CAST(p.amount AS DECIMAL)), 0)', 'cash')
        .where('dc.org_id = :orgId', { orgId: ctx.orgId })
        .andWhere(ctx.shopId ? 'dc.shop_id = :shopId' : '1=1', { shopId: ctx.shopId })
        // tenancy-exempt: paidToUserId names the PERSON who received the cash.
        .andWhere('p.paidToUserId = :payee', { payee: ctx.effectiveOwnerId })
        .andWhere('p.direction = :dir', { dir: PaymentDirection.DEBTOR_TO_OWNER })
        .andWhere('p.status = :status', { status: PaymentStatus.APPROVED })
        .setParameters(tillParams)
        .groupBy('seg')
        .addGroupBy('dc.debtor_user_id')
        .addGroupBy('dc.shop_id')
        .getRawMany<{ seg: string; debtor: string; shop: string; cash: string }>(),
      // Margin rate of everything consigned to each debtor, from our CONSIGNED_OUT
      // lots (written by both consignment confirmation and direct consign).
      this.entryRepo
        .createQueryBuilder('e')
        .select('e.debtor_user_id', 'debtor')
        .addSelect('e.shop_id', 'shop')
        .addSelect('COALESCE(SUM(CAST(e.sellingPrice AS DECIMAL) * e.quantityOriginal), 0)', 'value')
        .addSelect(
          'COALESCE(SUM((CAST(e.sellingPrice AS DECIMAL) - CAST(e.unitCost AS DECIMAL)) * e.quantityOriginal), 0)',
          'margin',
        )
        .where(...holderCond('e', ctx))
        .andWhere('e.source = :src', { src: InventorySource.CONSIGNED_OUT })
        .andWhere('e.debtor_user_id IS NOT NULL')
        .groupBy('e.debtor_user_id')
        .addGroupBy('e.shop_id')
        .getRawMany<{ debtor: string; shop: string; value: string; margin: string }>(),
      this.externalTxRepo
        .createQueryBuilder('tx')
        .select(takeOutsBefore('tx.created_at'), 'seg')
        .addSelect('tx.contact_id', 'contact')
        .addSelect('COALESCE(SUM(CAST(tx.amount AS DECIMAL)), 0)', 'cash')
        .where('tx.orgId = :orgId', { orgId: ctx.orgId })
        .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
        .andWhere('tx.type = :type', { type: ExternalTransactionType.PAYMENT_IN })
        .setParameters(tillParams)
        .groupBy('seg')
        .addGroupBy('tx.contact_id')
        .getRawMany<{ seg: string; contact: string; cash: string }>(),
      this.externalTxRepo
        .createQueryBuilder('tx')
        .select('tx.contact_id', 'contact')
        .addSelect('COALESCE(SUM(CAST(tx.amount AS DECIMAL)), 0)', 'value')
        .addSelect(
          'COALESCE(SUM(CAST(tx.amount AS DECIMAL)), 0) - ' +
            'COALESCE(SUM(CAST(tx.unitCostUsed AS DECIMAL) * tx.quantity), 0)',
          'margin',
        )
        .where('tx.orgId = :orgId', { orgId: ctx.orgId })
        .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
        .andWhere('tx.type = :type', { type: ExternalTransactionType.PRODUCT_OUT })
        .groupBy('tx.contact_id')
        .getRawMany<{ contact: string; value: string; margin: string }>(),
    ]);

    // Profit share of each unit of cash a counterparty pays back. Capped at 1
    // (a payment can never be more than 100% profit); a loss-making relationship
    // gives a negative rate, so its payments honestly carry no profit.
    const rateOf = (value: string, margin: string): Decimal => {
      const v = new Decimal(value);
      if (v.lte(0)) return new Decimal(0);
      return Decimal.min(Decimal.max(new Decimal(margin).div(v), 0), 1);
    };
    const debtorRate = new Map(debtorRates.map((r) => [`${r.debtor}:${r.shop}`, rateOf(r.value, r.margin)]));
    const contactRate = new Map(extRates.map((r) => [r.contact, rateOf(r.value, r.margin)]));

    const segments = Array.from({ length: takeOuts.length + 1 }, () => ({
      cash: new Decimal(0),
      profit: new Decimal(0),
    }));
    const add = (seg: number, cash: Decimal, profit: Decimal): void => {
      const s = segments[Math.min(seg, takeOuts.length)];
      s.cash = s.cash.plus(cash);
      s.profit = s.profit.plus(profit);
    };

    for (const r of sales) add(Number(r.seg), new Decimal(r.cash), new Decimal(r.profit));
    for (const r of debtorPayments) {
      const cash = new Decimal(r.cash);
      add(Number(r.seg), cash, cash.mul(debtorRate.get(`${r.debtor}:${r.shop}`) ?? 0));
    }
    for (const r of extPayments) {
      const cash = new Decimal(r.cash);
      add(Number(r.seg), cash, cash.mul(contactRate.get(r.contact) ?? 0));
    }
    for (const e of timedExpenses) add(segmentIndex(e.at, takeOutTimes), e.usd.neg(), e.usd.neg());
    // A payment from another branch brings its share of the given-price margin.
    for (const f of branchFlows) {
      if (f.direction === 'in') add(segmentIndex(f.at, takeOutTimes), f.amountUsd, f.profitUsd);
    }
    // "All branches": payments between branches net out of the cash, so there
    // are no flows above — but the giving branch's margin is still profit the
    // business earned (the receiving branch's sales only count sale − given price).
    if (!ctx.shopId && ctx.tier !== 'MINI_EMPLOYEE') {
      for (const p of await this.branchTransfers.timedPaymentProfits(ctx.orgId, null)) {
        add(segmentIndex(p.at, takeOutTimes), new Decimal(0), p.profitUsd);
      }
    }

    return profitInTill(segments, takeOuts.map((t) => t.usd)).profit;
  }

  /**
   * Headline figures per branch. Each shop is read through the exact same
   * single-branch queries (a context narrowed to that shop), rather than a
   * second GROUP BY implementation of the cash position — two versions of that
   * arithmetic would drift, and the rollup would stop matching what the owner
   * sees after switching branch.
   *
   * Archived branches are included: their sales still count in the totals.
   */
  async getShopBreakdown(
    ctx: ActorContext,
    filter: SalesSummaryFilterDto,
  ): Promise<ShopBreakdownRow[]> {
    const shops = await this.saleRepo.manager.getRepository(Shop).find({
      where: ctx.shopId ? { id: ctx.shopId, orgId: ctx.orgId } : { orgId: ctx.orgId },
      order: { isDefault: 'DESC', createdAt: 'ASC' },
    });

    return Promise.all(
      shops.map(async (shop): Promise<ShopBreakdownRow> => {
        const scoped: ActorContext = {
          ...ctx,
          shopId: shop.id,
          shopScope: 'one',
          shopArchived: shop.archivedAt != null,
        };
        const [profit, cash] = await Promise.all([
          this.getProfitSummary(scoped, { ...filter }),
          this.getCashPosition(scoped),
        ]);
        return {
          shopId: shop.id,
          shopName: shop.name,
          isArchived: shop.archivedAt != null,
          salesCount: profit.salesCount,
          totalRevenue: profit.totalRevenue,
          totalProfit: profit.totalProfit,
          availableBusinessCash: cash.availableBusinessCash,
        };
      }),
    );
  }

  async getSuppliers(ctx: ActorContext): Promise<SupplierListItem[]> {
    const debts = await this.supplierDebtRepo.find({
      where: holderScope(ctx),
      relations: { supplierUser: true },
      order: { outstandingBalance: 'DESC' },
    });

    return debts.map((d) => ({
      supplierUserId: d.supplierUserId,
      supplierUsername: d.supplierUser.username,
      outstandingBalance: d.outstandingBalance,
      totalCreditReceived: d.totalCreditReceived,
      totalPaid: d.totalPaid,
      createdAt: d.createdAt,
    }));
  }

  async getSupplierDetail(
    ctx: ActorContext,
    supplierUserId: string,
  ): Promise<SupplierDetailView> {
    const debt = await this.supplierDebtRepo.findOne({
      where: { ...holderScope(ctx), supplierUserId },
      relations: { supplierUser: true, payments: true },
      order: { payments: { date: 'ASC' } },
    });
    if (!debt) throw new NotFoundException('No supplier relationship found');

    // Query all inventory entries received from this supplier directly by supplierUserId.
    // This is more reliable than going through debt.inventoryEntries (which requires
    // supplier_debt_id to be populated — not guaranteed on older records).
    const productsReceived = await this.entryRepo.find({
      where: [
        { ...holderScope(ctx), supplierUserId, source: In([InventorySource.SUPPLIER, InventorySource.CONSIGNED_IN]) },
      ],
      order: { createdAt: 'DESC' },
    });

    // Total value sold from this supplier's products
    const supplierSales = await this.saleRepo.find({
      where: { ...holderScope(ctx), supplierUserId, rejectedAt: IsNull() },
    });
    const totalValueSold = supplierSales
      .reduce(
        (sum, s) => sum.plus(new Decimal(s.salePrice).mul(s.qtySold)),
        new Decimal(0),
      )
      .toFixed(4);

    return {
      supplierUserId,
      supplierUsername: debt.supplierUser.username,
      supplierEmail: debt.supplierUser.email,
      supplierPhone: debt.supplierUser.phone,
      debt,
      productsReceived,
      totalValueSold,
      payments: debt.payments,
    };
  }

  async getDebtors(ctx: ActorContext): Promise<DebtorListItem[]> {
    const credits = await this.debtorCreditRepo.find({
      where: holderScope(ctx),
      relations: { debtorUser: true },
      order: { outstandingBalance: 'DESC' },
    });

    return credits.map((c) => ({
      debtorUserId: c.debtorUserId,
      debtorUsername: c.debtorUser.username,
      outstandingBalance: c.outstandingBalance,
      totalCreditGiven: c.totalCreditGiven,
      totalReceived: c.totalReceived,
      createdAt: c.createdAt,
    }));
  }

  async getDebtorDetail(
    ctx: ActorContext,
    debtorUserId: string,
  ): Promise<DebtorDetailView> {
    const credit = await this.debtorCreditRepo.findOne({
      where: { ...holderScope(ctx), debtorUserId },
      relations: { debtorUser: true, inventoryEntries: true },
    });
    if (!credit) throw new NotFoundException('No debtor relationship found');

    // Find the matching SupplierDebt on the debtor's side so we can fetch all payments
    // the debtor submitted via paySupplier (linked to supplierDebtId, incl. old records).
    // The debtor's side of this balance. `counterparty_*` (migration 033) makes
    // this exact once either business has several branches: without it a
    // supplier with two branches trading with one debtor cannot tell which debt
    // row is theirs.
    const supplierDebt = await this.supplierDebtRepo.findOne({
      where: {
        // tenancy-exempt: these name the two PEOPLE in the relationship; the
        // branch pair is the counterparty filter below.
        ownerId: debtorUserId,
        supplierUserId: ctx.effectiveOwnerId,
        counterpartyOrgId: ctx.orgId,
        ...(ctx.shopId ? { counterpartyShopId: ctx.shopId } : {}),
      },
    });

    // Unified payment history: payments via paySupplier (supplierDebtId) +
    // payments manually recorded by supplier (debtorCreditId). Covers all statuses.
    const whereClause = [
      ...(supplierDebt ? [{ supplierDebtId: supplierDebt.id }] : []),
      { debtorCreditId: credit.id },
    ];
    const allPayments = await this.paymentRepo.find({
      where: whereClause,
      relations: { actor: true },
      order: { date: 'DESC' },
    });

    return {
      debtorUserId,
      debtorUsername: credit.debtorUser.username,
      debtorEmail: credit.debtorUser.email,
      debtorPhone: credit.debtorUser.phone,
      credit,
      productsConsigned: credit.inventoryEntries,
      payments: allPayments,
    };
  }

  async getProfitByProduct(ctx: ActorContext): Promise<ProfitByProduct[]> {
    // For external contacts we no longer store profit on PRODUCT_OUT. Instead,
    // aggregate per-product margin from PRODUCT_OUT rows, then scale by the
    // realization ratio (total PAYMENT_IN profit ÷ total PRODUCT_OUT margin).
    const [rows, { byProduct: consignmentByProduct }, extProductOutRows, extPaymentInTotal] =
      await Promise.all([
        this.saleRepo
          .createQueryBuilder('sale')
          .select('sale.productName', 'productName')
          .addSelect('SUM(CAST(sale.profit AS DECIMAL))', 'totalProfit')
          .addSelect('SUM(sale.qtySold)', 'totalQtySold')
          .where(...holderCond('sale', ctx))
          .andWhere('sale.rejected_at IS NULL')
          .groupBy('sale.productName')
          .getRawMany<{ productName: string; totalProfit: string; totalQtySold: string }>(),
        this.computeConsignmentProfits(ctx),
        this.externalTxRepo
          .createQueryBuilder('tx')
          .select('tx.productName', 'productName')
          .addSelect(
            'SUM((CAST(tx.unitPrice AS DECIMAL) - CAST(tx.unitCostUsed AS DECIMAL)) * tx.quantity)',
            'totalMargin',
          )
          .addSelect('SUM(tx.quantity)', 'totalQty')
          .where('tx.orgId = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
          .andWhere('tx.type = :type', { type: ExternalTransactionType.PRODUCT_OUT })
          .andWhere('tx.unitCostUsed IS NOT NULL')
          .groupBy('tx.productName')
          .getRawMany<{ productName: string; totalMargin: string; totalQty: string }>(),
        this.externalTxRepo
          .createQueryBuilder('tx')
          .select('SUM(CAST(tx.profit AS DECIMAL))', 'total')
          .where('tx.orgId = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
          .andWhere('tx.type = :type', { type: ExternalTransactionType.PAYMENT_IN })
          .andWhere('tx.profit IS NOT NULL')
          .getRawOne<{ total: string | null }>(),
      ]);

    const totalExtMargin = extProductOutRows.reduce(
      (sum, r) => sum.plus(r.totalMargin ?? 0),
      new Decimal(0),
    );
    const totalExtRealized = new Decimal(extPaymentInTotal?.total ?? 0);
    const extRealizationRatio = totalExtMargin.gt(0)
      ? totalExtRealized.div(totalExtMargin)
      : new Decimal(0);
    const extRows = extProductOutRows.map((r) => ({
      productName: r.productName,
      totalProfit: new Decimal(r.totalMargin ?? 0).mul(extRealizationRatio).toFixed(4),
      totalQty: r.totalQty,
    }));

    // Merge sale rows into a map
    const profitMap = new Map<string, { profit: Decimal; qtySold: number }>();
    for (const r of rows) {
      profitMap.set(r.productName, {
        profit: new Decimal(r.totalProfit ?? 0),
        qtySold: Number(r.totalQtySold),
      });
    }

    // Add consignment realized profit per product
    for (const [productName, consignProfit] of consignmentByProduct) {
      const existing = profitMap.get(productName);
      if (existing) {
        existing.profit = existing.profit.plus(consignProfit);
      } else {
        profitMap.set(productName, { profit: consignProfit, qtySold: 0 });
      }
    }

    // Add external contact product-out profits
    for (const r of extRows) {
      if (!r.productName) continue;
      const existing = profitMap.get(r.productName);
      if (existing) {
        existing.profit = existing.profit.plus(r.totalProfit ?? 0);
        existing.qtySold += Number(r.totalQty ?? 0);
      } else {
        profitMap.set(r.productName, {
          profit: new Decimal(r.totalProfit ?? 0),
          qtySold: Number(r.totalQty ?? 0),
        });
      }
    }

    return Array.from(profitMap.entries())
      .map(([productName, { profit, qtySold }]) => ({
        productName,
        totalProfit: profit.toFixed(4),
        totalQtySold: qtySold,
      }))
      .sort((a, b) => new Decimal(b.totalProfit).minus(a.totalProfit).toNumber());
  }

  async getProfitBySource(ctx: ActorContext): Promise<ProfitBySource[]> {
    const [rows, { total: consignmentTotal }] = await Promise.all([
      this.saleRepo
        .createQueryBuilder('sale')
        .leftJoin(User, 'u', 'u.id = sale.supplier_user_id')
        .select('sale.source', 'source')
        .addSelect('sale.supplierUserId', 'supplierUserId')
        .addSelect('u.username', 'supplierUsername')
        .addSelect('SUM(CAST(sale.profit AS DECIMAL))', 'totalProfit')
        .where(...holderCond('sale', ctx))
        .andWhere('sale.rejected_at IS NULL')
        .groupBy('sale.source')
        .addGroupBy('sale.supplierUserId')
        .addGroupBy('u.username')
        .orderBy('SUM(CAST(sale.profit AS DECIMAL))', 'DESC')
        .getRawMany<{
          source: string;
          supplierUserId: string | null;
          supplierUsername: string | null;
          totalProfit: string;
        }>(),
      this.computeConsignmentProfits(ctx),
    ]);

    const result: ProfitBySource[] = rows.map((r) => ({
      source: r.source,
      supplierUserId: r.supplierUserId,
      supplierUsername: r.supplierUsername,
      totalProfit: new Decimal(r.totalProfit ?? 0).toFixed(4),
    }));

    // Append realized consignment profit as its own source entry
    if (consignmentTotal.gt(0)) {
      result.push({
        source: InventorySource.CONSIGNED_OUT,
        supplierUserId: null,
        supplierUsername: null,
        totalProfit: consignmentTotal.toFixed(4),
      });
    }

    // Append external contact profit (realized at PAYMENT_IN time)
    const extProfitRow = await this.externalTxRepo
      .createQueryBuilder('tx')
      .select('SUM(CAST(tx.profit AS DECIMAL))', 'total')
      .where('tx.orgId = :orgId', { orgId: ctx.orgId })
          .andWhere(ctx.shopId ? 'tx.shopId = :shopId' : '1=1', { shopId: ctx.shopId })
      .andWhere('tx.type = :type', { type: ExternalTransactionType.PAYMENT_IN })
      .andWhere('tx.profit IS NOT NULL')
      .getRawOne<{ total: string | null }>();

    const extTotal = new Decimal(extProfitRow?.total ?? 0);
    if (extTotal.gt(0)) {
      result.push({
        source: 'EXTERNAL_CONTACT',
        supplierUserId: null,
        supplierUsername: null,
        totalProfit: extTotal.toFixed(4),
      });
    }

    return result;
  }

  async getAlerts(ctx: ActorContext): Promise<AlertItem[]> {
    const alerts: AlertItem[] = [];

    // ── Overdue debtors ──────────────────────────────────────────────────────
    // A debtor is overdue when they still owe money AND the credit record
    // has not been updated (i.e. no payment received) in OVERDUE_DAYS days.
    const overdueThreshold = new Date();
    overdueThreshold.setDate(overdueThreshold.getDate() - OVERDUE_DAYS);

    const overdueCredits = await this.debtorCreditRepo.find({
      where: {
        ...holderScope(ctx),
        updatedAt: LessThan(overdueThreshold),
      },
      relations: { debtorUser: true },
    });

    for (const credit of overdueCredits) {
      if (new Decimal(credit.outstandingBalance).lte(0)) continue;
      const daysSinceActivity = Math.floor(
        (Date.now() - credit.updatedAt.getTime()) / 86_400_000,
      );
      alerts.push({
        type: 'overdue_debtor',
        debtorUserId: credit.debtorUserId,
        debtorUsername: credit.debtorUser.username,
        outstandingBalance: new Decimal(credit.outstandingBalance).toFixed(4),
        daysSinceActivity,
      });
    }

    // ── Low stock ────────────────────────────────────────────────────────────
    const lowStockEntries = await this.entryRepo.find({
      where: holderScope(ctx),
    });

    const lowStock = lowStockEntries.filter(
      (e) =>
        e.source !== InventorySource.CONSIGNED_OUT &&
        e.quantityRemaining <= LOW_STOCK_THRESHOLD &&
        e.quantityRemaining > 0,
    );

    // Deduplicate by productName — only alert once per product
    const seen = new Set<string>();
    for (const entry of lowStock) {
      if (seen.has(entry.productName)) continue;
      seen.add(entry.productName);
      alerts.push({
        type: 'low_stock',
        productName: entry.productName,
        quantityRemaining: entry.quantityRemaining,
        source: entry.source,
      });
    }

    // ── Pending incoming consignments ────────────────────────────────────────
    const pendingCount = await this.consignmentsService.countPendingIncoming(ctx.effectiveOwnerId);
    if (pendingCount > 0) {
      alerts.push({ type: 'pending_consignment', pendingCount });
    }

    // ── Inverted exchange rates ──────────────────────────────────────────────
    // The Current Market Rate (sellingRate column) should not exceed the System Selling
    // Rate (usdToFcRate). When it does, FC purchase costs are converted to USD
    // at a more favourable rate than FC income is valued at, inflating
    // FC-displayed profit and distorting cash position numbers.
    const rate = await this.currencyService.getRate(ctx.orgId);
    if (rate?.sellingRate && rate.usdToFcRate) {
      const sys = new Decimal(rate.usdToFcRate);
      const buy = new Decimal(rate.sellingRate);
      if (sys.gt(0) && buy.gt(0) && sys.lt(buy)) {
        alerts.push({
          type: 'inverted_exchange_rates',
          systemSellingRate: sys.toFixed(4),
          buyingRate: buy.toFixed(4),
        });
      }
    }

    // ── Sales amended today by an employee ───────────────────────────────────
    // Surfaces to the owner (and any supervisor) that someone corrected a
    // recorded sale today — their own amendments are excluded. The link columns
    // tell an amend apart from a plain rejection.
    const amendedToday = new Date();
    amendedToday.setHours(0, 0, 0, 0);
    const amendedCount = await this.saleRepo.count({
      where: {
        ...holderScope(ctx),
        amendedAt: MoreThanOrEqual(amendedToday),
        amendedToId: Not(IsNull()),
        actorId: Not(IsNull()),
      },
    });
    if (amendedCount > 0) {
      alerts.push({ type: 'amended_sale', amendedCount });
    }

    // ── Branch transfers waiting on this branch ──────────────────────────────
    // Only the owner and the branch's custodian can act on them, so only they
    // see the alerts.
    if (ctx.shopId && (await this.branchTransfers.isBranchActor(ctx, ctx.shopId))) {
      const [incoming, paymentsIn] = await Promise.all([
        this.branchTransfers.countIncoming(ctx.orgId, ctx.shopId),
        this.branchTransfers.countPendingPaymentsIn(ctx.orgId, ctx.shopId),
      ]);
      if (incoming > 0) alerts.push({ type: 'incoming_branch_transfer', transferCount: incoming });
      if (paymentsIn > 0) alerts.push({ type: 'pending_branch_payment', transferCount: paymentsIn });
    }

    return alerts;
  }
}
