import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { branchTransfersStub } from '../common/testing/branch-transfers.fixture';
import { testCtx } from '../common/testing/actor-context.fixture';
import { InventoryService, restockBaseOf } from './inventory.service';
import { InventoryEntry, InventorySource, ProductGroup } from '../entities';

/**
 * The "Restock" side of Register products: no price change → the server reuses
 * the existing prices and percentages; a price change (owner only) puts the new
 * buying + selling price on my own lot and the new selling price on every other
 * own lot, leaving their buying price as paid.
 */

type Lot = Partial<InventoryEntry> & { id: string; source: InventorySource };

function lot(over: Partial<Lot> & { id: string }): Lot {
  return {
    orgId: 'org-1',
    shopId: 'shop-1',
    ownerId: 'owner-1',
    productName: 'rice',
    source: InventorySource.PERSONAL,
    unitCost: '10.0000',
    sellingPrice: '13.0000',
    cartonPrice: '120.0000',
    piecesPerCarton: 12,
    quantityOriginal: 24,
    quantityRemaining: 5,
    category: 'Groceries',
    variantId: null,
    branchTransferId: null,
    markupPercent: '20.0000',
    taxPercent: '5.0000',
    transportPercent: '5.0000',
    createdAt: new Date('2026-01-01'),
    ...over,
  };
}

function makeService(lots: Lot[]) {
  let seq = 0;
  const manager = {
    findOne: jest.fn(async (entity: unknown, opts: { where: Record<string, unknown> }) => {
      if (entity === ProductGroup) return null;
      const w = opts.where;
      return (
        lots.find(
          (l) =>
            l.source === w.source &&
            (!('branchTransferId' in w) || l.branchTransferId == null),
        ) ?? null
      );
    }),
    find: jest.fn(async () =>
      [...lots]
        .filter(
          (l) =>
            l.variantId == null &&
            (l.source === InventorySource.PERSONAL || l.source === InventorySource.SUPPLIER),
        )
        .sort((a, b) => b.createdAt!.getTime() - a.createdAt!.getTime()),
    ),
    create: jest.fn((_e: unknown, data: Partial<Lot>) => ({ ...data })),
    save: jest.fn(async (_e: unknown, entity: Lot) => {
      if (!entity.id) {
        entity.id = `new-${++seq}`;
        entity.createdAt = new Date('2026-12-01');
        lots.push(entity);
      }
      return entity;
    }),
    update: jest.fn(
      async (_e: unknown, crit: { id: { value: string[] } }, patch: Partial<Lot>) => {
        for (const l of lots) if (crit.id.value.includes(l.id)) Object.assign(l, patch);
      },
    ),
  };
  const dataSource = { transaction: jest.fn((fn: (m: unknown) => unknown) => fn(manager)) };
  const stockMovements = { record: jest.fn(async () => undefined) };
  const service = new InventoryService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    dataSource as never,
    stockMovements as never,
    {} as never,
    branchTransfersStub() as never,
  );
  return { service, manager, stockMovements, lots };
}

describe('InventoryService.restock', () => {
  const OWNER = testCtx();
  const EMPLOYEE = testCtx({ tier: 'FULL_EMPLOYEE' });

  it('without a price change, adds quantity at the existing prices and percentages', async () => {
    const { service, stockMovements, lots } = makeService([lot({ id: 'p1' })]);
    const [saved] = await service.restock(OWNER, {
      items: [{ productName: 'Rice ', quantity: 24 }],
    });
    expect(saved.id).toBe('p1');
    expect(saved.quantityRemaining).toBe(29);
    expect(saved.unitCost).toBe('10.0000');
    expect(saved.sellingPrice).toBe('13.0000');
    expect(saved.cartonPrice).toBe('120.0000');
    expect(saved.markupPercent).toBe('20.0000');
    expect(saved.taxPercent).toBe('5.0000');
    expect(saved.transportPercent).toBe('5.0000');
    expect(lots).toHaveLength(1);
    expect(stockMovements.record).toHaveBeenCalledTimes(1);
  });

  it('lets an employee restock at the existing prices', async () => {
    const { service } = makeService([lot({ id: 'p1' })]);
    const [saved] = await service.restock(EMPLOYEE, {
      items: [{ productName: 'rice', quantity: 1 }],
    });
    expect(saved.quantityRemaining).toBe(6);
  });

  it('refuses a price change from an employee', async () => {
    const { service } = makeService([lot({ id: 'p1' })]);
    await expect(
      service.restock(EMPLOYEE, {
        items: [
          { productName: 'rice', quantity: 1, priceChange: { unitCost: '11', sellingPrice: '14' } },
        ],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a product that is not in my own stock', async () => {
    const { service } = makeService([lot({ id: 'c1', source: InventorySource.CONSIGNED_IN })]);
    await expect(
      service.restock(OWNER, { items: [{ productName: 'rice', quantity: 1 }] }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a price change sets both prices on my lot, only the selling price on other own lots', async () => {
    const { service, lots } = makeService([
      lot({ id: 'p1' }),
      lot({ id: 's1', source: InventorySource.SUPPLIER, unitCost: '9.0000', createdAt: new Date('2026-02-01') }),
      lot({ id: 't1', branchTransferId: 'bt-1', unitCost: '9.5000', createdAt: new Date('2026-03-01') }),
    ]);
    const [saved] = await service.restock(OWNER, {
      items: [
        {
          productName: 'rice',
          quantity: 12,
          priceChange: {
            unitCost: '11',
            sellingPrice: '15',
            cartonPrice: '132',
            markupPercent: 30,
            taxPercent: 6.3636,
          },
        },
      ],
    });
    expect(saved.id).toBe('p1');
    expect(saved.unitCost).toBe('11.0000');
    expect(saved.sellingPrice).toBe('15.0000');
    expect(saved.cartonPrice).toBe('132.0000');
    expect(saved.markupPercent).toBe('30.0000');
    expect(saved.taxPercent).toBe('6.3636');
    expect(saved.transportPercent).toBeNull(); // not sent → cleared, not stale
    const supplier = lots.find((l) => l.id === 's1')!;
    const transferred = lots.find((l) => l.id === 't1')!;
    expect(supplier.sellingPrice).toBe('15.0000');
    expect(supplier.unitCost).toBe('9.0000');
    expect(transferred.sellingPrice).toBe('15.0000');
    expect(transferred.unitCost).toBe('9.5000');
  });

  it('derives the carton buying price when a price change sends only the piece price', async () => {
    const { service } = makeService([lot({ id: 'p1' })]);
    const [saved] = await service.restock(OWNER, {
      items: [{ productName: 'rice', quantity: 1, priceChange: { unitCost: '11', sellingPrice: '15' } }],
    });
    expect(saved.cartonPrice).toBe('132.0000');
  });

  it('with only supplier stock, creates my own lot at the supplier lot prices', async () => {
    const { service, lots } = makeService([
      lot({ id: 's1', source: InventorySource.SUPPLIER, markupPercent: null, taxPercent: null, transportPercent: null }),
    ]);
    const [saved] = await service.restock(OWNER, { items: [{ productName: 'rice', quantity: 10 }] });
    expect(saved.id).toBe('new-1');
    expect(saved.source).toBe(InventorySource.PERSONAL);
    expect(saved.quantityRemaining).toBe(10);
    expect(saved.unitCost).toBe('10.0000');
    expect(saved.sellingPrice).toBe('13.0000');
    expect(saved.markupPercent).toBeNull();
    expect(lots.find((l) => l.id === 's1')!.quantityRemaining).toBe(5);
  });
});

describe('restockBaseOf', () => {
  it('prefers my own bought PERSONAL lot over newer supplier / transferred lots', () => {
    const base = restockBaseOf([
      lot({ id: 't1', branchTransferId: 'bt', sellingPrice: '99.0000' }),
      lot({ id: 's1', source: InventorySource.SUPPLIER, sellingPrice: '98.0000' }),
      lot({ id: 'p1', sellingPrice: '13.0000' }),
    ] as InventoryEntry[]);
    expect(base?.sellingPrice).toBe('13.0000');
  });

  it('ignores consigned and sized lots', () => {
    expect(
      restockBaseOf([
        lot({ id: 'c1', source: InventorySource.CONSIGNED_IN }),
        lot({ id: 'v1', variantId: 'var-1' }),
      ] as InventoryEntry[]),
    ).toBeNull();
  });
});
