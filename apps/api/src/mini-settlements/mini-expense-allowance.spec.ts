import { MiniSettlementsService } from './mini-settlements.service';
import { EmploymentTier, ExpenseCategory } from '../entities';
import type { ActorContext } from '../common/types/actor-context';
import { resolveGrantedServices } from '../common/services/service-catalog';

/**
 * A mini's expenses are capped at a share of their PROFIT this cycle — what
 * they sold above the price agreed with the employer — and are paid from that
 * profit; the full agreed value is still handed over.
 */
describe('MiniSettlementsService.expenseAllowance', () => {
  const MINI = 'mini-1';
  const OWNER = 'owner-1';

  const ctx: ActorContext = {
    actorId: MINI,
    effectiveOwnerId: MINI,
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

  /**
   * @param pct        allowance the employer set (null = uncapped)
   * @param sales      rows on the mini's books since their last handover
   * @param pending    expenses already claimed on this cycle, FC
   */
  function build(
    pct: string,
    sales: { unitCost: string; qtySold: number; profit: string; usdToFcRateSnapshot: string }[],
    pending: { amount: string }[] = [],
  ) {
    const saleQb: Record<string, jest.Mock> = {
      where: jest.fn(() => saleQb),
      andWhere: jest.fn(() => saleQb),
      // computeSoldLines also reads salePrice (for the revenue column) — the
      // allowance only uses agreedValue, so any consistent figure will do.
      getMany: jest.fn(async () =>
        sales.map((s) => ({ productName: 'rice', salePrice: s.unitCost, ...s })),
      ),
    };
    const settlementRepo = { findOne: jest.fn(async () => null) };
    const employmentRepo = {
      findOne: jest.fn(async () => ({
        employerId: OWNER,
        employeeId: MINI,
        tier: EmploymentTier.SALES_ONLY,
        expenseAllowancePct: pct,
        employee: { id: MINI, username: 'mini', name: null, phone: null },
      })),
    };
    const miniExpenseRepo = {
      find: jest.fn(async () => pending),
      findOne: jest.fn(async () => null),
      create: jest.fn((v: unknown) => v),
      save: jest.fn(async (v: unknown) => v),
    };
    // Outstanding debt gates expense recording at all — keep it positive.
    const supplierDebtRepo = {
      findOne: jest.fn(async () => ({ outstandingBalance: '500.0000' })),
    };
    const currencyService = {
      getRate: jest.fn(async () => ({ usdToFcRate: '2700', sellingRate: null })),
    };

    const service = new MiniSettlementsService(
      settlementRepo as never,
      {} as never, // itemRepo
      { find: jest.fn(async () => []) } as never, // entryRepo
      {} as never, // debtorCreditRepo
      supplierDebtRepo as never,
      { createQueryBuilder: jest.fn(() => saleQb) } as never,
      employmentRepo as never,
      miniExpenseRepo as never,
      {} as never, // dataSource
      {} as never, // stockMovements
      currencyService as never,
      {} as never, // variantRepo
      {} as never, // consignmentRepo
      {} as never,
      // No custody at this branch: returns rejoin unassigned stock, as before.
      { custodyForMini: jest.fn(async () => null) } as never, // miniTeamRepo
    );
    return { service, miniExpenseRepo };
  }

  // 10 pieces agreed at 10 USD, sold at 12 USD, locked 2700 FC/USD:
  // sold value 100 USD = 270 000 FC; the mini's profit 20 USD = 54 000 FC.
  const SOLD_WITH_PROFIT = [
    { unitCost: '10.0000', qtySold: 10, profit: '20.0000', usdToFcRateSnapshot: '2700' },
  ];
  // Sold at exactly the agreed price — no markup at all.
  const SOLD_AT_AGREED = [
    { unitCost: '10.0000', qtySold: 10, profit: '0.0000', usdToFcRateSnapshot: '2700' },
  ];

  it('caps the budget at the set percentage of the profit, not of the sales', async () => {
    const { service } = build('30', SOLD_WITH_PROFIT);
    const allowance = await service.expenseAllowance(ctx);
    expect(allowance.basis).toBe('PROFIT');
    expect(allowance.soldFc).toBe('270000.0000');
    expect(allowance.profitFc).toBe('54000.0000');
    expect(allowance.allowanceFc).toBe('16200.0000'); // 30% of 54 000
    expect(allowance.remainingFc).toBe('16200.0000');
  });

  it('shrinks what is left by what has already been claimed', async () => {
    const { service } = build('30', SOLD_WITH_PROFIT, [{ amount: '10000.0000' }]);
    const allowance = await service.expenseAllowance(ctx);
    expect(allowance.spentFc).toBe('10000.0000');
    expect(allowance.remainingFc).toBe('6200.0000');
  });

  it('leaves nothing to spend before anything is sold', async () => {
    const { service } = build('30', []);
    const allowance = await service.expenseAllowance(ctx);
    expect(allowance.allowanceFc).toBe('0.0000');
    expect(allowance.remainingFc).toBe('0.0000');
  });

  it('leaves nothing to spend when everything sold at the agreed price (no profit)', async () => {
    const { service } = build('30', SOLD_AT_AGREED);
    const allowance = await service.expenseAllowance(ctx);
    expect(allowance.soldFc).toBe('270000.0000');
    expect(allowance.profitFc).toBe('0.0000');
    expect(allowance.remainingFc).toBe('0.0000');
    await expect(
      service.createExpense(ctx, { amount: '1.0000', category: ExpenseCategory.TRANSPORT }),
    ).rejects.toThrow(/of your profit/i);
  });

  it('never goes negative once claims exceed the ceiling', async () => {
    const { service } = build('30', SOLD_WITH_PROFIT, [{ amount: '20000.0000' }]);
    const allowance = await service.expenseAllowance(ctx);
    expect(allowance.remainingFc).toBe('0.0000');
  });

  it('rejects an expense that would break the ceiling, and allows one that fits', async () => {
    const { service, miniExpenseRepo } = build('30', SOLD_WITH_PROFIT, [{ amount: '10000.0000' }]);
    // 6 200 FC left of the 16 200 budget.
    await expect(
      service.createExpense(ctx, { amount: '7000.0000', category: ExpenseCategory.TRANSPORT }),
    ).rejects.toThrow(/capped at 30% of your profit/i);
    expect(miniExpenseRepo.save).not.toHaveBeenCalled();

    await expect(
      service.createExpense(ctx, { amount: '6200.0000', category: ExpenseCategory.TRANSPORT }),
    ).resolves.toMatchObject({ amount: '6200.0000' });
  });

  it('lets an employer allow the whole profit by setting 100%', async () => {
    const { service } = build('100', SOLD_WITH_PROFIT);
    await expect(
      service.createExpense(ctx, { amount: '54000.0000', category: ExpenseCategory.TRANSPORT }),
    ).resolves.toMatchObject({ amount: '54000.0000' });
    await expect(
      service.createExpense(ctx, { amount: '54001.0000', category: ExpenseCategory.TRANSPORT }),
    ).rejects.toThrow(/capped at 100%/i);
  });
});
