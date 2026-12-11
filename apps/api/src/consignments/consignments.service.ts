import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  FindOperator,
  FindOptionsRelations,
  FindOptionsWhere,
  ILike,
  In,
  IsNull,
  Repository,
} from 'typeorm';
import Decimal from 'decimal.js';
import type { EntityManager } from 'typeorm';
import {
  ConsignmentItem,
  ConsignmentLotDraw,
  ConsignmentRequest,
  ConsignmentStatus,
  ConsignmentTeamMember,
  DebtorCredit,
  InventoryEntry,
  InventorySource,
  ProductGroup,
  ProductVariant,
  StockMovementReason,
  SupplierDebt,
  User,
  QuantityDiscount,
} from '../entities';
import { discountGivenPrice, tiersForGive, type QuantityDiscountTiers } from '../quantity-discounts/quantity-discount.util';
import { givenGoodsPrices, landingPrices } from '../inventory/remembered-prices';
import { CreateConsignmentDto } from './dto/create-consignment.dto';
import { ListConsignmentsDto } from './dto/list-consignments.dto';
import { pageWindow, toPaginated, type Paginated } from '../common/pagination';
import { StockMovementsService } from '../stock-movements/stock-movements.service';
import { PricingService } from '../pricing/pricing.service';
import { CurrencyService } from '../currency/currency.service';
import { CustodyService } from '../custody/custody.service';
import { ActorContext } from '../common/types/actor-context';
import { holderScope, readScope, requireShop } from '../common/shop-scope';

/** Last price a product (or one size of it) was given to one recipient at. */
export interface LastGivenPrice {
  productName: string;
  /** Set for one size of a sized product. */
  variantId: string | null;
  /** USD per piece. */
  agreedUnitPrice: string;
  givenAt: string;
}

@Injectable()
export class ConsignmentsService {
  constructor(
    @InjectRepository(ConsignmentRequest)
    private readonly requestRepo: Repository<ConsignmentRequest>,
    @InjectRepository(ConsignmentItem)
    private readonly itemRepo: Repository<ConsignmentItem>,
    @InjectRepository(ConsignmentTeamMember)
    private readonly teamMemberRepo: Repository<ConsignmentTeamMember>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(InventoryEntry)
    private readonly entryRepo: Repository<InventoryEntry>,
    @InjectRepository(DebtorCredit)
    private readonly debtorCreditRepo: Repository<DebtorCredit>,
    @InjectRepository(ProductGroup)
    private readonly groupRepo: Repository<ProductGroup>,
    @InjectRepository(ProductVariant)
    private readonly variantRepo: Repository<ProductVariant>,
    private readonly dataSource: DataSource,
    private readonly stockMovements: StockMovementsService,
    private readonly pricingService: PricingService,
    private readonly currencyService: CurrencyService,
    private readonly custody: CustodyService,
  ) {}

  /**
   * SUPPLIER + PERSONAL where-clause for an owner's sellable stock, matched by
   * size (variantId) when given, else by product name — mirrors
   * sales.service.fetchSellableLots.
   */
  private stockWhere(
    scope: {
      orgId: string;
      shopId?: string;
      ownerId?: string;
      /** Custody narrows the shelf; `IsNull()` means unassigned stock (§3.4). */
      custodianId?: string | FindOperator<string>;
    },
    key: { productName?: string; variantId?: string | null },
  ): Array<Record<string, unknown>> {
    const base = key.variantId
      ? { variantId: key.variantId }
      : { productName: ILike((key.productName ?? '').trim().toLowerCase()) };
    return [
      { ...scope, ...base, source: InventorySource.SUPPLIER },
      { ...scope, ...base, source: InventorySource.PERSONAL },
    ];
  }

  // ─── Supplier: create a consignment request ────────────────────────────────

  async create(ctx: ActorContext, dto: CreateConsignmentDto): Promise<ConsignmentRequest> {
    const supplierId = ctx.effectiveOwnerId;
    const actorId = ctx.actorId !== supplierId ? ctx.actorId : null;

    const debtor = await this.userRepo.findOne({ where: { id: dto.debtorUserId } });
    if (!debtor) throw new NotFoundException('Debtor user not found');
    if (debtor.id === supplierId) {
      throw new BadRequestException('You cannot consign goods to yourself');
    }

    // Which volume these goods leave, when a custodian is the one giving them
    // out (SHOP_CUSTODY_PLAN.md §3.6). Resolved before the stock checks so the
    // availability shown here is the same shelf `confirm` will deduct from —
    // otherwise a give could pass validation and then fail on acceptance.
    const custodyId = await this.custody.myOpenCustodyId(ctx);
    const givingCustody = await this.custody.custodyById(custodyId);
    const giveFrom: string | FindOperator<string> = givingCustody
      ? givingCustody.custodianId
      : IsNull();

    // The owner's quantity discount on what they give (never an employee's).
    let giveTiers: QuantityDiscountTiers | null = null;
    if (dto.applyQuantityDiscount) {
      if (ctx.tier !== 'OWNER') {
        throw new ForbiddenException('Only the owner can apply a discount to goods given');
      }
      giveTiers = tiersForGive(await this.requestRepo.manager.findOne(QuantityDiscount, { where: readScope(ctx) }));
      if (!giveTiers) {
        throw new BadRequestException('Quantity discounts are switched off — turn them on in Settings first');
      }
    }

    // Soft-validate stock + apply pricing rule per item
    const itemEntities: ConsignmentItem[] = [];
    for (const dto_item of dto.items) {
      // Sized products: resolve the size and derive the (group) product name +
      // carton composition from it. Simple products stay name-keyed.
      let variant: ProductVariant | null = null;
      let group: ProductGroup | null = null;
      if (dto_item.variantId) {
        variant = await this.variantRepo.findOne({ where: { id: dto_item.variantId } });
        if (!variant) throw new NotFoundException('Size not found');
        group = await this.groupRepo.findOne({ where: { id: variant.groupId } });
      }
      const productName = (group?.name ?? dto_item.productName).trim().toLowerCase();
      const key = variant ? { variantId: variant.id } : { productName };

      const available = await this.countAvailableStock(ctx, key, giveFrom);
      if (available < dto_item.quantity) {
        throw new BadRequestException(
          `Insufficient stock for "${productName}". Available: ${available}, requested: ${dto_item.quantity}`,
        );
      }

      const priceCheck = await this.pricingService.applyEmployeePriceRule({
        ctx,
        productName,
        submittedUnitPrice: dto_item.agreedUnitPrice,
        discountReason: dto_item.discountReason,
        // Sized products enforce the size's own standard price (null for the
        // owner, whose action always passes through).
        standardPrice: variant ? variant.sellingPrice : undefined,
      });

      const stockEntries = await this.getStockEntriesSorted(ctx, key, giveFrom);
      const unitCost = stockEntries[0]?.unitCost ?? priceCheck.effectiveUnitPrice;
      const piecesPerCarton = variant
        ? variant.piecesPerCarton
        : stockEntries[0]?.piecesPerCarton ?? null;

      // Each item gets the tier its own quantity reaches; the price before it is kept.
      const discount = giveTiers
        ? discountGivenPrice(priceCheck.effectiveUnitPrice, dto_item.quantity, piecesPerCarton, giveTiers)
        : null;
      const discounted = !!discount?.originalPrice;

      itemEntities.push(
        this.itemRepo.create({
          productName,
          variantId: variant?.id ?? null,
          groupId: variant?.groupId ?? null,
          quantity: dto_item.quantity,
          agreedUnitPrice: discounted ? discount!.price : priceCheck.effectiveUnitPrice,
          unitCost,
          actorId,
          originalUnitPrice: discounted ? discount!.originalPrice : priceCheck.originalUnitPrice,
          discountReason: discounted
            ? discount!.reason
            : priceCheck.originalUnitPrice
              ? dto_item.discountReason ?? null
              : null,
          quantityDiscountPct: discounted ? discount!.pct.toFixed(2) : null,
          piecesPerCarton,
        }),
      );
    }

    // Lock the FC/USD rate at give-time. Carried onto the recipient's
    // CONSIGNED_IN lot at confirm and every sale from it, so a mini employee's
    // agreement (what they owe) never shifts when the system rate later changes.
    const rateRow = await this.currencyService.getRate(ctx.orgId);
    const usdToFcRateSnapshot = rateRow?.usdToFcRate ?? null;

    // Optional team travelling with these goods. Pure record-keeping: names (and
    // maybe a phone) of people helping the recipient sell this batch, kept until
    // the handover closes the cycle. Blank names are dropped rather than stored.
    const teamMembers = (dto.teamMembers ?? [])
      .map((m) => ({ name: m.name.trim(), phone: m.phone?.trim() || null }))
      .filter((m) => m.name.length > 0)
      .map((m) => this.teamMemberRepo.create(m));

    const request = this.requestRepo.create({
      custodyId,
      supplierId,
      // The giving branch. The receiving one stays null until the debtor
      // confirms — they are the only ones who know which of their branches the
      // goods are actually arriving at (§3.3, business rule 7).
      supplierOrgId: ctx.orgId,
      supplierShopId: requireShop(ctx),
      debtorId: dto.debtorUserId,
      status: ConsignmentStatus.PENDING,
      note: dto.note ?? null,
      usdToFcRateSnapshot,
      items: itemEntities,
      teamMembers,
      stockHeld: true,
    });

    // Escrow: the goods leave the shelf now, not when the recipient confirms,
    // so the same pieces can't be sold or given again while this is pending.
    // One transaction — if any line is short (e.g. sold since the check above),
    // nothing is taken and nothing is saved.
    return this.dataSource.transaction(async (manager) => {
      const saved = await manager.save(ConsignmentRequest, request);
      for (const item of saved.items) {
        const lots = await manager.find(InventoryEntry, {
          where: this.stockWhere(
            { ...holderScope(ctx), custodianId: giveFrom },
            { productName: item.productName, variantId: item.variantId },
          ),
          order: { createdAt: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        });
        const sorted = [
          ...lots.filter((e) => e.source === InventorySource.SUPPLIER),
          ...lots.filter((e) => e.source === InventorySource.PERSONAL),
        ].filter((e) => e.quantityRemaining > 0);
        const available = sorted.reduce((n, e) => n + e.quantityRemaining, 0);
        if (available < item.quantity) {
          throw new BadRequestException(
            `Insufficient stock for "${item.productName}". Available: ${available}, requested: ${item.quantity}`,
          );
        }

        let needed = item.quantity;
        let cost = new Decimal(0);
        for (const lot of sorted) {
          if (needed === 0) break;
          const take = Math.min(needed, lot.quantityRemaining);
          const before = lot.quantityRemaining;
          lot.quantityRemaining = before - take;
          await manager.save(InventoryEntry, lot);
          await this.stockMovements.record(manager, {
            ownerId: lot.ownerId,
            entry: lot,
            reason: StockMovementReason.CONSIGN_OUT,
            qty: take,
            qtyBefore: before,
            consignmentRequestId: saved.id,
          });
          await manager.save(
            ConsignmentLotDraw,
            manager.create(ConsignmentLotDraw, {
              itemId: item.id,
              inventoryEntryId: lot.id,
              quantity: take,
              unitCost: lot.unitCost,
              source: lot.source,
            }),
          );
          cost = cost.plus(new Decimal(lot.unitCost).mul(take));
          needed -= take;
        }
        // The real weighted cost of what left, not just the first lot's.
        item.unitCost = cost.div(item.quantity).toFixed(4);
        await manager.save(ConsignmentItem, item);
      }
      return saved;
    });
  }

  /** Inside a transaction: lock the give and make sure it is still PENDING (guards confirm/reject/cancel races). */
  private async lockPending(manager: EntityManager, id: string, action: string): Promise<void> {
    const locked = await manager.findOne(ConsignmentRequest, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!locked || locked.status !== ConsignmentStatus.PENDING) {
      throw new BadRequestException(`Cannot ${action} a consignment with status: ${locked?.status ?? 'missing'}`);
    }
  }

  /**
   * Put a held consignment's goods back on the exact lots they left (reject or
   * cancel of an escrowed give). Gives from before escrow took nothing, so
   * there is nothing to return.
   */
  private async returnEscrow(manager: EntityManager, request: ConsignmentRequest, notes: string): Promise<void> {
    if (!request.stockHeld) return;
    const draws = await manager.find(ConsignmentLotDraw, {
      where: { item: { consignmentRequestId: request.id } },
      relations: { item: true },
    });
    for (const draw of draws) {
      const lot = await manager.findOne(InventoryEntry, {
        where: { id: draw.inventoryEntryId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lot) continue;
      const before = lot.quantityRemaining;
      lot.quantityRemaining = before + draw.quantity;
      await manager.save(InventoryEntry, lot);
      await this.stockMovements.record(manager, {
        ownerId: lot.ownerId,
        entry: lot,
        reason: StockMovementReason.CONSIGN_ESCROW_RETURN_IN,
        qty: draw.quantity,
        qtyBefore: before,
        consignmentRequestId: request.id,
        notes,
      });
    }
  }

  // ─── Debtor: view incoming consignments ────────────────────────────────────

  async findIncoming(
    ctx: ActorContext,
    query: ListConsignmentsDto = {},
  ): Promise<ConsignmentRequest[] | Paginated<ConsignmentRequest>> {
    return this.list(
      {
        // tenancy-exempt: an incoming consignment is addressed to a PERSON, and
        // a PENDING one has no receiving branch yet — the debtor picks it when
        // they confirm.
        debtorId: ctx.effectiveOwnerId,
        ...(query.status ? { status: query.status } : {}),
      },
      { supplier: true, items: { actor: true }, teamMembers: true },
      query,
    );
  }

  // ─── Supplier: view outgoing consignments ──────────────────────────────────

  async findOutgoing(
    ctx: ActorContext,
    query: ListConsignmentsDto = {},
  ): Promise<ConsignmentRequest[] | Paginated<ConsignmentRequest>> {
    return this.list(
      {
        supplierOrgId: ctx.orgId,
        ...(ctx.shopId ? { supplierShopId: ctx.shopId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      // supplier: printed notes show who gave the goods (it fell back to the raw id).
      { supplier: true, debtor: true, items: { actor: true }, teamMembers: true },
      query,
    );
  }

  /**
   * The last price each product (and each size of a sized product) was given to
   * `debtorUserId` at, from this business — this branch, or every branch under
   * "All branches". The give form defaults to it, so giving the same goods to the
   * same mini or debtor doesn't mean re-typing the price. Read from the give
   * history (no separate table): the newest give counts whatever became of it,
   * the same rule as branch given prices.
   */
  async lastPrices(ctx: ActorContext, debtorUserId: string): Promise<LastGivenPrice[]> {
    const qb = this.requestRepo.manager
      .createQueryBuilder()
      .select('DISTINCT ON (i.product_name, i.variant_id) i.product_name', 'productName')
      .addSelect('i.variant_id', 'variantId')
      // The price before an owner's quantity discount, so the next give
      // doesn't start already discounted.
      .addSelect(
        'CASE WHEN i.quantity_discount_pct IS NOT NULL THEN i.original_unit_price ELSE i.agreed_unit_price END',
        'agreedUnitPrice',
      )
      .addSelect('r.created_at', 'givenAt')
      .from('consignment_items', 'i')
      .innerJoin('consignment_requests', 'r', 'r.id = i.consignment_request_id')
      .where('r.supplier_org_id = :orgId', { orgId: ctx.orgId })
      .andWhere('r.debtor_id = :debtorUserId', { debtorUserId })
      .orderBy('i.product_name')
      .addOrderBy('i.variant_id')
      .addOrderBy('r.created_at', 'DESC');
    if (ctx.shopId) qb.andWhere('r.supplier_shop_id = :shopId', { shopId: ctx.shopId });
    const rows = await qb.getRawMany<{
      productName: string;
      variantId: string | null;
      agreedUnitPrice: string;
      givenAt: Date;
    }>();
    return rows.map((r) => ({
      productName: r.productName,
      variantId: r.variantId,
      agreedUnitPrice: new Decimal(r.agreedUnitPrice).toFixed(4),
      givenAt: new Date(r.givenAt).toISOString(),
    }));
  }

  /**
   * Shared reader. Without `page` it returns the full array (what mobile builds
   * in the field expect); with `page` it returns one page plus the total.
   * Paging runs on request ids first so the one-to-many `items` join can't
   * shrink a page (TypeORM does this automatically for skip/take + relations).
   */
  private async list(
    where: FindOptionsWhere<ConsignmentRequest>,
    relations: FindOptionsRelations<ConsignmentRequest>,
    query: ListConsignmentsDto,
  ): Promise<ConsignmentRequest[] | Paginated<ConsignmentRequest>> {
    const w = pageWindow(query);
    if (!w) {
      const all = await this.requestRepo.find({ where, relations, order: { createdAt: 'DESC' } });
      await this.attachVariantLabels(all);
      return all;
    }
    const [rows, total] = await this.requestRepo.findAndCount({
      where,
      relations,
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: w.skip,
      take: w.take,
    });
    await this.attachVariantLabels(rows);
    return toPaginated(rows, total, w);
  }

  /** Resolve each sized item's size label (transient, for display). */
  private async attachVariantLabels(requests: ConsignmentRequest[]): Promise<void> {
    const ids = [
      ...new Set(
        requests.flatMap((r) =>
          (r.items ?? []).map((i) => i.variantId).filter((v): v is string => !!v),
        ),
      ),
    ];
    if (ids.length === 0) return;
    const variants = await this.variantRepo.find({ where: { id: In(ids) } });
    const labels = new Map(variants.map((v) => [v.id, v.label]));
    for (const r of requests) {
      for (const it of r.items ?? []) {
        if (it.variantId) it.variantLabel = labels.get(it.variantId) ?? null;
      }
    }
  }

  // ─── Debtor: confirm reception (atomic) ───────────────────────────────────

  async confirm(ctx: ActorContext, requestId: string): Promise<ConsignmentRequest> {
    const debtorId = ctx.effectiveOwnerId;
    const actorId = ctx.actorId !== debtorId ? ctx.actorId : null;

    const request = await this.requestRepo.findOne({
      where: { id: requestId },
      relations: { items: true },
    });

    if (!request) throw new NotFoundException('Consignment request not found');
    if (request.debtorId !== debtorId) throw new ForbiddenException('This consignment is not addressed to you');
    if (request.status !== ConsignmentStatus.PENDING) {
      throw new BadRequestException(`Cannot confirm a consignment with status: ${request.status}`);
    }

    return this.dataSource.transaction(async (manager) => {
      await this.lockPending(manager, request.id, 'confirm');
      // Take the goods off the shelf they were promised from. A consignment
      // given out of a custody draws on that custodian's lots; every other one
      // draws on unassigned stock. `IsNull()` is exactly today's behaviour for
      // every row that pre-dates custody, since they all carry a null holder.
      const givingCustody = await this.custody.custodyById(request.custodyId);
      const custodianFilter = { custodianId: givingCustody?.custodianId ?? IsNull() };

      for (const item of request.items) {
        // Escrowed gives already took the goods off the shelf at give time —
        // confirming only books them to the recipient. Older gives (no escrow)
        // are deducted here, exactly as before.
        if (!request.stockHeld) {
          const stockEntries = await manager.find(InventoryEntry, {
            where: this.stockWhere(
              {
                orgId: request.supplierOrgId!,
                shopId: request.supplierShopId!,
                // tenancy-exempt: supplierId names the PERSON whose shelf the
                // goods leave — the confirming debtor is not that holder.
                ownerId: request.supplierId,
                ...custodianFilter,
              },
              {
                productName: item.productName,
                variantId: item.variantId,
              },
            ),
            order: { createdAt: 'ASC' },
          });

          const sorted = [
            ...stockEntries.filter((e) => e.source === InventorySource.SUPPLIER),
            ...stockEntries.filter((e) => e.source === InventorySource.PERSONAL),
          ].filter((e) => e.quantityRemaining > 0);

          const totalAvailable = sorted.reduce((sum, e) => sum + e.quantityRemaining, 0);
          if (totalAvailable < item.quantity) {
            throw new BadRequestException(
              `Insufficient stock for "${item.productName}". Available: ${totalAvailable}, requested: ${item.quantity}`,
            );
          }

          let remaining = item.quantity;
          for (const entry of sorted) {
            if (remaining === 0) break;
            const deduct = Math.min(entry.quantityRemaining, remaining);
            const qtyBeforeDeduct = entry.quantityRemaining;
            entry.quantityRemaining -= deduct;
            remaining -= deduct;
            await manager.save(InventoryEntry, entry);

            await this.stockMovements.record(manager, {
              ownerId: request.supplierId,
              entry,
              reason: StockMovementReason.CONSIGN_OUT,
              qty: deduct,
              qtyBefore: qtyBeforeDeduct,
              consignmentRequestId: request.id,
            });
          }
        }

        const creditValue = new Decimal(item.agreedUnitPrice).mul(item.quantity).toFixed(4);

        // Both halves of the balance now know each other's branch: the supplier
        // pair came with the request, the debtor pair was just stamped on it.
        const supplierSide = {
          orgId: request.supplierOrgId!,
          shopId: request.supplierShopId!,
        };
        const debtorSide = { orgId: ctx.orgId, shopId: requireShop(ctx) };

        let credit = await manager.findOne(DebtorCredit, {
          where: {
            // tenancy-exempt: the two PEOPLE either side of the balance.
            ownerId: request.supplierId,
            debtorUserId: request.debtorId,
            ...supplierSide,
            counterpartyOrgId: debtorSide.orgId,
            counterpartyShopId: debtorSide.shopId,
          },
        });

        if (!credit) {
          credit = manager.create(DebtorCredit, {
            ownerId: request.supplierId,
            debtorUserId: request.debtorId,
            ...supplierSide,
            counterpartyOrgId: debtorSide.orgId,
            counterpartyShopId: debtorSide.shopId,
            totalCreditGiven: creditValue,
            totalReceived: '0.0000',
            outstandingBalance: creditValue,
          });
        } else {
          credit.totalCreditGiven = new Decimal(credit.totalCreditGiven).plus(creditValue).toFixed(4);
          credit.outstandingBalance = new Decimal(credit.outstandingBalance).plus(creditValue).toFixed(4);
        }
        const savedCredit = await manager.save(DebtorCredit, credit);

        let debt = await manager.findOne(SupplierDebt, {
          where: {
            // tenancy-exempt: the two PEOPLE either side of the balance.
            ownerId: request.debtorId,
            supplierUserId: request.supplierId,
            ...debtorSide,
            counterpartyOrgId: supplierSide.orgId,
            counterpartyShopId: supplierSide.shopId,
          },
        });
        if (!debt) {
          debt = manager.create(SupplierDebt, {
            ownerId: request.debtorId,
            supplierUserId: request.supplierId,
            ...debtorSide,
            counterpartyOrgId: supplierSide.orgId,
            counterpartyShopId: supplierSide.shopId,
            totalCreditReceived: creditValue,
            totalPaid: '0.0000',
            outstandingBalance: creditValue,
          });
        } else {
          debt.totalCreditReceived = new Decimal(debt.totalCreditReceived).plus(creditValue).toFixed(4);
          debt.outstandingBalance  = new Decimal(debt.outstandingBalance).plus(creditValue).toFixed(4);
        }
        const savedDebt = await manager.save(SupplierDebt, debt);

        // Supplier-side CONSIGNED_OUT entry — the request item already records
        // who triggered this on the supplier side via item.actorId.
        const supplierEntry = manager.create(InventoryEntry, {
          ownerId: request.supplierId,
          ...supplierSide,
          source: InventorySource.CONSIGNED_OUT,
          productName: item.productName,
          groupId: item.groupId,
          variantId: item.variantId,
          unitCost: item.unitCost,
          sellingPrice: item.agreedUnitPrice,
          category: null,
          quantityOriginal: item.quantity,
          quantityRemaining: item.quantity,
          piecesPerCarton: item.piecesPerCarton,
          // Same locked rate as the recipient's lot — lets the owner's dashboard
          // show what was given at the rate of that batch, in USD and FC.
          usdToFcRateSnapshot: request.usdToFcRateSnapshot,
          debtorUserId: request.debtorId,
          debtorCreditId: savedCredit.id,
          actorId: null,
        });
        await manager.save(InventoryEntry, supplierEntry);

        // Debtor-side CONSIGNED_IN entry — actor is whoever confirmed. Carries
        // the consignment's locked rate so a mini recipient converts this lot's
        // USD figures to FC at the give-time rate, not the live one.
        // Starts at the last selling price the recipient set on this product
        // (kept even when it's at or below the new agreed price — prices are
        // agreed in person; the app warns instead), else the agreed price.
        const remembered = await givenGoodsPrices(manager, request.debtorId, item.productName);
        const debtorEntry = manager.create(InventoryEntry, {
          ownerId: request.debtorId,
          ...debtorSide,
          source: InventorySource.CONSIGNED_IN,
          productName: item.productName,
          groupId: item.groupId,
          variantId: item.variantId,
          unitCost: item.agreedUnitPrice,
          ...landingPrices(remembered, item, { floorAtAgreed: ctx.tier !== 'OWNER' }),
          category: null,
          quantityOriginal: item.quantity,
          quantityRemaining: item.quantity,
          piecesPerCarton: item.piecesPerCarton,
          usdToFcRateSnapshot: request.usdToFcRateSnapshot,
          supplierUserId: request.supplierId,
          supplierDebtId: savedDebt.id,
          actorId,
        });
        await manager.save(InventoryEntry, debtorEntry);
      }

      request.status = ConsignmentStatus.ACCEPTED;
      request.confirmedAt = new Date();
      return manager.save(ConsignmentRequest, request);
    });
  }

  // ─── Debtor: reject consignment ────────────────────────────────────────────

  async reject(ctx: ActorContext, requestId: string): Promise<ConsignmentRequest> {
    const request = await this.requestRepo.findOne({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Consignment request not found');
    if (request.debtorId !== ctx.effectiveOwnerId) {
      throw new ForbiddenException('This consignment is not addressed to you');
    }
    if (request.status !== ConsignmentStatus.PENDING) {
      throw new BadRequestException(`Cannot reject a consignment with status: ${request.status}`);
    }

    return this.dataSource.transaction(async (manager) => {
      await this.lockPending(manager, request.id, 'reject');
      await this.returnEscrow(manager, request, 'Consignment rejected — goods back from escrow');
      request.status = ConsignmentStatus.REJECTED;
      return manager.save(ConsignmentRequest, request);
    });
  }

  // ─── Supplier: cancel pending consignment ──────────────────────────────────

  async cancel(ctx: ActorContext, requestId: string): Promise<ConsignmentRequest> {
    const request = await this.requestRepo.findOne({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Consignment request not found');
    if (request.supplierId !== ctx.effectiveOwnerId) {
      throw new ForbiddenException('You did not send this consignment');
    }
    if (request.status !== ConsignmentStatus.PENDING) {
      throw new BadRequestException(`Cannot cancel a consignment with status: ${request.status}`);
    }

    return this.dataSource.transaction(async (manager) => {
      await this.lockPending(manager, request.id, 'cancel');
      await this.returnEscrow(manager, request, 'Consignment cancelled — goods back from escrow');
      request.status = ConsignmentStatus.CANCELLED;
      return manager.save(ConsignmentRequest, request);
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  async countAvailableStock(
    ctx: ActorContext,
    key: { productName?: string; variantId?: string | null },
    custodianId?: string | FindOperator<string>,
  ): Promise<number> {
    const scope = { ...holderScope(ctx), ...(custodianId !== undefined ? { custodianId } : {}) };
    const entries = await this.entryRepo.find({ where: this.stockWhere(scope, key) });
    return entries.reduce((sum, e) => sum + e.quantityRemaining, 0);
  }

  private async getStockEntriesSorted(
    ctx: ActorContext,
    key: { productName?: string; variantId?: string | null },
    custodianId?: string | FindOperator<string>,
  ): Promise<InventoryEntry[]> {
    const scope = { ...holderScope(ctx), ...(custodianId !== undefined ? { custodianId } : {}) };
    const entries = await this.entryRepo.find({
      where: this.stockWhere(scope, key),
      order: { createdAt: 'ASC' },
    });
    return [
      ...entries.filter((e) => e.source === InventorySource.SUPPLIER),
      ...entries.filter((e) => e.source === InventorySource.PERSONAL),
    ].filter((e) => e.quantityRemaining > 0);
  }

  async countPendingIncoming(debtorId: string): Promise<number> {
    return this.requestRepo.count({
      where: { debtorId, status: ConsignmentStatus.PENDING },
    });
  }
}
