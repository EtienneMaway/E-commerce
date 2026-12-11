import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { SalesService, allocateCartonUnitPrices } from './sales.service';
import {
  InventoryEntry,
  InventorySource,
  ProductGroup,
  ProductVariant,
  SaleTransaction,
} from '../entities';
import type { ActorContext } from '../common/types/actor-context';
import { testCtx } from '../common/testing/actor-context.fixture';

const OWNER = 'owner-1';

const ownerCtx: ActorContext = testCtx({
  actorId: OWNER,
  effectiveOwnerId: OWNER,
  tier: 'OWNER',
  employment: null,
});

describe('allocateCartonUnitPrices', () => {
  it('splits pro-rata by standalone value and sums back to the carton price', () => {
    // carton price 144; sizes: small 3×20, large 6×20 → standalone 180
    const gating = [
      { sellingPrice: '3.0000', piecesPerCarton: 20 },
      { sellingPrice: '6.0000', piecesPerCarton: 20 },
    ];
    const [small, large] = allocateCartonUnitPrices(new Decimal('144'), gating);
    expect(small.toFixed(4)).toBe('2.4000');
    expect(large.toFixed(4)).toBe('4.8000');
    // per-piece × pieces sums to the carton price
    const sum = small.mul(20).plus(large.mul(20));
    expect(sum.toFixed(4)).toBe('144.0000');
    // preserves the 1:2 ratio between small and large
    expect(large.div(small).toFixed(4)).toBe('2.0000');
  });

  it('throws when sizes have no standalone value to allocate against', () => {
    expect(() =>
      allocateCartonUnitPrices(new Decimal('100'), [
        { sellingPrice: '0.0000', piecesPerCarton: 20 },
      ]),
    ).toThrow(BadRequestException);
  });
});

describe('SalesService.recordSale — whole-carton sale', () => {
  const miniCtx: ActorContext = testCtx({
    actorId: 'mini-3',
    effectiveOwnerId: 'mini-3',
    tier: 'MINI_EMPLOYEE',
    employment: { employerId: OWNER } as ActorContext['employment'],
  });

  interface Lot extends Partial<InventoryEntry> {
    id: string;
    variantId: string;
    source: InventorySource;
    unitCost: string;
    quantityRemaining: number;
  }

  function build(opts: {
    cartonSellingPrice: string | null;
    lots: Record<string, Partial<Record<InventorySource, Lot[]>>>;
    variants?: {
      id: string;
      label: string;
      sellingPrice: string;
      piecesPerCarton: number;
      sortOrder: number;
      archived?: boolean;
    }[];
  }) {
    const variants = opts.variants ?? [
      { id: 'v-s', label: 'small', sellingPrice: '3.0000', piecesPerCarton: 20, sortOrder: 0 },
      { id: 'v-l', label: 'large', sellingPrice: '6.0000', piecesPerCarton: 20, sortOrder: 1 },
    ];
    const group = {
      id: 'g1',
      ownerId: OWNER,
      name: 'casserole',
      cartonSellingPrice: opts.cartonSellingPrice,
      variants: variants.map((v) => ({ ...v, archived: v.archived ?? false })),
    };

    const savedSales: SaleTransaction[] = [];
    const findLots = (o: { where: { variantId: string; source: InventorySource } }) => {
      const { variantId, source } = o.where;
      return opts.lots[variantId]?.[source] ?? [];
    };
    const manager = {
      save: jest.fn(async (Entity: unknown, obj: Record<string, unknown>) => {
        if (Entity === SaleTransaction) {
          if (!obj.id) obj.id = `sale-${savedSales.length + 1}`;
          savedSales.push(obj as unknown as SaleTransaction);
        }
        return obj;
      }),
      create: jest.fn((_Entity: unknown, obj: Record<string, unknown>) => ({ ...obj })),
      find: jest.fn(async (Entity: unknown, o: { where: { variantId: string; source: InventorySource } }) =>
        Entity === InventoryEntry ? findLots(o) : [],
      ),
      findOne: jest.fn(async (Entity: unknown) =>
        Entity === ProductGroup ? group : null,
      ),
    };

    const entryRepo = {
      find: jest.fn(async (o: { where: { variantId: string; source: InventorySource } }) =>
        findLots(o),
      ),
    };
    const groupRepo = { findOne: jest.fn(async () => group) };
    const variantRepo = { findOne: jest.fn(async () => null) };
    const saleRepo = { findOne: jest.fn(async () => null) };
    const dataSource = {
      transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) => cb(manager)),
    };
    const stockMovements = { record: jest.fn(async () => ({})) };
    const pricingService = {
      applyEmployeePriceRule: jest.fn(async (args: { submittedUnitPrice: string }) => ({
        effectiveUnitPrice: new Decimal(args.submittedUnitPrice).toFixed(4),
        standardPrice: group.cartonSellingPrice,
        capped: false,
        originalUnitPrice: null,
      })),
    };

    const service = new SalesService(
      saleRepo as never,
      entryRepo as never,
      groupRepo as never,
      variantRepo as never,
      { findOne: jest.fn(async () => null) } as never, // no open handover
      dataSource as never,
      stockMovements as never,
      pricingService as never,
      // No custody at this branch: every lot is unassigned, every sale AUTO.
      {
        allowedCustodianIds: jest.fn(async () => new Set<string>()),
        saleStamp: jest.fn(async () => ({ custodyId: null, approvalStatus: 'AUTO' })),
      } as never,
    );
    return { service, savedSales, group };
  }

  it('deducts the composition across sizes, allocates price, shares a cartonSaleId', async () => {
    const small: Lot = { id: 'e-s', variantId: 'v-s', source: InventorySource.PERSONAL, unitCost: '2.0000', quantityRemaining: 30 };
    const large: Lot = { id: 'e-l', variantId: 'v-l', source: InventorySource.PERSONAL, unitCost: '4.0000', quantityRemaining: 25 };
    const { service, savedSales } = build({
      cartonSellingPrice: '144.0000',
      lots: { 'v-s': { PERSONAL: [small] }, 'v-l': { PERSONAL: [large] } },
    });

    const result = await service.recordSale(ownerCtx, {
      productName: 'casserole',
      carton: true,
      groupId: 'g1',
      cartonQty: 1,
      salePrice: '144.0000',
    } as never);

    // one row per size
    expect(savedSales).toHaveLength(2);
    const bySize = Object.fromEntries(savedSales.map((s) => [s.variantLabel, s]));
    expect(bySize.small.salePrice).toBe('2.4000');
    expect(bySize.large.salePrice).toBe('4.8000');
    expect(bySize.small.qtySold).toBe(20);
    expect(bySize.large.qtySold).toBe(20);
    expect(bySize.small.profit).toBe('8.0000'); // (2.4-2)×20
    expect(bySize.large.profit).toBe('16.0000'); // (4.8-4)×20
    // all rows share one cartonSaleId
    expect(savedSales[0].cartonSaleId).toBeTruthy();
    expect(new Set(savedSales.map((s) => s.cartonSaleId)).size).toBe(1);
    // stock drained
    expect(small.quantityRemaining).toBe(10);
    expect(large.quantityRemaining).toBe(5);
    // total revenue == carton price
    const revenue = savedSales.reduce(
      (acc, s) => acc.plus(new Decimal(s.salePrice).mul(s.qtySold)),
      new Decimal(0),
    );
    expect(revenue.toFixed(4)).toBe('144.0000');
    expect(result.cartonSaleId).toBeTruthy();
  });

  it('walks lots FIFO within a size when one lot cannot cover the composition', async () => {
    const smallA: Lot = { id: 'e-sa', variantId: 'v-s', source: InventorySource.PERSONAL, unitCost: '2.0000', quantityRemaining: 12 };
    const smallB: Lot = { id: 'e-sb', variantId: 'v-s', source: InventorySource.PERSONAL, unitCost: '2.0000', quantityRemaining: 30 };
    const large: Lot = { id: 'e-l', variantId: 'v-l', source: InventorySource.PERSONAL, unitCost: '4.0000', quantityRemaining: 40 };
    const { service, savedSales } = build({
      cartonSellingPrice: '144.0000',
      lots: { 'v-s': { PERSONAL: [smallA, smallB] }, 'v-l': { PERSONAL: [large] } },
    });

    await service.recordSale(ownerCtx, {
      productName: 'casserole',
      carton: true,
      groupId: 'g1',
      cartonQty: 1,
      salePrice: '144.0000',
    } as never);

    // small split 12 + 8 across two lots → 3 rows total
    expect(savedSales).toHaveLength(3);
    const smallRows = savedSales.filter((s) => s.variantLabel === 'small');
    expect(smallRows.map((s) => s.qtySold).sort((a, b) => a - b)).toEqual([8, 12]);
    expect(smallA.quantityRemaining).toBe(0);
    expect(smallB.quantityRemaining).toBe(22);
  });

  it('fires the carton-level price guard when the carton is at/under total cost', async () => {
    const small: Lot = { id: 'e-s', variantId: 'v-s', source: InventorySource.PERSONAL, unitCost: '2.0000', quantityRemaining: 30 };
    const large: Lot = { id: 'e-l', variantId: 'v-l', source: InventorySource.PERSONAL, unitCost: '4.0000', quantityRemaining: 25 };
    const { service } = build({
      cartonSellingPrice: '100.0000', // total cost = 20×2 + 20×4 = 120 → loss
      lots: { 'v-s': { PERSONAL: [small] }, 'v-l': { PERSONAL: [large] } },
    });

    await expect(
      service.recordSale(ownerCtx, {
        productName: 'casserole',
        carton: true,
        groupId: 'g1',
        cartonQty: 1,
        salePrice: '100.0000',
      } as never),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    // untouched stock (guard threw before the transaction)
    expect(small.quantityRemaining).toBe(30);
  });

  it('proceeds past the guard with confirmedOverride', async () => {
    const small: Lot = { id: 'e-s', variantId: 'v-s', source: InventorySource.PERSONAL, unitCost: '2.0000', quantityRemaining: 30 };
    const large: Lot = { id: 'e-l', variantId: 'v-l', source: InventorySource.PERSONAL, unitCost: '4.0000', quantityRemaining: 25 };
    const { service, savedSales } = build({
      cartonSellingPrice: '100.0000',
      lots: { 'v-s': { PERSONAL: [small] }, 'v-l': { PERSONAL: [large] } },
    });

    await service.recordSale(ownerCtx, {
      productName: 'casserole',
      carton: true,
      groupId: 'g1',
      cartonQty: 1,
      salePrice: '100.0000',
      confirmedOverride: true,
    } as never);
    expect(savedSales).toHaveLength(2);
  });

  // A mini's per-size unitCost is each size's assigned/agreed price, so the
  // carton total cost here (20×2 + 20×4 = 120) is exactly what they were
  // assigned to sell the whole carton for — break-even, not a mistake.
  it('lets a mini sell a whole carton at exactly its assigned total cost without the guard firing', async () => {
    const small: Lot = { id: 'e-s', variantId: 'v-s', source: InventorySource.PERSONAL, unitCost: '2.0000', quantityRemaining: 30 };
    const large: Lot = { id: 'e-l', variantId: 'v-l', source: InventorySource.PERSONAL, unitCost: '4.0000', quantityRemaining: 25 };
    const { service, savedSales } = build({
      cartonSellingPrice: '120.0000', // total cost = 20×2 + 20×4 = 120 — exact match
      lots: { 'v-s': { PERSONAL: [small] }, 'v-l': { PERSONAL: [large] } },
    });

    await service.recordSale(miniCtx, {
      productName: 'casserole',
      carton: true,
      groupId: 'g1',
      cartonQty: 1,
      salePrice: '120.0000',
    } as never);

    expect(savedSales).toHaveLength(2);
  });

  it('refuses a mini selling a carton below its assigned total cost — only the owner may', async () => {
    const small: Lot = { id: 'e-s', variantId: 'v-s', source: InventorySource.PERSONAL, unitCost: '2.0000', quantityRemaining: 30 };
    const large: Lot = { id: 'e-l', variantId: 'v-l', source: InventorySource.PERSONAL, unitCost: '4.0000', quantityRemaining: 25 };
    const { service } = build({
      cartonSellingPrice: '100.0000', // below the 120 total cost
      lots: { 'v-s': { PERSONAL: [small] }, 'v-l': { PERSONAL: [large] } },
    });

    await expect(
      service.recordSale(miniCtx, {
        productName: 'casserole',
        carton: true,
        groupId: 'g1',
        cartonQty: 1,
        salePrice: '100.0000',
        confirmedOverride: true, // confirming does not get past it
      } as never),
    ).rejects.toThrow('Only the owner can sell below the buying or agreed price');
  });

  it('rejects when a size cannot cover the carton composition', async () => {
    const small: Lot = { id: 'e-s', variantId: 'v-s', source: InventorySource.PERSONAL, unitCost: '2.0000', quantityRemaining: 30 };
    const large: Lot = { id: 'e-l', variantId: 'v-l', source: InventorySource.PERSONAL, unitCost: '4.0000', quantityRemaining: 10 };
    const { service } = build({
      cartonSellingPrice: '144.0000',
      lots: { 'v-s': { PERSONAL: [small] }, 'v-l': { PERSONAL: [large] } },
    });

    await expect(
      service.recordSale(ownerCtx, {
        productName: 'casserole',
        carton: true,
        groupId: 'g1',
        cartonQty: 1,
        salePrice: '144.0000',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a carton sale when carton selling is disabled', async () => {
    const { service } = build({ cartonSellingPrice: null, lots: {} });
    await expect(
      service.recordSale(ownerCtx, {
        productName: 'casserole',
        carton: true,
        groupId: 'g1',
        salePrice: '144.0000',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('SalesService.recordSale — quantity discount capture (single sale)', () => {
  function build(lot: Partial<InventoryEntry> & { source: InventorySource }) {
    const savedSales: SaleTransaction[] = [];
    const findLots = (o: { where: { source: InventorySource } }) =>
      o.where.source === lot.source ? [lot] : [];
    const manager = {
      save: jest.fn(async (Entity: unknown, obj: Record<string, unknown>) => {
        if (Entity === SaleTransaction) {
          if (!obj.id) obj.id = `sale-${savedSales.length + 1}`;
          savedSales.push(obj as unknown as SaleTransaction);
        }
        return obj;
      }),
      create: jest.fn((_E: unknown, obj: Record<string, unknown>) => ({ ...obj })),
      find: jest.fn(async (Entity: unknown, o: { where: { source: InventorySource } }) =>
        Entity === InventoryEntry ? findLots(o) : [],
      ),
      findOne: jest.fn(async () => null),
    };
    const entryRepo = {
      find: jest.fn(async (o: { where: { source: InventorySource } }) => findLots(o)),
    };
    const saleRepo = { findOne: jest.fn(async () => null) };
    const dataSource = {
      transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) => cb(manager)),
    };
    const stockMovements = { record: jest.fn(async () => ({})) };
    // Owner passes through the employee rule: it never captures an original.
    const pricingService = {
      applyEmployeePriceRule: jest.fn(async (args: { submittedUnitPrice: string }) => ({
        effectiveUnitPrice: new Decimal(args.submittedUnitPrice).toFixed(4),
        standardPrice: null,
        capped: false,
        originalUnitPrice: null,
      })),
    };
    const service = new SalesService(
      saleRepo as never,
      entryRepo as never,
      { findOne: jest.fn(async () => null) } as never,
      { findOne: jest.fn(async () => null) } as never,
      { findOne: jest.fn(async () => null) } as never, // no open handover
      dataSource as never,
      stockMovements as never,
      pricingService as never,
      // No custody at this branch: every lot is unassigned, every sale AUTO.
      {
        allowedCustodianIds: jest.fn(async () => new Set<string>()),
        saleStamp: jest.fn(async () => ({ custodyId: null, approvalStatus: 'AUTO' })),
      } as never,
    );
    return { service, savedSales };
  }

  it('stores the client-sent originalUnitPrice + reason for an owner discount', async () => {
    const { service, savedSales } = build({
      id: 'e1',
      productName: 'rice',
      source: InventorySource.PERSONAL,
      unitCost: '3.0000',
      quantityRemaining: 50,
    });

    const result = await service.recordSale(ownerCtx, {
      productName: 'rice',
      qtySold: 12,
      salePrice: '5.0000', // already-discounted price the client computed
      originalUnitPrice: '6.0000', // pre-discount
      discountReason: 'Quantity discount: dozen (5%)',
    } as never);

    expect(savedSales).toHaveLength(1);
    expect(result.salePrice).toBe('5.0000');
    expect(result.originalUnitPrice).toBe('6.0000');
    expect(result.discountReason).toBe('Quantity discount: dozen (5%)');
    expect(result.profit).toBe('24.0000'); // (5-3)×12
  });

  it('stores no original/reason when no discount is sent', async () => {
    const { service, savedSales } = build({
      id: 'e1',
      productName: 'rice',
      source: InventorySource.PERSONAL,
      unitCost: '3.0000',
      quantityRemaining: 50,
    });

    await service.recordSale(ownerCtx, {
      productName: 'rice',
      qtySold: 3,
      salePrice: '6.0000',
    } as never);

    expect(savedSales[0].originalUnitPrice).toBeNull();
    expect(savedSales[0].discountReason).toBeNull();
  });
});

/**
 * A mini employee's inventory `unitCost` is the consignment's agreedUnitPrice
 * — the price the employer assigned them, not a raw wholesale cost. Selling
 * at exactly that price is the expected break-even floor, so the guard for a
 * mini only fires strictly BELOW it. Owner/full-employee cost is a real
 * inventory cost basis, so their rule stays "at or below" as documented.
 */
describe('SalesService.recordSale — price guard floor (mini vs owner)', () => {
  const MINI = 'mini-2';
  const miniCtx: ActorContext = testCtx({
    actorId: MINI,
    effectiveOwnerId: MINI,
    tier: 'MINI_EMPLOYEE',
    employment: { employerId: 'owner-1' } as ActorContext['employment'],
  });

  function build(
    lot: Partial<InventoryEntry> & { source: InventorySource },
    variant?: { id: string; sellingPrice: string },
  ) {
    const savedSales: SaleTransaction[] = [];
    const findLots = (o: { where: { source: InventorySource } }) =>
      o.where.source === lot.source ? [lot] : [];
    const manager = {
      save: jest.fn(async (Entity: unknown, obj: Record<string, unknown>) => {
        if (Entity === SaleTransaction) {
          if (!obj.id) obj.id = `sale-${savedSales.length + 1}`;
          savedSales.push(obj as unknown as SaleTransaction);
        }
        return obj;
      }),
      create: jest.fn((_E: unknown, obj: Record<string, unknown>) => ({ ...obj })),
      find: jest.fn(async (Entity: unknown, o: { where: { source: InventorySource } }) =>
        Entity === InventoryEntry ? findLots(o) : [],
      ),
      findOne: jest.fn(async (Entity: unknown) =>
        Entity === ProductVariant ? (variant ?? null) : null,
      ),
    };
    const entryRepo = {
      find: jest.fn(async (o: { where: { source: InventorySource } }) => findLots(o)),
    };
    const saleRepo = { findOne: jest.fn(async () => null) };
    const dataSource = {
      transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) => cb(manager)),
    };
    const stockMovements = { record: jest.fn(async () => ({})) };
    const pricingService = {
      applyEmployeePriceRule: jest.fn(async (args: { submittedUnitPrice: string }) => ({
        effectiveUnitPrice: new Decimal(args.submittedUnitPrice).toFixed(4),
        standardPrice: null,
        capped: false,
        originalUnitPrice: null,
      })),
    };
    // Only relevant for a variantId (sized-product, by-size) sale — the
    // service looks the variant up before touching the price guard.
    const variantRepo = { findOne: jest.fn(async () => variant ?? null) };
    const service = new SalesService(
      saleRepo as never,
      entryRepo as never,
      { findOne: jest.fn(async () => null) } as never,
      variantRepo as never,
      { findOne: jest.fn(async () => null) } as never, // no open handover
      dataSource as never,
      stockMovements as never,
      pricingService as never,
      // No custody at this branch: every lot is unassigned, every sale AUTO.
      {
        allowedCustodianIds: jest.fn(async () => new Set<string>()),
        saleStamp: jest.fn(async () => ({ custodyId: null, approvalStatus: 'AUTO' })),
      } as never,
    );
    return { service, savedSales };
  }

  it('lets a mini sell at exactly their assigned price without the guard firing', async () => {
    const { service, savedSales } = build({
      id: 'e1',
      productName: 'shoes',
      source: InventorySource.PERSONAL,
      unitCost: '10.0000', // the mini's assigned/agreed price
      quantityRemaining: 20,
    });

    await service.recordSale(miniCtx, {
      productName: 'shoes',
      qtySold: 2,
      salePrice: '10.0000', // exact match — break-even, should be allowed
    } as never);

    expect(savedSales).toHaveLength(1);
  });

  it('refuses a mini selling below their assigned price — only the owner may', async () => {
    const { service } = build({
      id: 'e1',
      productName: 'shoes',
      source: InventorySource.PERSONAL,
      unitCost: '10.0000',
      quantityRemaining: 20,
    });

    await expect(
      service.recordSale(miniCtx, {
        productName: 'shoes',
        qtySold: 2,
        salePrice: '9.0000',
        confirmedOverride: true, // confirming does not get past it
      } as never),
    ).rejects.toThrow('Only the owner can sell below the buying or agreed price');
  });

  it('refuses a full employee selling below cost, but still prompts at exactly cost', async () => {
    const lot = { id: 'e1', productName: 'shoes', source: InventorySource.PERSONAL, unitCost: '10.0000', quantityRemaining: 20 };
    const employee = { ...miniCtx, tier: 'FULL_EMPLOYEE' as const };
    await expect(
      build({ ...lot }).service.recordSale(employee as never, {
        productName: 'shoes', qtySold: 1, salePrice: '9.0000', confirmedOverride: true,
      } as never),
    ).rejects.toThrow('Only the owner can sell below the buying or agreed price');
    await expect(
      build({ ...lot }).service.recordSale(employee as never, {
        productName: 'shoes', qtySold: 1, salePrice: '10.0000',
      } as never),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('still fires the guard for an owner selling at exactly cost (unchanged "at or below" rule)', async () => {
    const { service } = build({
      id: 'e1',
      productName: 'shoes',
      source: InventorySource.PERSONAL,
      unitCost: '10.0000',
      quantityRemaining: 20,
    });

    await expect(
      service.recordSale(ownerCtx, {
        productName: 'shoes',
        qtySold: 2,
        salePrice: '10.0000',
      } as never),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  // Same floor applies to a specific SIZE of a sized product — a variantId
  // sale runs through this exact same guard code (`allEntries[0].unitCost`),
  // whether the entry came from a variantId or a productName lookup.
  it('lets a mini sell a specific size at exactly its assigned price without the guard firing', async () => {
    const { service, savedSales } = build(
      {
        id: 'e1',
        variantId: 'v-1',
        productName: 'sneakers',
        source: InventorySource.PERSONAL,
        unitCost: '10.0000', // this size's assigned/agreed price
        quantityRemaining: 20,
      } as never,
      { id: 'v-1', sellingPrice: '10.0000' },
    );

    await service.recordSale(miniCtx, {
      productName: 'sneakers',
      variantId: 'v-1',
      qtySold: 2,
      salePrice: '10.0000', // exact match — break-even, should be allowed
    } as never);

    expect(savedSales).toHaveLength(1);
  });

  it('refuses a mini selling a size below its assigned price — only the owner may', async () => {
    const { service } = build(
      {
        id: 'e1',
        variantId: 'v-1',
        productName: 'sneakers',
        source: InventorySource.PERSONAL,
        unitCost: '10.0000',
        quantityRemaining: 20,
      } as never,
      { id: 'v-1', sellingPrice: '10.0000' },
    );

    await expect(
      service.recordSale(miniCtx, {
        productName: 'sneakers',
        variantId: 'v-1',
        qtySold: 2,
        salePrice: '9.0000',
        confirmedOverride: true, // confirming does not get past it
      } as never),
    ).rejects.toThrow('Only the owner can sell below the buying or agreed price');
  });
});

/**
 * A mini employee who has submitted a handover has physically returned both the
 * cash and the unsold goods. The stock only leaves their books on approval, so
 * without this guard the app would still offer phantom stock — and the sale
 * would land in the gap between the handover's window and the next one, where
 * no settlement accounts for it.
 */
describe('SalesService.recordSale — mini blocked while a handover is pending', () => {
  const MINI = 'mini-1';

  const miniCtx: ActorContext = testCtx({
    actorId: MINI,
    effectiveOwnerId: MINI,
    tier: 'MINI_EMPLOYEE',
    employment: { employerId: 'owner-1' } as ActorContext['employment'],
  });

  function build(openHandover: unknown) {
    const settlementRepo = { findOne: jest.fn(async () => openHandover) };
    const entryRepo = { find: jest.fn(async () => []), findOne: jest.fn(async () => null) };
    // Manager reads come back empty; the transaction mock runs the callback so
    // the sale path (and its guards) actually executes.
    const manager = {
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => null),
      save: jest.fn(async (_E: unknown, obj: unknown) => obj),
      create: jest.fn((_E: unknown, obj: unknown) => obj),
    };
    const service = new SalesService(
      { findOne: jest.fn(async () => null) } as never, // saleRepo
      entryRepo as never,
      { findOne: jest.fn(async () => null) } as never, // groupRepo
      { findOne: jest.fn(async () => null) } as never, // variantRepo
      settlementRepo as never,
      {
        transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) =>
          cb(manager),
        ),
      } as never, // dataSource
      { record: jest.fn() } as never, // stockMovements
      { applyEmployeePriceRule: jest.fn() } as never, // pricingService
      // No custody at this branch: every lot is unassigned, every sale AUTO.
      {
        allowedCustodianIds: jest.fn(async () => new Set<string>()),
        saleStamp: jest.fn(async () => ({ custodyId: null, approvalStatus: 'AUTO' })),
      } as never,
    );
    return { service, settlementRepo };
  }

  const dto = { productName: 'rice', quantity: 1, unitPrice: '5.0000' } as never;

  it('rejects the sale while a handover awaits approval', async () => {
    const { service } = build({ id: 's-open', status: 'PENDING' });
    await expect(service.recordSale(miniCtx, dto)).rejects.toThrow(
      /handover is waiting for approval/i,
    );
  });

  it('does not gate an owner on mini handovers', async () => {
    const { service, settlementRepo } = build({ id: 's-open', status: 'PENDING' });
    // Owner tier never reaches the handover lookup; it fails later on stock.
    await expect(service.recordSale(ownerCtx, dto)).rejects.not.toThrow(
      /handover is waiting for approval/i,
    );
    expect(settlementRepo.findOne).not.toHaveBeenCalled();
  });
});
