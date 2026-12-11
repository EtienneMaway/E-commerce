import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, ILike, In, IsNull, Repository } from 'typeorm';
import Decimal from 'decimal.js';
import { EXPENSE_OVER_LIMIT } from '../common/constants';
import {
  ConsignmentRequest,
  ConsignmentStatus,
  DebtorCredit,
  Employment,
  Expense,
  ExpenseCategory,
  ExpenseCurrency,
  InventoryEntry,
  InventorySource,
  MiniExpense,
  MiniSettlement,
  MiniSettlementItem,
  type MiniSettlementSoldLine,
  type MiniSettlementRejectedLine,
  MiniSettlementStatus,
  MiniTeamMember,
  Payment,
  PaymentDirection,
  PaymentStatus,
  ProductVariant,
  SaleTransaction,
  StockMovementReason,
  SupplierDebt,
} from '../entities';
import { ActorContext } from '../common/types/actor-context';
import { StockMovementsService } from '../stock-movements/stock-movements.service';
import { CurrencyService } from '../currency/currency.service';
import { CustodyService } from '../custody/custody.service';
import { CreateMiniSettlementDto } from './dto/create-mini-settlement.dto';
import { CreateMiniExpenseDto } from './dto/create-mini-expense.dto';
import { CreateMiniTeamMemberDto } from './dto/create-mini-team-member.dto';
import { MiniActivityQueryDto } from './dto/mini-activity-query.dto';
import { MiniStatsPeriod } from './dto/mini-stats-query.dto';
import { holderCond, holderScope, readScope, writeScope } from '../common/shop-scope';

export interface MiniActivitySale {
  id: string;
  productName: string;
  qtySold: number;
  salePrice: string;
  agreedUnitPrice: string;
  markup: string;
  /** The batch's locked FC/USD rate this sale was booked at (null pre-snapshot). */
  usdToFcRateSnapshot: string | null;
  date: Date;
}

export interface HandoverSoldLine {
  productName: string;
  /** Size, for sized products — null on simple products. */
  variantId: string | null;
  variantLabel: string | null;
  qtySold: number;
  /** Pieces per carton for this product (null if it isn't cartoned) — lets the
   *  client render the sold quantity in cartons/dozens/loose pieces. */
  piecesPerCarton: number | null;
  /** Everything below is USD (the ledger currency); the app renders in FC. */
  revenue: string; // what the mini collected (their sale prices)
  agreedValue: string; // what they owe the owner for these (agreed price × qty)
  profit: string; // the mini's markup (revenue − agreedValue)
  /** FC-native, converted at each sale's locked consignment rate. */
  agreedValueFc: string;
  profitFc: string;
}

/**
 * One sale rejected as a mistake inside the cycle a handover settles. Money
 * figures are informational only — a rejected sale owes nothing, its pieces are
 * back on the shelf and already counted in the returns.
 */
export interface HandoverRejectedLine {
  productName: string;
  variantId: string | null;
  variantLabel: string | null;
  qtySold: number;
  /** FC value this sale would have owed the owner, at its locked rate. */
  agreedValueFc: string;
  /** ISO timestamp of the rejection. */
  rejectedAt: string;
  reason: string | null;
}

export interface HandoverExpenseLine {
  category: string;
  description: string | null;
  /** FC — the mini records expenses in FC (physical cash). */
  amount: string;
}

/**
 * One product still sitting unsold with a mini — what they are holding right
 * now, and what it is worth to the owner at the price it was consigned at.
 * Superset of `HandoverReturnLine`, so the mini's handover preview reads the
 * same computation as the owner's "still with them" view.
 */
export interface MiniUnsoldLine {
  productName: string;
  variantId: string | null;
  variantLabel: string | null;
  /** The sized product this line belongs to; null for simple products. */
  groupId: string | null;
  /**
   * How many sizes the group defines in total. A carton of a sized product is
   * one of EVERY size, so a client can only claim a full carton when it holds
   * all of them — this is what lets it tell "some sizes left" from "complete
   * cartons left". Null for simple products.
   */
  groupSizeCount: number | null;
  quantity: number;
  /** For a sized line this is that size's share of one carton, not a carton itself. */
  piecesPerCarton: number | null;
  /** The agreed price per unit the mini owes for these, USD. */
  agreedUnitPrice: string;
  /** quantity × agreed price, FC at the lot's locked consignment rate. */
  agreedValueFc: string;
}

export interface HandoverReturnLine {
  productName: string;
  /** Size, for sized products — null on simple products. Sent back on handover. */
  variantId: string | null;
  variantLabel: string | null;
  quantity: number;
  piecesPerCarton: number | null;
}

/**
 * One person on the team for the cycle currently in progress — the goods the
 * mini is holding but has not handed over yet.
 */
export interface ActiveTeamMember {
  id: string;
  name: string;
  phone: string | null;
  /**
   * SELF — the mini employee themself, always listed first; they lead the team
   * by definition, so they are synthesised rather than stored, and can't be
   * removed.
   * GIVE — attached to a consignment when the goods went out; part of that
   * consignment's record and not removable from here.
   * MANUAL — added straight onto the open cycle from the dashboard; removable.
   */
  source: 'SELF' | 'GIVE' | 'MANUAL';
}

/**
 * How much a mini may still spend on expenses this cycle. The employer sets a
 * percentage per employment; it applies to what the mini has SOLD so far, so the
 * ceiling grows as they sell rather than being a flat budget against the value
 * of the goods they were handed.
 *
 * All figures are FC — the currency the mini actually records expenses in —
 * converted at each batch's locked rate like every other mini-facing total.
 */
export interface MiniExpenseAllowance {
  /** The employer's percentage of the mini's PROFIT — always set (30% by default for minis). */
  pct: string;
  /** What the percentage applies to — always PROFIT now (see MiniSettlement.expenseAllowanceBasis). */
  basis: 'PROFIT';
  /** Agreed value of what they have sold since their last approved handover (informational). */
  soldFc: string;
  /** Their markup on that: Σ (sale price − agreed price), floored at 0. */
  profitFc: string;
  /** pct% of profitFc — the most claimable this cycle. */
  allowanceFc: string;
  /** Already claimed on the open cycle (pending expenses). */
  spentFc: string;
  /** What is left of the allowance, floored at 0. */
  remainingFc: string;
}

export interface HandoverPreview {
  /** Products sold since the last handover — what the cash is owed for. */
  sold: HandoverSoldLine[];
  /** Unsold units still held — handed back to the owner. */
  returns: HandoverReturnLine[];
  /** Total owed for the sold goods (Σ agreedValue), USD. */
  cashForSold: string;
  /** The mini's total markup on the sold goods (Σ profit), USD. */
  profitMade: string;
  /** FC-native aggregates (each sale at its locked rate) — what the app shows. */
  cashForSoldFc: string;
  profitMadeFc: string;
  /** Pending expenses this cycle, FC — paid from the mini's profit, NOT deducted from the cash. */
  expensesFc: string;
  /** Always false now: the cash to hand over is the full agreed value. */
  expensesDeducted: false;
  /** profitMadeFc − expensesFc: what the mini keeps. */
  profitKeptFc: string;
  /** Per-expense breakdown (FC) — the individual expenses this handover settles. */
  expenses: HandoverExpenseLine[];
  /**
   * Sales voided as mistakes during this cycle. They owe nothing (their pieces
   * are back in `returns`); they are here so the handover report shows the
   * correction rather than leaving an unexplained gap in the receipts.
   */
  rejected: HandoverRejectedLine[];
}

export interface MiniStats {
  period: MiniStatsPeriod;
  /** Resolved window bounds (ISO). windowStart null = no lower bound (lifetime). */
  windowStart: string | null;
  windowEnd: string | null;
  /** When the mini last handed over (ISO) — powers the "since your last handover" notice. */
  lastHandoverAt: string | null;
  /** Agreed value of consigned-in products the mini STILL HOLDS within the
   *  window (Σ agreed price × quantityRemaining) — "what I owe" for goods not
   *  yet handed over, USD. Clears once a cycle is fully sold/returned. */
  iOwe: string;
  /** Total owed for goods sold in the window (Σ agreed price × qty), USD — the
   *  gross cash the mini must hand over before deducting expenses. */
  cashForSold: string;
  /** The mini's markup on the sold goods (Σ profit), USD. */
  profitMade: string;
  /** FC-native figures, each USD row converted at its OWN consignment's locked
   *  rate (falling back to the live rate for pre-snapshot rows). These are what
   *  the mini's app displays — a later rate change never moves them. */
  iOweFc: string;
  cashForSoldFc: string;
  profitMadeFc: string;
  /** Pending expenses within the window, FC — paid from the mini's profit, not deducted from the cash. */
  expensesFc: string;
  /** Always false now: the cash to hand over is the full agreed value. */
  expensesDeducted: false;
  /** profitMadeFc − expensesFc: what the mini keeps. */
  profitKeptFc: string;
  /** Units sold within the window. */
  soldUnits: number;
}

export interface MiniActivityGiven {
  productName: string;
  quantity: number;
  agreedUnitPrice: string;
  /** The rate this batch was consigned at, and the batch value in FC at it. */
  usdToFcRateSnapshot: string | null;
  agreedValueFc: string;
  date: Date;
}

export interface MiniActivity {
  miniUserId: string;
  miniUsername: string;
  dateFrom: string | null;
  dateTo: string | null;
  /** Consigned value handed to the mini within the window (agreed price × qty). */
  givenInPeriod: string;
  givenUnitsInPeriod: number;
  /** Per-consignment breakdown of what was handed to the mini in the window. */
  given: MiniActivityGiven[];
  /** Current point-in-time debt figures (not window-scoped). */
  outstanding: string;
  totalCreditGiven: string;
  totalReceived: string;
  /** Unsold units still physically with the mini right now. */
  stillOutUnits: number;
  /** Window-scoped sales aggregates. */
  soldUnits: number;
  soldAtSalePrice: string;
  soldAtAgreedPrice: string;
  markup: string;
  /** FC-native aggregates, each row at its batch's locked rate — for the FC
   *  display toggle on the dashboard. */
  givenInPeriodFc: string;
  soldAtSalePriceFc: string;
  soldAtAgreedPriceFc: string;
  markupFc: string;
  sales: MiniActivitySale[];
}

@Injectable()
export class MiniSettlementsService {
  constructor(
    @InjectRepository(MiniSettlement)
    private readonly settlementRepo: Repository<MiniSettlement>,
    @InjectRepository(MiniSettlementItem)
    private readonly itemRepo: Repository<MiniSettlementItem>,
    @InjectRepository(InventoryEntry)
    private readonly entryRepo: Repository<InventoryEntry>,
    @InjectRepository(DebtorCredit)
    private readonly debtorCreditRepo: Repository<DebtorCredit>,
    @InjectRepository(SupplierDebt)
    private readonly supplierDebtRepo: Repository<SupplierDebt>,
    @InjectRepository(SaleTransaction)
    private readonly saleRepo: Repository<SaleTransaction>,
    @InjectRepository(Employment)
    private readonly employmentRepo: Repository<Employment>,
    @InjectRepository(MiniExpense)
    private readonly miniExpenseRepo: Repository<MiniExpense>,
    private readonly dataSource: DataSource,
    private readonly stockMovements: StockMovementsService,
    private readonly currencyService: CurrencyService,
    @InjectRepository(ProductVariant)
    private readonly variantRepo: Repository<ProductVariant>,
    @InjectRepository(ConsignmentRequest)
    private readonly consignmentRepo: Repository<ConsignmentRequest>,
    @InjectRepository(MiniTeamMember)
    private readonly miniTeamRepo: Repository<MiniTeamMember>,
    private readonly custody: CustodyService,
  ) {}

  /** Resolve size labels for a set of variant ids in one query (id → label). */
  private async variantLabels(variantIds: (string | null | undefined)[]): Promise<Map<string, string>> {
    const ids = [...new Set(variantIds.filter((v): v is string => !!v))];
    if (ids.length === 0) return new Map();
    const rows = await this.variantRepo.find({ where: { id: In(ids) } });
    return new Map(rows.map((r) => [r.id, r.label]));
  }

  // ─── Mini employee: initiate a handover (cash + unsold returns) ────────────

  async create(ctx: ActorContext, dto: CreateMiniSettlementDto): Promise<MiniSettlement> {
    const miniId = ctx.effectiveOwnerId; // a mini operates on their own books
    if (!ctx.employment) {
      throw new ForbiddenException('Only a mini employee can hand over a settlement');
    }
    const ownerId = ctx.employment.employerId;
    // Read the employment fresh rather than trusting the request-scoped copy —
    // the sealed allowance below must be the rate in force right now.
    const employment = await this.requireEmployment(ownerId, miniId);

    // One open handover at a time. Stock is only deducted on approval, so a
    // second PENDING handover would re-snapshot the same undeducted
    // CONSIGNED_IN lots and claim the same unsold units twice.
    const openHandover = await this.settlementRepo.findOne({
      where: { miniId, status: MiniSettlementStatus.PENDING },
    });
    if (openHandover) {
      throw new ConflictException(
        'You already have a handover waiting for approval — ask your employer to approve or reject it first',
      );
    }

    const cash = new Decimal(dto.cashAmount ?? '0');
    if (cash.lt(0)) {
      throw new BadRequestException('Cash amount cannot be negative');
    }
    const returns = dto.returns ?? [];
    if (cash.lte(0) && returns.length === 0) {
      throw new BadRequestException('Nothing to hand over — provide cash and/or returned items');
    }

    const labels = await this.variantLabels(returns.map((r) => r.variantId));
    const items: MiniSettlementItem[] = [];
    for (const r of returns) {
      const productName = r.productName.trim().toLowerCase();
      // Sized products match the unsold lots by size; simple products by name.
      const where = r.variantId
        ? {
            ...readScope(ctx),
            // tenancy-exempt: miniId names the PERSON whose consigned books
            // these are; the branch is the readScope filter above.
            ownerId: miniId,
            variantId: r.variantId,
            source: InventorySource.CONSIGNED_IN,
          }
        : {
            ...readScope(ctx),
            // tenancy-exempt: as above.
            ownerId: miniId,
            productName: ILike(productName),
            source: InventorySource.CONSIGNED_IN,
          };
      const entries = await this.entryRepo.find({ where, order: { createdAt: 'ASC' } });
      const available = entries
        .filter((e) => e.quantityRemaining > 0)
        .reduce((sum, e) => sum + e.quantityRemaining, 0);
      if (available < r.quantity) {
        throw new BadRequestException(
          `You only have ${available} unsold "${productName}" to return, not ${r.quantity}`,
        );
      }
      // Snapshot the agreed price the mini owes (CONSIGNED_IN.unitCost = agreed
      // price) from the oldest lot; that value is reversed off the debt on approval.
      const agreedUnitPrice = entries[0]?.unitCost ?? '0.0000';
      items.push(
        this.itemRepo.create({
          productName,
          variantId: r.variantId ?? null,
          variantLabel: r.variantId ? labels.get(r.variantId) ?? null : null,
          quantity: r.quantity,
          agreedUnitPrice,
          unitCost: null,
        }),
      );
    }

    // Snapshot what was sold this cycle for the printable handover receipt, using
    // the same boundary the cash represents (everything sold since the last
    // approved handover). Immutable once stored so the receipt reprints identically.
    const lastApproved = await this.settlementRepo.findOne({
      where: { miniId, status: MiniSettlementStatus.APPROVED },
      order: { approvedAt: 'DESC' },
    });
    const soldLines = await this.computeSoldLines(ctx, miniId, lastApproved?.approvedAt ?? null);
    const soldSnapshot: MiniSettlementSoldLine[] = soldLines.map((l) => ({
      productName: l.productName,
      variantLabel: l.variantLabel,
      qtySold: l.qtySold,
      piecesPerCarton: l.piecesPerCarton,
      agreedValueFc: l.agreedValueFc,
      profitFc: l.profitFc,
    }));

    // Same boundary, same immutability: what was voided during this cycle is
    // frozen onto the handover so the report reprints identically.
    const rejectedLines = await this.computeRejectedLines(ctx, miniId,
      lastApproved?.approvedAt ?? null,
    );
    const rejectedSnapshot: MiniSettlementRejectedLine[] = rejectedLines.map((l) => ({
      productName: l.productName,
      variantLabel: l.variantLabel,
      qtySold: l.qtySold,
      agreedValueFc: l.agreedValueFc,
      rejectedAt: l.rejectedAt,
      reason: l.reason,
    }));

    const settlement = this.settlementRepo.create({
      // The handover belongs to the branch the mini works out of.
      ...writeScope(ctx),
      miniId,
      status: MiniSettlementStatus.PENDING,
      cashAmount: cash.toFixed(4),
      cashAmountFc: dto.cashAmountFc ? new Decimal(dto.cashAmountFc).toFixed(4) : null,
      soldLines: soldSnapshot.length > 0 ? soldSnapshot : null,
      rejectedLines: rejectedSnapshot.length > 0 ? rejectedSnapshot : null,
      // Seal the expense ceiling this cycle ran under. The employer may change
      // the employment's rate at any time; an already-submitted handover must
      // keep showing the rate it was actually governed by.
      expenseAllowancePct: employment.expenseAllowancePct,
      // Current rule: expenses come out of the mini's profit; the full agreed
      // value is handed over and nothing books as the employer's expense.
      expenseAllowanceBasis: 'PROFIT',
      note: dto.note ?? null,
      items,
    });
    const saved = await this.settlementRepo.save(settlement);
    // Claim all currently-pending expenses onto this handover so they are part
    // of its record (the mini's spending from their profit this cycle).
    await this.miniExpenseRepo.update(
      { miniId, settlementId: IsNull() },
      { settlementId: saved.id },
    );
    return saved;
  }

  // ─── Mini employee: list own handovers ─────────────────────────────────────

  async findOutgoing(ctx: ActorContext): Promise<MiniSettlement[]> {
    return this.settlementRepo.find({
      where: { miniId: ctx.effectiveOwnerId },
      relations: { items: true, payment: true, expenses: true },
      order: { createdAt: 'DESC' },
    });
  }

  // ─── Mini employee: how much they currently owe the employer ───────────────

  async myBalance(ctx: ActorContext): Promise<{ outstanding: string }> {
    const miniId = ctx.effectiveOwnerId;
    if (!ctx.employment) {
      throw new ForbiddenException('Only a mini employee has a handover balance');
    }
    const employerId = ctx.employment.employerId;
    const debt = await this.supplierDebtRepo.findOne({
      where: {
        // tenancy-exempt: the two PEOPLE either side of the balance.
        ownerId: miniId,
        supplierUserId: employerId,
        ...readScope(ctx),
      },
    });
    return { outstanding: debt ? new Decimal(debt.outstandingBalance).toFixed(4) : '0.0000' };
  }

  // ─── Mini employee: home statistics (windowed) ─────────────────────────────

  /**
   * Home-screen statistics for a mini employee, scoped to a period window.
   * Defaults to "since the last handover" so a mini opening the app sees their
   * current, un-settled cycle. Every figure the mini cares about — what they owe
   * for accepted goods, the cash they must hand over, their markup, and the
   * expenses that net the cash down — is window-scoped so the date filter is
   * meaningful across all of them.
   */
  async miniStats(
    ctx: ActorContext,
    period: MiniStatsPeriod = MiniStatsPeriod.SINCE_HANDOVER,
  ): Promise<MiniStats> {
    const miniId = ctx.effectiveOwnerId;
    if (!ctx.employment) {
      throw new ForbiddenException('Only a mini employee has home statistics');
    }

    const last = await this.settlementRepo.findOne({
      where: { miniId, status: MiniSettlementStatus.APPROVED },
      order: { approvedAt: 'DESC' },
    });
    const lastHandoverAt = last?.approvedAt ?? null;

    // Resolve the window's lower bound. today/week/month are rolling windows
    // (mirroring the sales summary presets); since_handover uses the last
    // approved handover; all has no bound.
    let windowStart: Date | null;
    switch (period) {
      case MiniStatsPeriod.TODAY: {
        const d = new Date();
        d.setHours(0, 0, 0, 0);
        windowStart = d;
        break;
      }
      case MiniStatsPeriod.WEEK:
        windowStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
        break;
      case MiniStatsPeriod.MONTH:
        windowStart = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        break;
      case MiniStatsPeriod.ALL:
        windowStart = null;
        break;
      case MiniStatsPeriod.SINCE_HANDOVER:
      default:
        windowStart = lastHandoverAt;
        break;
    }

    // Live rate — fallback for any pre-snapshot rows (post-migration there
    // should be none for consigned stock/sales).
    const liveRate = (await this.currencyService.getRate(ctx.orgId))?.usdToFcRate ?? '1';
    const fcOf = (usd: Decimal, snapshot: string | null): Decimal =>
      usd.mul(new Decimal(snapshot ?? liveRate));

    // Sold-in-window: every sale on the mini's own books is a consigned sale
    // owed to the owner (unitCost = agreed price; profit = their markup). Each
    // sale's FC value converts at the lot's locked rate carried on the sale.
    const saleQb = this.saleRepo
      .createQueryBuilder('s')
      .where('s.org_id = :orgId', { orgId: ctx.orgId })
      .andWhere(ctx.shopId ? 's.shop_id = :shopId' : '1=1', { shopId: ctx.shopId })
      // tenancy-exempt: miniId names the PERSON whose books these are.
      .andWhere('s.owner_id = :miniId', { miniId })
      // A sale the mini rejected as a mistake owes nothing and earned nothing:
      // its pieces went back on their shelf, where "I owe" counts them again.
      .andWhere('s.rejected_at IS NULL');
    if (windowStart) saleQb.andWhere('s.created_at >= :start', { start: windowStart });
    const sales = await saleQb.getMany();
    let cashForSold = new Decimal(0);
    let profitMade = new Decimal(0);
    let cashForSoldFc = new Decimal(0);
    let profitMadeFc = new Decimal(0);
    let soldUnits = 0;
    for (const s of sales) {
      const agreed = new Decimal(s.unitCost).mul(s.qtySold);
      const profit = new Decimal(s.profit);
      cashForSold = cashForSold.plus(agreed);
      profitMade = profitMade.plus(profit);
      cashForSoldFc = cashForSoldFc.plus(fcOf(agreed, s.usdToFcRateSnapshot));
      profitMadeFc = profitMadeFc.plus(fcOf(profit, s.usdToFcRateSnapshot));
      soldUnits += s.qtySold;
    }

    // I OWE: agreed value of consigned-in stock the mini STILL HOLDS
    // (CONSIGNED_IN.unitCost = the agreed price they owe). Uses
    // quantityRemaining, not quantityOriginal — as goods are sold or returned at
    // handover the lot's remaining drops, so once a cycle is fully handed over
    // (everything sold or returned) every lot is 0 and I OWE clears. You can't
    // owe for what you've already reimbursed. Each lot's FC value converts at
    // its own locked rate.
    const inQb = this.entryRepo
      .createQueryBuilder('e')
      .where('e.org_id = :orgId', { orgId: ctx.orgId })
      .andWhere(ctx.shopId ? 'e.shop_id = :shopId' : '1=1', { shopId: ctx.shopId })
      // tenancy-exempt: miniId names the PERSON whose books these are.
      .andWhere('e.owner_id = :miniId', { miniId })
      .andWhere('e.source = :src', { src: InventorySource.CONSIGNED_IN });
    if (windowStart) inQb.andWhere('e.created_at >= :start', { start: windowStart });
    const inEntries = await inQb.getMany();
    let iOwe = new Decimal(0);
    let iOweFc = new Decimal(0);
    for (const e of inEntries) {
      if (e.quantityRemaining <= 0) continue;
      const agreed = new Decimal(e.unitCost).mul(e.quantityRemaining);
      iOwe = iOwe.plus(agreed);
      iOweFc = iOweFc.plus(fcOf(agreed, e.usdToFcRateSnapshot));
    }

    // This cycle's expenses: only pending ones (handed-over ones belong to a
    // prior handover), within the window. They come out of the mini's profit.
    const expQb = this.miniExpenseRepo
      .createQueryBuilder('me')
      .where('me.mini_id = :miniId', { miniId })
      .andWhere('me.settlement_id IS NULL');
    if (windowStart) expQb.andWhere('me.created_at >= :start', { start: windowStart });
    const exps = await expQb.getMany();
    const expensesFc = exps
      .reduce((sum, e) => sum.plus(new Decimal(e.amount)), new Decimal(0))
      .toFixed(4);

    return {
      period,
      windowStart: windowStart ? windowStart.toISOString() : null,
      windowEnd: null,
      lastHandoverAt: lastHandoverAt ? new Date(lastHandoverAt).toISOString() : null,
      iOwe: iOwe.toFixed(4),
      cashForSold: cashForSold.toFixed(4),
      profitMade: profitMade.toFixed(4),
      iOweFc: iOweFc.toFixed(4),
      cashForSoldFc: cashForSoldFc.toFixed(4),
      profitMadeFc: profitMadeFc.toFixed(4),
      expensesFc,
      expensesDeducted: false,
      profitKeptFc: profitMadeFc.minus(expensesFc).toFixed(4),
      soldUnits,
    };
  }

  // ─── Mini employee: full handover breakdown (sold + returns + cash) ────────

  /**
   * Products sold on the mini's books after `since` (their last approved
   * handover, or all-time when null), aggregated per product/size with FC values
   * at each sale's locked rate. Shared by the live handover preview and the
   * immutable snapshot persisted on a handover at create time — a mini only ever
   * holds consigned stock, so every sale on their books is owed to the owner (no
   * source filter needed, which also avoids missing rows if the source string
   * ever differs).
   */
  private async computeSoldLines(
    ctx: ActorContext,
    miniId: string,
    since: Date | null,
  ): Promise<HandoverSoldLine[]> {
    const saleQb = this.saleRepo
      .createQueryBuilder('s')
      .where('s.org_id = :orgId', { orgId: ctx.orgId })
      .andWhere(ctx.shopId ? 's.shop_id = :shopId' : '1=1', { shopId: ctx.shopId })
      // tenancy-exempt: miniId names the PERSON whose books these are.
      .andWhere('s.owner_id = :miniId', { miniId })
      .andWhere('s.rejected_at IS NULL');
    if (since) saleQb.andWhere('s.created_at > :since', { since });
    const sales = await saleQb.getMany();

    const inEntries = await this.entryRepo.find({
      where: {
        ...readScope(ctx),
        // tenancy-exempt: miniId names the PERSON holding the stock.
        ownerId: miniId,
        source: InventorySource.CONSIGNED_IN,
      },
    });
    const keyOf = (variantId: string | null | undefined, productName: string) =>
      variantId ?? productName;
    const ppcByKey = new Map<string, number>();
    for (const e of inEntries) {
      const k = keyOf(e.variantId, e.productName);
      if (e.piecesPerCarton != null && !ppcByKey.has(k)) ppcByKey.set(k, e.piecesPerCarton);
    }

    // Live rate — fallback for any pre-snapshot sale rows. Each sale's FC value
    // converts at the lot's locked rate carried on the sale, so what the mini
    // owes and their markup stay fixed against later rate changes.
    const liveRate = (await this.currencyService.getRate(ctx.orgId))?.usdToFcRate ?? '1';
    const fcOf = (usd: Decimal, snapshot: string | null): Decimal =>
      usd.mul(new Decimal(snapshot ?? liveRate));

    const soldMap = new Map<
      string,
      {
        productName: string;
        variantId: string | null;
        variantLabel: string | null;
        qtySold: number;
        revenue: Decimal;
        agreedValue: Decimal;
        profit: Decimal;
        agreedValueFc: Decimal;
        profitFc: Decimal;
      }
    >();
    for (const s of sales) {
      const k = keyOf(s.variantId, s.productName);
      const cur =
        soldMap.get(k) ??
        {
          productName: s.productName,
          variantId: s.variantId ?? null,
          variantLabel: s.variantLabel ?? null,
          qtySold: 0,
          revenue: new Decimal(0),
          agreedValue: new Decimal(0),
          profit: new Decimal(0),
          agreedValueFc: new Decimal(0),
          profitFc: new Decimal(0),
        };
      const agreed = new Decimal(s.unitCost).mul(s.qtySold);
      const profit = new Decimal(s.profit);
      cur.qtySold += s.qtySold;
      cur.revenue = cur.revenue.plus(new Decimal(s.salePrice).mul(s.qtySold));
      cur.agreedValue = cur.agreedValue.plus(agreed);
      cur.profit = cur.profit.plus(profit);
      cur.agreedValueFc = cur.agreedValueFc.plus(fcOf(agreed, s.usdToFcRateSnapshot));
      cur.profitFc = cur.profitFc.plus(fcOf(profit, s.usdToFcRateSnapshot));
      soldMap.set(k, cur);
    }
    return [...soldMap.entries()].map(([k, v]) => ({
      productName: v.productName,
      variantId: v.variantId,
      variantLabel: v.variantLabel,
      qtySold: v.qtySold,
      piecesPerCarton: ppcByKey.get(k) ?? null,
      revenue: v.revenue.toFixed(4),
      agreedValue: v.agreedValue.toFixed(4),
      profit: v.profit.toFixed(4),
      agreedValueFc: v.agreedValueFc.toFixed(4),
      profitFc: v.profitFc.toFixed(4),
    }));
  }

  /**
   * Sales the mini rejected as mistakes inside the cycle boundary — the window
   * the handover settles. Keyed on `rejected_at`, not the sale date: what
   * belongs on this report is the correction that happened during this cycle.
   * (A mini can only reject inside their open cycle anyway — `SalesService`
   * refuses once a handover is pending or the sale is already settled — so the
   * two windows coincide; using the rejection instant is what makes that
   * explicit.)
   */
  private async computeRejectedLines(
    ctx: ActorContext,
    miniId: string,
    since: Date | null,
  ): Promise<HandoverRejectedLine[]> {
    const qb = this.saleRepo
      .createQueryBuilder('s')
      .where('s.org_id = :orgId', { orgId: ctx.orgId })
      .andWhere(ctx.shopId ? 's.shop_id = :shopId' : '1=1', { shopId: ctx.shopId })
      // tenancy-exempt: miniId names the PERSON whose books these are.
      .andWhere('s.owner_id = :miniId', { miniId })
      .andWhere('s.rejected_at IS NOT NULL')
      .orderBy('s.rejected_at', 'DESC');
    if (since) qb.andWhere('s.rejected_at > :since', { since });
    const rows = await qb.getMany();
    if (rows.length === 0) return [];

    const liveRate = (await this.currencyService.getRate(ctx.orgId))?.usdToFcRate ?? '1';
    return rows.map((s) => ({
      productName: s.productName,
      variantId: s.variantId ?? null,
      variantLabel: s.variantLabel ?? null,
      qtySold: s.qtySold,
      agreedValueFc: new Decimal(s.unitCost)
        .mul(s.qtySold)
        .mul(new Decimal(s.usdToFcRateSnapshot ?? liveRate))
        .toFixed(4),
      rejectedAt: (s.rejectedAt as Date).toISOString(),
      reason: s.rejectionReason,
    }));
  }

  /**
   * The optional team recorded on the consignments this cycle covers: everything
   * the employer gave the mini after `since` (their previous approved handover,
   * or all-time when null). Mirrors `computeSoldLines`' boundary, so approving a
   * handover materialises exactly the people who were out with the goods that
   * handover settles.
   *
   * A person given on several consignments in one cycle is listed once (earliest
   * give wins) — the point is who was out with the goods, not how many batches.
   * PENDING/REJECTED consignments are excluded: nobody went out with goods that
   * were never accepted.
   */
  private async computeTeamMembers(
    ctx: ActorContext,
    miniId: string,
    since: Date | null,
  ): Promise<{ id: string; name: string; phone: string | null }[]> {
    const qb = this.consignmentRepo
      .createQueryBuilder('c')
      .innerJoinAndSelect('c.teamMembers', 'tm')
      .where('c.supplier_org_id = :orgId', { orgId: ctx.orgId })
      .andWhere(ctx.shopId ? 'c.supplier_shop_id = :shopId' : '1=1', { shopId: ctx.shopId })
      .andWhere('c.debtor_id = :miniId', { miniId })
      .andWhere('c.status = :status', { status: ConsignmentStatus.ACCEPTED })
      .orderBy('c.created_at', 'ASC');
    if (since) qb.andWhere('c.confirmed_at > :since', { since });
    const requests = await qb.getMany();

    const byKey = new Map<string, { id: string; name: string; phone: string | null }>();
    for (const req of requests) {
      for (const m of req.teamMembers ?? []) {
        const key = `${m.name.trim().toLowerCase()}|${(m.phone ?? '').trim()}`;
        if (byKey.has(key)) continue;
        byKey.set(key, { id: m.id, name: m.name, phone: m.phone ?? null });
      }
    }
    return [...byKey.values()];
  }

  /**
   * Everything a mini still holds unsold, grouped per product (and per size for
   * sized products). Shared by the mini's handover preview — where it is the
   * list of goods coming back — and the owner's "still with them" breakdown.
   *
   * Depleted lots are read too, not skipped: they are what resolves a
   * fully-sold product's carton size, matching `inventory.listProducts` (first
   * NON-NULL piecesPerCarton across the product's lots).
   */
  private async unsoldStock(ctx: ActorContext, miniId: string): Promise<MiniUnsoldLine[]> {
    const inEntries = await this.entryRepo.find({
      where: {
        ...readScope(ctx),
        // tenancy-exempt: miniId names the PERSON holding the stock.
        ownerId: miniId,
        source: InventorySource.CONSIGNED_IN,
      },
    });
    // Identity key: sized products key by size (variantId); simple by name — so
    // different sizes of one group don't collapse into a single row.
    const keyOf = (variantId: string | null | undefined, productName: string) =>
      variantId ?? productName;
    const labels = await this.variantLabels(inEntries.map((e) => e.variantId));

    const ppcByKey = new Map<string, number>();
    for (const e of inEntries) {
      const k = keyOf(e.variantId, e.productName);
      if (e.piecesPerCarton != null && !ppcByKey.has(k)) ppcByKey.set(k, e.piecesPerCarton);
    }

    const liveRate = (await this.currencyService.getRate(ctx.orgId))?.usdToFcRate ?? '1';

    // Size count per group, so the client can tell whether what is left even
    // adds up to a whole carton.
    const groupIds = [...new Set(inEntries.map((e) => e.groupId).filter((g): g is string => !!g))];
    const sizeCounts = new Map<string, number>();
    if (groupIds.length > 0) {
      const variants = await this.variantRepo.find({ where: { groupId: In(groupIds) } });
      for (const v of variants) {
        sizeCounts.set(v.groupId, (sizeCounts.get(v.groupId) ?? 0) + 1);
      }
    }

    const rows = new Map<
      string,
      {
        productName: string;
        variantId: string | null;
        groupId: string | null;
        quantity: number;
        /** Σ agreed value, USD — divided back out for a blended unit price. */
        valueUsd: Decimal;
        valueFc: Decimal;
      }
    >();
    for (const e of inEntries) {
      if (e.quantityRemaining <= 0) continue;
      const k = keyOf(e.variantId, e.productName);
      const cur =
        rows.get(k) ??
        {
          productName: e.productName,
          variantId: e.variantId ?? null,
          groupId: e.groupId ?? null,
          quantity: 0,
          valueUsd: new Decimal(0),
          valueFc: new Decimal(0),
        };
      // CONSIGNED_IN.unitCost IS the agreed price the mini owes.
      const lotValue = new Decimal(e.unitCost).mul(e.quantityRemaining);
      cur.quantity += e.quantityRemaining;
      cur.valueUsd = cur.valueUsd.plus(lotValue);
      // Each lot converts at its OWN locked rate — a product held across two
      // consignments at different rates must not be flattened to one of them.
      cur.valueFc = cur.valueFc.plus(
        lotValue.mul(new Decimal(e.usdToFcRateSnapshot ?? liveRate)),
      );
      rows.set(k, cur);
    }

    return [...rows.entries()].map(([k, v]) => ({
      productName: v.productName,
      variantId: v.variantId,
      variantLabel: v.variantId ? labels.get(v.variantId) ?? null : null,
      groupId: v.groupId,
      groupSizeCount: v.groupId ? sizeCounts.get(v.groupId) ?? null : null,
      quantity: v.quantity,
      piecesPerCarton: ppcByKey.get(k) ?? null,
      // Blended across lots when one product came in at several agreed prices.
      agreedUnitPrice: v.quantity > 0 ? v.valueUsd.div(v.quantity).toFixed(4) : '0.0000',
      agreedValueFc: v.valueFc.toFixed(4),
    }));
  }

  /** Owner/full employee: what one of their minis is still holding unsold. */
  async miniUnsoldStock(ctx: ActorContext, miniUserId: string): Promise<MiniUnsoldLine[]> {
    await this.requireEmployment(ctx.effectiveOwnerId, miniUserId);
    return this.unsoldStock(ctx, miniUserId);
  }

  async handoverPreview(ctx: ActorContext): Promise<HandoverPreview> {
    const miniId = ctx.effectiveOwnerId;
    if (!ctx.employment) {
      throw new ForbiddenException('Only a mini employee has a handover');
    }

    // Boundary: everything sold AFTER the last approved handover is unsettled.
    const last = await this.settlementRepo.findOne({
      where: { miniId, status: MiniSettlementStatus.APPROVED },
      order: { approvedAt: 'DESC' },
    });
    const since = last?.approvedAt ?? null;

    const sold = await this.computeSoldLines(ctx, miniId, since);
    const rejected = await this.computeRejectedLines(ctx, miniId, since);

    // Unsold units still held — what the mini hands back. Same computation the
    // owner's "still with them" breakdown reads.
    const returns = await this.unsoldStock(ctx, miniId);

    const cashForSold = sold
      .reduce((sum, x) => sum.plus(new Decimal(x.agreedValue)), new Decimal(0))
      .toFixed(4);
    const profitMade = sold
      .reduce((sum, x) => sum.plus(new Decimal(x.profit)), new Decimal(0))
      .toFixed(4);
    const cashForSoldFc = sold
      .reduce((sum, x) => sum.plus(new Decimal(x.agreedValueFc)), new Decimal(0))
      .toFixed(4);
    const profitMadeFc = sold
      .reduce((sum, x) => sum.plus(new Decimal(x.profitFc)), new Decimal(0))
      .toFixed(4);

    const pendingExp = await this.miniExpenseRepo.find({
      where: { miniId, settlementId: IsNull() },
      order: { createdAt: 'DESC' },
    });
    const expenses: HandoverExpenseLine[] = pendingExp.map((e) => ({
      category: e.category,
      description: e.description ?? null,
      amount: new Decimal(e.amount).toFixed(4),
    }));
    const expensesFc = pendingExp
      .reduce((sum, e) => sum.plus(new Decimal(e.amount)), new Decimal(0))
      .toFixed(4);

    return {
      sold,
      returns,
      cashForSold,
      profitMade,
      cashForSoldFc,
      profitMadeFc,
      expensesFc,
      expensesDeducted: false,
      profitKeptFc: new Decimal(profitMadeFc).minus(expensesFc).toFixed(4),
      expenses,
      rejected,
    };
  }

  /**
   * Reading (or writing) a mini's records is only permitted through the
   * employment relationship — the caller must actually employ them.
   */
  private async requireEmployment(ownerId: string, miniUserId: string): Promise<Employment> {
    const employment = await this.employmentRepo.findOne({
      // tenancy-exempt: an employment is a relationship between two PEOPLE.
      where: { employerId: ownerId, employeeId: miniUserId },
      relations: { employee: true },
    });
    if (!employment) {
      throw new ForbiddenException('This mini employee is not one of yours');
    }
    return employment;
  }

  // ─── The team on the cycle in progress (not yet handed over) ──────────────

  /**
   * Who is out with the goods the mini is holding right now: everyone attached
   * to this cycle's consignments, plus anyone the owner added straight onto the
   * open cycle from the dashboard. Deduped by name+phone, the give-time entry
   * winning so someone recorded on both sides appears once.
   *
   * The window is the same one the handover settles (everything since the last
   * approved handover), so this list is exactly what approval will freeze onto
   * the settlement.
   */
  private async activeTeam(ctx: ActorContext, miniId: string): Promise<ActiveTeamMember[]> {
    const last = await this.settlementRepo.findOne({
      where: { miniId, status: MiniSettlementStatus.APPROVED },
      order: { approvedAt: 'DESC' },
    });
    const given = await this.computeTeamMembers(ctx, miniId, last?.approvedAt ?? null);

    // The mini heads their own team, so they lead the list. Synthesised, never a
    // row: they are an actual user, and the goods are already on their books.
    // The employer is the person side of the employment; the branch came in
    // with the context.
    const employerId = ctx.employment?.employerId ?? ctx.effectiveOwnerId;
    const employment = await this.requireEmployment(employerId, miniId);
    const self = employment.employee;
    const team: ActiveTeamMember[] = self
      ? [
          {
            id: self.id,
            name: self.name ?? self.username,
            phone: self.phone ?? null,
            source: 'SELF' as const,
          },
        ]
      : [];
    team.push(...given.map((m) => ({ ...m, source: 'GIVE' as const })));
    const seen = new Set(
      team.map((m) => `${m.name.trim().toLowerCase()}|${(m.phone ?? '').trim()}`),
    );
    const manual = await this.miniTeamRepo.find({
      // tenancy-exempt: miniId names the PERSON the team belongs to.
      where: { miniId, ...readScope(ctx), settlementId: IsNull() },
      order: { createdAt: 'ASC' },
    });
    for (const m of manual) {
      const key = `${m.name.trim().toLowerCase()}|${(m.phone ?? '').trim()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      team.push({ id: m.id, name: m.name, phone: m.phone, source: 'MANUAL' });
    }
    return team;
  }

  /** Mini employee: read-only view of who is out with them on this cycle. */
  async myActiveTeam(ctx: ActorContext): Promise<ActiveTeamMember[]> {
    if (!ctx.employment) {
      throw new ForbiddenException('Only a mini employee has a team');
    }
    return this.activeTeam(ctx, ctx.effectiveOwnerId);
  }

  /** Owner/full employee: the same list for one of their minis. */
  async miniActiveTeam(ctx: ActorContext, miniUserId: string): Promise<ActiveTeamMember[]> {
    return this.activeTeam(ctx, miniUserId);
  }

  /**
   * Add someone onto the cycle in progress. Stays pending (no settlement) until
   * the handover that closes the cycle claims it — the same lifecycle the mini's
   * expenses follow.
   */
  async addActiveTeamMember(
    ctx: ActorContext,
    miniUserId: string,
    dto: CreateMiniTeamMemberDto,
  ): Promise<MiniTeamMember> {
    const ownerId = ctx.effectiveOwnerId;
    await this.requireEmployment(ownerId, miniUserId);

    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Name is required');
    const phone = dto.phone?.trim() || null;

    // The same person twice on one cycle is a mis-tap, not a second teammate.
    const existing = await this.miniTeamRepo.findOne({
      // tenancy-exempt: miniId names the PERSON the team belongs to.
      where: { miniId: miniUserId, ...readScope(ctx), settlementId: IsNull(), name: ILike(name) },
    });
    if (existing) return existing;

    return this.miniTeamRepo.save(
      this.miniTeamRepo.create({
        miniId: miniUserId,
        ...writeScope(ctx),
        name,
        phone,
        settlementId: null,
      }),
    );
  }

  // ─── Owner/full employee: the team on an approved handover ────────────────

  /** Load a settlement the caller owns, or explain why they can't touch it. */
  private async ownedApprovedSettlement(
    ctx: ActorContext,
    settlementId: string,
  ): Promise<MiniSettlement> {
    const settlement = await this.settlementRepo.findOne({ where: { id: settlementId } });
    if (!settlement) throw new NotFoundException('Handover not found');
    if (settlement.orgId !== ctx.orgId || (ctx.shopId && settlement.shopId !== ctx.shopId)) {
      throw new ForbiddenException('This handover is not yours');
    }
    // The team is part of a settled cycle's record — there is nothing to attach
    // people to until the handover has actually been approved.
    if (settlement.status !== MiniSettlementStatus.APPROVED) {
      throw new BadRequestException('You can only record a team on an approved handover');
    }
    return settlement;
  }

  /**
   * Add someone who was out selling with the mini during the cycle this handover
   * closes. Owner-side and deliberately open-ended in time: who was actually
   * along is often only established after the goods come back.
   */
  async addTeamMember(
    ctx: ActorContext,
    settlementId: string,
    dto: CreateMiniTeamMemberDto,
  ): Promise<MiniTeamMember> {
    const settlement = await this.ownedApprovedSettlement(ctx, settlementId);

    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Name is required');
    const phone = dto.phone?.trim() || null;

    // The same person twice on one handover is a mis-tap, not a second teammate.
    const existing = await this.miniTeamRepo.findOne({
      where: { settlementId: settlement.id, name: ILike(name) },
    });
    if (existing) return existing;

    return this.miniTeamRepo.save(
      this.miniTeamRepo.create({
        miniId: settlement.miniId,
        // The branch of the handover itself, not the caller's header — the row
        // belongs to the cycle it records.
        orgId: settlement.orgId,
        shopId: settlement.shopId,
        name,
        phone,
        settlementId: settlement.id,
      }),
    );
  }

  async removeTeamMember(ctx: ActorContext, id: string): Promise<void> {
    const member = await this.miniTeamRepo.findOne({ where: { id } });
    if (!member) throw new NotFoundException('Team member not found');
    if (member.orgId !== ctx.orgId || (ctx.shopId && member.shopId !== ctx.shopId)) {
      throw new ForbiddenException('This team member is not on one of your handovers');
    }
    await this.miniTeamRepo.remove(member);
  }

  // ─── Mini employee: the expense ceiling for the open cycle ────────────────

  /**
   * The mini's expense budget for the cycle in progress. Computed off the agreed
   * value of what they have sold since their last approved handover — the same
   * boundary and the same FC-at-locked-rate arithmetic the handover itself uses,
   * so what the app shows here reconciles with the cash figures.
   */
  async expenseAllowance(ctx: ActorContext): Promise<MiniExpenseAllowance> {
    const miniId = ctx.effectiveOwnerId;
    if (!ctx.employment) {
      throw new ForbiddenException('Only a mini employee has an expense allowance');
    }
    const employment = await this.requireEmployment(ctx.employment.employerId, miniId);

    const last = await this.settlementRepo.findOne({
      where: { miniId, status: MiniSettlementStatus.APPROVED },
      order: { approvedAt: 'DESC' },
    });
    const sold = await this.computeSoldLines(ctx, miniId, last?.approvedAt ?? null);
    const soldFc = sold.reduce(
      (sum, l) => sum.plus(new Decimal(l.agreedValueFc)),
      new Decimal(0),
    );
    // Expenses come out of the mini's own markup, never the employer's goods
    // value: nothing sold above the agreed price means nothing to spend.
    const profitFc = Decimal.max(
      sold.reduce((sum, l) => sum.plus(new Decimal(l.profitFc)), new Decimal(0)),
      0,
    );

    const pending = await this.miniExpenseRepo.find({
      where: { miniId, settlementId: IsNull() },
    });
    const spentFc = pending.reduce((sum, e) => sum.plus(new Decimal(e.amount)), new Decimal(0));

    const pct = employment.expenseAllowancePct;
    const allowanceFc = profitFc.mul(new Decimal(pct)).div(100);
    const remainingFc = Decimal.max(allowanceFc.minus(spentFc), 0);
    return {
      pct: new Decimal(pct).toFixed(2),
      basis: 'PROFIT',
      soldFc: soldFc.toFixed(4),
      profitFc: profitFc.toFixed(4),
      allowanceFc: allowanceFc.toFixed(4),
      spentFc: spentFc.toFixed(4),
      remainingFc: remainingFc.toFixed(4),
    };
  }

  // ─── Mini employee: record / list / remove pending expenses (FC) ───────────

  async createExpense(ctx: ActorContext, dto: CreateMiniExpenseDto): Promise<MiniExpense> {
    const miniId = ctx.effectiveOwnerId;
    if (!ctx.employment) {
      throw new ForbiddenException('Only a mini employee can record handover expenses');
    }
    const ownerId = ctx.employment.employerId;

    // Idempotent for offline retries.
    if (dto.clientId) {
      const existing = await this.miniExpenseRepo.findOne({
        where: { miniId, clientId: dto.clientId },
      });
      if (existing) return existing;
    }

    // Gate: only while the mini currently holds goods from the employer
    // (they owe an outstanding balance for this cycle).
    const debt = await this.supplierDebtRepo.findOne({
      where: {
        // tenancy-exempt: the two PEOPLE either side of the balance.
        ownerId: miniId,
        supplierUserId: ownerId,
        ...readScope(ctx),
      },
    });
    const outstanding = debt ? new Decimal(debt.outstandingBalance) : new Decimal(0);
    if (outstanding.lte(0)) {
      throw new BadRequestException(
        'You can only record expenses while you have products from your employer to sell',
      );
    }

    const amount = new Decimal(dto.amount);
    if (amount.lte(0)) {
      throw new BadRequestException('Amount must be greater than zero');
    }

    // Spending ceiling: a share of their PROFIT this cycle (what they sold above
    // the agreed price) — the expenses are theirs, paid from their markup, so
    // the budget grows as they sell above the agreed price. Checked against the
    // running total of this cycle's claims, not just this one expense.
    const allowance = await this.expenseAllowance(ctx);
    const remaining = new Decimal(allowance.remainingFc);
    if (amount.gt(remaining)) {
      const fc = (v: Decimal | string) =>
        new Intl.NumberFormat('fr-CD').format(Math.trunc(Number(v)));
      throw new BadRequestException({
        // toFixed() with no argument drops trailing zeros: "5", not "5.00".
        message:
          `Expenses are capped at ${new Decimal(allowance.pct).toFixed()}% of your profit. You have made ` +
          `${fc(allowance.profitFc)} FC profit this round, giving you ${fc(allowance.allowanceFc)} FC ` +
          `to spend — ${fc(allowance.spentFc)} FC already claimed, so ${fc(remaining)} FC left.`,
        code: EXPENSE_OVER_LIMIT,
      });
    }

    const expense = this.miniExpenseRepo.create({
      miniId,
      ...writeScope(ctx),
      amount: amount.toFixed(4),
      category: dto.category,
      description: dto.description ?? null,
      clientId: dto.clientId ?? null,
      settlementId: null,
      bookedExpenseId: null,
    });
    return this.miniExpenseRepo.save(expense);
  }

  async listPendingExpenses(ctx: ActorContext): Promise<MiniExpense[]> {
    return this.miniExpenseRepo.find({
      where: { miniId: ctx.effectiveOwnerId, settlementId: IsNull() },
      order: { createdAt: 'DESC' },
    });
  }

  /** Every expense the mini has ever recorded — pending AND already handed over
   *  (settlementId set). Powers the mini's full expense history screen. */
  async listAllExpenses(ctx: ActorContext): Promise<MiniExpense[]> {
    return this.miniExpenseRepo.find({
      where: { miniId: ctx.effectiveOwnerId },
      order: { createdAt: 'DESC' },
    });
  }

  async removeExpense(ctx: ActorContext, id: string): Promise<void> {
    const expense = await this.miniExpenseRepo.findOne({
      where: { id, miniId: ctx.effectiveOwnerId },
    });
    if (!expense) throw new NotFoundException('Expense not found');
    if (expense.settlementId) {
      throw new BadRequestException('This expense is already part of a submitted handover');
    }
    await this.miniExpenseRepo.remove(expense);
  }

  // ─── Owner/full employee: list incoming handovers ──────────────────────────

  async findIncoming(ctx: ActorContext): Promise<MiniSettlement[]> {
    return this.settlementRepo.find({
      where: readScope(ctx),
      relations: { mini: true, items: true, payment: true, expenses: true, team: true },
      order: { createdAt: 'DESC' },
    });
  }

  // ─── Owner/full employee: approve a handover (atomic) ──────────────────────

  async approve(ctx: ActorContext, id: string): Promise<MiniSettlement> {
    const ownerId = ctx.effectiveOwnerId;
    const actorId = ctx.actorId !== ownerId ? ctx.actorId : null;

    const settlement = await this.settlementRepo.findOne({
      where: { id, status: MiniSettlementStatus.PENDING },
      relations: { items: true },
    });
    if (!settlement) throw new NotFoundException('Pending handover not found');
    if (settlement.orgId !== ctx.orgId || (ctx.shopId && settlement.shopId !== ctx.shopId)) {
      throw new ForbiddenException('This handover is not addressed to you');
    }
    const miniId = settlement.miniId;

    // Where the mini's goods came FROM decides where the unsold ones go BACK to
    // (SHOP_CUSTODY_PLAN.md §3.6). Consigned out of a custodian's volume, they
    // return into that volume and he hands them on at his own handover — he is
    // the one who is accountable for them. Given off the owner's own shelf, as
    // every consignment before this feature was, this is null and the returns
    // rejoin unassigned stock exactly as they always have.
    const returnCustody = await this.custody.custodyForMini(
      miniId,
      settlement.orgId,
      settlement.shopId,
    );
    const restockCustodian = returnCustody?.custodianId ?? null;

    return this.dataSource.transaction(async (manager) => {
      const credit = await manager.findOne(DebtorCredit, {
        // The owner's credit for this mini — held by the owner approving.
        where: { ...holderScope(ctx), debtorUserId: miniId },
      });
      if (!credit) {
        throw new BadRequestException('No credit record found for this mini employee');
      }
      // Mirror debt on the mini's books (created alongside the CONSIGNED_IN entry).
      const debt = await manager.findOne(SupplierDebt, {
        where: {
        // tenancy-exempt: the two PEOPLE either side of the balance.
        ownerId: miniId,
        supplierUserId: ownerId,
        ...readScope(ctx),
      },
      });

      // ── Returns: unsold goods flow back to the owner's sellable stock ──
      for (const item of settlement.items) {
        const qty = item.quantity;
        // Sized products match every lookup by size (variantId); simple by name.
        const bySource = (ownerIdArg: string, source: InventorySource, extra: Record<string, unknown> = {}) =>
          item.variantId
            ? { ownerId: ownerIdArg, variantId: item.variantId, source, ...extra }
            : { ownerId: ownerIdArg, productName: ILike(item.productName), source, ...extra };

        // Mini side: deduct the returned qty from their CONSIGNED_IN stock (FIFO).
        const miniEntries = (
          await manager.find(InventoryEntry, {
            where: bySource(miniId, InventorySource.CONSIGNED_IN),
            order: { createdAt: 'ASC' },
          })
        ).filter((e) => e.quantityRemaining > 0);
        const available = miniEntries.reduce((sum, e) => sum + e.quantityRemaining, 0);
        if (available < qty) {
          throw new BadRequestException(
            `Mini employee no longer has ${qty} unsold "${item.productName}" (has ${available})`,
          );
        }
        // Reverse the debt at each lot's OWN agreed price as we FIFO-deduct.
        // Returned units can span batches consigned at different agreed prices
        // (multi-batch, same product); valuing them all at a single snapshot
        // price leaves a residual so "Owes you" never fully clears even though
        // no goods remain. Accumulating per-lot keeps the debt exact.
        let remaining = qty;
        let returnValueDec = new Decimal(0);
        for (const entry of miniEntries) {
          if (remaining === 0) break;
          const deduct = Math.min(entry.quantityRemaining, remaining);
          const before = entry.quantityRemaining;
          entry.quantityRemaining -= deduct;
          remaining -= deduct;
          returnValueDec = returnValueDec.plus(new Decimal(entry.unitCost).mul(deduct));
          await manager.save(InventoryEntry, entry);
          await this.stockMovements.record(manager, {
            ownerId: miniId,
            entry,
            reason: StockMovementReason.CONSIGN_RETURN_OUT,
            qty: deduct,
            qtyBefore: before,
          });
        }

        // Owner side: wind down the CONSIGNED_OUT tracking entries (FIFO, best-effort).
        const ownerOut = (
          await manager.find(InventoryEntry, {
            where: bySource(ownerId, InventorySource.CONSIGNED_OUT, { debtorUserId: miniId }),
            order: { createdAt: 'ASC' },
          })
        ).filter((e) => e.quantityRemaining > 0);
        let toReduce = qty;
        for (const entry of ownerOut) {
          if (toReduce === 0) break;
          const dec = Math.min(entry.quantityRemaining, toReduce);
          entry.quantityRemaining -= dec;
          toReduce -= dec;
          await manager.save(InventoryEntry, entry);
        }

        // Returns rejoin the owner's OWN stock by increasing the QUANTITY on
        // their existing lot for this product — never creating a new lot priced
        // at the mini's agreed price. A return adjusts quantities only; the
        // owner's cost + selling prices are left untouched. Prefer a PERSONAL
        // lot, then SUPPLIER; only fall back to a fresh lot if the owner has
        // none (rare — they must have held it to consign it).
        // `IsNull()` when no custody applies — which is what every lot that
        // pre-dates this feature carries, so the lookup is unchanged for them.
        const restockHolder = { custodianId: restockCustodian ?? IsNull() };
        let restockLot = await manager.findOne(InventoryEntry, {
          where: bySource(ownerId, InventorySource.PERSONAL, restockHolder),
          order: { createdAt: 'DESC' },
        });
        if (!restockLot) {
          restockLot = await manager.findOne(InventoryEntry, {
            where: bySource(ownerId, InventorySource.SUPPLIER, restockHolder),
            order: { createdAt: 'DESC' },
          });
        }

        let qtyBefore: number;
        if (restockLot) {
          qtyBefore = restockLot.quantityRemaining;
          restockLot.quantityRemaining += qty;
          restockLot.quantityOriginal += qty;
          restockLot = await manager.save(InventoryEntry, restockLot);
        } else {
          // No existing lot — recreate one at the owner's original cost. Use the
          // cost (not the mini's agreed price) as the selling-price placeholder.
          // Carry the group/size tags so a sized return re-groups correctly.
          const ownerCost = ownerOut[0]?.unitCost ?? item.agreedUnitPrice;
          qtyBefore = 0;
          restockLot = await manager.save(
            InventoryEntry,
            manager.create(InventoryEntry, {
              ownerId: ctx.effectiveOwnerId,
              ...writeScope(ctx),
              source: InventorySource.PERSONAL,
              productName: item.productName,
              groupId: item.variantId ? ownerOut[0]?.groupId ?? null : null,
              variantId: item.variantId ?? null,
              unitCost: ownerCost,
              sellingPrice: ownerCost,
              category: null,
              quantityOriginal: qty,
              quantityRemaining: qty,
              piecesPerCarton: ownerOut[0]?.piecesPerCarton ?? null,
              custodianId: restockCustodian,
              actorId,
            }),
          );
        }
        await this.stockMovements.record(manager, {
          ownerId: ctx.effectiveOwnerId,
          entry: restockLot,
          reason: StockMovementReason.CONSIGN_RETURN_IN,
          qty,
          qtyBefore,
        });

        // Record on the settlement item the owner's original cost for the
        // returned units (audit) — not the mini's agreed price.
        item.unitCost = ownerOut[0]?.unitCost ?? item.agreedUnitPrice;
        await manager.save(MiniSettlementItem, item);

        // Debt reversal: the mini no longer owes for the returned units. Reduce
        // both totalCreditGiven and outstanding so the invariant holds
        // (outstanding = totalCreditGiven − totalReceived). Value is the per-lot
        // sum accumulated above, not a single snapshot price.
        const returnValue = returnValueDec.toFixed(4);
        credit.totalCreditGiven = new Decimal(credit.totalCreditGiven).minus(returnValue).toFixed(4);
        credit.outstandingBalance = new Decimal(credit.outstandingBalance).minus(returnValue).toFixed(4);
        if (debt) {
          debt.totalCreditReceived = new Decimal(debt.totalCreditReceived).minus(returnValue).toFixed(4);
          debt.outstandingBalance = new Decimal(debt.outstandingBalance).minus(returnValue).toFixed(4);
        }
      }

      // ── Cash: books once as a differentiated DEBTOR_TO_OWNER payment ──
      const cash = new Decimal(settlement.cashAmount);
      if (cash.gt(0)) {
        credit.totalReceived = new Decimal(credit.totalReceived).plus(cash).toFixed(4);
        credit.outstandingBalance = new Decimal(credit.outstandingBalance).minus(cash).toFixed(4);
        if (debt) {
          debt.totalPaid = new Decimal(debt.totalPaid).plus(cash).toFixed(4);
          debt.outstandingBalance = new Decimal(debt.outstandingBalance).minus(cash).toFixed(4);
        }
      }

      await manager.save(DebtorCredit, credit);
      if (debt) await manager.save(SupplierDebt, debt);

      if (cash.gt(0)) {
        const payment = manager.create(Payment, {
          ...writeScope(ctx),
          amount: cash.toFixed(4),
          note: settlement.note ?? 'Mini-employee handover',
          direction: PaymentDirection.DEBTOR_TO_OWNER,
          status: PaymentStatus.APPROVED,
          remainingBalance: credit.outstandingBalance,
          debtorCreditId: credit.id,
          paidByUserId: miniId,
          paidToUserId: ownerId,
          actorId,
        });
        const savedPayment = await manager.save(Payment, payment);
        settlement.paymentId = savedPayment.id;
      }

      // ── Expenses ──
      // PROFIT basis (current): the mini paid their expenses from their own
      // markup and handed over the full agreed value — nothing books on the
      // employer's books; the expenses stay on the handover as its record.
      // SOLD basis (handovers submitted before the change): the old rule — the
      // expenses netted the cash down and book as the owner's FC expenses.
      const rateRow = await this.currencyService.getRate(ctx.orgId);
      const systemRate = rateRow?.usdToFcRate ?? null;
      const claimedExpenses =
        settlement.expenseAllowanceBasis === 'SOLD'
          ? await manager.find(MiniExpense, { where: { settlementId: settlement.id } })
          : [];
      for (const me of claimedExpenses) {
        const booked = manager.create(Expense, {
          // The mini's spending books against the branch approving the
          // handover — the same branch whose cash it came out of.
          ...writeScope(ctx),
          actorId: me.miniId,
          amount: new Decimal(me.amount).toFixed(4),
          currency: ExpenseCurrency.FC,
          category: (me.category as ExpenseCategory) ?? ExpenseCategory.OTHER,
          description: me.description ?? null,
          usdToFcRateSnapshot: systemRate ? new Decimal(systemRate).toFixed(4) : null,
          date: new Date(),
        });
        const savedExpense = await manager.save(Expense, booked);
        me.bookedExpenseId = savedExpense.id;
        await manager.save(MiniExpense, me);
      }

      // ── Team: materialise whoever the owner attached to this cycle's
      // consignments onto the settlement, so the record of who was out with the
      // goods lands with the handover that closes them. The owner can add to or
      // prune this list on the dashboard afterwards. ──
      const previous = await manager.findOne(MiniSettlement, {
        where: { miniId, status: MiniSettlementStatus.APPROVED },
        order: { approvedAt: 'DESC' },
      });
      const cycleTeam = await this.computeTeamMembers(ctx, miniId,
        previous?.approvedAt ?? null,
      );
      // Anyone added straight onto the open cycle from the dashboard is already
      // a row — claim those rather than re-creating them, and skip any give-time
      // teammate they duplicate, or the settlement lists that person twice.
      const pendingTeam = await manager.find(MiniTeamMember, {
        // tenancy-exempt: miniId names the PERSON the team belongs to.
      where: { miniId, ...readScope(ctx), settlementId: IsNull() },
      });
      const alreadyOnTeam = new Set(
        pendingTeam.map((m) => `${m.name.trim().toLowerCase()}|${(m.phone ?? '').trim()}`),
      );
      for (const member of cycleTeam) {
        const key = `${member.name.trim().toLowerCase()}|${(member.phone ?? '').trim()}`;
        if (alreadyOnTeam.has(key)) continue;
        alreadyOnTeam.add(key);
        await manager.save(
          MiniTeamMember,
          manager.create(MiniTeamMember, {
            miniId,
            ...writeScope(ctx),
            name: member.name,
            phone: member.phone,
            settlementId: settlement.id,
          }),
        );
      }
      for (const m of pendingTeam) {
        m.settlementId = settlement.id;
        await manager.save(MiniTeamMember, m);
      }

      // ── Commission: seal the employment's CURRENT rate onto this handover —
      // this is the moment it starts earning ("from the day the percentage is
      // set" = every handover approved after that). A later rate change never
      // rewrites what this handover pays the mini. Null when no commission. ──
      const employment = await manager.findOne(Employment, {
        // tenancy-exempt: an employment is a relationship between two PEOPLE.
        where: { employerId: ownerId, employeeId: miniId },
      });
      settlement.commissionPct = employment?.commissionPct ?? null;

      // ── Mini profits drawer: the profit handed over with this handover —
      // what they sold above the agreed price, minus their expenses — goes to
      // its own drawer (not business cash). Stamped once, at approval. Older
      // SOLD-basis handovers: the business paid the expenses, so none deducted. ──
      settlement.profitHandedFc = await this.profitHandedFc(manager, settlement);

      settlement.status = MiniSettlementStatus.APPROVED;
      settlement.approvedAt = new Date();
      settlement.actorId = actorId;
      return manager.save(MiniSettlement, settlement);
    });
  }

  /** Profit made this cycle (sold lines' markup, FC) minus the expenses claimed on it; never below 0. */
  private async profitHandedFc(manager: EntityManager, settlement: MiniSettlement): Promise<string> {
    const profit = (settlement.soldLines ?? []).reduce(
      (sum, l) => sum.plus(new Decimal(l.profitFc || 0)),
      new Decimal(0),
    );
    const expenses =
      settlement.expenseAllowanceBasis === 'PROFIT'
        ? await manager.find(MiniExpense, { where: { settlementId: settlement.id } })
        : [];
    const spent = expenses.reduce((sum, e) => sum.plus(new Decimal(e.amount)), new Decimal(0));
    return Decimal.max(profit.minus(spent), 0).toFixed(4);
  }

  // ─── Owner/full employee: real-time activity for one mini employee ─────────

  async miniActivity(
    ctx: ActorContext,
    miniUserId: string,
    query: MiniActivityQueryDto,
  ): Promise<MiniActivity> {
    const ownerId = ctx.effectiveOwnerId;

    const employment = await this.requireEmployment(ownerId, miniUserId);

    const from = query.dateFrom ? new Date(query.dateFrom) : null;
    // Accept both a date-only bound (YYYY-MM-DD → end of that day) and a full
    // ISO timestamp — the dashboard's handover-window navigator passes precise
    // cycle boundaries (a handover's approval instant), not just a calendar day.
    const to = query.dateTo
      ? new Date(query.dateTo.includes('T') ? query.dateTo : query.dateTo + 'T23:59:59.999')
      : null;

    // Sales the mini recorded on their own books within the window.
    const saleQb = this.saleRepo
      .createQueryBuilder('s')
      .where('s.org_id = :orgId', { orgId: ctx.orgId })
      .andWhere(ctx.shopId ? 's.shop_id = :shopId' : '1=1', { shopId: ctx.shopId })
      // tenancy-exempt: miniUserId names the PERSON whose books these are.
      .andWhere('s.owner_id = :miniUserId', { miniUserId })
      .andWhere('s.rejected_at IS NULL')
      .orderBy('s.created_at', 'DESC');
    if (from) saleQb.andWhere('s.created_at >= :from', { from });
    if (to) saleQb.andWhere('s.created_at <= :to', { to });
    const saleRows = await saleQb.getMany();

    // Live rate — fallback for any pre-snapshot rows. Each row's FC value uses
    // its own batch's locked rate so multi-batch totals are exact per batch.
    const liveRate = (await this.currencyService.getRate(ctx.orgId))?.usdToFcRate ?? '1';
    const fcOf = (usd: Decimal, snapshot: string | null): Decimal =>
      usd.mul(new Decimal(snapshot ?? liveRate));

    let soldUnits = 0;
    let soldAtSalePrice = new Decimal(0);
    let soldAtAgreedPrice = new Decimal(0);
    let markup = new Decimal(0);
    let soldAtSalePriceFc = new Decimal(0);
    let soldAtAgreedPriceFc = new Decimal(0);
    let markupFc = new Decimal(0);
    const sales: MiniActivitySale[] = saleRows.map((s) => {
      const saleTotal = new Decimal(s.salePrice).mul(s.qtySold);
      const agreedTotal = new Decimal(s.unitCost).mul(s.qtySold);
      const profit = new Decimal(s.profit);
      soldUnits += s.qtySold;
      soldAtSalePrice = soldAtSalePrice.plus(saleTotal);
      // For a mini's consigned-in sale, unitCost == the agreed price they owe.
      soldAtAgreedPrice = soldAtAgreedPrice.plus(agreedTotal);
      markup = markup.plus(profit);
      soldAtSalePriceFc = soldAtSalePriceFc.plus(fcOf(saleTotal, s.usdToFcRateSnapshot));
      soldAtAgreedPriceFc = soldAtAgreedPriceFc.plus(fcOf(agreedTotal, s.usdToFcRateSnapshot));
      markupFc = markupFc.plus(fcOf(profit, s.usdToFcRateSnapshot));
      return {
        id: s.id,
        productName: s.productName,
        qtySold: s.qtySold,
        salePrice: new Decimal(s.salePrice).toFixed(4),
        agreedUnitPrice: new Decimal(s.unitCost).toFixed(4),
        markup: new Decimal(s.profit).toFixed(4),
        usdToFcRateSnapshot: s.usdToFcRateSnapshot ?? null,
        date: s.date,
      };
    });

    // Value given to the mini within the window (owner-side CONSIGNED_OUT).
    const givenQb = this.entryRepo
      .createQueryBuilder('e')
      // Owner-side CONSIGNED_OUT lots, held by the owner viewing.
      .where(...holderCond('e', ctx))
      .andWhere('e.source = :src', { src: InventorySource.CONSIGNED_OUT })
      .andWhere('e.debtor_user_id = :miniUserId', { miniUserId });
    // "What you gave" shares the selected window with the sales feed — the
    // dashboard navigator scopes both to one handover cycle at a time.
    if (from) givenQb.andWhere('e.created_at >= :from', { from });
    if (to) givenQb.andWhere('e.created_at <= :to', { to });
    givenQb.orderBy('e.created_at', 'DESC');
    const givenEntries = await givenQb.getMany();
    let givenInPeriod = new Decimal(0);
    let givenInPeriodFc = new Decimal(0);
    let givenUnitsInPeriod = 0;
    const given: MiniActivityGiven[] = givenEntries.map((e) => {
      const agreedValue = new Decimal(e.sellingPrice).mul(e.quantityOriginal);
      givenInPeriod = givenInPeriod.plus(agreedValue);
      givenInPeriodFc = givenInPeriodFc.plus(fcOf(agreedValue, e.usdToFcRateSnapshot));
      givenUnitsInPeriod += e.quantityOriginal;
      return {
        productName: e.productName,
        quantity: e.quantityOriginal,
        agreedUnitPrice: new Decimal(e.sellingPrice).toFixed(4),
        usdToFcRateSnapshot: e.usdToFcRateSnapshot ?? null,
        agreedValueFc: fcOf(agreedValue, e.usdToFcRateSnapshot).toFixed(4),
        date: e.createdAt,
      };
    });

    // Current (point-in-time) debt + unsold stock still with the mini.
    const credit = await this.debtorCreditRepo.findOne({
      where: { ...holderScope(ctx), debtorUserId: miniUserId },
    });
    const inEntries = await this.entryRepo.find({
      where: {
        ...readScope(ctx),
        // tenancy-exempt: miniUserId names the PERSON holding the stock.
        ownerId: miniUserId,
        source: InventorySource.CONSIGNED_IN,
      },
    });
    const stillOutUnits = inEntries.reduce((sum, e) => sum + e.quantityRemaining, 0);

    return {
      miniUserId,
      miniUsername: employment.employee?.username ?? '',
      dateFrom: query.dateFrom ?? null,
      dateTo: query.dateTo ?? null,
      givenInPeriod: givenInPeriod.toFixed(4),
      givenUnitsInPeriod,
      given,
      outstanding: credit ? new Decimal(credit.outstandingBalance).toFixed(4) : '0.0000',
      totalCreditGiven: credit ? new Decimal(credit.totalCreditGiven).toFixed(4) : '0.0000',
      totalReceived: credit ? new Decimal(credit.totalReceived).toFixed(4) : '0.0000',
      stillOutUnits,
      soldUnits,
      soldAtSalePrice: soldAtSalePrice.toFixed(4),
      soldAtAgreedPrice: soldAtAgreedPrice.toFixed(4),
      markup: markup.toFixed(4),
      givenInPeriodFc: givenInPeriodFc.toFixed(4),
      soldAtSalePriceFc: soldAtSalePriceFc.toFixed(4),
      soldAtAgreedPriceFc: soldAtAgreedPriceFc.toFixed(4),
      markupFc: markupFc.toFixed(4),
      sales,
    };
  }

  // ─── Owner/full employee: reject a handover ────────────────────────────────

  async reject(ctx: ActorContext, id: string): Promise<MiniSettlement> {
    const ownerId = ctx.effectiveOwnerId;
    const actorId = ctx.actorId !== ownerId ? ctx.actorId : null;

    const settlement = await this.settlementRepo.findOne({
      where: { id, status: MiniSettlementStatus.PENDING },
    });
    if (!settlement) throw new NotFoundException('Pending handover not found');
    if (settlement.orgId !== ctx.orgId || (ctx.shopId && settlement.shopId !== ctx.shopId)) {
      throw new ForbiddenException('This handover is not addressed to you');
    }
    // Release the claimed expenses back to pending so the mini can re-submit.
    await this.miniExpenseRepo.update({ settlementId: id }, { settlementId: null });
    settlement.status = MiniSettlementStatus.REJECTED;
    settlement.actorId = actorId;
    return this.settlementRepo.save(settlement);
  }
}
