import { MiniSettlementsService } from './mini-settlements.service';
import {
  DebtorCredit,
  Expense,
  InventoryEntry,
  InventorySource,
  MiniExpense,
  MiniSettlementStatus,
  MiniTeamMember,
  Payment,
  PaymentDirection,
  PaymentStatus,
  SupplierDebt,
} from '../entities';
import type { ActorContext } from '../common/types/actor-context';
import { resolveGrantedServices } from '../common/services/service-catalog';

/**
 * Unit-level coverage of the money math in approve(): a mini consigned 20 units
 * at an agreed price of 32.00 (owner cost 25.00), sold 15 and returns 5. The
 * handover cash is 15 × 32 = 480.00. After approval the debt must fully settle:
 *   returns reverse 5 × 32 = 160 off totalCreditGiven + outstanding,
 *   cash books 480 into totalReceived and clears outstanding to 0.
 */
describe('MiniSettlementsService.approve', () => {
  const OWNER = 'owner-1';
  const MINI = 'mini-1';

  function build(
    personalLot: Record<string, unknown> | null = null,
    cycleConsignments: unknown[] = [],
    pendingTeam: Record<string, unknown>[] = [],
    claimedExpenses: Record<string, unknown>[] = [],
    basis: 'SOLD' | 'PROFIT' = 'PROFIT',
  ) {
    const credit = {
      id: 'credit-1',
      ownerId: OWNER,
      debtorUserId: MINI,
      totalCreditGiven: '640.0000',
      totalReceived: '0.0000',
      outstandingBalance: '640.0000',
    };
    const debt = {
      id: 'debt-1',
      ownerId: MINI,
      supplierUserId: OWNER,
      totalCreditReceived: '640.0000',
      totalPaid: '0.0000',
      outstandingBalance: '640.0000',
    };
    const miniInEntry = {
      id: 'in-1',
      ownerId: MINI,
      productName: 'rice',
      source: InventorySource.CONSIGNED_IN,
      unitCost: '32.0000',
      quantityRemaining: 5,
    };
    const ownerOutEntry = {
      id: 'out-1',
      ownerId: OWNER,
      productName: 'rice',
      source: InventorySource.CONSIGNED_OUT,
      unitCost: '25.0000',
      sellingPrice: '32.0000',
      quantityRemaining: 20,
    };

    const savedPayments: Payment[] = [];
    const manager = {
      findOne: jest.fn(async (Entity: unknown, opts?: { where?: { source?: InventorySource } }) => {
        if (Entity === DebtorCredit) return credit;
        if (Entity === SupplierDebt) return debt;
        if (Entity === InventoryEntry) {
          return opts?.where?.source === InventorySource.PERSONAL ? personalLot : null;
        }
        return null;
      }),
      find: jest.fn(async (Entity: unknown, opts: { where?: { source?: InventorySource } }) => {
        if (Entity === MiniTeamMember) return pendingTeam;
        if (Entity === MiniExpense) return claimedExpenses;
        const src = opts?.where?.source;
        if (src === InventorySource.CONSIGNED_IN) return [miniInEntry];
        if (src === InventorySource.CONSIGNED_OUT) return [ownerOutEntry];
        return [];
      }),
      create: jest.fn((_Entity: unknown, obj: Record<string, unknown>) => ({ ...obj })),
      save: jest.fn(async (Entity: unknown, obj: Record<string, unknown>) => {
        if (Entity === Payment) savedPayments.push(obj as unknown as Payment);
        if (!obj.id) obj.id = 'generated-id';
        return obj;
      }),
    };

    const settlement = {
      id: 'settle-1',
      // The handover belongs to the employer's branch; `miniId` is the person
      // it settles with. `owner_id` is gone from this table (migration 034).
      orgId: 'org-1',
      shopId: 'shop-1',
      miniId: MINI,
      status: MiniSettlementStatus.PENDING,
      cashAmount: '480.0000',
      expenseAllowanceBasis: basis,
      note: null as string | null,
      paymentId: null as string | null,
      approvedAt: null as Date | null,
      actorId: null as string | null,
      items: [
        { id: 'item-1', productName: 'rice', quantity: 5, agreedUnitPrice: '32.0000', unitCost: null as string | null },
      ],
    };

    const settlementRepo = { findOne: jest.fn(async () => settlement) };
    const dataSource = {
      transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) => cb(manager)),
    };
    const stockMovements = { record: jest.fn(async () => ({})) };
    const currencyService = { getRate: jest.fn(async () => ({ usdToFcRate: '2700', sellingRate: null })) };
    // Approval materialises the cycle's team from its consignments.
    const consignmentQb: Record<string, jest.Mock> = {
      innerJoinAndSelect: jest.fn(() => consignmentQb),
      where: jest.fn(() => consignmentQb),
      andWhere: jest.fn(() => consignmentQb),
      orderBy: jest.fn(() => consignmentQb),
      getMany: jest.fn(async () => cycleConsignments),
    };
    const consignmentRepo = { createQueryBuilder: jest.fn(() => consignmentQb) };
    // create() re-reads the employment to seal the expense allowance onto the
    // handover.
    const employmentRepo = {
      findOne: jest.fn(async () => ({
        employerId: OWNER,
        employeeId: MINI,
        expenseAllowancePct: '2.00',
        employee: { id: MINI, username: 'mini', name: null, phone: null },
      })),
    };

    const service = new MiniSettlementsService(
      settlementRepo as never, // settlementRepo
      {} as never, // itemRepo
      {} as never, // entryRepo
      {} as never, // debtorCreditRepo
      {} as never, // supplierDebtRepo
      {} as never, // saleRepo
      {} as never, // employmentRepo
      {} as never, // miniExpenseRepo
      dataSource as never,
      stockMovements as never,
      currencyService as never,
      {} as never, // variantRepo
      consignmentRepo as never,
      {} as never,
      // No custody at this branch: returns rejoin unassigned stock, as before.
      { custodyForMini: jest.fn(async () => null) } as never, // miniTeamRepo
    );

    return { service, credit, debt, settlement, savedPayments, miniInEntry, ownerOutEntry, manager };
  }

  const ctx: ActorContext = {
    actorId: OWNER,
    effectiveOwnerId: OWNER,
    tier: 'OWNER',
    services: resolveGrantedServices(null, 'OWNER'),
    employment: null,
    // Tenancy (MULTI_SHOP_PLAN.md §3.5). Phase 2 populates these on every
    // request; no service reads them until Phase 4.
    orgId: 'org-1',
    shopId: 'shop-1',
    visibleShopIds: ['shop-1'],
    shopScope: 'one' as const,
    shopArchived: false,
  };

  it('reverses returned-unit debt and books the cash, clearing the balance', async () => {
    const { service, credit, debt, settlement, savedPayments } = build();

    const result = await service.approve(ctx, 'settle-1');

    // Returns reverse 5 × 32 = 160 off given + outstanding; cash books 480.
    expect(credit.totalCreditGiven).toBe('480.0000');
    expect(credit.totalReceived).toBe('480.0000');
    expect(credit.outstandingBalance).toBe('0.0000');

    // Mirror debt on the mini's books settles the same way.
    expect(debt.totalCreditReceived).toBe('480.0000');
    expect(debt.totalPaid).toBe('480.0000');
    expect(debt.outstandingBalance).toBe('0.0000');

    // One aggregate debtor payment, differentiated from direct sales.
    expect(savedPayments).toHaveLength(1);
    expect(savedPayments[0].amount).toBe('480.0000');
    expect(savedPayments[0].direction).toBe(PaymentDirection.DEBTOR_TO_OWNER);
    expect(savedPayments[0].status).toBe(PaymentStatus.APPROVED);

    expect(result.status).toBe(MiniSettlementStatus.APPROVED);
    expect(settlement.paymentId).toBe('generated-id');
  });

  it('deducts the returned qty from mini stock and re-stocks the owner', async () => {
    const { service, miniInEntry, ownerOutEntry } = build();

    await service.approve(ctx, 'settle-1');

    // Mini's CONSIGNED_IN 5 → 0; owner's CONSIGNED_OUT tracking 20 → 15.
    expect(miniInEntry.quantityRemaining).toBe(0);
    expect(ownerOutEntry.quantityRemaining).toBe(15);
  });

  it('clears the balance exactly when returned units span batches at different agreed prices', async () => {
    // Mini holds two "rice" batches: 3 @ 32 (given first) and 4 @ 40. They sold
    // 1 (from the 40 batch) and return the remaining 7. Cash = 1 × 40 = 40.
    // Total debt = 3×32 + 5×40 = 296. A single-price return valuation (7 × 32 =
    // 224) would leave a 32.00 residual; per-lot (3×32 + 4×40 = 256) clears it.
    const credit = {
      id: 'credit-1',
      ownerId: OWNER,
      debtorUserId: MINI,
      totalCreditGiven: '296.0000',
      totalReceived: '0.0000',
      outstandingBalance: '296.0000',
    };
    const debt = {
      id: 'debt-1',
      ownerId: MINI,
      supplierUserId: OWNER,
      totalCreditReceived: '296.0000',
      totalPaid: '0.0000',
      outstandingBalance: '296.0000',
    };
    const lotA = { id: 'in-a', ownerId: MINI, productName: 'rice', source: InventorySource.CONSIGNED_IN, unitCost: '32.0000', quantityRemaining: 3 };
    const lotB = { id: 'in-b', ownerId: MINI, productName: 'rice', source: InventorySource.CONSIGNED_IN, unitCost: '40.0000', quantityRemaining: 4 };
    const ownerOutEntry = { id: 'out-1', ownerId: OWNER, productName: 'rice', source: InventorySource.CONSIGNED_OUT, unitCost: '25.0000', sellingPrice: '32.0000', quantityRemaining: 8 };
    const personalLot = { id: 'personal-1', ownerId: OWNER, productName: 'rice', source: InventorySource.PERSONAL, unitCost: '25.0000', sellingPrice: '40.0000', quantityOriginal: 2, quantityRemaining: 2 };

    const manager = {
      findOne: jest.fn(async (Entity: unknown, opts?: { where?: { source?: InventorySource } }) => {
        if (Entity === DebtorCredit) return credit;
        if (Entity === SupplierDebt) return debt;
        if (Entity === InventoryEntry) return opts?.where?.source === InventorySource.PERSONAL ? personalLot : null;
        return null;
      }),
      find: jest.fn(async (_Entity: unknown, opts: { where?: { source?: InventorySource } }) => {
        const src = opts?.where?.source;
        if (src === InventorySource.CONSIGNED_IN) return [lotA, lotB]; // FIFO: A then B
        if (src === InventorySource.CONSIGNED_OUT) return [ownerOutEntry];
        return [];
      }),
      create: jest.fn((_Entity: unknown, obj: Record<string, unknown>) => ({ ...obj })),
      save: jest.fn(async (_Entity: unknown, obj: Record<string, unknown>) => {
        if (!obj.id) obj.id = 'generated-id';
        return obj;
      }),
    };
    const settlement = {
      id: 'settle-1', orgId: 'org-1', shopId: 'shop-1', miniId: MINI, status: MiniSettlementStatus.PENDING,
      cashAmount: '40.0000', note: null as string | null, paymentId: null as string | null,
      approvedAt: null as Date | null, actorId: null as string | null,
      // Single return line for 7 units, snapshot price = oldest lot (32) — the
      // exact case the per-lot fix corrects.
      items: [{ id: 'item-1', productName: 'rice', quantity: 7, agreedUnitPrice: '32.0000', unitCost: null as string | null }],
    };
    const settlementRepo = { findOne: jest.fn(async () => settlement) };
    const dataSource = { transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) => cb(manager)) };
    const stockMovements = { record: jest.fn(async () => ({})) };
    const currencyService = { getRate: jest.fn(async () => ({ usdToFcRate: '2700', sellingRate: null })) };
    const consignmentQb: Record<string, jest.Mock> = {
      innerJoinAndSelect: jest.fn(() => consignmentQb),
      where: jest.fn(() => consignmentQb),
      andWhere: jest.fn(() => consignmentQb),
      orderBy: jest.fn(() => consignmentQb),
      getMany: jest.fn(async () => []),
    };
    const service = new MiniSettlementsService(
      settlementRepo as never, {} as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, dataSource as never, stockMovements as never, currencyService as never,
      {} as never, // variantRepo
      { createQueryBuilder: jest.fn(() => consignmentQb) } as never,
      {} as never,
      // No custody at this branch: returns rejoin unassigned stock, as before.
      { custodyForMini: jest.fn(async () => null) } as never, // miniTeamRepo
    );

    await service.approve(ctx, 'settle-1');

    // Returns reverse 3×32 + 4×40 = 256; cash books 40 → balance is exactly 0.
    expect(credit.totalCreditGiven).toBe('40.0000');
    expect(credit.outstandingBalance).toBe('0.0000');
    expect(debt.outstandingBalance).toBe('0.0000');
    // Both mini lots drained to 0.
    expect(lotA.quantityRemaining).toBe(0);
    expect(lotB.quantityRemaining).toBe(0);
  });

  it('returns bump the quantity on the owner\'s existing lot, leaving prices untouched', async () => {
    // Owner already has a PERSONAL lot for "rice" priced at their own numbers.
    const personalLot = {
      id: 'personal-1',
      ownerId: OWNER,
      productName: 'rice',
      source: InventorySource.PERSONAL,
      unitCost: '25.0000',
      sellingPrice: '40.0000', // the owner's OWN price, NOT the mini's agreed 32
      quantityOriginal: 10,
      quantityRemaining: 10,
    };
    const { service, manager } = build(personalLot);

    await service.approve(ctx, 'settle-1');

    // Quantity increased by the 5 returned units...
    expect(personalLot.quantityRemaining).toBe(15);
    expect(personalLot.quantityOriginal).toBe(15);
    // ...but the owner's prices are untouched (no re-stamp at the mini's price).
    expect(personalLot.sellingPrice).toBe('40.0000');
    expect(personalLot.unitCost).toBe('25.0000');
    // And no fresh PERSONAL lot was created for the return.
    const createdPersonal = (manager.create as jest.Mock).mock.calls.some(
      (c) => (c[1] as { source?: InventorySource })?.source === InventorySource.PERSONAL,
    );
    expect(createdPersonal).toBe(false);
  });

  it("materialises the cycle's team onto the handover on approval, once per person", async () => {
    const { service, manager } = build(null, [
      {
        id: 'c-1',
        createdAt: new Date('2026-08-01T08:00:00.000Z'),
        confirmedAt: new Date('2026-08-01T09:00:00.000Z'),
        teamMembers: [
          { id: 'ctm-1', name: 'Jean', phone: '+243900000000' },
          { id: 'ctm-2', name: 'Marie', phone: null },
        ],
      },
      {
        // A second give in the same cycle re-lists Jean — one teammate, not two.
        id: 'c-2',
        createdAt: new Date('2026-08-02T08:00:00.000Z'),
        confirmedAt: new Date('2026-08-02T09:00:00.000Z'),
        teamMembers: [{ id: 'ctm-3', name: 'jean ', phone: '+243900000000' }],
      },
    ]);

    await service.approve(ctx, 'settle-1');

    const teamRows = (manager.create as jest.Mock).mock.calls
      .filter((c) => c[0] === MiniTeamMember)
      .map((c) => c[1] as { name: string; phone: string | null; settlementId: string });
    expect(teamRows).toEqual([
      // orgId/shopId come from the approving context — the handover, and the
      // team snapshotted onto it, belong to the branch that settles it.
      { miniId: MINI, orgId: 'org-1', shopId: 'shop-1', name: 'Jean', phone: '+243900000000', settlementId: 'settle-1' },
      { miniId: MINI, orgId: 'org-1', shopId: 'shop-1', name: 'Marie', phone: null, settlementId: 'settle-1' },
    ]);
  });

  it('claims a dashboard-added teammate instead of duplicating them', async () => {
    // The owner added Jean onto the open cycle AND he is on a consignment: one
    // person on the settled record, carried by the existing row.
    const jean = {
      id: 'tm-1',
      name: 'Jean',
      phone: '+243900000000',
      settlementId: null as string | null,
    };
    const { service, manager } = build(
      null,
      [
        {
          id: 'c-1',
          createdAt: new Date('2026-08-01T08:00:00.000Z'),
          confirmedAt: new Date('2026-08-01T09:00:00.000Z'),
          teamMembers: [
            { id: 'ctm-1', name: 'jean', phone: '+243900000000' },
            { id: 'ctm-2', name: 'Marie', phone: null },
          ],
        },
      ],
      [jean],
    );

    await service.approve(ctx, 'settle-1');

    const created = (manager.create as jest.Mock).mock.calls
      .filter((c) => c[0] === MiniTeamMember)
      .map((c) => (c[1] as { name: string }).name);
    expect(created).toEqual(['Marie']);
    // ...and the pre-existing row is attached to this handover.
    expect(jean.settlementId).toBe('settle-1');
  });

  it('records no team when none was attached to the cycle', async () => {
    const { service, manager } = build();
    await service.approve(ctx, 'settle-1');
    const teamRows = (manager.create as jest.Mock).mock.calls.filter((c) => c[0] === MiniTeamMember);
    expect(teamRows).toHaveLength(0);
  });

  const EXPENSE = { id: 'me-1', miniId: MINI, amount: '5000.0000', category: 'TRANSPORT', description: null };
  const bookedExpenses = (manager: { save: jest.Mock }): unknown[] =>
    manager.save.mock.calls.filter((c: unknown[]) => c[0] === Expense);

  it("current rule: a mini's expenses come out of their profit — nothing books as the owner's expense", async () => {
    const { service, manager, savedPayments } = build(null, [], [], [EXPENSE], 'PROFIT');
    await service.approve(ctx, 'settle-1');
    expect(bookedExpenses(manager as never)).toHaveLength(0);
    // The full agreed value is booked as the mini's payment.
    expect(savedPayments[0].amount).toBe('480.0000');
  });

  it('stamps the profit handed over for the mini profits drawer: profit made − their expenses', async () => {
    const { service, settlement } = build(null, [], [], [EXPENSE], 'PROFIT');
    (settlement as Record<string, unknown>).soldLines = [
      { productName: 'rice', qtySold: 3, profitFc: '12000.0000', agreedValueFc: '0' },
      { productName: 'oil', qtySold: 1, profitFc: '8000.0000', agreedValueFc: '0' },
    ];
    const approved = await service.approve(ctx, 'settle-1');
    expect(approved.profitHandedFc).toBe('15000.0000'); // 20 000 − 5 000
  });

  it('never stamps a negative profit; an older-rule handover keeps its full profit (the business paid its expenses)', async () => {
    const lowProfit = build(null, [], [], [EXPENSE], 'PROFIT');
    expect((await lowProfit.service.approve(ctx, 'settle-1')).profitHandedFc).toBe('0.0000');
    const old = build(null, [], [], [EXPENSE], 'SOLD');
    (old.settlement as Record<string, unknown>).soldLines = [{ productName: 'rice', qtySold: 1, profitFc: '9000.0000', agreedValueFc: '0' }];
    expect((await old.service.approve(ctx, 'settle-1')).profitHandedFc).toBe('9000.0000');
  });

  it("handovers from before the change keep the old rule: expenses book as the owner's expenses", async () => {
    const { service, manager } = build(null, [], [], [EXPENSE], 'SOLD');
    await service.approve(ctx, 'settle-1');
    expect(bookedExpenses(manager as never)).toHaveLength(1);
  });
});

/**
 * A mini hands back cash *and* the unsold goods, but stock only leaves their
 * books on approval. A second PENDING handover would therefore re-snapshot the
 * same still-undeducted CONSIGNED_IN lots and claim the same units twice, so
 * create() must refuse while one is open.
 */
describe('MiniSettlementsService.create — one open handover at a time', () => {
  const MINI = 'mini-1';
  const OWNER = 'owner-1';

  const ctx: ActorContext = {
    actorId: MINI,
    effectiveOwnerId: MINI, // a mini operates on their own books
    tier: 'MINI_EMPLOYEE',
    services: resolveGrantedServices(null, 'MINI_EMPLOYEE'),
    employment: { employerId: OWNER } as never,
    // Tenancy (MULTI_SHOP_PLAN.md §3.5). Phase 2 populates these on every
    // request; no service reads them until Phase 4.
    orgId: 'org-1',
    shopId: 'shop-1',
    visibleShopIds: ['shop-1'],
    shopScope: 'one' as const,
    shopArchived: false,
  };

  function build(openHandover: unknown, consignments: unknown[] = []) {
    const settlementRepo = {
      findOne: jest.fn(async () => openHandover),
      create: jest.fn((v: unknown) => v),
      save: jest.fn(async (v: unknown) => ({ ...(v as object), id: 's-new' })),
    };
    const entryRepo = { find: jest.fn(async () => []) };
    const variantRepo = { find: jest.fn(async () => []) };
    const miniExpenseRepo = { update: jest.fn(async () => ({})) };
    // create() now snapshots the sold lines via computeSoldLines → needs a sale
    // query builder and the currency rate. No sales here, so it yields [].
    const saleQb: Record<string, jest.Mock> = {
      where: jest.fn(() => saleQb),
      andWhere: jest.fn(() => saleQb),
      // create() also snapshots rejected sales (computeRejectedLines), which
      // orders by the rejection instant.
      orderBy: jest.fn(() => saleQb),
      getMany: jest.fn(async () => []),
    };
    const saleRepo = { createQueryBuilder: jest.fn(() => saleQb) };
    // create() also snapshots the optional team via computeTeamMembers → needs a
    // consignment query builder. No consignments here, so it yields [].
    const consignmentQb: Record<string, jest.Mock> = {
      innerJoinAndSelect: jest.fn(() => consignmentQb),
      where: jest.fn(() => consignmentQb),
      andWhere: jest.fn(() => consignmentQb),
      orderBy: jest.fn(() => consignmentQb),
      getMany: jest.fn(async () => consignments),
    };
    const consignmentRepo = { createQueryBuilder: jest.fn(() => consignmentQb) };
    // create() re-reads the employment to seal the expense allowance onto the
    // handover.
    const employmentRepo = {
      findOne: jest.fn(async () => ({
        employerId: OWNER,
        employeeId: MINI,
        expenseAllowancePct: '2.00',
        employee: { id: MINI, username: 'mini', name: null, phone: null },
      })),
    };
    const currencyService = {
      getRate: jest.fn(async () => ({ usdToFcRate: '2700', sellingRate: null })),
    };
    const service = new MiniSettlementsService(
      settlementRepo as never,
      { create: jest.fn((v: unknown) => v) } as never, // itemRepo
      entryRepo as never,
      {} as never, // debtorCreditRepo
      {} as never, // supplierDebtRepo
      saleRepo as never,
      employmentRepo as never,
      miniExpenseRepo as never,
      {} as never, // dataSource
      {} as never, // stockMovements
      currencyService as never,
      variantRepo as never,
      consignmentRepo as never,
      {} as never,
      // No custody at this branch: returns rejoin unassigned stock, as before.
      { custodyForMini: jest.fn(async () => null) } as never, // miniTeamRepo
    );
    return { service, settlementRepo };
  }

  it('rejects a second handover while one is awaiting approval', async () => {
    const { service } = build({ id: 's-open', status: MiniSettlementStatus.PENDING });
    await expect(service.create(ctx, { cashAmount: '100.0000' })).rejects.toThrow(
      /already have a handover waiting for approval/i,
    );
  });

  it('allows a handover when none is open', async () => {
    const { service, settlementRepo } = build(null);
    const saved = await service.create(ctx, { cashAmount: '100.0000' });
    expect(saved).toMatchObject({ id: 's-new', status: MiniSettlementStatus.PENDING });
    expect(settlementRepo.findOne).toHaveBeenCalledWith({
      where: { miniId: MINI, status: MiniSettlementStatus.PENDING },
    });
  });
});
