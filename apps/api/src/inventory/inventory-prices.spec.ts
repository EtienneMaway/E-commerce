import { branchTransfersStub } from '../common/testing/branch-transfers.fixture';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { testCtx } from '../common/testing/actor-context.fixture';
import { InventoryService } from './inventory.service';
import { InventorySource } from '../entities';

const EMPLOYEE_CTX = testCtx({ tier: 'FULL_EMPLOYEE' });

/**
 * Coverage for editing the buying price (unit cost) and/or selling price on an
 * on-shelf lot: only PERSONAL/SUPPLIER lots on my own books are editable, an
 * empty body is rejected, and each field changes independently. Already-sold
 * quantities are unaffected because sale_transactions snapshot their own price.
 */
describe('InventoryService.updateEntryPrices', () => {
  const CTX = testCtx();

  function makeService(entry: unknown) {
    const entryRepo = {
      findOne: jest.fn(async () => entry),
      save: jest.fn(async (e: unknown) => e),
    };
    // Every query the edit runs inside its transaction, recorded for assertions.
    const queries: { kind: string; set?: unknown; values?: unknown; where: unknown[] }[] = [];
    const qb = (kind: string) => {
      const q: { kind: string; set?: unknown; values?: unknown; where: unknown[] } = { kind, where: [] };
      queries.push(q);
      const chain = {
        update: () => chain,
        insert: () => chain,
        into: () => chain,
        values: (v: unknown) => ((q.values = v), chain),
        orUpdate: () => chain,
        set: (v: unknown) => ((q.set = v), chain),
        where: (...a: unknown[]) => (q.where.push(a), chain),
        andWhere: (...a: unknown[]) => (q.where.push(a), chain),
        execute: async () => ({ affected: 2 }),
      };
      return chain;
    };
    const manager = {
      save: jest.fn(async (_t: unknown, e: unknown) => e),
      create: jest.fn((_t: unknown, e: unknown) => e),
      findOne: jest.fn(async () => null),
      update: jest.fn(async () => ({ affected: 1 })),
      createQueryBuilder: jest.fn(() => qb('query')),
    };
    const dataSource = {
      transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn(manager)),
      manager,
    };
    const service = new InventoryService(
      entryRepo as never, // entryRepo
      {} as never, // userRepo
      {} as never, // supplierDebtRepo
      {} as never, // debtorCreditRepo
      {} as never, // groupRepo
      {} as never, // variantRepo
      dataSource as never, // dataSource
      {} as never, // stockMovements
      {} as never, // shopContext
      branchTransfersStub() as never, // branchTransfers
    );
    return { service, entryRepo, manager, queries };
  }

  const shelfLot = () => ({
    id: 'e1',
    orgId: 'org-1',
    shopId: 'shop-1',
    ownerId: 'owner-1',
    productName: 'rice',
    source: InventorySource.PERSONAL,
    unitCost: '20.0000',
    sellingPrice: '30.0000',
  });

  it('updates both the buying price and selling price on a shelf lot', async () => {
    const { service, entryRepo } = makeService(shelfLot());
    const result = await service.updateEntryPrices(CTX, 'e1', {
      unitCost: '26',
      sellingPrice: '35',
    });
    expect(result.unitCost).toBe('26.0000');
    expect(result.sellingPrice).toBe('35.0000');
    // Saved once, inside the transaction that also moves the other lots.
    expect(entryRepo.save).not.toHaveBeenCalled();
  });

  describe('a selling-price edit is remembered and moves unsold stock', () => {
    it('own stock: every unsold lot of the product moves, and it becomes the branch standard price', async () => {
      const { service, manager, queries } = makeService({ ...shelfLot(), productName: 'rice', variantId: null, custodianId: null });
      await service.updateEntryPrices(CTX, 'e1', { sellingPrice: '35' });

      const reprice = queries.find((q) => (q.set as { sellingPrice?: string })?.sellingPrice);
      expect(reprice?.set).toEqual({ sellingPrice: '35.0000' });
      const conds = JSON.stringify(reprice?.where);
      expect(conds).toContain('quantity_remaining > 0'); // sold-out lots and sales keep their price
      expect(conds).toContain('"sources":["PERSONAL","SUPPLIER"]');
      // Remembered as the branch's standard price (a new product_prices row).
      expect(manager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        shopId: 'shop-1', productName: 'rice', unitPrice: '35.0000',
      }));
    });

    it('a sized lot remembers on its size', async () => {
      const { service, manager } = makeService({ ...shelfLot(), productName: 'shirt', variantId: 'v1', custodianId: null });
      await service.updateEntryPrices(CTX, 'e1', { sellingPrice: '12' });
      expect(manager.update).toHaveBeenCalledWith(expect.anything(), { id: 'v1', shopId: 'shop-1' }, { sellingPrice: '12.0000' });
    });

    it('given goods (consigned-in) remember for the person who holds them', async () => {
      const { service, queries } = makeService({
        ...shelfLot(), source: InventorySource.CONSIGNED_IN, productName: 'rice', variantId: null, custodianId: null,
      });
      await service.updateEntryPrices(CTX, 'e1', { sellingPrice: '33' });
      const remembered = queries.find((q) => q.values);
      expect(remembered?.values).toEqual({ holderId: 'owner-1', productName: 'rice', priceKey: '', unitPrice: '33.0000' });
      expect(JSON.stringify(queries.find((q) => q.set)?.where)).toContain('"sources":["CONSIGNED_IN"]');
    });

    it('a mini may price at exactly the agreed price (warned in the app), and it is remembered', async () => {
      const { service, queries } = makeService({
        ...shelfLot(), ownerId: 'mini-1', source: InventorySource.CONSIGNED_IN, unitCost: '20.0000',
        productName: 'rice', variantId: 'v9', custodianId: null,
      });
      const result = await service.updateMiniSellingPrice('mini-1', 'e1', { sellingPrice: '20' });
      expect(result.sellingPrice).toBe('20.0000');
      expect(queries.find((q) => q.values)?.values).toEqual({
        holderId: 'mini-1', productName: 'rice', priceKey: 'v:v9', unitPrice: '20.0000',
      });
    });

    it('a mini may not price below the agreed price — only the owner may', async () => {
      const { service } = makeService({
        ...shelfLot(), ownerId: 'mini-1', source: InventorySource.CONSIGNED_IN, unitCost: '20.0000', productName: 'rice',
      });
      await expect(service.updateMiniSellingPrice('mini-1', 'e1', { sellingPrice: '18' })).rejects.toThrow(
        'Only the owner can price below the buying or agreed price',
      );
    });

    it('an employee may not set given goods below cost; the owner may', async () => {
      const consigned = { ...shelfLot(), source: InventorySource.CONSIGNED_IN, productName: 'rice', variantId: null, custodianId: null };
      await expect(
        makeService({ ...consigned }).service.updateEntryPrices(EMPLOYEE_CTX, 'e1', { sellingPrice: '15' }),
      ).rejects.toThrow('Only the owner can price below');
      const ok = await makeService({ ...consigned }).service.updateEntryPrices(CTX, 'e1', { sellingPrice: '15' });
      expect(ok.sellingPrice).toBe('15.0000');
    });
  });

  it('updates only the field provided, leaving the other untouched', async () => {
    const { service } = makeService(shelfLot());
    const result = await service.updateEntryPrices(CTX, 'e1', { unitCost: '22' });
    expect(result.unitCost).toBe('22.0000');
    expect(result.sellingPrice).toBe('30.0000');
  });

  it('keeps an explicit carton buying price in sync with the per-piece cost', async () => {
    const { service } = makeService({
      ...shelfLot(),
      cartonPrice: '240.0000',
      piecesPerCarton: 12,
    });
    const result = await service.updateEntryPrices(CTX, 'e1', { unitCost: '25' });
    expect(result.unitCost).toBe('25.0000');
    expect(result.cartonPrice).toBe('300.0000');
  });

  it('leaves cartonPrice null when the lot has no carton buying price', async () => {
    const { service } = makeService({
      ...shelfLot(),
      cartonPrice: null,
      piecesPerCarton: 12,
    });
    const result = await service.updateEntryPrices(CTX, 'e1', { unitCost: '25' });
    expect(result.cartonPrice).toBeNull();
  });

  it('rejects an empty body', async () => {
    const { service } = makeService(shelfLot());
    await expect(service.updateEntryPrices(CTX, 'e1', {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects editing consigned-out stock', async () => {
    const { service } = makeService({
      ...shelfLot(),
      source: InventorySource.CONSIGNED_OUT,
    });
    await expect(
      service.updateEntryPrices(CTX, 'e1', { unitCost: '22' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows setting the resale selling price on consigned-in stock', async () => {
    const { service } = makeService({
      ...shelfLot(),
      source: InventorySource.CONSIGNED_IN,
    });
    const result = await service.updateEntryPrices(CTX, 'e1', {
      sellingPrice: '40',
    });
    expect(result.sellingPrice).toBe('40.0000');
  });

  it('rejects editing the buying price of consigned-in stock', async () => {
    const { service } = makeService({
      ...shelfLot(),
      source: InventorySource.CONSIGNED_IN,
    });
    await expect(
      service.updateEntryPrices(CTX, 'e1', { unitCost: '18' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('forbids a non-owner from editing own-stock prices', async () => {
    const { service } = makeService(shelfLot());
    await expect(
      service.updateEntryPrices(EMPLOYEE_CTX, 'e1', { sellingPrice: '35' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a full employee set the resale price on consigned-in stock', async () => {
    const { service } = makeService({
      ...shelfLot(),
      source: InventorySource.CONSIGNED_IN,
    });
    const result = await service.updateEntryPrices(EMPLOYEE_CTX, 'e1', {
      sellingPrice: '40',
    });
    expect(result.sellingPrice).toBe('40.0000');
  });

  it('404s when the lot does not exist', async () => {
    const { service } = makeService(null);
    await expect(
      service.updateEntryPrices(CTX, 'missing', { unitCost: '22' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("forbids editing a lot on someone else's books", async () => {
    const { service } = makeService({ ...shelfLot(), ownerId: 'someone-else' });
    await expect(
      service.updateEntryPrices(CTX, 'e1', { unitCost: '22' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
