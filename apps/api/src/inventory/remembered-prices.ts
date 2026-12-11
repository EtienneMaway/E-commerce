import Decimal from 'decimal.js';
import { EntityManager } from 'typeorm';
import { InventoryEntry, InventorySource, ProductPrice, ProductVariant, RememberedSellingPrice } from '../entities';

/**
 * "The last selling price someone set is the one their next stock starts at."
 *
 * - Goods RECEIVED as a give (CONSIGNED_IN — a mini, or a merchant on credit)
 *   remember per person in `remembered_selling_prices`.
 * - Stock a branch OWNS (PERSONAL / SUPPLIER, incl. branch-transfer arrivals)
 *   remembers as that branch's standard price: `product_prices` for a simple
 *   product, the size's `selling_price` for a sized one. Branch receipts and the
 *   pricing page already read those.
 *
 * Editing a price also moves every UNSOLD lot of the same product on the same
 * books to it — sales already made keep the price they were sold at.
 */

/** Which remembered price a lot's piece price is ('' simple, 'v:<id>' a size). */
export function pieceKey(variantId: string | null | undefined): string {
  return variantId ? `v:${variantId}` : '';
}

/** The remembered whole-carton price of a sized product. */
export function cartonKey(groupId: string): string {
  return `g:${groupId}`;
}

export async function rememberGivenGoodsPrice(
  manager: EntityManager,
  holderId: string,
  productName: string,
  priceKey: string,
  price: string,
): Promise<void> {
  await manager
    .createQueryBuilder()
    .insert()
    .into(RememberedSellingPrice)
    .values({ holderId, productName: productName.toLowerCase(), priceKey, unitPrice: new Decimal(price).toFixed(4) })
    .orUpdate(['unit_price', 'updated_at'], ['holder_id', 'product_name', 'price_key'])
    .execute();
}

/** Remembered prices of one person for one product, by key. */
export async function givenGoodsPrices(
  manager: EntityManager,
  holderId: string,
  productName: string,
): Promise<Map<string, string>> {
  const rows = await manager.find(RememberedSellingPrice, {
    where: { holderId, productName: productName.toLowerCase() },
  });
  return new Map(rows.map((r) => [r.priceKey, r.unitPrice]));
}

/**
 * The prices a give lands at on the recipient's books: their last selling
 * price for the product (or size) and, for a sized product, their last carton
 * price. An owner (a merchant given goods) keeps it even below the new agreed
 * price; anyone else starts at the agreed price then. First time: the agreed price.
 */
export function landingPrices(
  remembered: Map<string, string>,
  item: { agreedUnitPrice: string; variantId: string | null; groupId: string | null },
  opts: { floorAtAgreed?: boolean } = {},
): { sellingPrice: string; cartonPrice?: string } {
  const last = remembered.get(pieceKey(item.variantId));
  // Someone who may not sell below cost (anyone but an owner — e.g. a mini)
  // never starts below the new agreed price; they raise it from there.
  const sellingPrice =
    last == null
      ? item.agreedUnitPrice
      : opts.floorAtAgreed && new Decimal(last).lt(item.agreedUnitPrice)
        ? item.agreedUnitPrice
        : last;
  const carton = item.groupId ? remembered.get(cartonKey(item.groupId)) : undefined;
  return carton ? { sellingPrice, cartonPrice: carton } : { sellingPrice };
}

/**
 * What one whole carton costs the holder: for each size, its highest per-piece
 * cost (agreed price) × its pieces per carton.
 */
export function cartonCostOf(
  lots: { variantId: string | null; unitCost: string; piecesPerCarton: number | null }[],
): Decimal {
  const bySize = new Map<string, Decimal>();
  for (const l of lots) {
    const key = l.variantId ?? '';
    const cost = new Decimal(l.unitCost).mul(l.piecesPerCarton ?? 1);
    const prev = bySize.get(key);
    if (!prev || cost.gt(prev)) bySize.set(key, cost);
  }
  return [...bySize.values()].reduce((s, v) => s.plus(v), new Decimal(0));
}

const OWN_SOURCES = [InventorySource.PERSONAL, InventorySource.SUPPLIER];

/**
 * Move every unsold lot of `entry`'s product on the same books (same business,
 * branch, holder and custodian, same size, same kind of stock) to `price`.
 * Returns how many lots changed, the edited one included.
 */
export async function repriceUnsoldLots(
  manager: EntityManager,
  entry: InventoryEntry,
  price: string,
): Promise<number> {
  const sources = entry.source === InventorySource.CONSIGNED_IN ? [InventorySource.CONSIGNED_IN] : OWN_SOURCES;
  const qb = manager
    .createQueryBuilder()
    .update(InventoryEntry)
    .set({ sellingPrice: new Decimal(price).toFixed(4) })
    // tenancy: the edited lot's own books — business, branch, holder, custodian.
    .where('org_id = :orgId AND shop_id = :shopId AND owner_id = :ownerId', {
      orgId: entry.orgId,
      shopId: entry.shopId,
      ownerId: entry.ownerId,
    })
    .andWhere('custodian_id IS NOT DISTINCT FROM :custodianId', { custodianId: entry.custodianId ?? null })
    .andWhere('LOWER(product_name) = :name', { name: entry.productName.toLowerCase() })
    .andWhere('variant_id IS NOT DISTINCT FROM :variantId', { variantId: entry.variantId ?? null })
    .andWhere('source IN (:...sources)', { sources })
    .andWhere('(quantity_remaining > 0 OR id = :id)', { id: entry.id });
  const res = await qb.execute();
  return res.affected ?? 0;
}

/** Remember a branch-owned lot's new selling price as the branch's standard. */
export async function rememberBranchPrice(
  manager: EntityManager,
  entry: InventoryEntry,
  price: string,
): Promise<void> {
  const value = new Decimal(price).toFixed(4);
  if (entry.variantId) {
    await manager.update(ProductVariant, { id: entry.variantId, shopId: entry.shopId }, { sellingPrice: value });
    return;
  }
  const name = entry.productName.toLowerCase();
  const existing = await manager.findOne(ProductPrice, {
    where: { orgId: entry.orgId, shopId: entry.shopId, productName: name },
  });
  if (existing) {
    existing.unitPrice = value;
    await manager.save(ProductPrice, existing);
  } else {
    await manager.save(
      ProductPrice,
      manager.create(ProductPrice, { orgId: entry.orgId, shopId: entry.shopId, productName: name, unitPrice: value }),
    );
  }
}
