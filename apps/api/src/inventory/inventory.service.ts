import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, ILike, In, IsNull, Repository } from 'typeorm';
import Decimal from 'decimal.js';
import {
  DebtorCredit,
  ExternalTransaction,
  InventoryEntry,
  InventorySource,
  NOTES_REQUIRED_REASONS,
  POSITIVE_REASONS,
  ProductGroup,
  ProductPrice,
  ProductVariant,
  SaleTransaction,
  StockMovement,
  StockMovementReason,
  SupplierDebt,
  User,
} from '../entities';
import {
  cartonCostOf,
  cartonKey,
  pieceKey,
  rememberBranchPrice,
  rememberGivenGoodsPrice,
  repriceUnsoldLots,
} from './remembered-prices';
import { StockMovementsService } from '../stock-movements/stock-movements.service';
import { BranchTransfersService } from '../branch-transfers/branch-transfers.service';
import { ShopContextService } from '../shops/shop-context.service';
import {
  holderColumnsCond,
  holderCond,
  holderScope,
  isOnMyBooks,
  readScope,
  requireShop,
  writeScope,
} from '../common/shop-scope';
import type { ActorContext } from '../common/types/actor-context';

interface SourceBreakdown {
  personal: number;
  supplier: number;
  consignedIn: number;
  consignedOut: number;
}

/** One size of a sized product, with its live stock, inside a ProductSummary. */
export interface VariantSummary {
  variantId: string;
  label: string;
  unitCost: string;
  sellingPrice: string;
  piecesPerCarton: number;
  available: number;
  sourceBreakdown: SourceBreakdown;
  usdToFcRateSnapshot: string | null;
}

export interface ProductSummary {
  productName: string;
  category: string | null;
  piecesPerCarton: number | null;
  latestCartonPrice: string | null;
  totalAvailable: number;
  sourceBreakdown: SourceBreakdown;
  latestSellingPrice: string;
  latestUnitCost: string;
  /** Locked FC/USD rate for a mini's consigned-in stock (null for owner/full
   *  stock). When set, the mini's app converts this product's prices to FC at
   *  this rate instead of the live one, keeping the agreement stable. */
  usdToFcRateSnapshot: string | null;
  /** Discriminates a normal flat-price product from a sized/carton group.
   *  Absent-safe: legacy consumers ignoring these fields keep working. */
  kind: 'simple' | 'group';
  /** Sized products only — the ProductGroup id. */
  groupId?: string;
  /** Sized products only — discounted whole-carton price (null disables carton selling). */
  cartonSellingPrice?: string | null;
  /** Sized products only — cost of one whole carton (null if not set). */
  cartonBuyingPrice?: string | null;
  /** Sized products only — min over sizes of floor(available / piecesPerCarton). */
  cartonsAvailable?: number;
  /** Sized products only — per-size breakdown. */
  variants?: VariantSummary[];
  /**
   * Under "All branches" only: sellable pieces per branch. A cross-branch row
   * pools stock that cannot be sold across branches, so the split is what tells
   * the owner where the goods actually are. Absent for a single-branch read.
   */
  shopBreakdown?: ShopStock[];
  /**
   * Simple products only — the prices a restock with no price change applies
   * (see `restockBaseOf`). Null when the product has none of my own stock
   * (e.g. only consigned-in goods), which means it can't be restocked here.
   */
  restockBase?: RestockBase | null;
  /**
   * Pieces of this product already taken off the shelf and held in escrow:
   * pending consignments (gives to debtors/minis) plus branch sends in transit.
   * Not in `totalAvailable`; comes back if the give/transfer is rejected or cancelled.
   */
  pendingOut?: number;
}

/** The prices and pricing percentages a restock reuses when not changing them. */
export interface RestockBase {
  unitCost: string;
  sellingPrice: string;
  cartonPrice: string | null;
  piecesPerCarton: number | null;
  markupPercent: string | null;
  taxPercent: string | null;
  transportPercent: string | null;
}

/**
 * Pick the lot whose prices a restock reuses: my own simple stock only
 * (PERSONAL / SUPPLIER), preferring the PERSONAL lot I bought myself (not one
 * received from another branch), else the newest own lot. `entries` must be
 * newest first. Pure — shared by the product list and the restock endpoint so
 * the prices the form shows are exactly the prices the server applies.
 */
export function restockBaseOf(entries: readonly InventoryEntry[]): RestockBase | null {
  const own = entries.filter(
    (e) =>
      e.variantId == null &&
      (e.source === InventorySource.PERSONAL ||
        e.source === InventorySource.SUPPLIER),
  );
  const base =
    own.find(
      (e) => e.source === InventorySource.PERSONAL && e.branchTransferId == null,
    ) ?? own[0];
  if (!base) return null;
  return {
    unitCost: base.unitCost,
    sellingPrice: base.sellingPrice,
    cartonPrice: base.cartonPrice,
    piecesPerCarton: base.piecesPerCarton,
    markupPercent: base.markupPercent ?? null,
    taxPercent: base.taxPercent ?? null,
    transportPercent: base.transportPercent ?? null,
  };
}

/** Percent DTO value (number) → stored decimal string, or null when absent. */
function percentOrNull(value: number | undefined): string | null {
  return value === undefined || value === null
    ? null
    : new Decimal(value).toFixed(4);
}

export interface ShopStock {
  shopId: string;
  available: number;
}

import { AddPersonalDto } from './dto/add-personal.dto';
import { AddPersonalBulkDto } from './dto/add-personal-bulk.dto';
import { RestockDto, RestockItemDto } from './dto/restock.dto';
import { ReceiveFromSupplierDto } from './dto/receive-from-supplier.dto';
import { ConsignToDebtorDto } from './dto/consign-to-debtor.dto';
import { InventoryFilterDto } from './dto/inventory-filter.dto';
import { UpdateSellingPriceDto } from './dto/update-selling-price.dto';
import { UpdateEntryPricesDto } from './dto/update-entry-prices.dto';
import { AdjustStockDto } from './dto/adjust-stock.dto';
import { RenameProductDto } from './dto/rename-product.dto';
import type { EntityManager } from 'typeorm';

export interface RenameProductResult {
  oldName: string;
  newName: string;
  entriesUpdated: number;
  salesUpdated: number;
  externalTxUpdated: number;
  pricingUpdated: number;
}

@Injectable()
export class InventoryService {
  constructor(
    @InjectRepository(InventoryEntry)
    private readonly entryRepo: Repository<InventoryEntry>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(SupplierDebt)
    private readonly supplierDebtRepo: Repository<SupplierDebt>,
    @InjectRepository(DebtorCredit)
    private readonly debtorCreditRepo: Repository<DebtorCredit>,
    @InjectRepository(ProductGroup)
    private readonly groupRepo: Repository<ProductGroup>,
    @InjectRepository(ProductVariant)
    private readonly variantRepo: Repository<ProductVariant>,
    private readonly dataSource: DataSource,
    private readonly stockMovements: StockMovementsService,
    private readonly shopContext: ShopContextService,
    private readonly branchTransfers: BranchTransfersService,
  ) {}

  async findAll(
    ctx: ActorContext,
    filter: InventoryFilterDto,
  ): Promise<{
    data: InventoryEntry[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }> {
    const where: Record<string, unknown> = { ...holderScope(ctx) };
    if (filter.source) where.source = filter.source;
    if (filter.supplierUserId) where.supplierUserId = filter.supplierUserId;
    if (filter.category) where.category = ILike(`%${filter.category}%`);
    if (filter.productName)
      where.productName = ILike(filter.productName.trim().toLowerCase());

    const page = filter.page ?? 1;
    const limit = filter.limit ?? 10;

    const [data, total] = await this.entryRepo.findAndCount({
      where,
      relations: { supplierUser: true, debtorUser: true },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async getProductList(ctx: ActorContext): Promise<ProductSummary[]> {
    const entries = await this.entryRepo.find({
      // Own lots only — see holderScope. A mini's consigned lot at this branch
      // is on the mini's list, not the owner's.
      where: holderScope(ctx),
      order: { createdAt: 'DESC' },
    });

    // Sized products (variant_id set) are grouped separately from simple ones so
    // their sizes don't collapse together under the shared group name.
    const simpleEntries = entries.filter((e) => e.variantId == null);
    const sizedEntries = entries.filter((e) => e.variantId != null);

    const summaries: ProductSummary[] = [];

    // ---- Simple products: one summary per product name (unchanged behavior) ----
    const productMap = new Map<string, InventoryEntry[]>();
    for (const entry of simpleEntries) {
      const existing = productMap.get(entry.productName) ?? [];
      existing.push(entry);
      productMap.set(entry.productName, existing);
    }

    for (const [productName, productEntries] of productMap) {
      const breakdown = this.sourceBreakdownOf(productEntries);
      const sellable = this.sellableOf(productEntries);

      const piecesPerCarton =
        productEntries.find((e) => e.piecesPerCarton !== null)
          ?.piecesPerCarton ?? null;
      const latestCartonPrice =
        productEntries.find((e) => e.cartonPrice !== null)?.cartonPrice ?? null;
      const category =
        productEntries.find((e) => e.category !== null)?.category ?? null;

      summaries.push({
        productName,
        category,
        piecesPerCarton,
        latestCartonPrice,
        totalAvailable:
          breakdown.personal + breakdown.supplier + breakdown.consignedIn,
        sourceBreakdown: breakdown,
        latestSellingPrice: sellable[0]?.sellingPrice ?? '0.0000',
        latestUnitCost: sellable[0]?.unitCost ?? '0.0000',
        usdToFcRateSnapshot:
          sellable.find((e) => e.usdToFcRateSnapshot != null)
            ?.usdToFcRateSnapshot ?? null,
        kind: 'simple',
        restockBase: restockBaseOf(productEntries),
      });
    }

    // ---- Sized products: one summary per group ----
    summaries.push(...(await this.groupSummaries(ctx, sizedEntries)));

    // ---- Held in escrow (pending gives + branch sends in transit) ----
    const held = await this.pendingOutByProduct(ctx);
    for (const sm of summaries) {
      const n = held.get(sm.productName.toLowerCase());
      if (n) sm.pendingOut = n;
    }

    if (ctx.shopScope === 'all') {
      const perShop = new Map<string, Map<string, number>>();
      for (const e of this.sellableOf(entries)) {
        const key = e.variantId != null ? `g:${e.groupId}` : `s:${e.productName}`;
        const shops = perShop.get(key) ?? new Map<string, number>();
        shops.set(e.shopId, (shops.get(e.shopId) ?? 0) + e.quantityRemaining);
        perShop.set(key, shops);
      }
      for (const s of summaries) {
        const key = s.kind === 'group' ? `g:${s.groupId}` : `s:${s.productName}`;
        s.shopBreakdown = [...(perShop.get(key) ?? new Map<string, number>())]
          .filter(([, available]) => available > 0)
          .map(([shopId, available]) => ({ shopId, available }));
      }
    }

    return summaries;
  }

  private sourceBreakdownOf(entries: InventoryEntry[]): SourceBreakdown {
    return {
      personal: entries
        .filter((e) => e.source === InventorySource.PERSONAL)
        .reduce((s, e) => s + e.quantityRemaining, 0),
      supplier: entries
        .filter((e) => e.source === InventorySource.SUPPLIER)
        .reduce((s, e) => s + e.quantityRemaining, 0),
      consignedIn: entries
        .filter((e) => e.source === InventorySource.CONSIGNED_IN)
        .reduce((s, e) => s + e.quantityRemaining, 0),
      consignedOut: entries
        .filter((e) => e.source === InventorySource.CONSIGNED_OUT)
        .reduce((s, e) => s + e.quantityRemaining, 0),
    };
  }

  /** Sellable lots (PERSONAL, SUPPLIER, CONSIGNED_IN), keeping the input order. */
  private sellableOf(entries: InventoryEntry[]): InventoryEntry[] {
    return entries.filter(
      (e) =>
        e.source === InventorySource.PERSONAL ||
        e.source === InventorySource.SUPPLIER ||
        e.source === InventorySource.CONSIGNED_IN,
    );
  }

  /**
   * Build one ProductSummary per sized-product group. Groups are resolved both
   * from the viewer's own catalog (so freshly-created empty groups still show)
   * and from any group referenced by consigned-in stock (whose group/variant
   * rows live on the owner's books, not the mini's).
   */
  private async groupSummaries(
    ctx: ActorContext,
    sizedEntries: InventoryEntry[],
  ): Promise<ProductSummary[]> {
    const ownGroups = await this.groupRepo.find({
      where: { ...readScope(ctx), archived: false },
      relations: { variants: true },
      order: { createdAt: 'DESC' },
    });

    const ownGroupIds = new Set(ownGroups.map((g) => g.id));
    const referencedGroupIds = [
      ...new Set(
        sizedEntries
          .map((e) => e.groupId)
          .filter((id): id is string => id != null),
      ),
    ].filter((id) => !ownGroupIds.has(id));

    const extraGroups = referencedGroupIds.length
      ? await this.groupRepo.find({
          where: { id: In(referencedGroupIds) },
          relations: { variants: true },
        })
      : [];

    const allGroups = [...ownGroups, ...extraGroups];
    if (allGroups.length === 0) return [];

    const entriesByVariant = new Map<string, InventoryEntry[]>();
    for (const e of sizedEntries) {
      if (!e.variantId) continue;
      const list = entriesByVariant.get(e.variantId) ?? [];
      list.push(e);
      entriesByVariant.set(e.variantId, list);
    }

    const summaries: ProductSummary[] = [];
    for (const group of allGroups) {
      const variants: VariantSummary[] = (group.variants ?? [])
        .filter((v) => !v.archived)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((v) => {
          const vEntries = entriesByVariant.get(v.id) ?? [];
          const breakdown = this.sourceBreakdownOf(vEntries);
          const sellable = this.sellableOf(vEntries);
          return {
            variantId: v.id,
            label: v.label,
            // Prefer the live lot's price (the mini's agreed price / latest cost);
            // fall back to the size's standard price when no stock exists yet.
            unitCost: sellable[0]?.unitCost ?? v.unitCost ?? '0.0000',
            sellingPrice: sellable[0]?.sellingPrice ?? v.sellingPrice,
            piecesPerCarton: v.piecesPerCarton,
            available:
              breakdown.personal + breakdown.supplier + breakdown.consignedIn,
            sourceBreakdown: breakdown,
            usdToFcRateSnapshot:
              sellable.find((e) => e.usdToFcRateSnapshot != null)
                ?.usdToFcRateSnapshot ?? null,
          };
        });

      const cartonGating = variants.filter((v) => v.piecesPerCarton > 0);
      const cartonsAvailable =
        cartonGating.length === 0
          ? 0
          : Math.min(
              ...cartonGating.map((v) =>
                Math.floor(v.available / v.piecesPerCarton),
              ),
            );

      const aggregate: SourceBreakdown = variants.reduce(
        (acc, v) => ({
          personal: acc.personal + v.sourceBreakdown.personal,
          supplier: acc.supplier + v.sourceBreakdown.supplier,
          consignedIn: acc.consignedIn + v.sourceBreakdown.consignedIn,
          consignedOut: acc.consignedOut + v.sourceBreakdown.consignedOut,
        }),
        { personal: 0, supplier: 0, consignedIn: 0, consignedOut: 0 },
      );

      summaries.push({
        productName: group.name,
        category: group.category,
        piecesPerCarton: null,
        latestCartonPrice: null,
        totalAvailable: variants.reduce((s, v) => s + v.available, 0),
        sourceBreakdown: aggregate,
        latestSellingPrice: variants[0]?.sellingPrice ?? '0.0000',
        latestUnitCost: variants[0]?.unitCost ?? '0.0000',
        usdToFcRateSnapshot:
          variants.find((v) => v.usdToFcRateSnapshot != null)
            ?.usdToFcRateSnapshot ?? null,
        kind: 'group',
        groupId: group.id,
        // A mini's own carton price (set on their consigned lots) overrides the
        // owner's group carton price when present.
        cartonSellingPrice:
          sizedEntries.find((e) => e.groupId === group.id && e.cartonPrice != null)?.cartonPrice ??
          group.cartonSellingPrice,
        cartonBuyingPrice: group.cartonBuyingPrice,
        cartonsAvailable,
        variants,
      });
    }

    return summaries;
  }

  /**
   * Pieces held in escrow per product name (lowercase), for the product list:
   * escrowed consignments still PENDING (what their draws took) and branch
   * transfers IN_TRANSIT from this branch. Sized products count under their
   * group name, which is what their lines are stored as.
   */
  private async pendingOutByProduct(ctx: ActorContext): Promise<Map<string, number>> {
    const shop = ctx.shopId;
    const [gives, sends] = await Promise.all([
      this.dataSource
        .createQueryBuilder()
        .select('LOWER(i.product_name)', 'name')
        .addSelect('COALESCE(SUM(d.quantity), 0)', 'qty')
        .from('consignment_lot_draws', 'd')
        .innerJoin('consignment_items', 'i', 'i.id = d.item_id')
        .innerJoin('consignment_requests', 'r', 'r.id = i.consignment_request_id')
        .where('r.supplier_org_id = :orgId', { orgId: ctx.orgId })
        .andWhere(shop ? 'r.supplier_shop_id = :shop' : '1=1', { shop })
        .andWhere('r.supplier_id = :owner', { owner: ctx.effectiveOwnerId })
        .andWhere("r.status = 'PENDING'")
        .andWhere('r.stock_held = true')
        .groupBy('LOWER(i.product_name)')
        .getRawMany<{ name: string; qty: string }>(),
      this.dataSource
        .createQueryBuilder()
        .select('LOWER(i.product_name)', 'name')
        .addSelect('COALESCE(SUM(i.quantity), 0)', 'qty')
        .from('branch_transfer_items', 'i')
        .innerJoin('branch_transfers', 't', 't.id = i.transfer_id')
        .where('t.org_id = :orgId', { orgId: ctx.orgId })
        .andWhere(shop ? 't.from_shop_id = :shop' : '1=1', { shop })
        .andWhere("t.status = 'IN_TRANSIT'")
        .groupBy('LOWER(i.product_name)')
        .getRawMany<{ name: string; qty: string }>(),
    ]);
    const out = new Map<string, number>();
    for (const r of [...gives, ...sends]) out.set(r.name, (out.get(r.name) ?? 0) + Number(r.qty));
    return out;
  }

  async addPersonal(
    ctx: ActorContext,
    dto: AddPersonalDto,
  ): Promise<InventoryEntry> {
    return this.dataSource.transaction((manager) =>
      this.addPersonalInTx(manager, ctx, dto),
    );
  }

  async addPersonalBulk(
    ctx: ActorContext,
    dto: AddPersonalBulkDto,
  ): Promise<InventoryEntry[]> {
    return this.dataSource.transaction(async (manager) => {
      const results: InventoryEntry[] = [];
      for (const item of dto.items) {
        results.push(await this.addPersonalInTx(manager, ctx, item));
      }
      return results;
    });
  }

  /**
   * Restock existing simple products — the "Restock" side of Register products.
   *
   * Without `priceChange` the server reads the prices itself (`restockBaseOf`),
   * so a restock can never drift the price by sending a wrong figure. With it
   * (owner only, like any edit of your own prices):
   *  - the new buying AND selling price go on the restocked PERSONAL lot, which
   *    is the lot holding my own previously-bought stock too;
   *  - the new SELLING price also goes on every other own lot of the product
   *    (supplier stock, stock received from another branch). Their buying price
   *    stays what was actually paid, so their profit isn't misstated.
   * Already-sold units keep the prices snapshotted onto their sales.
   * All items commit in one transaction or none do.
   */
  async restock(ctx: ActorContext, dto: RestockDto): Promise<InventoryEntry[]> {
    if (ctx.tier !== 'OWNER' && dto.items.some((i) => i.priceChange)) {
      throw new ForbiddenException(
        'Only the owner can change the buying or selling price of stock',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const results: InventoryEntry[] = [];
      for (const item of dto.items) {
        results.push(await this.restockInTx(manager, ctx, item));
      }
      return results;
    });
  }

  private async restockInTx(
    manager: EntityManager,
    ctx: ActorContext,
    item: RestockItemDto,
  ): Promise<InventoryEntry> {
    const name = item.productName.trim().toLowerCase();
    await this.assertNotSizedName(manager, ctx, name);

    const ownLots = await manager.find(InventoryEntry, {
      where: {
        ...holderScope(ctx),
        productName: ILike(name),
        variantId: IsNull(),
        source: In([InventorySource.PERSONAL, InventorySource.SUPPLIER]),
      },
      order: { createdAt: 'DESC' },
    });
    const base = restockBaseOf(ownLots);
    if (!base) {
      throw new NotFoundException(
        `"${name}" is not in your stock yet. Register it as a new product instead.`,
      );
    }

    const change = item.priceChange;
    if (!change) {
      return this.addPersonalInTx(manager, ctx, {
        productName: name,
        quantity: item.quantity,
        unitCost: base.unitCost,
        sellingPrice: base.sellingPrice,
        cartonPrice: base.cartonPrice ?? undefined,
        piecesPerCarton: base.piecesPerCarton ?? undefined,
        markupPercent: base.markupPercent != null ? Number(base.markupPercent) : undefined,
        taxPercent: base.taxPercent != null ? Number(base.taxPercent) : undefined,
        transportPercent:
          base.transportPercent != null ? Number(base.transportPercent) : undefined,
        category: ownLots.find((l) => l.category != null)?.category ?? undefined,
      });
    }

    const unitCost = new Decimal(change.unitCost).toFixed(4);
    const sellingPrice = new Decimal(change.sellingPrice).toFixed(4);
    const cartonPrice =
      change.cartonPrice !== undefined
        ? new Decimal(change.cartonPrice).toFixed(4)
        : base.piecesPerCarton
          ? new Decimal(unitCost).times(base.piecesPerCarton).toFixed(4)
          : undefined;

    const saved = await this.addPersonalInTx(manager, ctx, {
      productName: name,
      quantity: item.quantity,
      unitCost,
      sellingPrice,
      cartonPrice,
      piecesPerCarton: base.piecesPerCarton ?? undefined,
      category: ownLots.find((l) => l.category != null)?.category ?? undefined,
    });
    // New prices → the new breakdown; percentages not sent are cleared rather
    // than left describing the old price.
    saved.markupPercent = percentOrNull(change.markupPercent);
    saved.taxPercent = percentOrNull(change.taxPercent);
    saved.transportPercent = percentOrNull(change.transportPercent);
    await manager.save(InventoryEntry, saved);

    const otherIds = ownLots.map((l) => l.id).filter((id) => id !== saved.id);
    if (otherIds.length > 0) {
      await manager.update(InventoryEntry, { id: In(otherIds) }, { sellingPrice });
    }
    return saved;
  }

  /**
   * Reject creating simple (flat-price) stock under a name already used by a
   * sized/composite product — those are restocked through the sized-product
   * form, not this one. Keeps the two product shapes from colliding on a name.
   */
  private async assertNotSizedName(
    manager: EntityManager,
    ctx: ActorContext,
    name: string,
  ): Promise<void> {
    const group = await manager.findOne(ProductGroup, {
      where: { ...readScope(ctx), name: ILike(name) },
    });
    if (group) {
      throw new ConflictException(
        `A sized product named "${name}" already exists. Add stock from the sized-product form instead.`,
      );
    }
  }

  private async addPersonalInTx(
    manager: EntityManager,
    ctx: ActorContext,
    dto: AddPersonalDto,
  ): Promise<InventoryEntry> {
    const normalizedName = dto.productName.trim().toLowerCase();
    await this.assertNotSizedName(manager, ctx, normalizedName);

    // Top up the lot I bought myself. Only fall back to a PERSONAL lot received
    // from another branch when I have none — otherwise a purchase would rewrite
    // the transferred lot's carried buying price.
    const personalWhere = {
      ...holderScope(ctx),
      source: InventorySource.PERSONAL,
      productName: ILike(normalizedName),
    };
    const existing =
      (await manager.findOne(InventoryEntry, {
        where: { ...personalWhere, branchTransferId: IsNull() },
      })) ??
      (await manager.findOne(InventoryEntry, { where: personalWhere }));

    let saved: InventoryEntry;
    let qtyBefore: number;

    if (existing) {
      qtyBefore = existing.quantityRemaining;
      existing.quantityOriginal += dto.quantity;
      existing.quantityRemaining += dto.quantity;
      existing.unitCost = dto.unitCost;
      existing.sellingPrice = dto.sellingPrice;
      if (dto.cartonPrice !== undefined) existing.cartonPrice = dto.cartonPrice;
      if (dto.piecesPerCarton !== undefined)
        existing.piecesPerCarton = dto.piecesPerCarton;
      // Percentages travel with the prices they produced: a priced add that
      // sends them replaces them; one that doesn't (mobile typed prices) leaves
      // the stored breakdown alone.
      if (dto.markupPercent !== undefined)
        existing.markupPercent = percentOrNull(dto.markupPercent);
      if (dto.taxPercent !== undefined)
        existing.taxPercent = percentOrNull(dto.taxPercent);
      if (dto.transportPercent !== undefined)
        existing.transportPercent = percentOrNull(dto.transportPercent);
      saved = await manager.save(InventoryEntry, existing);
    } else {
      qtyBefore = 0;
      const entry = manager.create(InventoryEntry, {
        ownerId: ctx.effectiveOwnerId,
        ...writeScope(ctx),
        source: InventorySource.PERSONAL,
        productName: normalizedName,
        unitCost: dto.unitCost,
        sellingPrice: dto.sellingPrice,
        category: dto.category ?? null,
        quantityOriginal: dto.quantity,
        quantityRemaining: dto.quantity,
        cartonPrice: dto.cartonPrice ?? null,
        piecesPerCarton: dto.piecesPerCarton ?? null,
        markupPercent: percentOrNull(dto.markupPercent),
        taxPercent: percentOrNull(dto.taxPercent),
        transportPercent: percentOrNull(dto.transportPercent),
      });
      saved = await manager.save(InventoryEntry, entry);
    }

    await this.stockMovements.record(manager, {
      ownerId: ctx.effectiveOwnerId,
      entry: saved,
      reason: StockMovementReason.PURCHASE,
      qty: dto.quantity,
      qtyBefore,
    });

    return saved;
  }

  async receiveFromSupplier(
    ctx: ActorContext,
    dto: ReceiveFromSupplierDto,
  ): Promise<InventoryEntry> {
    const supplier = await this.userRepo.findOne({
      where: { id: dto.supplierUserId },
    });
    if (!supplier) throw new NotFoundException('Supplier user not found');
    if (supplier.id === ctx.effectiveOwnerId) {
      throw new BadRequestException('You cannot be your own supplier');
    }

    return this.dataSource.transaction(async (manager) => {
      const normalizedName = dto.productName.trim().toLowerCase();
      await this.assertNotSizedName(manager, ctx, normalizedName);

      // Upsert: top up existing SUPPLIER entry for same product + supplier
      const existing = await manager.findOne(InventoryEntry, {
        where: {
          ...holderScope(ctx),
          source: InventorySource.SUPPLIER,
          supplierUserId: dto.supplierUserId,
          productName: ILike(normalizedName),
        },
      });

      let savedEntry: InventoryEntry;
      let qtyBefore: number;

      if (existing) {
        qtyBefore = existing.quantityRemaining;
        existing.quantityOriginal += dto.quantity;
        existing.quantityRemaining += dto.quantity;
        existing.unitCost = dto.unitCost;
        existing.sellingPrice = dto.sellingPrice;
        if (dto.cartonPrice !== undefined)
          existing.cartonPrice = dto.cartonPrice;
        if (dto.piecesPerCarton !== undefined)
          existing.piecesPerCarton = dto.piecesPerCarton;
        savedEntry = await manager.save(InventoryEntry, existing);
      } else {
        qtyBefore = 0;
        // Create inventory entry
        const entry = manager.create(InventoryEntry, {
          ownerId: ctx.effectiveOwnerId,
          ...writeScope(ctx),
          source: InventorySource.SUPPLIER,
          productName: normalizedName,
          unitCost: dto.unitCost,
          sellingPrice: dto.sellingPrice,
          category: dto.category ?? null,
          quantityOriginal: dto.quantity,
          quantityRemaining: dto.quantity,
          supplierUserId: dto.supplierUserId,
          cartonPrice: dto.cartonPrice ?? null,
          piecesPerCarton: dto.piecesPerCarton ?? null,
        });
        savedEntry = await manager.save(InventoryEntry, entry);
      }

      // Upsert SupplierDebt
      const creditValue = new Decimal(dto.unitCost)
        .mul(dto.quantity)
        .toFixed(4);

      let debt = await manager.findOne(SupplierDebt, {
        where: { ...holderScope(ctx), supplierUserId: dto.supplierUserId },
      });

      if (!debt) {
        debt = manager.create(SupplierDebt, {
          ownerId: ctx.effectiveOwnerId,
          ...writeScope(ctx),
          // Which of the supplier's branches this balance is with. Receiving
          // stock names the supplier as a person, not a branch, so their default
          // is the honest answer — and the exact one for the single-branch
          // suppliers that are nearly all of them (migration 033).
          ...(await this.shopContext.defaultTenancyOf(dto.supplierUserId)),
          supplierUserId: dto.supplierUserId,
          totalCreditReceived: creditValue,
          totalPaid: '0.0000',
          outstandingBalance: creditValue,
        });
      } else {
        debt.totalCreditReceived = new Decimal(debt.totalCreditReceived)
          .plus(creditValue)
          .toFixed(4);
        debt.outstandingBalance = new Decimal(debt.outstandingBalance)
          .plus(creditValue)
          .toFixed(4);
      }

      const savedDebt = await manager.save(SupplierDebt, debt);

      // Link entry to debt
      savedEntry.supplierDebtId = savedDebt.id;
      await manager.save(InventoryEntry, savedEntry);

      await this.stockMovements.record(manager, {
        ownerId: ctx.effectiveOwnerId,
        entry: savedEntry,
        reason: StockMovementReason.RECEIVE_SUPPLIER,
        qty: dto.quantity,
        qtyBefore,
        supplierDebtId: savedDebt.id,
      });

      return savedEntry;
    });
  }

  async consignToDebtor(
    ctx: ActorContext,
    dto: ConsignToDebtorDto,
  ): Promise<InventoryEntry> {
    const debtor = await this.userRepo.findOne({
      where: { id: dto.debtorUserId },
    });
    if (!debtor) throw new NotFoundException('Debtor user not found');
    if (debtor.id === ctx.effectiveOwnerId) {
      throw new BadRequestException('You cannot consign to yourself');
    }

    return this.dataSource.transaction(async (manager) => {
      // Find available stock for this product (SUPPLIER first, then PERSONAL)
      const availableEntries = await manager.find(InventoryEntry, {
        where: [
          {
            ...holderScope(ctx),
            productName: ILike(dto.productName.trim().toLowerCase()),
            source: InventorySource.SUPPLIER,
          },
          {
            ...holderScope(ctx),
            productName: ILike(dto.productName.trim().toLowerCase()),
            source: InventorySource.PERSONAL,
          },
        ],
        order: { createdAt: 'ASC' },
      });

      // SUPPLIER stock must be deducted before PERSONAL (PRD rule 4.2.2)
      const sorted = [
        ...availableEntries.filter(
          (e) => e.source === InventorySource.SUPPLIER,
        ),
        ...availableEntries.filter(
          (e) => e.source === InventorySource.PERSONAL,
        ),
      ].filter((e) => e.quantityRemaining > 0);

      const totalAvailable = sorted.reduce(
        (sum, e) => sum + e.quantityRemaining,
        0,
      );
      if (totalAvailable < dto.quantity) {
        throw new BadRequestException(
          `Insufficient stock. Available: ${totalAvailable}, requested: ${dto.quantity}`,
        );
      }

      // Deduct from source entries — emit one CONSIGN_OUT movement per source lot
      let remaining = dto.quantity;
      for (const entry of sorted) {
        if (remaining === 0) break;
        const deduct = Math.min(entry.quantityRemaining, remaining);
        const qtyBeforeDeduct = entry.quantityRemaining;
        entry.quantityRemaining -= deduct;
        remaining -= deduct;
        await manager.save(InventoryEntry, entry);

        await this.stockMovements.record(manager, {
          ownerId: ctx.effectiveOwnerId,
          entry,
          reason: StockMovementReason.CONSIGN_OUT,
          qty: deduct,
          qtyBefore: qtyBeforeDeduct,
        });
      }

      // Determine unitCost from the stock that was deducted (use first matching entry's cost)
      const sourceCost = sorted[0]?.unitCost ?? dto.agreedUnitPrice;

      // Create consigned-out entry (inherit cartonPrice and piecesPerCarton from source stock)
      const consignedEntry = manager.create(InventoryEntry, {
        ownerId: ctx.effectiveOwnerId,
        ...writeScope(ctx),
        source: InventorySource.CONSIGNED_OUT,
        productName: dto.productName.trim().toLowerCase(),
        unitCost: sourceCost,
        sellingPrice: dto.agreedUnitPrice,
        category: dto.category ?? null,
        quantityOriginal: dto.quantity,
        quantityRemaining: dto.quantity,
        debtorUserId: dto.debtorUserId,
        cartonPrice: sorted[0]?.cartonPrice ?? null,
        piecesPerCarton: sorted[0]?.piecesPerCarton ?? null,
      });
      const savedEntry = await manager.save(InventoryEntry, consignedEntry);

      // Upsert DebtorCredit
      const creditValue = new Decimal(dto.agreedUnitPrice)
        .mul(dto.quantity)
        .toFixed(4);

      let credit = await manager.findOne(DebtorCredit, {
        where: { ...holderScope(ctx), debtorUserId: dto.debtorUserId },
      });

      if (!credit) {
        credit = manager.create(DebtorCredit, {
          ownerId: ctx.effectiveOwnerId,
          ...writeScope(ctx),
          debtorUserId: dto.debtorUserId,
          totalCreditGiven: creditValue,
          totalReceived: '0.0000',
          outstandingBalance: creditValue,
        });
      } else {
        credit.totalCreditGiven = new Decimal(credit.totalCreditGiven)
          .plus(creditValue)
          .toFixed(4);
        credit.outstandingBalance = new Decimal(credit.outstandingBalance)
          .plus(creditValue)
          .toFixed(4);
      }

      const savedCredit = await manager.save(DebtorCredit, credit);

      // Link entry to credit
      savedEntry.debtorCreditId = savedCredit.id;
      await manager.save(InventoryEntry, savedEntry);

      return savedEntry;
    });
  }

  async renameProduct(
    ctx: ActorContext,
    currentName: string,
    dto: RenameProductDto,
  ): Promise<RenameProductResult> {
    const oldNorm = currentName.trim().toLowerCase();
    const newNorm = dto.newName.trim().toLowerCase();

    if (!oldNorm)
      throw new BadRequestException('Current product name is required');
    if (!newNorm) throw new BadRequestException('New product name is required');

    if (oldNorm === newNorm) {
      return {
        oldName: oldNorm,
        newName: newNorm,
        entriesUpdated: 0,
        salesUpdated: 0,
        externalTxUpdated: 0,
        pricingUpdated: 0,
      };
    }

    // Goods in escrow carry the old name on their transfer line. Renaming now
    // would land them at the other branch under a name this one no longer uses.
    if (await this.branchTransfers.productInTransit(ctx.orgId, requireShop(ctx), oldNorm)) {
      throw new BadRequestException(
        'Cannot rename while this product is in transit between branches. Wait until the transfer is received or rejected.',
      );
    }

    // A pending give carries the old name on its lines (and, with escrow, holds
    // stock taken from these lots). Renaming now would confirm it under a name
    // this shop no longer uses.
    const pendingGive = await this.dataSource
      .createQueryBuilder()
      .select('1')
      .from('consignment_items', 'i')
      .innerJoin('consignment_requests', 'r', 'r.id = i.consignment_request_id')
      .where('r.supplier_org_id = :orgId', { orgId: ctx.orgId })
      .andWhere('r.supplier_shop_id = :shopId', { shopId: requireShop(ctx) })
      .andWhere('r.status = :pending', { pending: 'PENDING' })
      .andWhere('LOWER(i.product_name) = :name', { name: oldNorm.toLowerCase() })
      .getRawOne();
    if (pendingGive) {
      throw new BadRequestException(
        'Cannot rename while a give of this product is waiting for confirmation. Wait until it is accepted, rejected or cancelled.',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      // Block when ACTIVE consignment-linked stock exists. Settled consignment
      // rows (quantityRemaining = 0) stay under their original name on both
      // sides — historical paper trail — but don't prevent renaming the
      // owner-controlled lots forward.
      const activeConsigned = await manager
        .createQueryBuilder(InventoryEntry, 'e')
        .where(...holderCond('e', { ...ctx, shopId: requireShop(ctx) }))
        .andWhere('LOWER(e.product_name) = :name', { name: oldNorm })
        .andWhere('e.source IN (:...sources)', {
          sources: [
            InventorySource.CONSIGNED_IN,
            InventorySource.CONSIGNED_OUT,
          ],
        })
        .andWhere('e.quantity_remaining > 0')
        .getCount();
      if (activeConsigned > 0) {
        throw new BadRequestException(
          'Cannot rename while there is active consigned-in or consigned-out stock for this product. Settle those consignments first.',
        );
      }

      const ownedCount = await manager.count(InventoryEntry, {
        where: [
          {
            ...holderScope(ctx),
            productName: ILike(oldNorm),
            source: InventorySource.PERSONAL,
          },
          {
            ...holderScope(ctx),
            productName: ILike(oldNorm),
            source: InventorySource.SUPPLIER,
          },
        ],
      });
      if (ownedCount === 0) {
        throw new NotFoundException(
          `No PERSONAL or SUPPLIER stock found for product "${currentName}"`,
        );
      }

      const conflict = await manager.count(InventoryEntry, {
        where: { ...holderScope(ctx), productName: ILike(newNorm) },
      });
      if (conflict > 0) {
        throw new ConflictException(
          `Another product already uses the name "${dto.newName}". Choose a different name or merge manually.`,
        );
      }

      const entriesResult = await manager
        .createQueryBuilder()
        .update(InventoryEntry)
        .set({ productName: newNorm })
        .where(...holderColumnsCond(ctx))
        .andWhere('LOWER(product_name) = :name', { name: oldNorm })
        .andWhere('source IN (:...sources)', {
          sources: [InventorySource.PERSONAL, InventorySource.SUPPLIER],
        })
        .execute();

      const salesResult = await manager
        .createQueryBuilder()
        .update(SaleTransaction)
        .set({ productName: newNorm })
        // Own sales only — a mini's settled sales keep the name they sold under.
        .where(...holderColumnsCond(ctx))
        .andWhere('LOWER(product_name) = :name', { name: oldNorm })
        .execute();

      const externalResult = await manager
        .createQueryBuilder()
        .update(ExternalTransaction)
        .set({ productName: newNorm })
        .where('org_id = :orgId', { orgId: ctx.orgId })
        .andWhere('shop_id = :shopId', { shopId: requireShop(ctx) })
        .andWhere('LOWER(product_name) = :name', { name: oldNorm })
        .execute();

      const pricingResult = await manager
        .createQueryBuilder()
        .update(ProductPrice)
        .set({ productName: newNorm })
        .where('org_id = :orgId', { orgId: ctx.orgId })
        .andWhere('shop_id = :shopId', { shopId: requireShop(ctx) })
        .andWhere('LOWER(product_name) = :name', { name: oldNorm })
        .execute();

      return {
        oldName: oldNorm,
        newName: newNorm,
        entriesUpdated: entriesResult.affected ?? 0,
        salesUpdated: salesResult.affected ?? 0,
        externalTxUpdated: externalResult.affected ?? 0,
        pricingUpdated: pricingResult.affected ?? 0,
      };
    });
  }

  /**
   * Edit the buying price (unit cost) and/or selling price on one on-shelf lot.
   * The change touches only this lot's own columns, so it affects the REMAINING
   * quantity's future sales — already-sold units keep the unit_cost/sale_price
   * snapshotted onto their sale_transactions, and stock already given out
   * (CONSIGNED_OUT) keeps its agreed price.
   *
   * Access splits by what is being edited:
   *  - OWN stock (PERSONAL/SUPPLIER): editing the merchant's own buying/selling
   *    price is **owner-only** — it resets the standard price and profit basis,
   *    so it is never delegated to an employee.
   *  - CONSIGNED_IN: only the resale SELLING price may be set (the agreed price
   *    owed — the unit cost — is fixed). This stays delegable, as before.
   *  - CONSIGNED_OUT: not editable at all.
   */
  async updateEntryPrices(
    ctx: ActorContext,
    entryId: string,
    dto: UpdateEntryPricesDto,
  ): Promise<InventoryEntry> {
    if (dto.unitCost === undefined && dto.sellingPrice === undefined) {
      throw new BadRequestException(
        'Provide a new unitCost, sellingPrice, or both',
      );
    }
    const entry = await this.entryRepo.findOne({ where: { id: entryId } });
    if (!entry) throw new NotFoundException('Inventory entry not found');
    if (!isOnMyBooks(entry, ctx))
      throw new ForbiddenException('You do not own this inventory entry');
    if (entry.source === InventorySource.CONSIGNED_OUT) {
      throw new BadRequestException(
        'Prices cannot be edited on consigned-out stock',
      );
    }

    const ownStock =
      entry.source === InventorySource.PERSONAL ||
      entry.source === InventorySource.SUPPLIER;

    if (!ownStock) {
      // CONSIGNED_IN: the cost (agreed price owed) is fixed; only resale price.
      if (dto.unitCost !== undefined) {
        throw new BadRequestException(
          'The buying price of consigned-in stock is fixed and cannot be edited',
        );
      }
    } else if (ctx.tier !== 'OWNER') {
      // Editing your own standard buying/selling price is owner-only.
      throw new ForbiddenException(
        'Only the owner can change the buying or selling price of stock',
      );
    }

    if (dto.unitCost !== undefined) {
      entry.unitCost = new Decimal(dto.unitCost).toFixed(4);
      // Keep an explicit whole-carton buying price in step with the per-piece
      // cost so the carton figure the UI shows doesn't drift out of sync.
      if (entry.cartonPrice !== null && entry.piecesPerCarton) {
        entry.cartonPrice = new Decimal(entry.unitCost)
          .times(entry.piecesPerCarton)
          .toFixed(4);
      }
    }
    if (dto.sellingPrice === undefined) return this.entryRepo.save(entry);
    // Only the owner may price below what the goods cost (buying or agreed).
    if (ctx.tier !== 'OWNER' && new Decimal(dto.sellingPrice).lt(entry.unitCost)) {
      throw new BadRequestException(
        `Only the owner can price below the buying or agreed price (${new Decimal(entry.unitCost).toFixed(4)}).`,
      );
    }

    // A selling-price edit moves every unsold lot of the product on these books
    // and is remembered, so the next stock of it starts at this price.
    const sellingPrice = new Decimal(dto.sellingPrice).toFixed(4);
    entry.sellingPrice = sellingPrice;
    return this.dataSource.transaction(async (manager) => {
      const saved = await manager.save(InventoryEntry, entry);
      await repriceUnsoldLots(manager, saved, sellingPrice);
      if (saved.source === InventorySource.CONSIGNED_IN) {
        await rememberGivenGoodsPrice(manager, saved.ownerId, saved.productName, pieceKey(saved.variantId), sellingPrice);
      } else {
        await rememberBranchPrice(manager, saved, sellingPrice);
      }
      return saved;
    });
  }

  /**
   * Mini-employee raises the selling price on their OWN consigned-in stock.
   * They may price at or above the agreed price they owe (unitCost) — never
   * below, since the markup above the agreed price is the mini's profit and
   * pricing below it would guarantee them a loss on goods they must still pay for.
   */
  async updateMiniSellingPrice(
    miniId: string,
    entryId: string,
    dto: UpdateSellingPriceDto,
  ): Promise<InventoryEntry> {
    const entry = await this.entryRepo.findOne({ where: { id: entryId } });
    if (!entry) throw new NotFoundException('Inventory entry not found');
    // Deliberately still `ownerId`: a mini's CONSIGNED_IN lot sits on their own
    // books (rule 7), so this is a *person* check, not a tenancy one. The lot's
    // org_id is the employer's business — checking that here would be asking a
    // different question. See MULTI_SHOP_PLAN.md §3.2 on tenancy keys vs person
    // keys.
    if (entry.ownerId !== miniId)
      throw new ForbiddenException('You do not own this inventory entry');
    if (entry.source !== InventorySource.CONSIGNED_IN) {
      throw new BadRequestException(
        'Mini employees can only re-price their consigned-in stock',
      );
    }
    // Exactly the agreed price is allowed (the app warns amber); below it is the
    // owner's call alone.
    if (new Decimal(dto.sellingPrice).lt(entry.unitCost)) {
      throw new BadRequestException(
        `Only the owner can price below the buying or agreed price (${new Decimal(entry.unitCost).toFixed(4)}).`,
      );
    }
    const sellingPrice = new Decimal(dto.sellingPrice).toFixed(4);
    entry.sellingPrice = sellingPrice;
    return this.dataSource.transaction(async (manager) => {
      const saved = await manager.save(InventoryEntry, entry);
      await repriceUnsoldLots(manager, saved, sellingPrice);
      await rememberGivenGoodsPrice(manager, miniId, saved.productName, pieceKey(saved.variantId), sellingPrice);
      return saved;
    });
  }

  /**
   * Mini-employee sets the price they will sell a WHOLE carton of a sized product
   * for. Stored on their CONSIGNED_IN lots (the legacy `cartonPrice` column, unused
   * for sized consigned stock) so the read model can surface it and the sell modal
   * defaults to it. The per-lot floor (what they owe) is enforced by the sale guard.
   */
  async updateMiniCartonPrice(
    miniId: string,
    groupId: string,
    cartonSellingPrice: string,
  ): Promise<{ updated: number }> {
    const price = new Decimal(cartonSellingPrice);
    if (price.lte(0)) {
      throw new BadRequestException('Carton price must be greater than zero');
    }
    // Floor: what one carton costs them — each size's agreed price × its pieces
    // per carton, over the sizes they still hold. Exactly that is allowed.
    const held = await this.entryRepo.find({
      // tenancy-exempt: a mini's CONSIGNED_IN lots sit on their OWN books.
      where: { ownerId: miniId, groupId, source: InventorySource.CONSIGNED_IN },
    });
    const cartonFloor = cartonCostOf(held.filter((l) => l.quantityRemaining > 0));
    if (cartonFloor.gt(0) && price.lt(cartonFloor)) {
      throw new BadRequestException(
        `Only the owner can price below the buying or agreed price (${cartonFloor.toFixed(4)}).`,
      );
    }
    const result = await this.entryRepo
      .createQueryBuilder()
      .update(InventoryEntry)
      .set({ cartonPrice: price.toFixed(4) })
      // tenancy-exempt: a mini's CONSIGNED_IN lots sit on their OWN books
      // (business rule 7), so this asks \"whose stock\", not \"which branch\".
      .where('owner_id = :miniId', { miniId })
      .andWhere('group_id = :groupId', { groupId })
      .andWhere('source = :source', { source: InventorySource.CONSIGNED_IN })
      .execute();
    if (!result.affected) {
      throw new NotFoundException('No consigned stock for this product');
    }
    // Remembered: the next give of this product starts at this carton price.
    const lot = await this.entryRepo.findOne({
      // tenancy-exempt: a mini's CONSIGNED_IN lots sit on their OWN books.
      where: { ownerId: miniId, groupId, source: InventorySource.CONSIGNED_IN },
    });
    if (lot) {
      await rememberGivenGoodsPrice(this.dataSource.manager, miniId, lot.productName, cartonKey(groupId), price.toFixed(4));
    }
    return { updated: result.affected };
  }

  async adjustStock(
    ctx: ActorContext,
    entryId: string,
    dto: AdjustStockDto,
  ): Promise<{ entry: InventoryEntry; movement: StockMovement }> {
    return this.dataSource.transaction(async (manager) => {
      const entry = await manager.findOne(InventoryEntry, {
        where: { id: entryId },
      });
      if (!entry) throw new NotFoundException('Inventory entry not found');
      if (!isOnMyBooks(entry, ctx)) {
        throw new ForbiddenException('You do not own this inventory entry');
      }

      // CONSIGNED_OUT is owned by the debtor lifecycle — owners cannot adjust it manually.
      if (entry.source === InventorySource.CONSIGNED_OUT) {
        throw new BadRequestException(
          'Cannot manually adjust CONSIGNED_OUT entries — they are managed by consignment lifecycle',
        );
      }

      const reason = dto.reason as unknown as StockMovementReason;
      const sign = POSITIVE_REASONS.has(reason) ? 1 : -1;
      const signedDelta = sign * dto.qty;

      // Notes-required reasons
      if (
        NOTES_REQUIRED_REASONS.has(reason) &&
        (!dto.notes || dto.notes.trim() === '')
      ) {
        throw new BadRequestException(
          `Notes are required for reason ${reason}`,
        );
      }

      const qtyBefore = entry.quantityRemaining;
      const qtyAfter = qtyBefore + signedDelta;
      if (qtyAfter < 0) {
        throw new BadRequestException(
          `Insufficient stock to adjust. Current: ${qtyBefore}, requested delta: ${signedDelta}`,
        );
      }

      // Special-case: SUPPLIER_RETURN reduces supplier debt
      let supplierDebtId: string | null = null;
      if (reason === StockMovementReason.SUPPLIER_RETURN) {
        if (
          entry.source !== InventorySource.SUPPLIER ||
          !entry.supplierDebtId
        ) {
          throw new BadRequestException(
            'Only supplier-sourced stock can be returned to a supplier',
          );
        }
        const debt = await manager.findOne(SupplierDebt, {
          where: { id: entry.supplierDebtId },
        });
        if (!debt) {
          throw new BadRequestException('Linked supplier debt not found');
        }
        const valueReturned = new Decimal(entry.unitCost).mul(dto.qty);
        const newCredit = new Decimal(debt.totalCreditReceived).minus(
          valueReturned,
        );
        const newOutstanding = new Decimal(debt.outstandingBalance).minus(
          valueReturned,
        );
        if (newOutstanding.lt(0)) {
          throw new BadRequestException(
            'Returned value exceeds outstanding debt — record a refund instead',
          );
        }
        debt.totalCreditReceived = newCredit.toFixed(4);
        debt.outstandingBalance = newOutstanding.toFixed(4);
        await manager.save(SupplierDebt, debt);
        supplierDebtId = debt.id;
      }

      entry.quantityRemaining = qtyAfter;
      // Note: quantityOriginal is intentionally left untouched (historical "received" count).
      const savedEntry = await manager.save(InventoryEntry, entry);

      const movement = await this.stockMovements.record(manager, {
        ownerId: ctx.effectiveOwnerId,
        entry: savedEntry,
        reason,
        qty: dto.qty,
        qtyBefore,
        notes: dto.notes ?? null,
        supplierDebtId,
      });

      return { entry: savedEntry, movement };
    });
  }

  /**
   * Adjust stock for one size of a sized product. Finds the owner's own lot for
   * that variant (PERSONAL preferred, else SUPPLIER) and applies the same typed
   * adjustment as a simple product.
   */
  async adjustVariantStock(
    ctx: ActorContext,
    variantId: string,
    dto: AdjustStockDto,
  ): Promise<{ entry: InventoryEntry; movement: StockMovement }> {
    const entry = await this.entryRepo.findOne({
      where: [
        { ...holderScope(ctx), variantId, source: InventorySource.PERSONAL },
        { ...holderScope(ctx), variantId, source: InventorySource.SUPPLIER },
      ],
      order: { createdAt: 'DESC' },
    });
    if (!entry) {
      throw new NotFoundException('No adjustable stock for this size');
    }
    return this.adjustStock(ctx, entry.id, dto);
  }
}
