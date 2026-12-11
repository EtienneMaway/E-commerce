import { BadRequestException } from '@nestjs/common';
import { ConsignmentsService } from './consignments.service';
import { testCtx } from '../common/testing/actor-context.fixture';
import {
  ConsignmentItem,
  ConsignmentLotDraw,
  ConsignmentRequest,
  ConsignmentStatus,
  InventoryEntry,
  InventorySource,
  StockMovementReason,
} from '../entities';
import type { ActorContext } from '../common/types/actor-context';

const OWNER = 'owner-1';
const DEBTOR = 'debtor-1';
const ownerCtx: ActorContext = testCtx({
  actorId: OWNER,
  effectiveOwnerId: OWNER,
  tier: 'OWNER',
  employment: null,
});
const debtorCtx: ActorContext = testCtx({ actorId: DEBTOR, effectiveOwnerId: DEBTOR, tier: 'OWNER', employment: null });

type Lot = {
  id: string;
  ownerId: string;
  source: InventorySource;
  variantId: string | null;
  productName: string;
  quantityRemaining: number;
  unitCost: string;
  piecesPerCarton: number | null;
};

/**
 * A ConsignmentsService over an in-memory "database": lots, the saved request,
 * its draws and stock movements. Enough of an EntityManager for create's escrow
 * transaction and for reject/cancel returning goods.
 */
function build(lots: Lot[], opts: { variant?: boolean; discounts?: Record<string, unknown> | null } = {}) {
  const variant = { id: 'v-l', groupId: 'g1', sellingPrice: '6.0000', piecesPerCarton: 20 };
  const group = { id: 'g1', name: 'casserole' };
  const state = {
    request: null as (ConsignmentRequest & { items: ConsignmentItem[] }) | null,
    draws: [] as ConsignmentLotDraw[],
    movements: [] as { reason: StockMovementReason; qty: number; entry: Lot; notes?: string }[],
  };
  let seq = 0;
  const id = (p: string): string => `${p}-${++seq}`;

  const manager = {
    create: (_e: unknown, obj: Record<string, unknown>) => ({ ...obj }),
    save: async (entity: unknown, obj: Record<string, unknown>) => {
      if (entity === ConsignmentRequest) {
        const r = obj as unknown as ConsignmentRequest & { items: ConsignmentItem[] };
        r.id ??= id('req');
        for (const it of r.items ?? []) {
          it.id ??= id('item');
          it.consignmentRequestId = r.id;
        }
        state.request = r;
        return r;
      }
      if (entity === ConsignmentLotDraw) {
        state.draws.push(obj as unknown as ConsignmentLotDraw);
        return obj;
      }
      return obj; // InventoryEntry / ConsignmentItem mutate in place
    },
    find: async (entity: unknown) => {
      if (entity === InventoryEntry) return lots;
      if (entity === ConsignmentLotDraw) return state.draws;
      return [];
    },
    findOne: async (entity: unknown, o: { where: { id: string } }) => {
      if (entity === InventoryEntry) return lots.find((l) => l.id === o.where.id) ?? null;
      if (entity === ConsignmentRequest) return state.request;
      return null;
    },
  };
  const dataSource = { transaction: jest.fn((fn: (m: unknown) => unknown) => fn(manager)) };

  const requestRepo = {
    create: jest.fn((obj: Record<string, unknown>) => ({ ...obj })),
    findOne: jest.fn(async () => state.request),
    // The branch's quantity-discount settings, for an owner's discounted give.
    manager: { findOne: jest.fn(async () => opts.discounts ?? null) },
  };
  const itemRepo = { create: jest.fn((obj: Record<string, unknown>) => ({ ...obj })) };
  const teamMemberRepo = { create: jest.fn((obj: Record<string, unknown>) => ({ ...obj })) };
  const userRepo = { findOne: jest.fn(async () => ({ id: DEBTOR })) };
  const entryRepo = { find: jest.fn(async () => lots) };
  const variantRepo = { findOne: jest.fn(async () => (opts.variant ? variant : null)) };
  const groupRepo = { findOne: jest.fn(async () => group) };
  const pricingService = {
    applyEmployeePriceRule: jest.fn(async (args: { submittedUnitPrice: string }) => ({
      effectiveUnitPrice: args.submittedUnitPrice,
      standardPrice: variant.sellingPrice,
      capped: false,
      originalUnitPrice: null,
    })),
  };
  const currencyService = { getRate: jest.fn(async () => ({ usdToFcRate: '2700', sellingRate: null })) };
  const stockMovements = {
    record: jest.fn(async (_m: unknown, r: { reason: StockMovementReason; qty: number; entry: Lot; notes?: string }) => {
      state.movements.push(r);
    }),
  };

  const service = new ConsignmentsService(
    requestRepo as never,
    itemRepo as never,
    teamMemberRepo as never,
    userRepo as never,
    entryRepo as never,
    {} as never, // debtorCreditRepo
    groupRepo as never,
    variantRepo as never,
    dataSource as never,
    stockMovements as never,
    pricingService as never,
    currencyService as never,
    // No custody at this branch: gives come off unassigned stock.
    { myOpenCustodyId: jest.fn(async () => null), custodyById: jest.fn(async () => null) } as never,
  );
  return { service, state, pricingService, variantRepo };
}

const lot = (over: Partial<Lot>): Lot => ({
  id: 'e-1',
  ownerId: OWNER,
  source: InventorySource.SUPPLIER,
  variantId: null,
  productName: 'rice',
  quantityRemaining: 100,
  unitCost: '4.0000',
  piecesPerCarton: 20,
  ...over,
});

describe('ConsignmentsService.create — sized product', () => {
  it('tags the item with variantId/groupId, derives the group name, and uses the size pieces/carton', async () => {
    const h = build([lot({ variantId: 'v-l', productName: 'casserole' })], { variant: true });
    await h.service.create(ownerCtx, {
      debtorUserId: DEBTOR,
      items: [{ productName: 'ignored-by-variant', variantId: 'v-l', quantity: 40, agreedUnitPrice: '6.0000' }],
    } as never);

    const item = h.state.request!.items[0];
    expect(item.variantId).toBe('v-l');
    expect(item.groupId).toBe('g1');
    expect(item.productName).toBe('casserole'); // derived from the group, not dto
    expect(item.piecesPerCarton).toBe(20);
    expect(item.quantity).toBe(40);
    expect(item.agreedUnitPrice).toBe('6.0000');
    expect(h.pricingService.applyEmployeePriceRule).toHaveBeenCalledWith(
      expect.objectContaining({ standardPrice: '6.0000', productName: 'casserole' }),
    );
  });

  it('rejects when the size does not exist', async () => {
    const h = build([lot({})]);
    await expect(
      h.service.create(ownerCtx, {
        debtorUserId: DEBTOR,
        items: [{ productName: 'x', variantId: 'missing', quantity: 1, agreedUnitPrice: '6.0000' }],
      } as never),
    ).rejects.toThrow();
  });
});

describe('ConsignmentsService — escrow', () => {
  const give = (h: ReturnType<typeof build>, quantity: number) =>
    h.service.create(ownerCtx, {
      debtorUserId: DEBTOR,
      items: [{ productName: 'rice', quantity, agreedUnitPrice: '6.0000' }],
    } as never);

  it('takes the goods off the shelf at give time, SUPPLIER first, and records each draw', async () => {
    const lots = [
      lot({ id: 'p1', source: InventorySource.PERSONAL, quantityRemaining: 50, unitCost: '5.0000' }),
      lot({ id: 's1', source: InventorySource.SUPPLIER, quantityRemaining: 30, unitCost: '4.0000' }),
    ];
    const h = build(lots);
    await give(h, 40);

    expect(h.state.request!.stockHeld).toBe(true);
    expect(h.state.request!.status).toBe(ConsignmentStatus.PENDING);
    expect(lots.find((l) => l.id === 's1')!.quantityRemaining).toBe(0); // supplier stock first
    expect(lots.find((l) => l.id === 'p1')!.quantityRemaining).toBe(40);
    expect(h.state.draws.map((d) => [d.inventoryEntryId, d.quantity])).toEqual([['s1', 30], ['p1', 10]]);
    // Weighted cost of what actually left: (30×4 + 10×5) / 40 = 4.25
    expect(h.state.request!.items[0].unitCost).toBe('4.2500');
    expect(h.state.movements.every((m) => m.reason === StockMovementReason.CONSIGN_OUT)).toBe(true);
  });

  it('a second give cannot take pieces already held by a pending one', async () => {
    const lots = [lot({ id: 's1', quantityRemaining: 50 })];
    const h = build(lots);
    await give(h, 40);
    await expect(give(h, 20)).rejects.toBeInstanceOf(BadRequestException);
    expect(lots[0].quantityRemaining).toBe(10);
  });

  it('cancel puts every held piece back on the exact lot it left', async () => {
    const lots = [
      lot({ id: 's1', quantityRemaining: 30 }),
      lot({ id: 'p1', source: InventorySource.PERSONAL, quantityRemaining: 50 }),
    ];
    const h = build(lots);
    await give(h, 40);
    const res = await h.service.cancel(ownerCtx, h.state.request!.id);

    expect(res.status).toBe(ConsignmentStatus.CANCELLED);
    expect(lots.find((l) => l.id === 's1')!.quantityRemaining).toBe(30);
    expect(lots.find((l) => l.id === 'p1')!.quantityRemaining).toBe(50);
    const back = h.state.movements.filter((m) => m.reason === StockMovementReason.CONSIGN_ESCROW_RETURN_IN);
    expect(back.map((m) => m.qty)).toEqual([30, 10]);
  });

  it('a reject by the recipient also returns the goods', async () => {
    const lots = [lot({ id: 's1', quantityRemaining: 30 })];
    const h = build(lots);
    await give(h, 12);
    expect(lots[0].quantityRemaining).toBe(18);
    const res = await h.service.reject(debtorCtx, h.state.request!.id);
    expect(res.status).toBe(ConsignmentStatus.REJECTED);
    expect(lots[0].quantityRemaining).toBe(30);
  });

  it('cancelling a give from before escrow touches no stock', async () => {
    const lots = [lot({ id: 's1', quantityRemaining: 30 })];
    const h = build(lots);
    h.state.request = {
      id: 'legacy',
      supplierId: OWNER,
      debtorId: DEBTOR,
      status: ConsignmentStatus.PENDING,
      stockHeld: false,
      items: [],
    } as unknown as ConsignmentRequest & { items: ConsignmentItem[] };
    await h.service.cancel(ownerCtx, 'legacy');
    expect(lots[0].quantityRemaining).toBe(30);
    expect(h.state.movements).toHaveLength(0);
  });

  it('refuses to cancel a give that was already answered', async () => {
    const lots = [lot({ id: 's1', quantityRemaining: 30 })];
    const h = build(lots);
    await give(h, 5);
    h.state.request!.status = ConsignmentStatus.ACCEPTED;
    await expect(h.service.cancel(ownerCtx, h.state.request!.id)).rejects.toBeInstanceOf(BadRequestException);
    expect(lots[0].quantityRemaining).toBe(25); // not returned
  });
});

describe('ConsignmentsService.create — owner quantity discount', () => {
  const discounts = { enabled: true, halfDozenPercent: '3.00', dozenPercent: '5.00', cartonPercent: '8.00' };
  const give = (ctx: ActorContext, h: ReturnType<typeof build>, qty: number) =>
    h.service.create(ctx, {
      debtorUserId: DEBTOR,
      applyQuantityDiscount: true,
      items: [{ productName: 'rice', quantity: qty, agreedUnitPrice: '10.0000' }],
    } as never);

  it('each item owes its tier-discounted price; the price before it is kept', async () => {
    const h = build([lot({})], { discounts });
    await give(ownerCtx, h, 24); // a full 20-piece carton → 8%
    const item = h.state.request!.items[0];
    expect(item.agreedUnitPrice).toBe('9.2000');
    expect(item.originalUnitPrice).toBe('10.0000');
    expect(item.quantityDiscountPct).toBe('8.00');
    expect(item.discountReason).toBe('Quantity discount: carton (8%)');
  });

  it('an item below half a dozen is given at its price, undiscounted', async () => {
    const h = build([lot({})], { discounts });
    await give(ownerCtx, h, 4);
    const item = h.state.request!.items[0];
    expect(item.agreedUnitPrice).toBe('10.0000');
    expect(item.quantityDiscountPct).toBeNull();
  });

  it('only the owner can apply it', async () => {
    const h = build([lot({})], { discounts });
    const employee = { ...ownerCtx, tier: 'FULL_EMPLOYEE' } as ActorContext;
    await expect(give(employee, h, 24)).rejects.toThrow('Only the owner can apply a discount');
  });

  it('refused while quantity discounts are switched off in Settings', async () => {
    const h = build([lot({})], { discounts: { ...discounts, enabled: false } });
    await expect(give(ownerCtx, h, 24)).rejects.toThrow('switched off');
  });
});
