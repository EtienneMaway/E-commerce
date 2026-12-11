import { ConflictException, NotFoundException } from '@nestjs/common';
import { SalesService } from './sales.service';
import { InventoryEntry, MiniSettlementStatus, SaleTransaction, StockMovementReason } from '../entities';
import type { ActorContext } from '../common/types/actor-context';
import { testCtx } from '../common/testing/actor-context.fixture';

const OWNER = 'owner-1';
const MINI = 'mini-3';
const ownerCtx: ActorContext = testCtx({ actorId: OWNER, effectiveOwnerId: OWNER, tier: 'OWNER', employment: null });
const miniCtx: ActorContext = testCtx({
  actorId: MINI,
  effectiveOwnerId: MINI,
  tier: 'MINI_EMPLOYEE',
  employment: { employerId: OWNER } as ActorContext['employment'],
});

/** A receipt of three lines: two live (on two lots) and one already voided. */
function build(opts: { settlements?: ({ status: MiniSettlementStatus; approvedAt?: Date } | null)[]; failOn?: string } = {}) {
  const line = (id: string, entryId: string, qty: number, extra: Partial<SaleTransaction> = {}) =>
    ({
      id,
      ownerId: OWNER,
      orgId: 'org-1',
      shopId: 'shop-1',
      receiptId: 'R7K2-9QXA',
      productName: id,
      qtySold: qty,
      salePrice: '3.0000',
      inventoryEntryId: entryId,
      rejectedAt: null,
      rejectedById: null,
      rejectionReason: null,
      date: new Date('2026-05-02T10:00:00Z'),
      ...extra,
    }) as unknown as SaleTransaction;
  const earlier = new Date('2026-05-02T11:00:00Z');
  const rows = [
    line('rice', 'e-rice', 4),
    line('oil', 'e-oil', 2),
    line('salt', 'e-salt', 1, { rejectedAt: earlier, rejectionReason: 'typo' }),
  ];
  const entries: Record<string, InventoryEntry> = {
    'e-rice': { id: 'e-rice', quantityRemaining: 6 } as InventoryEntry,
    'e-oil': { id: 'e-oil', quantityRemaining: 0 } as InventoryEntry,
    'e-salt': { id: 'e-salt', quantityRemaining: 9 } as InventoryEntry,
  };
  const manager = {
    findOne: jest.fn(async (Entity: unknown, o: { where: { id: string } }) =>
      Entity === SaleTransaction ? rows.find((r) => r.id === o.where.id) ?? null : entries[o.where.id] ?? null,
    ),
    save: jest.fn(async (_e: unknown, obj: unknown) => obj),
  };
  const settlementQueue = [...(opts.settlements ?? [])];
  const dataSource = { transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) => cb(manager)) };
  const stockMovements = {
    record: jest.fn(async (_m: unknown, r: { entry: InventoryEntry }) => {
      if (r.entry.id === opts.failOn) throw new Error('disk full');
      return {};
    }),
  };
  const service = new SalesService(
    { find: jest.fn(async () => rows) } as never,
    { find: jest.fn(async () => []) } as never,
    {} as never,
    {} as never,
    { findOne: jest.fn(async () => settlementQueue.shift() ?? null) } as never,
    dataSource as never,
    stockMovements as never,
    {} as never,
    {} as never,
  );
  return { service, rows, entries, stockMovements, dataSource, earlier };
}

describe('SalesService.rejectReceipt', () => {
  it('voids every live line and returns each one’s pieces, in one transaction', async () => {
    const { service, rows, entries, stockMovements, dataSource } = build();
    const out = await service.rejectReceipt(ownerCtx, 'R7K2-9QXA', { reason: 'Customer changed mind' });

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(entries['e-rice'].quantityRemaining).toBe(10);
    expect(entries['e-oil'].quantityRemaining).toBe(2);
    expect(stockMovements.record).toHaveBeenCalledTimes(2);
    expect(stockMovements.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: StockMovementReason.SALE_REJECTED }),
    );
    // One timestamp for the whole receipt — that's how the activity log groups it.
    const [rice, oil] = rows;
    expect(rice.rejectedAt).toBeInstanceOf(Date);
    expect(rice.rejectedAt).toBe(oil.rejectedAt);
    expect(rice.rejectionReason).toBe('Customer changed mind');
    expect(rice.rejectedById).toBe(OWNER);
    expect(out).toHaveLength(3);
  });

  it('skips a line already voided (stock not returned twice, its reason kept)', async () => {
    const { service, rows, entries, earlier } = build();
    await service.rejectReceipt(ownerCtx, 'R7K2-9QXA', {});
    expect(entries['e-salt'].quantityRemaining).toBe(9);
    expect(rows[2].rejectedAt).toBe(earlier);
    expect(rows[2].rejectionReason).toBe('typo');
  });

  it('replaying the rejection changes nothing', async () => {
    const { service, entries, stockMovements } = build();
    await service.rejectReceipt(ownerCtx, 'R7K2-9QXA', {});
    await service.rejectReceipt(ownerCtx, 'R7K2-9QXA', {});
    expect(entries['e-rice'].quantityRemaining).toBe(10);
    expect(stockMovements.record).toHaveBeenCalledTimes(2);
  });

  it('a failure on any line fails the whole call (the transaction rolls everything back)', async () => {
    const { service } = build({ failOn: 'e-oil' });
    await expect(service.rejectReceipt(ownerCtx, 'R7K2-9QXA', {})).rejects.toThrow('disk full');
  });

  it('a mini cannot reject once a handover is waiting — before anything changes', async () => {
    const { service, dataSource } = build({ settlements: [{ status: MiniSettlementStatus.PENDING }] });
    await expect(service.rejectReceipt(miniCtx, 'R7K2-9QXA', {})).rejects.toBeInstanceOf(ConflictException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('an unknown receipt is not found', async () => {
    const { service } = build();
    (service as unknown as { saleRepo: { find: jest.Mock } }).saleRepo.find.mockResolvedValueOnce([]);
    await expect(service.rejectReceipt(ownerCtx, 'NOPE-NOPE', {})).rejects.toBeInstanceOf(NotFoundException);
  });
});
